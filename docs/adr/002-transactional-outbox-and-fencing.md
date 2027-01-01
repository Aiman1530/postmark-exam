# ADR 002: Transactional Outbox, Idempotency Receipts & Fencing Tokens

## Context
Hearing decisions must remain strictly contiguous and idempotent across 2 stateless API replicas even during concurrent writes, lost replies, crashed press workers, or Redis flushes. Async permit synthesis jobs must not suffer split-brain overwrites.

## Decision
1. Commit hearing head, journal entry, command receipt (storing the exact original response), and outbox dispatch row atomically in one transaction guarded by `pg_advisory_xact_lock` and pessimistic row locks.
2. Relay outbox rows to a Redis Stream (`postmark:dispatch`) consumed by 2+ workers in the `press` consumer group using `XAUTOCLAIM` recovery, retry limits, and a dead-letter quarantine stream (`postmark:dispatch:dlq`).
3. Enforce a unique `(hearing, version)` constraint on durable bulletins and provide `scripts/reconcile.cjs --repair` to rebuild bulletins solely from PostgreSQL.
4. Protect resumable permit analysis jobs with expiring leases and monotonically increasing `fencingToken` checks on every progress commit.

## Consequences
- Retrying a command key after later versions returns the exact original receipt; reusing it with different parameters returns `409 Conflict`.
- Stale workers are mathematically prevented from overwriting newer job progress.
- Redis is purely an acceleration/transport layer; PostgreSQL remains the authoritative source of truth.
