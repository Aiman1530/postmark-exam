# ADR 003: OR-Set CRDT for Offline Margin Annotations

## Context
Inspectors and desks may annotate hearings offline or concurrently across multiple browser profiles. Simple last-write-wins or wall-clock tie-breaking loses concurrent edits and breaks convergence.

## Decision
1. Model annotations as an Observed-Remove Set (OR-Set) CRDT in `src/engine/crdt.ts`, shared by the NestJS API and React frontend.
2. Every `add` op carries a globally unique tag (UUID); every `remove` op tombstones only the exact add tags listed in `seen`.
3. Text is trimmed, case-preserved, and strictly bounded to 1–90 characters. No wall-clock timestamps participate in merge resolution.
4. Persist last opened hearing, cached snapshots, and per-user `unsent` / `acknowledged` / `rejected` op queues in IndexedDB, paired with a Service Worker for full offline reload.

## Consequences
- Op-log merging is commutative, associative, and idempotent regardless of delivery order or duplicate retries.
- Concurrent add + observed-tag remove resolves cleanly via add-wins semantics.
- Tradeoff: tombstones must be retained for exact convergence, bounded by hearing scope.
