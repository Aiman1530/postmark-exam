import { readFileSync } from "node:fs";
import { BadRequestException } from "@nestjs/common";
import {
  analyseCharter,
  compileRules,
  decodeWord,
  enabledLetters,
  evaluateWord,
  exploreStart,
  flipLetter,
  keyOf,
  parseCharter,
  parseRuleLine,
  ruleFires,
  searchPermits,
  type Charter,
  type Permit,
  type RuleIR,
} from "./engine";

export type { Charter, Permit, RuleIR };

export type Rule = { id: string; head: string; yes: string[]; no: string[] };

export function loadCharter(file = process.env.CHARTER_FILE || "data/quay.json"): Charter {
  const raw = readFileSync(file, "utf8");
  const parsed = parseCharter(raw);
  if (!parsed.ok || !parsed.charter) {
    throw new Error(parsed.diagnostics[0]?.message || `Invalid charter file: ${file}`);
  }
  return parsed.charter;
}

export const charter: Charter = loadCharter();

export function parse(line: string, target: Charter = charter): Rule {
  const res = parseRuleLine(line, target.letters);
  if (!res.rule) {
    throw new BadRequestException(res.diagnostics[0]?.message || "Invalid rule");
  }
  return {
    id: res.rule.id,
    head: res.rule.head,
    yes: res.rule.yes,
    no: res.rule.no,
  };
}

export function compile(ids: string[] = [], target: Charter = charter): RuleIR[] {
  try {
    return compileRules(target, ids);
  } catch (e) {
    throw new BadRequestException(e instanceof Error ? e.message : "Unknown permit");
  }
}

export const key = (a: string[], target: Charter = charter) => keyOf(target, a);

export const decode = (s: string, target: Charter = charter) =>
  decodeWord(target, s);

function toIR(r: Rule | RuleIR): RuleIR {
  if ("body" in r) return r;
  return {
    id: r.id,
    head: r.head,
    body: [
      ...r.yes.map((l) => ({ letter: l, negated: false, raw: l, start: 0, end: l.length })),
      ...r.no.map((l) => ({ letter: l, negated: true, raw: "!" + l, start: 0, end: l.length + 1 })),
    ],
    yes: r.yes,
    no: r.no,
    raw: `${r.id}: ${r.head} <- ${[...r.yes, ...r.no.map((x) => "!" + x)].join(" & ") || "TRUE"}`,
    source: "charter",
    location: { field: "rules", line: 1, col: 1, start: 0, end: 0 },
  };
}

export function fires(r: Rule | RuleIR, a: string[]) {
  return ruleFires(toIR(r), new Set(a));
}

export function enabled(a: string[], rules: (Rule | RuleIR)[], target: Charter = charter) {
  return enabledLetters(target, a, rules.map(toIR));
}

export function flip(a: string[], l: string, target: Charter = charter) {
  return flipLetter(target, a, l);
}

export function origin(a: string[], rules: (Rule | RuleIR)[], target: Charter = charter) {
  const ev = evaluateWord(target, a, rules.map(toIR), true);
  return {
    layers: ev.proof.layers,
    unexplained: ev.proof.unexplained,
    support: ev.proof.support,
    circularSet: ev.proof.circularSet,
  };
}

export function report(a: string[], rules: (Rule | RuleIR)[], target: Charter = charter) {
  return evaluateWord(target, a, rules.map(toIR), true);
}

export function catalogue(rules: (Rule | RuleIR)[], target: Charter = charter) {
  const ir = rules.map(toIR);
  const fixed = [];
  for (let i = 0; i < 2 ** target.letters.length; i++) {
    const bits = i.toString(2).padStart(target.letters.length, "0");
    const a = decodeWord(target, bits);
    if (!enabledLetters(target, a, ir).length) fixed.push(evaluateWord(target, a, ir, true));
  }
  return fixed;
}

export function explore(start: string[], rules: (Rule | RuleIR)[], target: Charter = charter) {
  return exploreStart(target, start, rules.map(toIR), 0);
}

export function analyse(ids: string[] = [], target: Charter = charter) {
  return analyseCharter(target, ids);
}

export function plan(target: Charter = charter) {
  return searchPermits(target);
}
