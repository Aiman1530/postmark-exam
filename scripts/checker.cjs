#!/usr/bin/env node
/**
 * Standalone Independent Claim Checker for Postmark / The Office of Tomorrow.
 *
 * ZERO imports from src/engine/, src/logic.ts, or dist/.
 * Independently parses the charter JSON and verifies every statement in the
 * claim file, returning a JSON verdict with the exact location of the first
 * rejected statement.
 *
 * Usage: node scripts/checker.cjs <charter.json> <claims.json>
 */
"use strict";

const fs = require("node:fs");

function independentParseRule(line) {
  const m = /^([A-Z][A-Z0-9_-]*):\s*([A-Z][A-Z0-9_]*)\s*<-\s*(.+)$/.exec(
    line.trim(),
  );
  if (!m) throw new Error(`Invalid rule syntax: "${line}"`);
  const [, id, head, bodyRaw] = m;
  const body = bodyRaw.trim();
  const pos = [];
  const neg = [];
  if (body !== "TRUE") {
    for (const tok of body.split("&").map((s) => s.trim())) {
      if (!tok) throw new Error(`Empty literal in rule "${id}"`);
      if (tok.startsWith("!")) neg.push(tok.slice(1));
      else pos.push(tok);
    }
  }
  return { id, head, pos, neg };
}

function independentCompile(charter, permitIds) {
  const ids = Array.isArray(permitIds) ? permitIds : [];
  const selected = ids.map((id) => {
    const p = charter.permits.find((x) => x.id === id);
    if (!p) throw new Error(`Unknown permit "${id}"`);
    return p;
  });
  const cuts = new Set(selected.filter((p) => p.cut).map((p) => p.cut));
  const rules = charter.rules
    .map(independentParseRule)
    .filter((r) => !cuts.has(r.id));
  for (const p of selected) {
    if (p.add) rules.push({ id: "+" + p.id, head: p.add, pos: [], neg: [] });
  }
  return rules;
}

function wordToSet(charter, bits) {
  if (
    typeof bits !== "string" ||
    bits.length !== charter.letters.length ||
    /[^01]/.test(bits)
  ) {
    return null;
  }
  const s = new Set();
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === "1") s.add(charter.letters[i]);
  }
  return s;
}

function setToWord(charter, s) {
  return charter.letters.map((l) => (s.has(l) ? "1" : "0")).join("");
}

function ruleMatches(rule, stateSet) {
  return (
    rule.pos.every((l) => stateSet.has(l)) &&
    rule.neg.every((l) => !stateSet.has(l))
  );
}

function computeEnabled(charter, stateSet, rules) {
  const derived = new Set();
  for (const r of rules) {
    if (ruleMatches(r, stateSet)) derived.add(r.head);
  }
  return charter.letters.filter((l) => derived.has(l) !== stateSet.has(l));
}

function isFixedWord(charter, bits, rules) {
  const s = wordToSet(charter, bits);
  if (!s) return false;
  return computeEnabled(charter, s, rules).length === 0;
}

function computeGrounded(charter, stateSet, rules) {
  const reduct = rules.filter((r) => r.neg.every((l) => !stateSet.has(l)));
  const seen = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of reduct) {
      if (
        stateSet.has(r.head) &&
        !seen.has(r.head) &&
        r.pos.every((l) => seen.has(l))
      ) {
        seen.add(r.head);
        changed = true;
      }
    }
  }
  return charter.letters.filter((l) => stateSet.has(l) && !seen.has(l));
}

function verifySupport(charter, stateSet, rules, supportIds) {
  if (!Array.isArray(supportIds)) return "support must be an array of rule IDs";
  const byId = new Map(rules.map((r) => [r.id, r]));
  const chosen = [];
  for (const id of supportIds) {
    const r = byId.get(id);
    if (!r) return `unknown rule ID "${id}" in support`;
    if (!ruleMatches(r, stateSet)) return `rule "${id}" does not fire in word`;
    chosen.push(r);
  }
  const seen = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of chosen) {
      if (!seen.has(r.head) && r.pos.every((l) => seen.has(l))) {
        seen.add(r.head);
        changed = true;
      }
    }
  }
  for (const l of stateSet) {
    if (!seen.has(l)) return `support fails to derive letter "${l}"`;
  }
  return null;
}

