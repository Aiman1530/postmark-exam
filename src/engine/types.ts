export type Permit = {
  id: string;
  cost: number;
  cut?: string;
  add?: string;
};

export type Charter = {
  title: string;
  letters: string[];
  rules: string[];
  starts: string[][];
  required: string[];
  forbidden: string[];
  alarm: string[];
  permits: Permit[];
};

export type SourceLocation = {
  field: string;
  ruleIndex?: number;
  ruleNumber?: number;
  line: number;
  col: number;
  start: number;
  end: number;
  raw?: string;
};

export type Diagnostic = {
  code: string;
  severity: "error" | "warning";
  message: string;
  location: SourceLocation;
};

export type Literal = {
  letter: string;
  negated: boolean;
  raw: string;
  start: number;
  end: number;
};

export type RuleIR = {
  id: string;
  head: string;
  body: Literal[];
  yes: string[];
  no: string[];
  raw: string;
  source: "charter" | "permit";
  permitId?: string;
  location: SourceLocation;
};

export type ParseResult = {
  ok: boolean;
  charter?: Charter;
  rules: RuleIR[];
  diagnostics: Diagnostic[];
};

export type EnabledChange = {
  letter: string;
  direction: "add" | "remove";
  supportingRules: string[];
};

export type RuleEval = {
  id: string;
  head: string;
  raw: string;
  fires: boolean;
  blockers: string[];
};

export type EvalResult = {
  bits: string;
  letters: string[];
  firingRules: string[];
  ruleEvals: RuleEval[];
  derivedHeads: string[];
  enabled: string[];
  enabledDetails: EnabledChange[];
  terminal: boolean;
  alarm: boolean;
  goal: boolean;
  missingRequired: string[];
  presentForbidden: string[];
  proof: GroundingProof;
};

export type DepEdge = {
  from: string;
  to: string;
  sign: "positive" | "negative";
  ruleId: string;
  expression: string;
  location: SourceLocation;
};

export type SCC = {
  id: number;
  nodes: string[];
  edges: DepEdge[];
  hasSelfLoop: boolean;
  hasNegativeEdge: boolean;
  cyclic: boolean;
};

export type DepGraph = {
  nodes: string[];
  edges: DepEdge[];
  sccs: SCC[];
  cyclicSccs: SCC[];
};

export type SupportProof = {
  ruleIds: string[];
  cardinality: number;
  derivationOrder: { letter: string; ruleId: string; layer: number }[];
};

export type CircularSetProof = {
  letters: string[];
  cardinality: number;
  supportingEdges: { letter: string; ruleId: string; positiveInSet: string[] }[];
};

export type GroundingProof = {
  layers: string[][];
  grounded: string[];
  unexplained: string[];
  support: SupportProof | null;
  circularSet: CircularSetProof | null;
};

export type RegisterClassification =
  | "No fixed register"
  | "Fixed but ungrounded"
  | "Unique grounded"
  | "Multiple grounded";

export type FixedAnalysis = {
  classification: RegisterClassification;
  fixed: EvalResult[];
  grounded: EvalResult[];
  ungrounded: EvalResult[];
};

export type Edge = {
  from: string;
  to: string;
  letter: string;
  direction: "add" | "remove";
};

export type FailureWitness = {
  kind: "alarm" | "bad_terminal" | "cycle";
  reason: string;
  path: string[];
  cycle?: string[];
  steps: number;
};

export type TerminationRank = {
  longestRunLength: number;
  longestRunPath: string[];
  ranks: Record<string, number>;
};

export type RunGraph = {
  startIndex: number;
  start: string;
  states: string[];
  edges: Edge[];
  terminal: string[];
  alarms: string[];
  badTerminals: string[];
  cycle: boolean;
  depth: number;
  terminationRank: TerminationRank | null;
  witness: FailureWitness | null;
  accepted: boolean;
};

export type AnalysisResult = {
  title: string;
  permits: string[];
  rules: RuleIR[];
  depGraph: DepGraph;
  classification: RegisterClassification;
  fixed: EvalResult[];
  grounded: EvalResult[];
  ungrounded: EvalResult[];
  runs: RunGraph[];
  maxRunLength: number | null;
  accepted: boolean;
};

export type PlanCandidate = {
  ids: string[];
  cost: number;
  maxRunLength: number;
  permitCount: number;
  resilient: boolean;
  droppedChecks: { dropped: string; maxRunLength: number; accepted: boolean }[];
};

export type PlanSearchResult = {
  plans: PlanCandidate[];
  best: PlanCandidate | null;
  runtimeMs: number;
  peakMemoryBytes: number | null;
  evaluatedRuleSets: number;
  totalCandidates: number;
  cancelled: boolean;
};

export type ClaimStatement =
  | {
      type: "fixed";
      bits: string;
      permits?: string[];
      expected: boolean;
    }
  | {
      type: "grounded";
      bits: string;
      permits?: string[];
      expected: boolean;
      support?: string[];
    }
  | {
      type: "circular";
      bits: string;
      permits?: string[];
      letters: string[];
    }
  | {
      type: "witness";
      startIndex: number;
      permits?: string[];
      kind: "alarm" | "bad_terminal" | "cycle";
      path: string[];
      cycle?: string[];
    }
  | {
      type: "rank";
      startIndex: number;
      permits?: string[];
      longestRunLength: number;
      longestRunPath: string[];
    }
  | {
      type: "plan";
      permits: string[];
      cost: number;
      resilient: boolean;
    };

export type ClaimFile = {
  version: string;
  charterTitle?: string;
  statements: ClaimStatement[];
};

export type CheckerVerdict = {
  valid: boolean;
  checkedCount: number;
  verdicts: { index: number; type: string; ok: boolean; reason?: string }[];
  firstRejection: {
    index: number;
    type: string;
    path: string;
    statement: ClaimStatement;
    reason: string;
  } | null;
};
