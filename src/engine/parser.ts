import type {
  Charter,
  Diagnostic,
  Literal,
  ParseResult,
  Permit,
  RuleIR,
  SourceLocation,
} from "./types";

const LETTER_RE = /^[A-Z][A-Z0-9_]*$/;
const RULE_ID_RE = /^[A-Z][A-Z0-9_-]*$/;
const PERMIT_ID_RE = /^[A-Z0-9_-]+$/;
const MAX_LETTERS = 12;
const MIN_LETTERS = 2;
const MAX_RULES = 24;
const MAX_LITERALS = 4;
const MAX_STARTS = 4;
const MAX_PERMITS = 8;

function makeLoc(
  field: string,
  line = 1,
  col = 1,
  start = 0,
  end = 0,
  extra?: Partial<SourceLocation>,
): SourceLocation {
  return { field, line, col, start, end, ...extra };
}

function pushErr(
  diagnostics: Diagnostic[],
  code: string,
  message: string,
  location: SourceLocation,
) {
  diagnostics.push({ code, severity: "error", message, location });
}

function findLineColInRaw(rawText: string | undefined, needle: string, from = 0) {
  if (!rawText) return { line: 1, col: 1, offset: 0 };
  const idx = rawText.indexOf(needle, from);
  if (idx < 0) return { line: 1, col: 1, offset: 0 };
  let line = 1;
  let col = 1;
  for (let i = 0; i < idx; i++) {
    if (rawText[i] === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col, offset: idx };
}

export function parseRuleLine(
  lineText: string,
  letters: string[],
  ruleIndex = 0,
  rawDoc?: string,
): { rule?: RuleIR; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const docPos = findLineColInRaw(rawDoc, JSON.stringify(lineText));
  const baseLine = docPos.line;
  const baseCol = docPos.offset > 0 ? docPos.col + 1 : 1;
  const ruleNumber = ruleIndex + 1;
  const field = `rules[${ruleIndex}]`;

  const loc = (start: number, end: number): SourceLocation => ({
    field,
    ruleIndex,
    ruleNumber,
    line: baseLine,
    col: baseCol + start,
    start,
    end,
    raw: lineText,
  });

  if (typeof lineText !== "string" || lineText.trim().length === 0) {
    pushErr(diagnostics, "RULE_EMPTY", `Rule ${ruleNumber} is empty.`, loc(0, 0));
    return { diagnostics };
  }

  const colonIdx = lineText.indexOf(":");
  if (colonIdx < 0) {
    pushErr(
      diagnostics,
      "RULE_MISSING_COLON",
      `Rule ${ruleNumber} missing ':' after rule ID.`,
      loc(0, lineText.length),
    );
    return { diagnostics };
  }

  const rawId = lineText.slice(0, colonIdx);
  const id = rawId.trim();
  const idStart = rawId.indexOf(id);
  if (!id || !RULE_ID_RE.test(id)) {
    pushErr(
      diagnostics,
      "RULE_INVALID_ID",
      `Rule ${ruleNumber} has invalid ID "${id}". Use uppercase letters, digits, '_' or '-' starting with A-Z.`,
      loc(Math.max(0, idStart), Math.max(1, colonIdx)),
    );
  }
  if (id === "TRUE") {
    pushErr(
      diagnostics,
      "RULE_RESERVED_ID",
      `Rule ${ruleNumber} cannot use reserved keyword TRUE as ID.`,
      loc(Math.max(0, idStart), Math.max(1, colonIdx)),
    );
  }

  const afterColon = lineText.slice(colonIdx + 1);
  const arrowRel = afterColon.indexOf("<-");
  if (arrowRel < 0) {
    pushErr(
      diagnostics,
      "RULE_MISSING_ARROW",
      `Rule ${ruleNumber} missing '<-' separator.`,
      loc(colonIdx + 1, lineText.length),
    );
    return { diagnostics };
  }
  if (afterColon.indexOf("<-", arrowRel + 2) >= 0) {
    const dupPos = colonIdx + 1 + afterColon.indexOf("<-", arrowRel + 2);
    pushErr(
      diagnostics,
      "RULE_EXTRA_ARROW",
      `Rule ${ruleNumber} has multiple '<-' separators.`,
      loc(dupPos, dupPos + 2),
    );
    return { diagnostics };
  }

  const headSlice = afterColon.slice(0, arrowRel);
  const head = headSlice.trim();
  const headStart = colonIdx + 1 + headSlice.indexOf(head);
  const headEnd = headStart + head.length;
  if (!head || /\s/.test(head)) {
    pushErr(
      diagnostics,
      "RULE_INVALID_HEAD",
      `Rule ${ruleNumber} head must be a single letter (got "${head}").`,
      loc(colonIdx + 1, colonIdx + 1 + arrowRel),
    );
  } else if (head === "TRUE") {
    pushErr(
      diagnostics,
      "RULE_RESERVED_HEAD",
      `Rule ${ruleNumber} cannot use reserved keyword TRUE as head.`,
      loc(headStart, headEnd),
    );
  } else if (!letters.includes(head)) {
    pushErr(
      diagnostics,
      "RULE_UNKNOWN_HEAD",
      `Rule ${ruleNumber} references unknown head letter "${head}".`,
      loc(headStart, headEnd),
    );
  }

  const bodyStartBase = colonIdx + 1 + arrowRel + 2;
  const rawBody = lineText.slice(bodyStartBase);
  const bodyTrimmed = rawBody.trim();
  const leadingWs = rawBody.length - rawBody.trimStart().length;
  if (!bodyTrimmed) {
    pushErr(
      diagnostics,
      "RULE_EMPTY_BODY",
      `Rule ${ruleNumber} body cannot be empty; use TRUE or 1–${MAX_LITERALS} '&'-joined literals.`,
      loc(bodyStartBase, lineText.length),
    );
    return { diagnostics };
  }

  const body: Literal[] = [];
  if (bodyTrimmed === "TRUE") {
    // Valid unconditional rule
  } else {
    const parts = rawBody.split("&");
    if (parts.length > MAX_LITERALS) {
      pushErr(
        diagnostics,
        "RULE_TOO_MANY_LITERALS",
        `Rule ${ruleNumber} has ${parts.length} literals (maximum is ${MAX_LITERALS}).`,
        loc(bodyStartBase + leadingWs, lineText.length),
      );
    }
    const seenPolarity = new Map<string, boolean>();
    let cursor = bodyStartBase;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const partTrim = part.trim();
      const partLead = part.length - part.trimStart().length;
      const litStart = cursor + partLead;
      const litEnd = litStart + partTrim.length;
      cursor += part.length + 1;

      if (!partTrim) {
        pushErr(
          diagnostics,
          "RULE_EMPTY_LITERAL",
          `Rule ${ruleNumber} has an empty literal near column ${baseCol + litStart}.`,
          loc(litStart, Math.max(litStart + 1, litEnd)),
        );
        continue;
      }

      if (/\s/.test(partTrim)) {
        pushErr(
          diagnostics,
          "RULE_EXTRA_TOKENS",
          `Rule ${ruleNumber} has unexpected extra token in literal "${partTrim}".`,
          loc(litStart, litEnd),
        );
        continue;
      }

      if (partTrim === "TRUE" || partTrim === "!TRUE") {
        pushErr(
          diagnostics,
          "RULE_RESERVED_TRUE",
          `Rule ${ruleNumber} cannot combine reserved TRUE with other tokens.`,
          loc(litStart, litEnd),
        );
        continue;
      }

      const negated = partTrim.startsWith("!");
      const name = negated ? partTrim.slice(1) : partTrim;
      if (!name || name.startsWith("!") || !LETTER_RE.test(name)) {
        pushErr(
          diagnostics,
          "RULE_INVALID_LITERAL",
          `Rule ${ruleNumber} has invalid literal "${partTrim}".`,
          loc(litStart, litEnd),
        );
        continue;
      }
      if (!letters.includes(name)) {
        pushErr(
          diagnostics,
          "RULE_UNKNOWN_LETTER",
          `Rule ${ruleNumber} references unknown letter "${name}".`,
          loc(litStart, litEnd),
        );
        continue;
      }

      const prev = seenPolarity.get(name);
      if (prev !== undefined) {
        if (prev === negated) {
          pushErr(
            diagnostics,
            "RULE_DUPLICATE_LITERAL",
            `Rule ${ruleNumber} repeats literal "${partTrim}".`,
            loc(litStart, litEnd),
          );
        } else {
          pushErr(
            diagnostics,
            "RULE_OPPOSING_LITERAL",
            `Rule ${ruleNumber} contains opposing literals for "${name}".`,
            loc(litStart, litEnd),
          );
        }
        continue;
      }
      seenPolarity.set(name, negated);
      body.push({
        letter: name,
        negated,
        raw: partTrim,
        start: litStart,
        end: litEnd,
      });
    }
  }

  if (diagnostics.length > 0) return { diagnostics };

  return {
    rule: {
      id,
      head,
      body,
      yes: body.filter((l) => !l.negated).map((l) => l.letter),
      no: body.filter((l) => l.negated).map((l) => l.letter),
      raw: `${id}: ${head} <- ${body.length ? body.map((l) => l.raw).join(" & ") : "TRUE"}`,
      source: "charter",
      location: loc(0, lineText.length),
    },
    diagnostics,
  };
}

