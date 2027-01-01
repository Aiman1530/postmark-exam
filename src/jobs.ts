import { Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { db } from "./store";
import { AnalysisJob } from "./entities";
import { charter } from "./logic";
import { searchPermits } from "./engine";
import { JOB_LEASE_MS } from "./config";

const CHUNK_SIZE = 32;

@Injectable()
export class AnalysisJobService {
  async create(hearing: string, actor: string): Promise<AnalysisJob> {
    const now = new Date().toISOString();
    const totalMasks = 1 << charter.permits.length;
    const job: AnalysisJob = {
      id: randomUUID(),
      hearing,
      actor,
      status: "queued",
      nextMask: 0,
      totalMasks,
      evaluatedRuleSets: 0,
      bestPlans: [],
      fencingToken: 0,
      createdAt: now,
      updatedAt: now,
    };
    await db.getRepository(AnalysisJob).insert(job);
    return job;
  }

  async get(hearing: string, id: string): Promise<AnalysisJob> {
    const job = await db.getRepository(AnalysisJob).findOneBy({ id, hearing });
    if (!job) throw new NotFoundException(`Analysis job "${id}" not found`);
    return job;
  }

  async list(hearing: string): Promise<AnalysisJob[]> {
    return db
      .getRepository(AnalysisJob)
      .find({ where: { hearing }, order: { createdAt: "DESC" }, take: 20 });
  }

  async cancel(hearing: string, id: string): Promise<AnalysisJob> {
    const repo = db.getRepository(AnalysisJob);
    const job = await this.get(hearing, id);
    if (job.status === "queued" || job.status === "running") {
      job.status = "cancelled";
      job.leaseOwner = undefined;
      job.leaseUntil = undefined;
      job.fencingToken += 1; // invalidate any in-flight worker lease
      job.updatedAt = new Date().toISOString();
      await repo.save(job);
    }
    return job;
  }

  /**
   * Acquires a lease with a strictly increasing fencing token.
   * Returns null if already completed/cancelled or actively leased by another worker.
   */
  async claimLease(
    jobId: string,
    owner: string,
    leaseMs = JOB_LEASE_MS,
  ): Promise<{ job: AnalysisJob; fencingToken: number } | null> {
    return db.transaction(async (manager) => {
      const repo = manager.getRepository(AnalysisJob);
      const job = await repo.findOneBy({ id: jobId });
      if (!job) return null;
      if (job.status !== "queued" && job.status !== "running") return null;

      const now = Date.now();
      const leaseExpired =
        !job.leaseUntil || new Date(job.leaseUntil).getTime() <= now;
      if (job.status === "running" && !leaseExpired && job.leaseOwner !== owner) {
        return null;
      }

      const nextToken = job.fencingToken + 1;
      const until = new Date(now + leaseMs).toISOString();
      const updated = await repo
        .createQueryBuilder()
        .update(AnalysisJob)
        .set({
          status: "running",
          leaseOwner: owner,
          leaseUntil: until,
          fencingToken: nextToken,
          updatedAt: new Date(now).toISOString(),
        })
        .where("id = :id AND fencingToken = :expected", {
          id: jobId,
          expected: job.fencingToken,
        })
        .execute();

      if (!updated.affected) return null;
      const fresh = await repo.findOneByOrFail({ id: jobId });
      return { job: fresh, fencingToken: nextToken };
    });
  }

  /**
   * Commits progress ONLY if the caller holds the exact current fencing token.
   * Stale workers with outdated tokens are rejected cleanly (returns false).
   */
  async commitProgress(
    jobId: string,
    fencingToken: number,
    update: {
      nextMask: number;
      evaluatedRuleSets: number;
      bestPlans: AnalysisJob["bestPlans"];
      status: "running" | "completed" | "failed";
      error?: string;
    },
  ): Promise<boolean> {
    const repo = db.getRepository(AnalysisJob);
    const done = update.status !== "running";
    const res = await repo
      .createQueryBuilder()
      .update(AnalysisJob)
      .set({
        nextMask: update.nextMask,
        evaluatedRuleSets: update.evaluatedRuleSets,
        bestPlans: update.bestPlans,
        status: update.status,
        error: update.error,
        leaseOwner: done ? undefined : undefined,
        leaseUntil: done ? undefined : new Date(Date.now() + JOB_LEASE_MS).toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .where("id = :id AND fencingToken = :token AND status = 'running'", {
        id: jobId,
        token: fencingToken,
      })
      .execute();
    return Boolean(res.affected && res.affected > 0);
  }

  /**
   * Runs one resumable chunk of a permit search job under a fenced lease.
   */
  async stepJob(jobId: string, owner: string): Promise<AnalysisJob | null> {
    const claimed = await this.claimLease(jobId, owner);
    if (!claimed) return null;
    const { job, fencingToken } = claimed;

    const endMask = Math.min(job.totalMasks, job.nextMask + CHUNK_SIZE);
    try {
      const partial = searchPermits(charter, {
        startMask: job.nextMask,
        endMask,
        initialBest: job.bestPlans,
        initialEvaluated: job.evaluatedRuleSets,
        maxResults: 8,
      });
      const completed = endMask >= job.totalMasks;
      await this.commitProgress(jobId, fencingToken, {
        nextMask: endMask,
        evaluatedRuleSets: partial.evaluatedRuleSets,
        bestPlans: partial.plans,
        status: completed ? "completed" : "running",
      });
    } catch (e) {
      await this.commitProgress(jobId, fencingToken, {
        nextMask: job.nextMask,
        evaluatedRuleSets: job.evaluatedRuleSets,
        bestPlans: job.bestPlans,
        status: "failed",
        error: e instanceof Error ? e.message : String(e),
      });
    }
    return db.getRepository(AnalysisJob).findOneBy({ id: jobId });
  }

  /**
   * Executes a job to completion in bounded chunks (used in single-process mode).
   */
  async runToCompletion(jobId: string, owner = "inline-worker") {
    for (;;) {
      const latest = await db.getRepository(AnalysisJob).findOneBy({ id: jobId });
      if (!latest || latest.status === "cancelled" || latest.status === "completed" || latest.status === "failed") {
        break;
      }
      await this.stepJob(jobId, owner);
      await new Promise((r) => setImmediate(r));
    }
  }
}
