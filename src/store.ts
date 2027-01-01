import { DataSource } from "typeorm";
import {
  Injectable,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { createClient } from "redis";
import { createHash } from "node:crypto";
import { Counter } from "prom-client";
import {
  ALL_ENTITIES,
  CharterRevision,
  CommandReceipt,
  Decision,
  Dispatch,
  Hearing,
} from "./entities";
import {
  Command,
  State,
  decide,
  formatRuling,
  normalizeCommandPayload,
  opening,
  view,
} from "./hearing";
import { charter } from "./logic";
import {
  CACHE_KEY_PREFIX,
  CACHE_TTL_HEAD_SEC,
  CACHE_TTL_VERSION_SEC,
} from "./config";

export { Hearing, Decision, CommandReceipt, Dispatch, CharterRevision };

const url = process.env.DATABASE_URL;
export const db = new DataSource(
  url
    ? {
        type: "postgres",
        url,
        entities: ALL_ENTITIES,
        synchronize: false,
      }
    : {
        type: "sqljs",
        location: process.env.DB_FILE || "postmark.sqlite",
        autoSave: true,
        entities: ALL_ENTITIES,
        synchronize: true,
      },
);

export const cacheHits = new Counter({
  name: "postmark_cache_reads_total",
  help: "Read cache hits and misses",
  labelNames: ["scope", "result"],
});

export const decisionCounter = new Counter({
  name: "postmark_decisions_total",
  help: "Accepted hearing decisions",
  labelNames: ["action"],
});

export const idempotencyCounter = new Counter({
  name: "postmark_idempotency_total",
  help: "Idempotent command replays and conflicts",
  labelNames: ["result"],
});

export const cache = process.env.REDIS_URL
  ? createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true })
  : null;
cache?.on("error", () => console.warn(JSON.stringify({ msg: "cache_offline" })));

function headCacheKey(id: string) {
  return `${CACHE_KEY_PREFIX}:hearing:${id}:head`;
}
function versionCacheKey(id: string, version: number) {
  return `${CACHE_KEY_PREFIX}:hearing:${id}:v:${version}`;
}

export async function init() {
  if (!db.isInitialized) await db.initialize();
  if (cache && !cache.isOpen) {
    void cache.connect().catch(() =>
      console.warn(JSON.stringify({ msg: "cache_unavailable" })),
    );
  }
  // Persist current charter revision for replay auditing
  const hash = createHash("sha256")
    .update(JSON.stringify(charter))
    .digest("hex");
  const repo = db.getRepository(CharterRevision);
  const existing = await repo.findOneBy({ id: hash.slice(0, 16) });
  if (!existing) {
    await repo
      .insert({
        id: hash.slice(0, 16),
        hash,
        charter,
        createdAt: new Date().toISOString(),
      })
      .catch(() => null);
  }
}

export function hashCommand(c: Command): string {
  return createHash("sha256")
    .update(normalizeCommandPayload(c))
    .digest("hex");
}

@Injectable()
export class Ledger {
  private tail = Promise.resolve();

  async events(id: string) {
    return db
      .getRepository(Decision)
      .find({ where: { hearing: id }, order: { version: "ASC" } });
  }

  /**
   * Scoped read caching:
   * - Head key: `postmark:v2:hearing:{id}:head` (TTL 20s, invalidated on commit)
   * - Historical key: `postmark:v2:hearing:{id}:v:{cut}` (TTL 120s, immutable once committed)
   * Falls back cleanly to PostgreSQL/SQL.js if Redis is offline.
   */
  async read(id: string, cut?: number) {
    const isHistorical = cut !== undefined;
    const scope = isHistorical ? "version" : "head";
    const key = isHistorical ? versionCacheKey(id, cut!) : headCacheKey(id);

    const cached = cache?.isReady ? await cache.get(key).catch(() => null) : null;
    if (cached) {
      cacheHits.inc({ scope, result: "hit" });
      return JSON.parse(cached);
    }
    cacheHits.inc({ scope, result: "miss" });

    const head =
      (await db.getRepository(Hearing).findOneBy({ id }))?.state ?? opening();
    let state: State = head;

    if (isHistorical) {
      if (!Number.isInteger(cut!) || cut! < 0 || cut! > head.version) {
        throw new BadRequestException(
          `Unknown version ${cut} (valid range: 0..${head.version}).`,
        );
      }
      if (cut === 0) {
        state = opening();
      } else {
        const decision = await db
          .getRepository(Decision)
          .findOneBy({ hearing: id, version: cut });
        if (!decision) {
          const all = await this.events(id);
          state =
            all.filter((e) => e.version <= cut!).at(-1)?.snapshot ?? opening();
        } else {
          state = decision.snapshot;
        }
      }
    }

    const data = view(state);
    if (cache?.isReady) {
      const ttl = isHistorical ? CACHE_TTL_VERSION_SEC : CACHE_TTL_HEAD_SEC;
      await cache.set(key, JSON.stringify(data), { EX: ttl }).catch(() => null);
    }
    return data;
  }