export function parseCharter(input: string | Charter): ParseResult {
  const diagnostics: Diagnostic[] = [];
  let rawDoc: string | undefined;
  let obj: unknown;

  if (typeof input === "string") {
    rawDoc = input;
    try {
      obj = JSON.parse(input);
    } catch (e) {
      pushErr(
        diagnostics,
        "JSON_SYNTAX",
        `Invalid JSON: ${e instanceof Error ? e.message : String(e)}`,
        makeLoc("root", 1, 1, 0, input.length),
      );
      return { ok: false, rules: [], diagnostics };
    }
  } else {
    obj = input;
    rawDoc = JSON.stringify(input, null, 2);
  }

  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    pushErr(
      diagnostics,
      "CHARTER_OBJECT",
      "Charter must be a JSON object.",
      makeLoc("root"),
    );
    return { ok: false, rules: [], diagnostics };
  }

  const c = obj as Record<string, unknown>;
  const allowedKeys = new Set([
    "title",
    "letters",
    "rules",
    "starts",
    "required",
    "forbidden",
    "alarm",
    "permits",
  ]);
  for (const k of Object.keys(c)) {
    if (!allowedKeys.has(k)) {
      pushErr(
        diagnostics,
        "CHARTER_UNKNOWN_FIELD",
        `Unknown top-level field "${k}".`,
        makeLoc(k),
      );
    }
  }

  // title
  if (typeof c.title !== "string" || c.title.trim().length === 0) {
    pushErr(
      diagnostics,
      "TITLE_INVALID",
      "Field 'title' must be a non-empty string.",
      makeLoc("title"),
    );
  }

  // letters
  const letters: string[] = [];
  if (!Array.isArray(c.letters)) {
    pushErr(
      diagnostics,
      "LETTERS_INVALID",
      "Field 'letters' must be an array of uppercase names.",
      makeLoc("letters"),
    );
  } else {
    if (c.letters.length < MIN_LETTERS || c.letters.length > MAX_LETTERS) {
      pushErr(
        diagnostics,
        "LETTERS_COUNT",
        `Field 'letters' must contain ${MIN_LETTERS}–${MAX_LETTERS} entries (got ${c.letters.length}).`,
        makeLoc("letters"),
      );
    }
    const seen = new Set<string>();
    c.letters.forEach((l, i) => {
      if (typeof l !== "string" || !LETTER_RE.test(l)) {
        pushErr(
          diagnostics,
          "LETTER_NAME",
          `Letter at index ${i} ("${String(l)}") must be uppercase A–Z/0–9/_.`,
          makeLoc(`letters[${i}]`),
        );
      } else if (l === "TRUE") {
        pushErr(
          diagnostics,
          "LETTER_RESERVED",
          `Letter "${l}" at index ${i} is reserved.`,
          makeLoc(`letters[${i}]`),
        );
      } else if (seen.has(l)) {
        pushErr(
          diagnostics,
          "LETTER_DUPLICATE",
          `Duplicate letter "${l}" at index ${i}.`,
          makeLoc(`letters[${i}]`),
        );
      } else {
        seen.add(l);
        letters.push(l);
      }
    });
  }

  // rules
  const rules: RuleIR[] = [];
  const ruleIds = new Set<string>();
  if (!Array.isArray(c.rules)) {
    pushErr(
      diagnostics,
      "RULES_INVALID",
      "Field 'rules' must be an array of rule strings.",
      makeLoc("rules"),
    );
  } else {
    if (c.rules.length > MAX_RULES) {
      pushErr(
        diagnostics,
        "RULES_COUNT",
        `Field 'rules' allows at most ${MAX_RULES} rules (got ${c.rules.length}).`,
        makeLoc("rules"),
      );
    }
    c.rules.forEach((rawLine, idx) => {
      if (typeof rawLine !== "string") {
        pushErr(
          diagnostics,
          "RULE_TYPE",
          `Rule ${idx + 1} must be a string.`,
          makeLoc(`rules[${idx}]`, 1, 1, 0, 0, {
            ruleIndex: idx,
            ruleNumber: idx + 1,
          }),
        );
        return;
      }
      const res = parseRuleLine(rawLine, letters, idx, rawDoc);
      diagnostics.push(...res.diagnostics);
      if (res.rule) {
        if (ruleIds.has(res.rule.id)) {
          pushErr(
            diagnostics,
            "RULE_DUPLICATE_ID",
            `Rule ${idx + 1} reuses rule ID "${res.rule.id}".`,
            res.rule.location,
          );
        } else {
          ruleIds.add(res.rule.id);
          rules.push(res.rule);
        }
      }
    });
  }

  // starts
  const starts: string[][] = [];
  if (
    !Array.isArray(c.starts) ||
    c.starts.length < 1 ||
    c.starts.length > MAX_STARTS
  ) {
    pushErr(
      diagnostics,
      "STARTS_COUNT",
      `Field 'starts' must contain 1–${MAX_STARTS} starting registers.`,
      makeLoc("starts"),
    );
  } else {
    c.starts.forEach((st, idx) => {
      if (!Array.isArray(st)) {
        pushErr(
          diagnostics,
          "START_INVALID",
          `Start ${idx} must be an array of letter names.`,
          makeLoc(`starts[${idx}]`),
        );
        return;
      }
      const seen = new Set<string>();
      const clean: string[] = [];
      st.forEach((l, j) => {
        if (typeof l !== "string" || !letters.includes(l)) {
          pushErr(
            diagnostics,
            "START_UNKNOWN_LETTER",
            `Start ${idx}[${j}] references unknown letter "${String(l)}".`,
            makeLoc(`starts[${idx}][${j}]`),
          );
        } else if (seen.has(l)) {
          pushErr(
            diagnostics,
            "START_DUPLICATE_LETTER",
            `Start ${idx} repeats letter "${l}".`,
            makeLoc(`starts[${idx}][${j}]`),
          );
        } else {
          seen.add(l);
          clean.push(l);
        }
      });
      starts.push(clean);
    });
  }

  // Helper for letter arrays
  const validateLetterSet = (
    field: "required" | "forbidden" | "alarm",
    nonempty: boolean,
  ): string[] => {
    const val = c[field];
    if (!Array.isArray(val)) {
      pushErr(
        diagnostics,
        `${field.toUpperCase()}_INVALID`,
        `Field '${field}' must be an array of letter names.`,
        makeLoc(field),
      );
      return [];
    }
    if (nonempty && val.length === 0) {
      pushErr(
        diagnostics,
        `${field.toUpperCase()}_EMPTY`,
        `Field '${field}' must be non-empty.`,
        makeLoc(field),
      );
    }
    const seen = new Set<string>();
    const out: string[] = [];
    val.forEach((l, i) => {
      if (typeof l !== "string" || !letters.includes(l)) {
        pushErr(
          diagnostics,
          `${field.toUpperCase()}_UNKNOWN`,
          `Field '${field}[${i}]' references unknown letter "${String(l)}".`,
          makeLoc(`${field}[${i}]`),
        );
      } else if (!seen.has(l)) {
        seen.add(l);
        out.push(l);
      }
    });
    return out;
  };

  const required = validateLetterSet("required", false);
  const forbidden = validateLetterSet("forbidden", false);
  const alarm = validateLetterSet("alarm", true);

  for (const l of required) {
    if (forbidden.includes(l)) {
      pushErr(
        diagnostics,
        "REQ_FORB_OVERLAP",
        `Letter "${l}" cannot be both required and forbidden.`,
        makeLoc("forbidden"),
      );
    }
  }

  // permits
  const permits: Permit[] = [];
  const permitIds = new Set<string>();
  if (!Array.isArray(c.permits)) {
    pushErr(
      diagnostics,
      "PERMITS_INVALID",
      "Field 'permits' must be an array.",
      makeLoc("permits"),
    );
  } else {
    if (c.permits.length > MAX_PERMITS) {
      pushErr(
        diagnostics,
        "PERMITS_COUNT",
        `Field 'permits' allows at most ${MAX_PERMITS} permits (got ${c.permits.length}).`,
        makeLoc("permits"),
      );
    }
    c.permits.forEach((p, idx) => {
      if (!p || typeof p !== "object" || Array.isArray(p)) {
        pushErr(
          diagnostics,
          "PERMIT_TYPE",
          `Permit ${idx} must be an object.`,
          makeLoc(`permits[${idx}]`),
        );
        return;
      }
      const pr = p as Record<string, unknown>;
      const id = pr.id;
      const cost = pr.cost;
      const hasCut = pr.cut !== undefined;
      const hasAdd = pr.add !== undefined;
      if (typeof id !== "string" || !PERMIT_ID_RE.test(id)) {
        pushErr(
          diagnostics,
          "PERMIT_ID",
          `Permit ${idx} has invalid ID "${String(id)}".`,
          makeLoc(`permits[${idx}].id`),
        );
      } else if (permitIds.has(id)) {
        pushErr(
          diagnostics,
          "PERMIT_DUPLICATE_ID",
          `Duplicate permit ID "${id}".`,
          makeLoc(`permits[${idx}].id`),
        );
      } else {
        permitIds.add(id);
      }
      if (typeof cost !== "number" || !Number.isInteger(cost) || cost < 1 || cost > 9) {
        pushErr(
          diagnostics,
          "PERMIT_COST",
          `Permit ${idx} cost must be an integer 1–9 (got ${String(cost)}).`,
          makeLoc(`permits[${idx}].cost`),
        );
      }
      if (hasCut === hasAdd) {
        pushErr(
          diagnostics,
          "PERMIT_ACTION",
          `Permit ${idx} must define exactly one of 'cut' or 'add'.`,
          makeLoc(`permits[${idx}]`),
        );
      } else if (hasCut) {
        if (typeof pr.cut !== "string" || !ruleIds.has(pr.cut)) {
          pushErr(
            diagnostics,
            "PERMIT_UNKNOWN_CUT",
            `Permit ${idx} cuts unknown rule "${String(pr.cut)}".`,
            makeLoc(`permits[${idx}].cut`),
          );
        }
      } else if (hasAdd) {
        if (typeof pr.add !== "string" || !letters.includes(pr.add)) {
          pushErr(
            diagnostics,
            "PERMIT_UNKNOWN_ADD",
            `Permit ${idx} adds unknown letter "${String(pr.add)}".`,
            makeLoc(`permits[${idx}].add`),
          );
        }
      }
      if (typeof id === "string" && typeof cost === "number") {
        permits.push(
          hasCut
            ? { id, cost, cut: String(pr.cut) }
            : { id, cost, add: String(pr.add) },
        );
      }
    });
  }

  if (diagnostics.length > 0) {
    return { ok: false, rules: [], diagnostics };
  }

  const charter: Charter = {
    title: (c.title as string).trim(),
    letters,
    rules: rules.map((r) => r.raw),
    starts,
    required,
    forbidden,
    alarm,
    permits,
  };

  return { ok: true, charter, rules, diagnostics: [] };
}

