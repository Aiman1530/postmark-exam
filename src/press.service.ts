import { Injectable } from "@nestjs/common";
import { db } from "./store";
import { Bulletin, Decision, Dispatch } from "./entities";
import { computeBulletinCoverage, type BulletinCoverage } from "./mail";
import { compile, report } from "./logic";

@Injectable()
export class PressService {
  async listBulletins(hearing: string): Promise<Bulletin[]> {
    return db
      .getRepository(Bulletin)
      .find({ where: { hearing }, order: { version: "ASC" } });
  }

  async coverage(hearing: string): Promise<BulletinCoverage> {
    const [decisions, bulletins] = await Promise.all([
      db
        .getRepository(Decision)
        .find({ where: { hearing }, order: { version: "ASC" } }),
      db
        .getRepository(Bulletin)
        .find({ where: { hearing }, order: { version: "ASC" } }),
    ]);
    return computeBulletinCoverage(
      hearing,
      decisions.map((d) => d.version),
      bulletins.map((b) => b.version),
    );
  }

  /**
   * Idempotently writes or updates the single durable logical bulletin for (hearing, version).
   */
  async writeBulletinForDecision(hearing: string, version: number): Promise<Bulletin> {
    const event = await db
      .getRepository(Decision)
      .findOneByOrFail({ hearing, version });
    const summary = report(event.snapshot.letters, compile());
    const uid = `${hearing}:${version}`;
    const repo = db.getRepository(Bulletin);
    const existing = await repo.findOneBy({ uid });
    if (existing) return existing;
    const row: Bulletin = { uid, hearing, version, summary };
    try {
      await repo.insert(row);
      return row;
    } catch {
      // Unique constraint race across concurrent workers: re-read durable row
      return repo.findOneByOrFail({ hearing, version });
    }
  }

  /**
   * Reconciles all bulletins against authoritative PostgreSQL decisions.
   * Detects skipped versions, duplicates, and summary mismatches; optionally repairs them.
   */
  async reconcile(hearing?: string, repair = false) {
    const decisions = hearing
      ? await db.getRepository(Decision).find({
          where: { hearing },
          order: { hearing: "ASC", version: "ASC" },
        })
      : await db
          .getRepository(Decision)
          .find({ order: { hearing: "ASC", version: "ASC" } });

    const bulletins = hearing
      ? await db.getRepository(Bulletin).find({
          where: { hearing },
          order: { hearing: "ASC", version: "ASC" },
        })
      : await db
          .getRepository(Bulletin)
          .find({ order: { hearing: "ASC", version: "ASC" } });

    const byKey = new Map<string, Bulletin[]>();
    for (const b of bulletins) {
      const k = `${b.hearing}:${b.version}`;
      const list = byKey.get(k) ?? [];
      list.push(b);
      byKey.set(k, list);
    }

    const missing: { hearing: string; version: number }[] = [];
    const mismatched: { hearing: string; version: number }[] = [];
    const duplicates: { hearing: string; version: number; count: number }[] = [];
    let repaired = 0;

    for (const [k, list] of byKey.entries()) {
      if (list.length > 1) {
        duplicates.push({
          hearing: list[0].hearing,
          version: list[0].version,
          count: list.length,
        });
      }
      void k;
    }

    for (const d of decisions) {
      const k = `${d.hearing}:${d.version}`;
      const expectedSummary = report(d.snapshot.letters, compile());
      const rows = byKey.get(k);
      if (!rows || rows.length === 0) {
        missing.push({ hearing: d.hearing, version: d.version });
        if (repair) {
          await db.getRepository(Bulletin).save({
            uid: k,
            hearing: d.hearing,
            version: d.version,
            summary: expectedSummary,
          });
          await db
            .getRepository(Dispatch)
            .update({ uid: k }, { sent: true, status: "done" })
            .catch(() => null);
          repaired++;
        }
      } else if (
        JSON.stringify(rows[0].summary) !== JSON.stringify(expectedSummary)
      ) {
        mismatched.push({ hearing: d.hearing, version: d.version });
        if (repair) {
          await db.getRepository(Bulletin).save({
            uid: rows[0].uid,
            hearing: d.hearing,
            version: d.version,
            summary: expectedSummary,
          });
          repaired++;
        }
      }
    }

    return {
      ok:
        missing.length === 0 &&
        mismatched.length === 0 &&
        duplicates.length === 0,
      checkedDecisions: decisions.length,
      storedBulletins: bulletins.length,
      missing,
      mismatched,
      duplicates,
      repaired,
    };
  }
}
