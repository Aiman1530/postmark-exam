"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  parseCharter,
  canonicalizeCharter,
  exportCanonicalJson,
  safeReplaceCharter,
  compileRules,
  keyOf,
  decodeWord,
  flipLetter,
  evaluateWord,
  buildDependencyGraph,
  classifyRegisters,
  exploreStart,
  analyseCharter,
  searchPermits,
} = require("../dist/engine");

const quay = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "data", "quay.json"), "utf8"),
);
const mirror = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "data", "mirror.json"), "utf8"),
);

test("parser accepts quay.json and mirror.json with zero diagnostics", () => {
  const rq = parseCharter(quay);
  const rm = parseCharter(mirror);
  assert.equal(rq.ok, true);
  assert.equal(rq.diagnostics.length, 0);
  assert.equal(rm.ok, true);
  assert.equal(rm.diagnostics.length, 0);
});

test("parser rejects TRUE as reserved letter name", () => {
  const bad = { ...quay, letters: ["BELL", "TRUE"] };
  const res = parseCharter(bad);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.code === "LETTER_RESERVED"));
});

test("parser rejects duplicate and opposing literals with exact rule number", () => {
  const dup = { ...quay, rules: ["R1: BELL <- COPY & COPY"] };
  const rDup = parseCharter(dup);
  assert.equal(rDup.ok, false);
  assert.equal(rDup.diagnostics[0].code, "RULE_DUPLICATE_LITERAL");
  assert.equal(rDup.diagnostics[0].location.ruleNumber, 1);

  const opp = { ...quay, rules: ["R1: BELL <- COPY & !COPY"] };
  const rOpp = parseCharter(opp);
  assert.equal(rOpp.ok, false);
  assert.equal(rOpp.diagnostics[0].code, "RULE_OPPOSING_LITERAL");
  assert.equal(rOpp.diagnostics[0].location.ruleNumber, 1);
});

test("parser rejects >4 literals, unknown names, extra tokens, overlapping req/forb", () => {
  const tooMany = {
    ...quay,
    rules: ["R1: BELL <- COPY & FERRY & INK & PRESS & SEAL"],
  };
  assert.ok(parseCharter(tooMany).diagnostics.some((d) => d.code === "RULE_TOO_MANY_LITERALS"));

  const unknown = { ...quay, rules: ["R1: BELL <- GHOST"] };
  assert.ok(parseCharter(unknown).diagnostics.some((d) => d.code === "RULE_UNKNOWN_LETTER"));

  const extra = { ...quay, rules: ["R1: BELL <- COPY EXTRA"] };
  assert.ok(parseCharter(extra).diagnostics.some((d) => d.code === "RULE_EXTRA_TOKENS"));

  const overlap = { ...quay, required: ["FERRY"], forbidden: ["FERRY"] };
  assert.ok(parseCharter(overlap).diagnostics.some((d) => d.code === "REQ_FORB_OVERLAP"));
});

test("parser rejects empty alarm and permits with invalid cost", () => {
  const noAlarm = { ...quay, alarm: [] };
  assert.ok(parseCharter(noAlarm).diagnostics.some((d) => d.code === "ALARM_EMPTY"));

  const badPermit = { ...quay, permits: [{ id: "Z", cost: 10, add: "INK" }] };
  assert.ok(parseCharter(badPermit).diagnostics.some((d) => d.code === "PERMIT_COST"));
});

test("safeReplaceCharter preserves last accepted charter on invalid edit", () => {
  const out = safeReplaceCharter(quay, "{ broken json");
  assert.equal(out.updated, false);
  assert.equal(out.accepted, quay);
  assert.equal(out.parse.ok, false);
});

test("canonical representation sorts rule IDs, preserves letter order, and round-trips identically", () => {
  const shuffled = { ...quay, rules: [...quay.rules].reverse() };
  const c1 = exportCanonicalJson(shuffled);
  const c2 = exportCanonicalJson(JSON.parse(c1));
  assert.equal(c1, c2);
  const parsed = canonicalizeCharter(shuffled);
  assert.deepEqual(parsed.letters, quay.letters);
  assert.equal(parsed.rules[0].startsWith("R1:"), true);
  assert.equal(parsed.rules[parsed.rules.length - 1].startsWith("R8:"), true);
});

