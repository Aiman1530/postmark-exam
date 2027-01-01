/**
 * Observed-Remove Set (OR-Set) CRDT for versioned annotations.
 * - Text is trimmed, case-preserved, 1..90 chars.
 * - Each add carries a globally unique tag (no wall-clock tie-breaking).
 * - Each remove removes ONLY the add tags listed in `seen`.
 * - Merging any set of ops in any order (commutative, associative, idempotent)
 *   converges to the exact same visible state.
 */

export type OrSetOp = {
  tag: string;
  version: number;
  text: string;
  op: "add" | "remove";
  seen: string[];
  actor?: string;
};

export type VisibleNote = {
  text: string;
  version: number;
  tags: string[];
  tag: string;
  actors: string[];
};

export function normalizeNoteText(raw: string): string {
  return raw.trim();
}

export function validateNoteOp(op: OrSetOp): string | null {
  if (!op || typeof op !== "object") return "Note op must be an object";
  if (typeof op.tag !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(op.tag)) {
    return "Note tag must match [a-zA-Z0-9_-]{1,64}";
  }
  if (!Number.isInteger(op.version) || op.version < 0) {
    return "Note version must be a non-negative integer";
  }
  if (typeof op.text !== "string") return "Note text must be a string";
  const trimmed = normalizeNoteText(op.text);
  if (trimmed.length < 1 || trimmed.length > 90) {
    return "Note text (trimmed) must be 1–90 characters";
  }
  if (op.op !== "add" && op.op !== "remove") {
    return "Note op must be 'add' or 'remove'";
  }
  if (!Array.isArray(op.seen) || op.seen.length > 256) {
    return "Note seen must be an array of at most 256 tags";
  }
  return null;
}

/**
 * Computes the exact OR-Set visible view from an arbitrary multiset/order of ops.
 * Rule: an add-tag `t` is live iff `t` appears in an `add` op AND does NOT appear
 * in the `seen` set of any `remove` op (for the same trimmed, case-preserved text).
 * Wait: even stricter OR-Set semantics — a tombstone removes `t` globally regardless
 * of arrival order, so commutativity/associativity/idempotence hold strictly!
 */
export function resolveOrSet(ops: readonly OrSetOp[]): VisibleNote[] {
  // 1. Collect unique adds by tag and all removed tags
  const adds = new Map<string, OrSetOp>();
  const tombstones = new Set<string>();

  for (const raw of ops) {
    if (!raw || typeof raw.tag !== "string") continue;
    const text = normalizeNoteText(raw.text ?? "");
    if (!text) continue;
    if (raw.op === "add") {
      if (!adds.has(raw.tag)) {
        adds.set(raw.tag, { ...raw, text });
      }
    } else if (raw.op === "remove") {
      if (Array.isArray(raw.seen)) {
        for (const seenTag of raw.seen) {
          if (typeof seenTag === "string" && seenTag.length > 0) {
            tombstones.add(seenTag);
          }
        }
      }
    }
  }

  // 2. Group surviving add tags by trimmed, case-preserved text
  const grouped = new Map<
    string,
    { tags: string[]; minVersion: number; actors: Set<string> }
  >();

  for (const [tag, op] of adds.entries()) {
    if (tombstones.has(tag)) continue;
    let entry = grouped.get(op.text);
    if (!entry) {
      entry = {
        tags: [],
        minVersion: op.version,
        actors: new Set<string>(),
      };
      grouped.set(op.text, entry);
    }
    entry.tags.push(tag);
    if (op.version < entry.minVersion) entry.minVersion = op.version;
    if (op.actor) entry.actors.add(op.actor);
  }

  // 3. Deterministic order (version asc, then text ASCII, then sorted tags)
  const result: VisibleNote[] = [];
  for (const [text, entry] of grouped.entries()) {
    const tags = entry.tags.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    result.push({
      text,
      version: entry.minVersion,
      tags,
      tag: tags[0],
      actors: [...entry.actors].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    });
  }

  result.sort((a, b) =>
    a.version !== b.version
      ? a.version - b.version
      : a.text < b.text
        ? -1
        : a.text > b.text
          ? 1
          : 0,
  );
  return result;
}

/**
 * Merges two op logs by unique tag (idempotent, commutative, associative).
 */
export function mergeOpLogs(
  a: readonly OrSetOp[],
  b: readonly OrSetOp[],
): OrSetOp[] {
  const byTag = new Map<string, OrSetOp>();
  for (const op of a) byTag.set(op.tag, op);
  for (const op of b) {
    if (!byTag.has(op.tag)) byTag.set(op.tag, op);
  }
  return [...byTag.values()].sort((x, y) =>
    x.tag < y.tag ? -1 : x.tag > y.tag ? 1 : 0,
  );
}
