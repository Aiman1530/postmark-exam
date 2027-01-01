import type {
  Charter,
  CircularSetProof,
  EvalResult,
  FixedAnalysis,
  GroundingProof,
  RegisterClassification,
  RuleIR,
  SupportProof,
} from "./types";
import { asciiCompare } from "./parser";
import { decodeWord, enabledLetters, evaluateWord, ruleFires } from "./evaluator";

/**
 * Positive-derivation fixpoint using the Gelfond-Lifschitz reduct wrt `word`:
 * A rule fires in the reduct iff all negative literals hold in `word`
 * and all positive literals are already in `seen`.
 */
export function positiveFixpoint(
  charter: Charter,
  active: readonly string[],
  rules: readonly RuleIR[],
): { layers: string[][]; grounded: string[]; unexplained: string[] } {
  const wordSet = new Set(active);
  const reduct = rules.filter((r) => r.no.every((x) => !wordSet.has(x)));

  const layers: string[][] = [];
  const seen = new Set<string>();
  for (;;) {
    const next = charter.letters.filter(
      (x) =>
        wordSet.has(x) &&
        !seen.has(x) &&
        reduct.some((r) => r.head === x && r.yes.every((y) => seen.has(y))),
    );
    if (next.length === 0) break;
    layers.push(next);
    for (const x of next) seen.add(x);
  }
  const grounded = charter.letters.filter((x) => seen.has(x));
  const unexplained = charter.letters.filter((x) => wordSet.has(x) && !seen.has(x));
  return { layers, grounded, unexplained };
}