export function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalizeCharter(charter: Charter): Charter {
  const parsed = parseCharter(charter);
  if (!parsed.ok || !parsed.charter) {
    throw new Error(parsed.diagnostics[0]?.message || "Invalid charter");
  }
  const sortedRules = [...parsed.rules].sort((a, b) => asciiCompare(a.id, b.id));
  const sortedPermits = [...parsed.charter.permits].sort((a, b) =>
    asciiCompare(a.id, b.id),
  );
  const orderLetters = (arr: string[]) =>
    parsed.charter!.letters.filter((l) => arr.includes(l));

  return {
    title: parsed.charter.title,
    letters: [...parsed.charter.letters],
    rules: sortedRules.map((r) => r.raw),
    starts: parsed.charter.starts.map(orderLetters),
    required: orderLetters(parsed.charter.required),
    forbidden: orderLetters(parsed.charter.forbidden),
    alarm: orderLetters(parsed.charter.alarm),
    permits: sortedPermits.map((p) =>
      p.cut !== undefined
        ? { id: p.id, cost: p.cost, cut: p.cut }
        : { id: p.id, cost: p.cost, add: p.add },
    ),
  };
}

export function exportCanonicalJson(charter: Charter): string {
  return JSON.stringify(canonicalizeCharter(charter), null, 2);
}