function verifyCircular(charter, stateSet, rules, letters) {
  if (!Array.isArray(letters) || letters.length === 0) {
    return "circular set must be a non-empty array";
  }
  const unexp = new Set(computeGrounded(charter, stateSet, rules));
  const uSet = new Set(letters);
  for (const l of letters) {
    if (!stateSet.has(l)) return `letter "${l}" is not present in word`;
    if (!unexp.has(l)) return `letter "${l}" is grounded, not ungrounded`;
  }
  // Every letter in U must have a firing rule whose positive body intersects U
  for (const l of letters) {
    const ok = rules.some(
      (r) =>
        r.head === l &&
        ruleMatches(r, stateSet) &&
        r.pos.some((p) => uSet.has(p)),
    );
    if (!ok) {
      return `letter "${l}" lacks a firing rule positively depending on the circular set`;
    }
  }
  return null;
}

function isSingleFlipEdge(charter, fromBits, toBits, rules) {
  const fromSet = wordToSet(charter, fromBits);
  const toSet = wordToSet(charter, toBits);
  if (!fromSet || !toSet) return "invalid register bit-word";
  const diffs = [];
  for (let i = 0; i < charter.letters.length; i++) {
    if (fromBits[i] !== toBits[i]) diffs.push(charter.letters[i]);
  }
  if (diffs.length !== 1) return `step ${fromBits} -> ${toBits} flips ${diffs.length} bits`;
  const en = computeEnabled(charter, fromSet, rules);
  if (!en.includes(diffs[0])) {
    return `letter "${diffs[0]}" is not enabled at ${fromBits}`;
  }
  return null;
}

function meetsGoal(charter, s) {
  return (
    charter.required.every((l) => s.has(l)) &&
    charter.forbidden.every((l) => !s.has(l))
  );
}

function hitsAlarm(charter, s) {
  return charter.alarm.every((l) => s.has(l));
}

function buildReachable(charter, startArr, rules) {
  const startSet = new Set(startArr);
  const startBits = setToWord(charter, startSet);
  const queue = [startBits];
  const seen = new Set([startBits]);
  const adj = new Map();
  let hasCycle = false;
  let alarmHit = false;
  let badTerminal = false;
  let terminalCount = 0;

  for (let i = 0; i < queue.length; i++) {
    const bits = queue[i];
    const s = wordToSet(charter, bits);
    if (hitsAlarm(charter, s)) alarmHit = true;
    const en = computeEnabled(charter, s, rules);
    if (en.length === 0) {
      terminalCount++;
      if (!meetsGoal(charter, s) || computeGrounded(charter, s, rules).length > 0) {
        badTerminal = true;
      }
    }
    const nexts = [];
    for (const l of en) {
      const ns = new Set(s);
      if (ns.has(l)) ns.delete(l);
      else ns.add(l);
      const nb = setToWord(charter, ns);
      nexts.push(nb);
      if (!seen.has(nb)) {
        seen.add(nb);
        queue.push(nb);
      }
    }
    adj.set(bits, nexts);
  }

  // 3-color DFS cycle check
  const color = new Map();
  const dfs = (u) => {
    color.set(u, 1);
    for (const v of adj.get(u) || []) {
      const c = color.get(v) || 0;
      if (c === 1) {
        hasCycle = true;
        return;
      }
      if (c === 0) dfs(v);
    }
    color.set(u, 2);
  };
  dfs(startBits);

  let longest = -1;
  if (!hasCycle) {
    const memo = new Map();
    const dp = (u) => {
      if (memo.has(u)) return memo.get(u);
      const nexts = adj.get(u) || [];
      if (nexts.length === 0) {
        memo.set(u, 0);
        return 0;
      }
      let best = 0;
      for (const v of nexts) best = Math.max(best, 1 + dp(v));
      memo.set(u, best);
      return best;
    };
    longest = dp(startBits);
  }

  return {
    startBits,
    adj,
    hasCycle,
    alarmHit,
    badTerminal,
    terminalCount,
    longest,
    accepted: !hasCycle && !alarmHit && !badTerminal && terminalCount > 0,
  };
}