test("evaluator reports firing rules, blocking literals, and enabled flips", () => {
  const rules = compileRules(quay, []);
  const ev = evaluateWord(quay, [], rules, true);
  assert.equal(ev.bits, "00000000");
  assert.ok(ev.firingRules.includes("R1"));
  assert.ok(ev.firingRules.includes("R7"));
  assert.ok(ev.enabled.includes("BELL"));
  assert.ok(ev.enabled.includes("VOID"));
  const r4 = ev.ruleEvals.find((r) => r.id === "R4");
  assert.equal(r4.fires, false);
  assert.ok(r4.blockers.includes("INK"));
  assert.ok(r4.blockers.includes("BELL"));
});

test("dependency graph detects cyclic SCCs including self-loops", () => {
  const dep = buildDependencyGraph(quay, compileRules(quay, []));
  assert.ok(dep.cyclicSccs.some((s) => s.nodes.join(",") === "COPY,WRIT"));

  const selfLoopCharter = {
    title: "Self Loop",
    letters: ["AA", "BB"],
    rules: ["R1: AA <- AA", "R2: BB <- TRUE"],
    starts: [[]],
    required: ["BB"],
    forbidden: [],
    alarm: ["AA", "BB"],
    permits: [],
  };
  const selfDep = buildDependencyGraph(
    selfLoopCharter,
    compileRules(selfLoopCharter, []),
  );
  assert.equal(selfDep.cyclicSccs.length, 1);
  assert.equal(selfDep.cyclicSccs[0].hasSelfLoop, true);
  assert.deepEqual(selfDep.cyclicSccs[0].nodes, ["AA"]);
});

test("Captain's Test classifies quay as Unique grounded and mirror as No fixed register", () => {
  const qc = classifyRegisters(quay, compileRules(quay, []));
  assert.equal(qc.classification, "Unique grounded");
  assert.equal(qc.fixed.length, 2);
  assert.equal(qc.grounded.length, 1);
  assert.equal(qc.ungrounded.length, 1);
  assert.deepEqual(qc.grounded[0].proof.support.ruleIds, ["R1", "R7"]);
  assert.deepEqual(qc.ungrounded[0].proof.circularSet.letters, ["COPY", "WRIT"]);

  const mc = classifyRegisters(mirror, compileRules(mirror, []));
  assert.equal(mc.classification, "No fixed register");
  assert.equal(mc.fixed.length, 0);
});

test("state graph catches equal-depth/cross-edge cycle (not just BFS back-edge)", () => {
  // 2-state oscillation or 3-state cycle where DFS finds a cycle accurately
  const cycCharter = {
    title: "Diamond Cycle",
    letters: ["AA", "BB", "CC"],
    rules: ["R1: AA <- !BB", "R2: BB <- AA & !CC", "R3: CC <- BB"],
    starts: [[]],
    required: ["CC"],
    forbidden: [],
    alarm: ["AA", "CC"],
    permits: [],
  };
  const run = exploreStart(cycCharter, [], compileRules(cycCharter, []), 0);
  assert.equal(run.cycle, true);
  assert.equal(run.accepted, false);
  assert.ok(run.witness);
});

test("state graph computes termination rank for passing quay + [A, D]", () => {
  const res = analyseCharter(quay, ["A", "D"]);
  assert.equal(res.accepted, true);
  assert.ok(res.maxRunLength > 0);
  for (const r of res.runs) {
    assert.equal(r.accepted, true);
    assert.equal(r.cycle, false);
    assert.ok(r.terminationRank);
    assert.equal(r.terminationRank.longestRunPath[0], r.start);
    assert.equal(
      r.terminationRank.longestRunPath.length,
      r.terminationRank.longestRunLength + 1,
    );
  }
});

test("Mayor's Sealed Pouch finds resilient optimal plan [A, D] for quay.json", () => {
  const res = searchPermits(quay);
  assert.ok(res.best);
  assert.deepEqual(res.best.ids, ["A", "D"]);
  assert.equal(res.best.cost, 5);
  assert.equal(res.best.resilient, true);
  assert.equal(res.evaluatedRuleSets > 0, true);
  assert.equal(res.best.droppedChecks.every((d) => d.accepted), true);
});

test("mirror.json has no single-permit-resilient plan across all starts", () => {
  const res = searchPermits(mirror);
  assert.equal(res.best, null);
  assert.equal(res.plans.length, 0);
});

test("keyOf / decodeWord / flipLetter round-trip cleanly", () => {
  const w = keyOf(quay, ["BELL", "VOID"]);
  assert.deepEqual(decodeWord(quay, w), ["BELL", "VOID"]);
  const f = flipLetter(quay, ["BELL"], "VOID");
  assert.deepEqual(f, ["BELL", "VOID"]);
});
