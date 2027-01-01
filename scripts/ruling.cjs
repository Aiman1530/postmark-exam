const fs = require("node:fs");
const [file = "data/quay.json", action = "summary", ...args] =
  process.argv.slice(2);
process.env.CHARTER_FILE = file;
const {
  charter,
  analyse,
  plan,
  compile,
  report,
  decode,
  parse,
} = require("../dist/logic");
const {
  buildDependencyGraph,
  canonicalizeCharter,
  classifyRegisters,
} = require("../dist/engine");

function buildClaim(ids = []) {
  const res = analyse(ids);
  const statements = [];
  for (const f of res.fixed) {
    statements.push({ type: "fixed", bits: f.bits, permits: ids, expected: true });
    if (f.proof.unexplained.length === 0) {
      statements.push({
        type: "grounded",
        bits: f.bits,
        permits: ids,
        expected: true,
        support: f.proof.support ? f.proof.support.ruleIds : [],
      });
    } else if (f.proof.circularSet) {
      statements.push({
        type: "circular",
        bits: f.bits,
        permits: ids,
        letters: f.proof.circularSet.letters,
      });
    }
  }
  for (const r of res.runs) {
    if (r.witness) {
      statements.push({
        type: "witness",
        startIndex: r.startIndex,
        permits: ids,
        kind: r.witness.kind,
        path: r.witness.path,
        ...(r.witness.cycle ? { cycle: r.witness.cycle } : {}),
      });
    } else if (r.terminationRank) {
      statements.push({
        type: "rank",
        startIndex: r.startIndex,
        permits: ids,
        longestRunLength: r.terminationRank.longestRunLength,
        longestRunPath: r.terminationRank.longestRunPath,
      });
    }
  }
  if (ids.length === 0) {
    const p = plan();
    if (p.best) {
      statements.push({
        type: "plan",
        permits: p.best.ids,
        cost: p.best.cost,
        resilient: p.best.resilient,
      });
    }
  }
  return { version: "1.0", charterTitle: charter.title, statements };
}

function execute() {
  switch (action) {
    case "rules":
      return charter.rules.map((l) => parse(l));
    case "canonical":
      return canonicalizeCharter(charter);
    case "deps":
      return buildDependencyGraph(charter, compile(args));
    case "proofs": {
      const cls = classifyRegisters(charter, compile(args));
      return {
        classification: cls.classification,
        fixedCount: cls.fixed.length,
        grounded: cls.grounded.map((f) => ({
          bits: f.bits,
          letters: f.letters,
          layers: f.proof.layers,
          support: f.proof.support,
        })),
        ungrounded: cls.ungrounded.map((f) => ({
          bits: f.bits,
          letters: f.letters,
          unexplained: f.proof.unexplained,
          circularSet: f.proof.circularSet,
        })),
      };
    }
    case "plan":
      return plan();
    case "word": {
      const [word, ...ids] = args;
      if (!word || word.length !== charter.letters.length || /[^01]/.test(word))
        throw Error("Enter one bit per letter");
      return report(decode(word), compile(ids));
    }
    case "graph":
      return analyse(args);
    case "claim":
      return buildClaim(args);
    case "summary": {
      const { classification, fixed, runs, accepted, maxRunLength } =
        analyse(args);
      return {
        title: charter.title,
        accepted,
        classification,
        maxRunLength,
        fixed: fixed.map((v) => v.bits),
        runs: runs.map((r) => ({
          startIndex: r.startIndex,
          initial: r.start,
          states: r.states.length,
          transitions: r.edges.length,
          terminal: r.terminal,
          cycle: r.cycle,
          accepted: r.accepted,
          longestRunLength: r.terminationRank?.longestRunLength ?? null,
          witness: r.witness,
        })),
      };
    }
    default:
      throw Error(`Unknown action: ${action}`);
  }
}
console.log(JSON.stringify(execute(), null, 2));