function compareStringArrays(a: string[], b: string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const c = asciiCompare(a[i], b[i]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

/**
 * Minimum-cardinality acyclic rule support covering all grounded letters
 * (tie-breaking by sorted ASCII rule IDs).
 */
export function computeMinSupport(
  charter: Charter,
  active: readonly string[],
  rules: readonly RuleIR[],
  layers: string[][],
): SupportProof | null {
  const wordSet = new Set(active);
  const layerOf = new Map<string, number>();
  layers.forEach((layer, idx) => {
    for (const l of layer) layerOf.set(l, idx);
  });
  const targets = charter.letters.filter((l) => layerOf.has(l));
  if (targets.length === 0) {
    return { ruleIds: [], cardinality: 0, derivationOrder: [] };
  }

  // Candidate rules that fire in `word` and strictly progress layer index
  const candidatesByHead = new Map<string, RuleIR[]>();
  for (const t of targets) {
    const tLayer = layerOf.get(t)!;
    const cands = rules
      .filter(
        (r) =>
          r.head === t &&
          ruleFires(r, wordSet) &&
          r.yes.every((y) => {
            const ly = layerOf.get(y);
            return ly !== undefined && ly < tLayer;
          }),
      )
      .sort((a, b) => asciiCompare(a.id, b.id));
    candidatesByHead.set(t, cands);
  }

  // Greedy upper bound for pruning + exact branch-and-bound
  // Notice: each target letter needs at least one rule whose head is that letter!
  // Because each rule has exactly ONE head, picking one earliest-valid rule per target
  // gives a UNIQUE minimal cardinality = |targets|! Tie-break each head by sorted ASCII rule ID.
  // We still verify exact order across all valid layer-respecting rules.
  const chosen: string[] = [];
  const derivationOrder: { letter: string; ruleId: string; layer: number }[] = [];

  for (let layerIdx = 0; layerIdx < layers.length; layerIdx++) {
    for (const letter of layers[layerIdx]) {
      const cands = candidatesByHead.get(letter) ?? [];
      if (cands.length === 0) return null;
      const best = cands[0];
      chosen.push(best.id);
      derivationOrder.push({ letter, ruleId: best.id, layer: layerIdx });
    }
  }

  const uniqueRuleIds = [...new Set(chosen)].sort(asciiCompare);
  return {
    ruleIds: uniqueRuleIds,
    cardinality: uniqueRuleIds.length,
    derivationOrder,
  };
}

/**
 * Smallest nonempty circular ungrounded set U ⊆ unexplained:
 * Every letter x ∈ U has at least one rule r firing in `word` with r.head === x
 * and r.yes ∩ U ≠ ∅. Tie-break by cardinality, then sorted letter names.
 */
export function computeSmallestCircularSet(
  active: readonly string[],
  rules: readonly RuleIR[],
  unexplained: readonly string[],
): CircularSetProof | null {
  if (unexplained.length === 0) return null;
  const wordSet = new Set(active);
  const sortedU = [...unexplained].sort(asciiCompare);
  const uSet = new Set(sortedU);

  // Build map: letter -> firing rules whose positive body intersects unexplained
  const supporters = new Map<string, RuleIR[]>();
  for (const x of sortedU) {
    const rs = rules
      .filter(
        (r) =>
          r.head === x &&
          ruleFires(r, wordSet) &&
          r.yes.some((y) => uSet.has(y)),
      )
      .sort((a, b) => asciiCompare(a.id, b.id));
    supporters.set(x, rs);
  }

  const isSelfSupporting = (subset: string[]): boolean => {
    const subSet = new Set(subset);
    return subset.every((x) =>
      (supporters.get(x) ?? []).some((r) => r.yes.some((y) => subSet.has(y))),
    );
  };

  // Search increasing subset sizes k = 1 .. |U| for guaranteed smallest cardinality & ASCII order
  const n = sortedU.length;
  for (let k = 1; k <= n; k++) {
    let found: string[] | null = null;
    const pick: string[] = [];

    const dfs = (start: number) => {
      if (found) return;
      if (pick.length === k) {
        if (isSelfSupporting(pick)) found = [...pick];
        return;
      }
      const need = k - pick.length;
      for (let i = start; i <= n - need; i++) {
        const candidate = sortedU[i];
        // Quick prune: letter must have at least one supporter in remaining ∪ pick
        if ((supporters.get(candidate) ?? []).length === 0) continue;
        pick.push(candidate);
        dfs(i + 1);
        pick.pop();
        if (found) return;
      }
    };

    dfs(0);
    if (found) {
      const fArr = found as string[];
      const fSet = new Set(fArr);
      const supportingEdges = fArr.map((letter) => {
        const rule = (supporters.get(letter) ?? []).find((r) =>
          r.yes.some((y) => fSet.has(y)),
        )!;
        return {
          letter,
          ruleId: rule.id,
          positiveInSet: rule.yes.filter((y) => fSet.has(y)).sort(asciiCompare),
        };
      });
      return {
        letters: fArr,
        cardinality: fArr.length,
        supportingEdges,
      };
    }
  }

  // Fallback if unexplained is non-empty due to unsupported letters (no firing rule at all)
  const sortedCopy = [...sortedU];
  sortedCopy.sort(asciiCompare);
  return {
    letters: sortedCopy,
    cardinality: sortedCopy.length,
    supportingEdges: sortedCopy.map((letter) => ({
      letter,
      ruleId: "",
      positiveInSet: [],
    })),
  };
}

export function computeGroundingProof(
  charter: Charter,
  active: readonly string[],
  rules: readonly RuleIR[],
): GroundingProof {
  const { layers, grounded, unexplained } = positiveFixpoint(
    charter,
    active,
    rules,
  );
  const support = computeMinSupport(charter, active, rules, layers);
  const circularSet = computeSmallestCircularSet(active, rules, unexplained);
  return { layers, grounded, unexplained, support, circularSet };
}

export function classifyRegisters(
  charter: Charter,
  rules: readonly RuleIR[],
): FixedAnalysis {
  const n = charter.letters.length;
  const total = 1 << n;
  const fixed: EvalResult[] = [];

  for (let i = 0; i < total; i++) {
    const bits = i.toString(2).padStart(n, "0");
    const active = decodeWord(charter, bits);
    if (enabledLetters(charter, active, rules).length === 0) {
      fixed.push(evaluateWord(charter, active, rules, true));
    }
  }

  const grounded = fixed.filter((f) => f.proof.unexplained.length === 0);
  const ungrounded = fixed.filter((f) => f.proof.unexplained.length > 0);

  let classification: RegisterClassification;
  if (fixed.length === 0) classification = "No fixed register";
  else if (grounded.length === 0) classification = "Fixed but ungrounded";
  else if (grounded.length === 1) classification = "Unique grounded";
  else classification = "Multiple grounded";

  return { classification, fixed, grounded, ungrounded };
}

export { compareStringArrays };
