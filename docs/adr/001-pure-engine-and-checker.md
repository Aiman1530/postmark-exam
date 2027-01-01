# ADR 001: Pure Charter Engine & Standalone Independent Checker

## Context
The same charter parsing, dependency SCC analysis, groundedness proofs, reachability witnesses, and resilient permit synthesis must run identically in the CLI, NestJS API, browser UI, and Web Worker—while proofs must be auditable independently of the main engine.

## Decision
1. Extract all formal logic into pure TypeScript modules under `src/engine/` with zero Node.js, NestJS, or DOM imports.
2. Build `scripts/checker.cjs` as a completely standalone Node process importing only `node:fs`. It independently parses rules, compiles permits, verifies single-bit edges, checks minimal supports, circular ungrounded sets, failure witnesses, termination ranks, and resilient permit plans.

## Consequences
- Single source of truth across server, CLI, and Web Worker with zero logic drift.
- Independent verification catches bugs in the main engine or tampered claim files with exact statement indices.
- Tradeoff: small intentional duplication of rule parsing inside `scripts/checker.cjs` to guarantee independence.
