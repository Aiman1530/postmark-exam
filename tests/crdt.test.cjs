"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveOrSet, mergeOpLogs, validateNoteOp } = require("../dist/engine/crdt");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rand) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

test("OR-Set add-wins on concurrent add and observed-tag remove", () => {
  const add1 = { tag: "t1", version: 1, text: "Verify seal", op: "add", seen: [] };
  const rm1 = { tag: "t2", version: 1, text: "Verify seal", op: "remove", seen: ["t1"] };
  const add2 = { tag: "t3", version: 1, text: "Verify seal", op: "add", seen: [] };

  // Any arrival order converges to "Verify seal" alive with tag t3!
  const v1 = resolveOrSet([add1, rm1, add2]);
  const v2 = resolveOrSet([add2, rm1, add1]);
  const v3 = resolveOrSet([rm1, add2, add1]);
  assert.deepEqual(v1, v2);
  assert.deepEqual(v2, v3);
  assert.equal(v1.length, 1);
  assert.deepEqual(v1[0].tags, ["t3"]);
});

test("OR-Set preserves case and trims whitespace", () => {
  const ops = [
    { tag: "a1", version: 0, text: "  Read Aloud  ", op: "add", seen: [] },
    { tag: "a2", version: 0, text: "read aloud", op: "add", seen: [] },
  ];
  const vis = resolveOrSet(ops);
  assert.equal(vis.length, 2);
  assert.ok(vis.some((n) => n.text === "Read Aloud"));
  assert.ok(vis.some((n) => n.text === "read aloud"));
});

test("OR-Set rejects empty or >90 char annotations", () => {
  assert.ok(validateNoteOp({ tag: "x1", version: 0, text: "   ", op: "add", seen: [] }));
  assert.ok(
    validateNoteOp({
      tag: "x2",
      version: 0,
      text: "A".repeat(91),
      op: "add",
      seen: [],
    }),
  );
  assert.equal(
    validateNoteOp({
      tag: "x3",
      version: 0,
      text: "A".repeat(90),
      op: "add",
      seen: [],
    }),
    null,
  );
});

test("3-replica OR-Set converges across 60 seeded random ops in different orders with duplicates", () => {
  const rand = mulberry32(4242);
  const vocab = ["Read aloud", "Check seal", "Verify INK", "Hold press", "Escalate"];
  const replicas = [[], [], []];
  const allOps = [];

  for (let i = 0; i < 60; i++) {
    const rIdx = Math.floor(rand() * 3);
    const text = vocab[Math.floor(rand() * vocab.length)];
    const tag = `op-${i}-${rIdx}`;
    const version = Math.floor(rand() * 5);

    if (rand() < 0.6) {
      const op = { tag, version, text, op: "add", seen: [], actor: `r${rIdx}` };
      replicas[rIdx].push(op);
      allOps.push(op);
    } else {
      const vis = resolveOrSet(replicas[rIdx]);
      const matching = vis.find((v) => v.text === text);
      const seen = matching ? [...matching.tags] : [];
      const op = { tag, version, text, op: "remove", seen, actor: `r${rIdx}` };
      replicas[rIdx].push(op);
      allOps.push(op);
    }

    // Periodically gossip between two random replicas with duplicates
    if (i % 7 === 0) {
      const a = Math.floor(rand() * 3);
      const b = (a + 1) % 3;
      const merged = mergeOpLogs(replicas[a], shuffle(replicas[b], rand));
      replicas[a] = merged;
      replicas[b] = shuffle(merged, rand);
    }
  }

  // Final full anti-entropy sync with arbitrary permutations & duplicates
  const dupLog = shuffle([...allOps, ...allOps.slice(0, 15)], rand);
  const r0 = mergeOpLogs(replicas[0], shuffle(dupLog, rand));
  const r1 = mergeOpLogs(replicas[1], shuffle(allOps, rand));
  const r2 = mergeOpLogs(replicas[2], shuffle([...allOps].reverse(), rand));

  const v0 = resolveOrSet(r0);
  const v1 = resolveOrSet(r1);
  const v2 = resolveOrSet(r2);
  assert.deepEqual(v0, v1);
  assert.deepEqual(v1, v2);
});
