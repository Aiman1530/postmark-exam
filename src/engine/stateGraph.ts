import type {
  AnalysisResult,
  Charter,
  Edge,
  FailureWitness,
  PlanCandidate,
  PlanSearchResult,
  RuleIR,
  RunGraph,
  TerminationRank,
} from "./types";
import { asciiCompare, compileRules } from "./parser";
import {
  buildDependencyGraph,
  decodeWord,
  evaluateWord,
  flipLetter,
  keyOf,
} from "./evaluator";
import { classifyRegisters } from "./proofs";

function comparePaths(a: string[], b: string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const c = asciiCompare(a[i], b[i]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

function findShortestCycle(
  start: string,
  adj: Map<string, Edge[]>,
): { path: string[]; cycle: string[] } | null {
  // 3-color DFS to confirm cycle existence, then BFS shortest path from each node to any cycle edge
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  let hasCycle = false;

  const dfs = (u: string) => {
    if (hasCycle) return;
    color.set(u, 1);
    for (const e of adj.get(u) ?? []) {
      const c = color.get(e.to) ?? 0;
      if (c === 1) {
        hasCycle = true;
        return;
      }
      if (c === 0) dfs(e.to);
    }
    color.set(u, 2);
  };
  dfs(start);
  if (!hasCycle) return null;

  // Compute shortest distances from start to every reachable node
  const parent = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const u = queue[i];
    const edges = [...(adj.get(u) ?? [])].sort((a, b) =>
      asciiCompare(a.to, b.to),
    );
    for (const e of edges) {
      if (!parent.has(e.to)) {
        parent.set(e.to, u);
        queue.push(e.to);
      }
    }
  }

  const pathTo = (node: string): string[] => {
    const res: string[] = [];
    let cur: string | null = node;
    while (cur !== null) {
      res.push(cur);
      cur = parent.get(cur) ?? null;
    }
    return res.reverse();
  };

  let best: { path: string[]; cycle: string[]; total: number } | null = null;
  for (const node of queue) {
    // Shortest non-empty path from node back to node via BFS
    const backParent = new Map<string, string | null>();
    const bq: string[] = [];
    for (const e of [...(adj.get(node) ?? [])].sort((a, b) =>
      asciiCompare(a.to, b.to),
    )) {
      if (e.to === node) {
        const prefix = pathTo(node);
        const cycle = [node, node];
        const total = prefix.length - 1 + 1;
        if (
          !best ||
          total < best.total ||
          (total === best.total &&
            comparePaths([...prefix, node], [...best.path, ...best.cycle.slice(1)]) < 0)
        ) {
          best = { path: prefix, cycle, total };
        }
      } else if (!backParent.has(e.to)) {
        backParent.set(e.to, node);
        bq.push(e.to);
      }
    }
    let foundCycle: string[] | null = null;
    for (let i = 0; i < bq.length && !foundCycle; i++) {
      const u = bq[i];
      for (const e of [...(adj.get(u) ?? [])].sort((a, b) =>
        asciiCompare(a.to, b.to),
      )) {
        if (e.to === node) {
          const cyc = [node];
          let cur: string | null = u;
          while (cur !== null && cur !== node) {
            cyc.push(cur);
            cur = backParent.get(cur) ?? null;
          }
          cyc.reverse();
          cyc.unshift(node);
          foundCycle = cyc;
          break;
        }
        if (!backParent.has(e.to)) {
          backParent.set(e.to, u);
          bq.push(e.to);
        }
      }
    }
    if (foundCycle) {
      const prefix = pathTo(node);
      const total = prefix.length - 1 + (foundCycle.length - 1);
      if (
        !best ||
        total < best.total ||
        (total === best.total &&
          comparePaths(
            [...prefix, ...foundCycle.slice(1)],
            [...best.path, ...best.cycle.slice(1)],
          ) < 0)
      ) {
        best = { path: prefix, cycle: foundCycle, total };
      }
    }
  }
  return best ? { path: best.path, cycle: best.cycle } : null;
}

function computeTerminationRank(
  start: string,
  adj: Map<string, Edge[]>,
): TerminationRank {
  const memoLen = new Map<string, number>();
  const memoNext = new Map<string, string | null>();

  const solve = (u: string): number => {
    const cached = memoLen.get(u);
    if (cached !== undefined) return cached;
    const edges = [...(adj.get(u) ?? [])].sort((a, b) =>
      asciiCompare(a.to, b.to),
    );
    if (edges.length === 0) {
      memoLen.set(u, 0);
      memoNext.set(u, null);
      return 0;
    }
    let bestLen = -1;
    let bestNext: string | null = null;
    for (const e of edges) {
      const len = 1 + solve(e.to);
      if (len > bestLen) {
        bestLen = len;
        bestNext = e.to;
      }
    }
    memoLen.set(u, bestLen);
    memoNext.set(u, bestNext);
    return bestLen;
  };

  const longestRunLength = solve(start);
  const longestRunPath: string[] = [];
  let cur: string | null = start;
  while (cur !== null) {
    longestRunPath.push(cur);
    cur = memoNext.get(cur) ?? null;
  }

  const ranks: Record<string, number> = {};
  for (const [k, v] of [...memoLen.entries()].sort((a, b) =>
    asciiCompare(a[0], b[0]),
  )) {
    ranks[k] = v;
  }
  return { longestRunLength, longestRunPath, ranks };
}

export function exploreStart(
  charter: Charter,
  start: readonly string[],
  rules: readonly RuleIR[],
  startIndex = 0,
): RunGraph {
  const startBits = keyOf(charter, start);
  const frontier: string[] = [startBits];
  const seen = new Set<string>([startBits]);
  const edges: Edge[] = [];
  const adj = new Map<string, Edge[]>();
  const parent = new Map<string, string | null>([[startBits, null]]);
  const distance = new Map<string, number>([[startBits, 0]]);
  const terminal: string[] = [];
  const alarms: string[] = [];
  const badTerminals: string[] = [];
  const evalCache = new Map<string, ReturnType<typeof evaluateWord>>();

  for (let i = 0; i < frontier.length; i++) {
    const from = frontier[i];
    const active = decodeWord(charter, from);
    const ev = evaluateWord(charter, active, rules, true);
    evalCache.set(from, ev);

    if (ev.alarm) alarms.push(from);
    if (ev.terminal) {
      terminal.push(from);
      if (!ev.goal || ev.proof.unexplained.length > 0) {
        badTerminals.push(from);
      }
    }

    const outEdges: Edge[] = [];
    // Sort enabled letters by resulting bit-word for deterministic tie-breaking
    const sortedChanges = [...ev.enabledDetails].sort((a, b) => {
      const bitsA = keyOf(charter, flipLetter(charter, active, a.letter));
      const bitsB = keyOf(charter, flipLetter(charter, active, b.letter));
      return asciiCompare(bitsA, bitsB);
    });

    for (const ch of sortedChanges) {
      const to = keyOf(charter, flipLetter(charter, active, ch.letter));
      const edge: Edge = { from, to, letter: ch.letter, direction: ch.direction };
      edges.push(edge);
      outEdges.push(edge);
      if (!seen.has(to)) {
        seen.add(to);
        parent.set(to, from);
        distance.set(to, distance.get(from)! + 1);
        frontier.push(to);
      }
    }
    adj.set(from, outEdges);
  }

  const pathTo = (node: string): string[] => {
    const res: string[] = [];
    let cur: string | null = node;
    while (cur !== null) {
      res.push(cur);
      cur = parent.get(cur) ?? null;
    }
    return res.reverse();
  };

  const cycleFound = findShortestCycle(startBits, adj);
  const hasCycle = cycleFound !== null;

  const terminationRank = hasCycle
    ? null
    : computeTerminationRank(startBits, adj);

  const candidates: FailureWitness[] = [];
  if (alarms.length > 0) {
    const p = pathTo(alarms[0]);
    candidates.push({
      kind: "alarm",
      reason: `Alarm triggered at ${alarms[0]} (${charter.alarm.join(" & ")}).`,
      path: p,
      steps: p.length - 1,
    });
  }
  if (badTerminals.length > 0) {
    const bad = badTerminals[0];
    const ev = evalCache.get(bad)!;
    const issues: string[] = [];
    if (ev.proof.unexplained.length > 0)
      issues.push(`ungrounded [${ev.proof.unexplained.join(", ")}]`);
    if (ev.missingRequired.length > 0)
      issues.push(`missing required [${ev.missingRequired.join(", ")}]`);
    if (ev.presentForbidden.length > 0)
      issues.push(`forbidden present [${ev.presentForbidden.join(", ")}]`);
    const p = pathTo(bad);
    candidates.push({
      kind: "bad_terminal",
      reason: `Terminal ${bad} rejected: ${issues.join("; ")}.`,
      path: p,
      steps: p.length - 1,
    });
  }
  if (cycleFound) {
    candidates.push({
      kind: "cycle",
      reason: `Cycle reachable from ${startBits}: ${cycleFound.cycle.join(" -> ")}.`,
      path: [...cycleFound.path, ...cycleFound.cycle.slice(1)],
      cycle: cycleFound.cycle,
      steps: cycleFound.path.length - 1 + (cycleFound.cycle.length - 1),
    });
  }

  const kindOrder = { alarm: 0, bad_terminal: 1, cycle: 2 };
  candidates.sort(
    (a, b) =>
      a.steps - b.steps ||
      kindOrder[a.kind] - kindOrder[b.kind] ||
      comparePaths(a.path, b.path),
  );

  const witness = candidates[0] ?? null;
  const accepted =
    !hasCycle &&
    alarms.length === 0 &&
    badTerminals.length === 0 &&
    terminal.length > 0;

  return {
    startIndex,
    start: startBits,
    states: frontier,
    edges,
    terminal,
    alarms,
    badTerminals,
    cycle: hasCycle,
    depth: Math.max(0, ...distance.values()),
    terminationRank,
    witness,
    accepted,
  };
}

export function analyseCharter(
  charter: Charter,
  permitIds: string[] = [],
): AnalysisResult {
  const rules = compileRules(charter, permitIds);
  const depGraph = buildDependencyGraph(charter, rules);
  const regAnalysis = classifyRegisters(charter, rules);
  const runs = charter.starts.map((st, idx) =>
    exploreStart(charter, st, rules, idx),
  );
  const accepted = runs.every((r) => r.accepted);
  const maxRunLength = accepted
    ? Math.max(...runs.map((r) => r.terminationRank?.longestRunLength ?? 0))
    : null;

  return {
    title: charter.title,
    permits: [...new Set(permitIds)].sort(asciiCompare),
    rules,
    depGraph,
    classification: regAnalysis.classification,
    fixed: regAnalysis.fixed,
    grounded: regAnalysis.grounded,
    ungrounded: regAnalysis.ungrounded,
    runs,
    maxRunLength,
    accepted,
  };
}

function getMemoryBytes(): number | null {
  try {
    const g = globalThis as { process?: { memoryUsage?: () => { rss: number } } };
    if (g.process?.memoryUsage) return g.process.memoryUsage().rss;
  } catch {
    // ignore in browser
  }
  return null;
}

export type SearchOptions = {
  maxResults?: number;
  startMask?: number;
  endMask?: number;
  initialBest?: PlanCandidate[];
  initialEvaluated?: number;
  shouldCancel?: () => boolean;
  onProgress?: (info: {
    mask: number;
    total: number;
    evaluatedRuleSets: number;
    found: number;
  }) => void;
};

/**
 * Mayor's Sealed Pouch:
 * Searches permit subsets resilient to losing ANY single permit across ALL starts.
 * Minimizes: total cost -> max run length -> permit count -> sorted IDs.
 */
export function searchPermits(
  charter: Charter,
  options: SearchOptions = {},
): PlanSearchResult {
  const t0 = performance.now();
  let peakMem = getMemoryBytes() ?? 0;
  const n = charter.permits.length;
  const total = 1 << n;
  const startMask = options.startMask ?? 0;
  const endMask = options.endMask ?? total;
  const maxResults = options.maxResults ?? 8;

  const evalCache = new Map<
    string,
    { accepted: boolean; maxRunLength: number }
  >();
  let evaluatedRuleSets = options.initialEvaluated ?? 0;

  const checkBatch = (batchIds: string[]) => {
    const sorted = [...batchIds].sort(asciiCompare);
    const cacheKey = sorted.join("|");
    const cached = evalCache.get(cacheKey);
    if (cached) return cached;
    evaluatedRuleSets++;
    const rules = compileRules(charter, sorted);
    let maxRun = 0;
    let accepted = true;
    for (let sIdx = 0; sIdx < charter.starts.length; sIdx++) {
      const run = exploreStart(charter, charter.starts[sIdx], rules, sIdx);
      if (!run.accepted) {
        accepted = false;
        maxRun = Number.POSITIVE_INFINITY;
        break;
      }
      const len = run.terminationRank?.longestRunLength ?? 0;
      if (len > maxRun) maxRun = len;
    }
    const res = { accepted, maxRunLength: maxRun };
    evalCache.set(cacheKey, res);
    return res;
  };

  const answers: PlanCandidate[] = options.initialBest
    ? [...options.initialBest]
    : [];
  let cancelled = false;

  for (let mask = startMask; mask < endMask; mask++) {
    if (options.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const chosen = charter.permits.filter((_, i) => (mask & (1 << i)) !== 0);
    const ids = chosen.map((p) => p.id).sort(asciiCompare);
    const cost = chosen.reduce((sum, p) => sum + p.cost, 0);

    const baseCheck = checkBatch(ids);
    if (!baseCheck.accepted) continue;

    let resilient = true;
    let worstRun = baseCheck.maxRunLength;
    const droppedChecks: {
      dropped: string;
      maxRunLength: number;
      accepted: boolean;
    }[] = [];

    for (const dropId of ids) {
      const sub = ids.filter((x) => x !== dropId);
      const subRes = checkBatch(sub);
      droppedChecks.push({
        dropped: dropId,
        maxRunLength: Number.isFinite(subRes.maxRunLength)
          ? subRes.maxRunLength
          : -1,
        accepted: subRes.accepted,
      });
      if (!subRes.accepted) {
        resilient = false;
        break;
      }
      if (subRes.maxRunLength > worstRun) worstRun = subRes.maxRunLength;
    }

    if (resilient) {
      answers.push({
        ids,
        cost,
        maxRunLength: worstRun,
        permitCount: ids.length,
        resilient: true,
        droppedChecks,
      });
    }

    if (mask % 16 === 0) {
      const mem = getMemoryBytes();
      if (mem !== null && mem > peakMem) peakMem = mem;
      options.onProgress?.({
        mask: mask + 1,
        total,
        evaluatedRuleSets,
        found: answers.length,
      });
    }
  }

  answers.sort(
    (a, b) =>
      a.cost - b.cost ||
      a.maxRunLength - b.maxRunLength ||
      a.permitCount - b.permitCount ||
      asciiCompare(a.ids.join(","), b.ids.join(",")),
  );

  // Deduplicate by sorted id set
  const seenKey = new Set<string>();
  const deduped: PlanCandidate[] = [];
  for (const ans of answers) {
    const k = ans.ids.join(",");
    if (!seenKey.has(k)) {
      seenKey.add(k);
      deduped.push(ans);
    }
  }

  const trimmed = deduped.slice(0, maxResults);
  const memEnd = getMemoryBytes();
  if (memEnd !== null && memEnd > peakMem) peakMem = memEnd;

  return {
    plans: trimmed,
    best: trimmed[0] ?? null,
    runtimeMs: Math.round((performance.now() - t0) * 100) / 100,
    peakMemoryBytes: peakMem > 0 ? peakMem : null,
    evaluatedRuleSets,
    totalCandidates: total,
    cancelled,
  };
}
