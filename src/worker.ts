import "reflect-metadata";
import { createClient } from "redis";
import { db, init } from "./store";
import { AnalysisJob, Dispatch } from "./entities";
import { PressService } from "./press.service";
import { AnalysisJobService } from "./jobs";
import {
  CLAIM_IDLE_MS,
  INSTANCE_ID,
  MAX_DELIVERY_RETRIES,
  PRESS_GROUP,
  STREAM_DISPATCH,
  STREAM_DLQ,
} from "./config";

const CONSUMER_NAME = `${INSTANCE_ID}-${process.pid}`;
const pressService = new PressService();
const jobService = new AnalysisJobService();

async function ensureGroup(client: ReturnType<typeof createClient>) {
  try {
    await client.xGroupCreate(STREAM_DISPATCH, PRESS_GROUP, "0", {
      MKSTREAM: true,
    });
  } catch (e) {
    if (!String(e).includes("BUSYGROUP")) throw e;
  }
}

async function relayOutbox(client: ReturnType<typeof createClient>) {
  const repo = db.getRepository(Dispatch);
  const pending = await repo.find({
    where: { sent: false, status: "pending" },
    take: 40,
    order: { version: "ASC" },
  });
  for (const row of pending) {
    // Conditional claim avoids duplicate relay spam from concurrent workers
    const claimed = await repo
      .createQueryBuilder()
      .update(Dispatch)
      .set({ sent: true, status: "sent" })
      .where("uid = :uid AND sent = false", { uid: row.uid })
      .execute();
    if (!claimed.affected) continue;
    try {
      await client.xAdd(STREAM_DISPATCH, "*", {
        uid: row.uid,
        hearing: row.hearing,
        version: String(row.version),
      });
    } catch (e) {
      // Revert sent flag so a subsequent tick retries cleanly
      await repo.update(row.uid, {
        sent: false,
        status: "pending",
        lastError: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

async function processStreamMessage(
  client: ReturnType<typeof createClient>,
  msgId: string,
  fields: Record<string, string>,
) {
  const uid = fields.uid;
  const dispatchRepo = db.getRepository(Dispatch);
  const job = await dispatchRepo.findOneBy({ uid });
  if (!job) {
    await client.xAck(STREAM_DISPATCH, PRESS_GROUP, msgId);
    return;
  }
  try {
    if (process.env.PRESS_FAULT_ONCE === uid) {
      throw new Error("Simulated worker crash/fault");
    }
    await pressService.writeBulletinForDecision(job.hearing, job.version);
    await dispatchRepo.update(uid, { status: "done", lastError: undefined });
    await client.xAck(STREAM_DISPATCH, PRESS_GROUP, msgId);
    console.log(
      JSON.stringify({
        event: "bulletin_published",
        uid,
        offset: msgId,
        worker: CONSUMER_NAME,
      }),
    );
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    const nextAttempts = (job.attempts ?? 0) + 1;
    if (nextAttempts >= MAX_DELIVERY_RETRIES) {
      await client.xAdd(STREAM_DLQ, "*", {
        uid,
        hearing: job.hearing,
        version: String(job.version),
        error: errMsg,
        attempts: String(nextAttempts),
      });
      await dispatchRepo.update(uid, {
        attempts: nextAttempts,
        status: "quarantined",
        lastError: errMsg,
      });
      await client.xAck(STREAM_DISPATCH, PRESS_GROUP, msgId);
      console.error(
        JSON.stringify({
          event: "dispatch_quarantined",
          uid,
          attempts: nextAttempts,
          error: errMsg,
          worker: CONSUMER_NAME,
        }),
      );
    } else {
      await dispatchRepo.update(uid, {
        attempts: nextAttempts,
        lastError: errMsg,
      });
      console.warn(
        JSON.stringify({
          event: "dispatch_retry_scheduled",
          uid,
          attempts: nextAttempts,
          error: errMsg,
          worker: CONSUMER_NAME,
        }),
      );
    }
  }
}

async function claimAbandoned(client: ReturnType<typeof createClient>) {
  try {
    const claimed = (await client.xAutoClaim(
      STREAM_DISPATCH,
      PRESS_GROUP,
      CONSUMER_NAME,
      CLAIM_IDLE_MS,
      "0-0",
      { COUNT: 10 },
    )) as {
      messages?: { id: string; message: Record<string, string> }[];
    };
    for (const item of claimed?.messages ?? []) {
      if (item?.message?.uid) {
        await processStreamMessage(client, item.id, item.message);
      }
    }
  } catch {
    // older redis or transient error; retry next tick
  }
}

async function pollAnalysisJobs() {
  const candidates = await db
    .getRepository(AnalysisJob)
    .find({ take: 5, order: { createdAt: "ASC" } });
  for (const job of candidates) {
    if (job.status === "queued" || job.status === "running") {
      await jobService.stepJob(job.id, CONSUMER_NAME);
    }
  }
}

async function run() {
  await init();
  const client = createClient({ url: process.env.REDIS_URL });
  client.on("error", (e) =>
    console.error(JSON.stringify({ event: "redis_error", error: e.message })),
  );
  await client.connect();
  await ensureGroup(client);

  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  console.log(
    JSON.stringify({ event: "press_worker_started", worker: CONSUMER_NAME }),
  );

  let tick = 0;
  while (!stopping) {
    try {
      await relayOutbox(client);
      if (tick % 5 === 0) await claimAbandoned(client);
      await pollAnalysisJobs();

      const batches = (await client.xReadGroup(
        PRESS_GROUP,
        CONSUMER_NAME,
        { key: STREAM_DISPATCH, id: ">" },
        { COUNT: 12, BLOCK: 1000 },
      )) as unknown as
        | { messages: { id: string; message: Record<string, string> }[] }[]
        | null;

      for (const batch of batches ?? []) {
        for (const item of batch.messages) {
          await processStreamMessage(client, item.id, item.message);
        }
      }
    } catch (e) {
      console.error(
        JSON.stringify({
          event: "worker_loop_error",
          error: e instanceof Error ? e.message : String(e),
          worker: CONSUMER_NAME,
        }),
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
    tick++;
  }

  await client.quit().catch(() => null);
  await db.destroy().catch(() => null);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