function checkStatement(charter, st) {
  if (!st || typeof st !== "object" || typeof st.type !== "string") {
    return "statement must be an object with a string 'type'";
  }
  let rules;
  try {
    rules = independentCompile(charter, st.permits || []);
  } catch (e) {
    return e.message;
  }

  if (st.type === "fixed") {
    if (!wordToSet(charter, st.bits)) return `invalid word "${st.bits}"`;
    const actual = isFixedWord(charter, st.bits, rules);
    if (actual !== st.expected) {
      return `expected fixed=${st.expected} for ${st.bits}, got ${actual}`;
    }
    return null;
  }

  if (st.type === "grounded") {
    const s = wordToSet(charter, st.bits);
    if (!s) return `invalid word "${st.bits}"`;
    const actual = computeGrounded(charter, s, rules).length === 0;
    if (actual !== st.expected) {
      return `expected grounded=${st.expected} for ${st.bits}, got ${actual}`;
    }
    if (st.support) {
      if (!actual) return `cannot supply grounding support for ungrounded word ${st.bits}`;
      return verifySupport(charter, s, rules, st.support);
    }
    return null;
  }

  if (st.type === "circular") {
    const s = wordToSet(charter, st.bits);
    if (!s) return `invalid word "${st.bits}"`;
    return verifyCircular(charter, s, rules, st.letters);
  }

  if (st.type === "witness") {
    const startArr = charter.starts[st.startIndex];
    if (!startArr) return `unknown startIndex ${st.startIndex}`;
    const expectedStart = setToWord(charter, new Set(startArr));
    if (!Array.isArray(st.path) || st.path.length === 0) {
      return "witness path must be a non-empty array";
    }
    if (st.path[0] !== expectedStart) {
      return `witness starts at ${st.path[0]}, expected ${expectedStart}`;
    }
    for (let i = 0; i < st.path.length - 1; i++) {
      const err = isSingleFlipEdge(charter, st.path[i], st.path[i + 1], rules);
      if (err) return err;
    }
    const lastSet = wordToSet(charter, st.path[st.path.length - 1]);
    if (st.kind === "alarm") {
      if (!hitsAlarm(charter, lastSet)) {
        return `final state ${st.path[st.path.length - 1]} does not trigger alarm`;
      }
      return null;
    }
    if (st.kind === "bad_terminal") {
      const en = computeEnabled(charter, lastSet, rules);
      if (en.length > 0) {
        return `final state ${st.path[st.path.length - 1]} is not terminal`;
      }
      const unexp = computeGrounded(charter, lastSet, rules);
      if (meetsGoal(charter, lastSet) && unexp.length === 0) {
        return `final state ${st.path[st.path.length - 1]} is actually a valid grounded goal`;
      }
      return null;
    }
    if (st.kind === "cycle") {
      if (!Array.isArray(st.cycle) || st.cycle.length < 2) {
        return "cycle witness requires 'cycle' array with >= 2 nodes";
      }
      if (st.cycle[0] !== st.cycle[st.cycle.length - 1]) {
        return `cycle does not close: ${st.cycle[0]} != ${st.cycle[st.cycle.length - 1]}`;
      }
      for (let i = 0; i < st.cycle.length - 1; i++) {
        const err = isSingleFlipEdge(charter, st.cycle[i], st.cycle[i + 1], rules);
        if (err) return `cycle edge error: ${err}`;
      }
      if (!st.path.includes(st.cycle[0])) {
        return `witness path does not reach cycle entry ${st.cycle[0]}`;
      }
      return null;
    }
    return `unknown witness kind "${st.kind}"`;
  }

  if (st.type === "rank") {
    const startArr = charter.starts[st.startIndex];
    if (!startArr) return `unknown startIndex ${st.startIndex}`;
    const info = buildReachable(charter, startArr, rules);
    if (info.hasCycle) return `start ${st.startIndex} has a cycle; no finite termination rank`;
    if (info.longest !== st.longestRunLength) {
      return `expected longestRunLength=${info.longest}, got ${st.longestRunLength}`;
    }
    if (!Array.isArray(st.longestRunPath) || st.longestRunPath.length !== st.longestRunLength + 1) {
      return `longestRunPath length mismatch`;
    }
    if (st.longestRunPath[0] !== info.startBits) {
      return `longestRunPath must start at ${info.startBits}`;
    }
    for (let i = 0; i < st.longestRunPath.length - 1; i++) {
      const err = isSingleFlipEdge(charter, st.longestRunPath[i], st.longestRunPath[i + 1], rules);
      if (err) return err;
    }
    const lastSet = wordToSet(charter, st.longestRunPath[st.longestRunPath.length - 1]);
    if (computeEnabled(charter, lastSet, rules).length !== 0) {
      return `longestRunPath does not end at a terminal state`;
    }
    return null;
  }

  if (st.type === "plan") {
    if (!Array.isArray(st.permits)) return "plan permits must be an array";
    const chosen = st.permits.map((id) => charter.permits.find((p) => p.id === id));
    if (chosen.some((p) => !p)) return "plan references unknown permit";
    const cost = chosen.reduce((a, p) => a + p.cost, 0);
    if (cost !== st.cost) return `expected cost=${cost}, got ${st.cost}`;
    const baseOk = charter.starts.every(
      (s) => buildReachable(charter, s, rules).accepted,
    );
    if (!baseOk) return "plan fails operational review on at least one start";
    const resilient = st.permits.every((dropId) => {
      const subRules = independentCompile(
        charter,
        st.permits.filter((x) => x !== dropId),
      );
      return charter.starts.every(
        (s) => buildReachable(charter, s, subRules).accepted,
      );
    });
    if (resilient !== st.resilient) {
      return `expected resilient=${resilient}, got ${st.resilient}`;
    }
    return null;
  }

  return `unknown statement type "${st.type}"`;
}

