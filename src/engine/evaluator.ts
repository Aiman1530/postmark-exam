import type {
  Charter,
  DepEdge,
  DepGraph,
  EnabledChange,
  EvalResult,
  RuleEval,
  RuleIR,
  SCC,
} from "./types";
import { asciiCompare } from "./parser";
import { computeGroundingProof } from "./proofs";

export function keyOf(charter: Charter, active: readonly string[]): string {
  const set = new Set(active);
  return charter.letters.map((l) => (set.has(l) ? "1" : "0")).join("");
}

export function decodeWord(charter: Charter, bits: string): string[] {
  if (bits.length !== charter.letters.length || /[^01]/.test(bits)) {
    throw new Error(
      `Invalid register word "${bits}" (expected ${charter.letters.length} binary digits).`,
    );
  }
  return charter.letters.filter((_, i) => bits[i] === "1");
}

export function flipLetter(
  charter: Charter,
  active: readonly string[],
  letter: string,
): string[] {
  const set = new Set(active);
  return charter.letters.filter((x) => set.has(x) !== (x === letter));
}

export function ruleFires(rule: RuleIR, active: ReadonlySet<string>): boolean {
  return (
    rule.yes.every((x) => active.has(x)) &&
    rule.no.every((x) => !active.has(x))
  );
}

export function blockingLiterals(
  rule: RuleIR,
  active: ReadonlySet<string>,
): string[] {
  const blockers: string[] = [];
  for (const lit of rule.body) {
    const present = active.has(lit.letter);
    if ((lit.negated && present) || (!lit.negated && !present)) {
      blockers.push(lit.raw);
    }
  }
  return blockers;
}

export function enabledLetters(
  charter: Charter,
  active: readonly string[],
  rules: readonly RuleIR[],
): string[] {
  const set = new Set(active);
  const heads = new Set<string>();
  for (const r of rules) {
    if (ruleFires(r, set)) heads.add(r.head);
  }
  return charter.letters.filter((l) => heads.has(l) !== set.has(l));
}

export function evaluateWord(
  charter: Charter,
  active: readonly string[],
  rules: readonly RuleIR[],
  includeProof = true,
): EvalResult {
  const set = new Set(active);
  const normalized = charter.letters.filter((l) => set.has(l));
  const ruleEvals: RuleEval[] = [];
  const firingRules: string[] = [];
  const headsToRules = new Map<string, string[]>();

  for (const r of rules) {
    const blockers = blockingLiterals(r, set);
    const fires = blockers.length === 0;
    ruleEvals.push({ id: r.id, head: r.head, raw: r.raw, fires, blockers });
    if (fires) {
      firingRules.push(r.id);
      const list = headsToRules.get(r.head) ?? [];
      list.push(r.id);
      headsToRules.set(r.head, list);
    }
  }

  const derivedHeads = charter.letters.filter((l) => headsToRules.has(l));
  const enabledDetails: EnabledChange[] = [];
  const enabled: string[] = [];
  for (const l of charter.letters) {
    const derived = headsToRules.has(l);
    const present = set.has(l);
    if (derived !== present) {
      enabled.push(l);
      enabledDetails.push({
        letter: l,
        direction: derived ? "add" : "remove",
        supportingRules: (headsToRules.get(l) ?? []).sort(asciiCompare),
      });
    }
  }

  const missingRequired = charter.required.filter((l) => !set.has(l));
  const presentForbidden = charter.forbidden.filter((l) => set.has(l));
  const alarm = charter.alarm.every((l) => set.has(l));
  const goal = missingRequired.length === 0 && presentForbidden.length === 0;

  const proof = includeProof
    ? computeGroundingProof(charter, normalized, rules)
    : {
        layers: [],
        grounded: [],
        unexplained: [],
        support: null,
        circularSet: null,
      };

  return {
    bits: keyOf(charter, normalized),
    letters: normalized,
    firingRules: firingRules.sort(asciiCompare),
    ruleEvals,
    derivedHeads,
    enabled,
    enabledDetails,
    terminal: enabled.length === 0,
    alarm,
    goal,
    missingRequired,
    presentForbidden,
    proof,
  };
}

export function buildDependencyGraph(
  charter: Charter,
  rules: readonly RuleIR[],
): DepGraph {
  const nodes = [...charter.letters];
  const edges: DepEdge[] = [];
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n, []);

  for (const r of rules) {
    for (const lit of r.body) {
      edges.push({
        from: lit.letter,
        to: r.head,
        sign: lit.negated ? "negative" : "positive",
        ruleId: r.id,
        expression: r.raw,
        location: r.location,
      });
      adj.get(lit.letter)?.push(r.head);
    }
  }

  // Tarjan's Strongly Connected Components
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const rawSccs: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      rawSccs.push(comp.sort(asciiCompare));
    }
  };

  for (const n of [...nodes].sort(asciiCompare)) {
    if (!indices.has(n)) strongConnect(n);
  }

  const sccs: SCC[] = rawSccs
    .sort((a, b) => asciiCompare(a[0], b[0]))
    .map((comp, idx) => {
      const nodeSet = new Set(comp);
      const internalEdges = edges.filter(
        (e) => nodeSet.has(e.from) && nodeSet.has(e.to),
      );
      const hasSelfLoop = internalEdges.some((e) => e.from === e.to);
      const hasNegativeEdge = internalEdges.some((e) => e.sign === "negative");
      const cyclic = comp.length > 1 || hasSelfLoop;
      return {
        id: idx,
        nodes: comp,
        edges: internalEdges,
        hasSelfLoop,
        hasNegativeEdge,
        cyclic,
      };
    });

  return {
    nodes,
    edges,
    sccs,
    cyclicSccs: sccs.filter((s) => s.cyclic),
  };
}