  /**
   * Replays the full journal from opening() and verifies every version is contiguous
   * and matches the stored head snapshot.
   */
  async replay(id: string, upTo?: number) {
    const events = await this.events(id);
    const limit = upTo === undefined ? events.length : upTo;
    if (!Number.isInteger(limit) || limit < 0 || limit > events.length) {
      throw new BadRequestException(
        `Invalid replay target ${limit} (0..${events.length}).`,
      );
    }
    let state = opening();
    const discrepancies: string[] = [];
    for (const e of events.slice(0, limit)) {
      if (e.version !== state.version + 1) {
        discrepancies.push(
          `Version gap before v${e.version} (expected v${state.version + 1})`,
        );
        break;
      }
      try {
        state = decide(state, e.command, e.actor);
      } catch (err) {
        discrepancies.push(
          `Replay failed at v${e.version}: ${err instanceof Error ? err.message : String(err)}`,
        );
        break;
      }
      if (JSON.stringify(state) !== JSON.stringify(e.snapshot)) {
        discrepancies.push(`Snapshot mismatch at v${e.version}`);
      }
    }
    const head =
      (await db.getRepository(Hearing).findOneBy({ id }))?.state ?? opening();
    const matchesHead =
      upTo !== undefined || JSON.stringify(state) === JSON.stringify(head);
    return {
      hearing: id,
      replayedTo: state.version,
      totalEvents: events.length,
      valid: discrepancies.length === 0 && matchesHead,
      matchesHead,
      discrepancies,
      state: view(state),
    };
  }

  async ruling(id: string, cut?: number) {
    const all = await this.events(id);
    const state =
      cut === undefined
        ? (await db.getRepository(Hearing).findOneBy({ id }))?.state ?? opening()
        : cut === 0
          ? opening()
          : (all.find((e) => e.version === cut)?.snapshot ?? opening());
    const sliced = cut === undefined ? all : all.filter((e) => e.version <= cut);
    return formatRuling(id, state, sliced);
  }

  async apply(id: string, c: Command, actor: string) {
    const reqHash = hashCommand(c);

    const run = () =>
      db.transaction(async (manager) => {
        const hearingRepo = manager.getRepository(Hearing);
        const receiptRepo = manager.getRepository(CommandReceipt);
        const journalRepo = manager.getRepository(Decision);

        if (url) {
          await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            id,
          ]);
        }

        let hearing = await hearingRepo.findOne({
          where: { id },
          ...(url ? { lock: { mode: "pessimistic_write" as const } } : {}),
        });
        if (!hearing) hearing = hearingRepo.create({ id, state: opening() });

        // Check command receipt FIRST (true idempotency even after later versions!)
        const existingReceipt = await receiptRepo.findOneBy({
          hearing: id,
          key: c.key,
        });
        if (existingReceipt) {
          if (
            existingReceipt.actor !== actor ||
            existingReceipt.requestHash !== reqHash
          ) {
            idempotencyCounter.inc({ result: "conflict" });
            throw new ConflictException(
              `Idempotency key "${c.key}" already used with a different command or actor.`,
            );
          }
          idempotencyCounter.inc({ result: "replay" });
          return {
            response: existingReceipt.response,
            replayed: true,
            action: c.action,
          };
        }

        // Fallback check on journal for pre-receipt rows
        const prevDecision = await journalRepo.findOneBy({
          hearing: id,
          key: c.key,
        });
        if (prevDecision) {
          const prevHash = hashCommand(prevDecision.command);
          if (prevDecision.actor !== actor || prevHash !== reqHash) {
            idempotencyCounter.inc({ result: "conflict" });
            throw new ConflictException(
              `Idempotency key "${c.key}" already used with a different command or actor.`,
            );
          }
          idempotencyCounter.inc({ result: "replay" });
          return {
            response: view(prevDecision.snapshot),
            replayed: true,
            action: c.action,
          };
        }

        hearing.state = decide(hearing.state, c, actor);
        await hearingRepo.save(hearing);

        const now = new Date().toISOString();
        const response = view(hearing.state);

        await journalRepo.insert({
          hearing: id,
          version: hearing.state.version,
          key: c.key,
          actor,
          command: c,
          snapshot: hearing.state,
          at: now,
        });

        await receiptRepo.insert({
          uid: `${id}:${c.key}`,
          hearing: id,
          key: c.key,
          actor,
          requestHash: reqHash,
          version: hearing.state.version,
          response,
          createdAt: now,
        });

        await manager.insert(Dispatch, {
          uid: `${id}:${hearing.state.version}`,
          hearing: id,
          version: hearing.state.version,
          sent: false,
          attempts: 0,
          status: "pending",
        });

        return { response, replayed: false, action: c.action };
      });

    const op = url ? run() : this.tail.then(run);
    if (!url) {
      this.tail = op.then(
        () => {},
        () => {},
      );
    }

    const result = await op;
    if (!result.replayed) {
      decisionCounter.inc({ action: result.action });
      if (cache?.isReady) {
        await cache.del(headCacheKey(id)).catch(() => null);
      }
    }
    return result.response;
  }
}