function verifyClaimFile(charter, claim) {
  if (!claim || !Array.isArray(claim.statements)) {
    return {
      valid: false,
      checkedCount: 0,
      verdicts: [],
      firstRejection: {
        index: -1,
        type: "schema",
        path: "$.statements",
        statement: claim,
        reason: "Claim file must contain a 'statements' array.",
      },
    };
  }
  const verdicts = [];
  let firstRejection = null;
  for (let i = 0; i < claim.statements.length; i++) {
    const st = claim.statements[i];
    const reason = checkStatement(charter, st);
    const ok = reason === null;
    verdicts.push({
      index: i,
      type: st && typeof st === "object" ? st.type : "unknown",
      ok,
      ...(ok ? {} : { reason }),
    });
    if (!ok && !firstRejection) {
      firstRejection = {
        index: i,
        type: st && typeof st === "object" ? st.type : "unknown",
        path: `$.statements[${i}]`,
        statement: st,
        reason,
      };
    }
  }
  return {
    valid: firstRejection === null,
    checkedCount: claim.statements.length,
    verdicts,
    firstRejection,
  };
}

if (require.main === module) {
  const [charterPath, claimPath] = process.argv.slice(2);
  if (!charterPath || !claimPath) {
    console.error("Usage: node scripts/checker.cjs <charter.json> <claims.json>");
    process.exit(2);
  }
  try {
    const charter = JSON.parse(fs.readFileSync(charterPath, "utf8"));
    const claim = JSON.parse(fs.readFileSync(claimPath, "utf8"));
    const verdict = verifyClaimFile(charter, claim);
    console.log(JSON.stringify(verdict, null, 2));
    process.exit(verdict.valid ? 0 : 1);
  } catch (e) {
    console.error(JSON.stringify({ valid: false, error: e.message }, null, 2));
    process.exit(2);
  }
}

module.exports = { verifyClaimFile, checkStatement };