export function safeReplaceCharter(
  lastAccepted: Charter,
  rawInput: string | Charter,
): { accepted: Charter; updated: boolean; parse: ParseResult } {
  const parsed = parseCharter(rawInput);
  if (!parsed.ok || !parsed.charter) {
    return { accepted: lastAccepted, updated: false, parse: parsed };
  }
  return { accepted: parsed.charter, updated: true, parse: parsed };
}

export function compileRules(charter: Charter, permitIds: string[] = []): RuleIR[] {
  const baseRules: RuleIR[] = [];
  for (let i = 0; i < charter.rules.length; i++) {
    const res = parseRuleLine(charter.rules[i], charter.letters, i);
    if (!res.rule) {
      throw new Error(res.diagnostics[0]?.message || `Invalid rule ${i + 1}`);
    }
    baseRules.push(res.rule);
  }

  const uniqueIds = [...new Set(permitIds.filter(Boolean))];
  const selected: Permit[] = [];
  for (const id of uniqueIds) {
    const found = charter.permits.find((p) => p.id === id);
    if (!found) throw new Error(`Unknown permit: ${id}`);
    selected.push(found);
  }

  const cuts = new Set(selected.filter((p) => p.cut).map((p) => p.cut!));
  const compiled = baseRules.filter((r) => !cuts.has(r.id));
  for (const p of selected) {
    if (p.add) {
      const id = `+${p.id}`;
      const raw = `${id}: ${p.add} <- TRUE`;
      compiled.push({
        id,
        head: p.add,
        body: [],
        yes: [],
        no: [],
        raw,
        source: "permit",
        permitId: p.id,
        location: makeLoc(`permits[${p.id}]`, 1, 1, 0, raw.length, { raw }),
      });
    }
  }
  return compiled;
}
