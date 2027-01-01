"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { analyseCharter, searchPermits } = require("../dist/engine");
const { verifyClaimFile } = require("../scripts/checker.cjs");

const quay = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "data", "quay.json"), "utf8"),
);
const mirror = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "data", "mirror.json"), "utf8"),
);

test("independent checker has zero imports from src/engine or src/logic", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "..", "scripts", "checker.cjs"),
    "utf8",
  );
  const requires = [...src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(requires, ["node:fs"]);
});

test("checker accepts valid quay claim bundle (fixed, grounded, support, circular, witness, plan)", () => {
  const res = analyseCharter(quay, []);
  const planRes = searchPermits(quay);
  const claim = {
    version: "1.0",
    statements: [
      { type: "fixed", bits: res.grounded[0].bits, expected: true },
      {
        type: "grounded",
        bits: res.grounded[0].bits,
        expected: true,
        support: res.grounded[0].proof.support.ruleIds,
      },
      {
        type: "circular",
        bits: res.ungrounded[0].bits,
        letters: res.ungrounded[0].proof.circularSet.letters,
      },
      {
        type: "witness",
        startIndex: 0,
        kind: res.runs[0].witness.kind,
        path: res.runs[0].witness.path,
      },
      {
        type: "plan",
        permits: planRes.best.ids,
        cost: planRes.best.cost,
        resilient: true,
      },
    ],
  };
  const verdict = verifyClaimFile(quay, claim);
  assert.equal(verdict.valid, true);
  assert.equal(verdict.checkedCount, 5);
  assert.equal(verdict.firstRejection, null);
});

test("checker accepts valid termination rank claim for quay + [A, D]", () => {
  const res = analyseCharter(quay, ["A", "D"]);
  const claim = {
    version: "1.0",
    statements: res.runs.map((r) => ({
      type: "rank",
      startIndex: r.startIndex,
      permits: ["A", "D"],
      longestRunLength: r.terminationRank.longestRunLength,
      longestRunPath: r.terminationRank.longestRunPath,
    })),
  };
  const verdict = verifyClaimFile(quay, claim);
  assert.equal(verdict.valid, true);
});

test("checker accepts valid cycle witness for mirror.json", () => {
  const res = analyseCharter(mirror, []);
  const claim = {
    version: "1.0",
    statements: res.runs.map((r) => ({
      type: "witness",
      startIndex: r.startIndex,
      kind: "cycle",
      path: r.witness.path,
      cycle: r.witness.cycle,
    })),
  };
  const verdict = verifyClaimFile(mirror, claim);
  assert.equal(verdict.valid, true);
});

test("checker pinpoints exact index of first rejected tampered claim", () => {
  const res = analyseCharter(quay, []);
  const claim = {
    version: "1.0",
    statements: [
      { type: "fixed", bits: res.grounded[0].bits, expected: true },
      // Tampered support missing R7
      {
        type: "grounded",
        bits: res.grounded[0].bits,
        expected: true,
        support: ["R1"],
      },
      { type: "fixed", bits: "00000000", expected: true },
    ],
  };
  const verdict = verifyClaimFile(quay, claim);
  assert.equal(verdict.valid, false);
  assert.equal(verdict.firstRejection.index, 1);
  assert.equal(verdict.firstRejection.path, "$.statements[1]");
  assert.match(verdict.firstRejection.reason, /VOID/);
});

test("checker rejects invalid witness flipping two bits in one step", () => {
  const claim = {
    version: "1.0",
    statements: [
      {
        type: "witness",
        startIndex: 0,
        kind: "bad_terminal",
        path: ["00000000", "10000010"],
      },
    ],
  };
  const verdict = verifyClaimFile(quay, claim);
  assert.equal(verdict.valid, false);
  assert.equal(verdict.firstRejection.index, 0);
  assert.match(verdict.firstRejection.reason, /flips 2 bits/);
});
