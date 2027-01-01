import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import {
  IsInt,
  IsString,
  IsIn,
  Matches,
  IsOptional,
  Length,
  Min,
} from "class-validator";
import { charter, compile, enabled, flip, key, report } from "./logic";
import type { Charter } from "./engine";

export const VALID_ROLES = ["clerk", "inspector", "judge"] as const;
export type Role = (typeof VALID_ROLES)[number];

export class Login {
  @IsIn(VALID_ROLES) name!: Role;
  @IsString() @Length(8, 120) password!: string;
}

export class RefreshDto {
  @IsString() @Length(16, 512) refreshToken!: string;
}

export class Command {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @IsInt() @Min(0) version!: number;
  @IsIn(["open", "deliver", "seal", "publish"]) action!: string;
  @IsOptional() @IsInt() @Min(0) start?: number;
  @IsOptional() @IsString() letter?: string;
}

export type State = {
  phase: "Closed" | "Active" | "Sealed" | "Published";
  version: number;
  letters: string[];
  trace: string[];
  startIndex?: number;
};

export function opening(): State {
  return { phase: "Closed", version: 0, letters: [], trace: [] };
}

export function requiredRoleForAction(action: string): Role {
  if (action === "seal") return "inspector";
  if (action === "publish") return "judge";
  return "clerk";
}

export function decide(
  before: State,
  c: Command,
  actor: string,
  targetCharter: Charter = charter,
): State {
  const needed = requiredRoleForAction(c.action);
  if (actor !== needed) {
    throw new ForbiddenException(
      `Action "${c.action}" requires role "${needed}" (current: "${actor}").`,
    );
  }
  if (before.version !== c.version) {
    throw new ConflictException(
      `Version conflict: expected ${before.version}, received ${c.version}. Refresh the hearing.`,
    );
  }
  const rules = compile([], targetCharter);
  const s: State = structuredClone(before);
  if (c.action === "open" && s.phase === "Closed") {
    const startIdx = c.start ?? 0;
    const a = targetCharter.starts[startIdx];
    if (!a) throw new BadRequestException(`Unknown start index: ${startIdx}`);
    s.letters = [...a];
    s.trace = [key(a, targetCharter)];
    s.phase = "Active";
    s.startIndex = startIdx;
  } else if (c.action === "deliver" && s.phase === "Active") {
    if (!c.letter || !enabled(s.letters, rules, targetCharter).includes(c.letter)) {
      throw new BadRequestException(
        `No flip available for letter "${c.letter ?? ""}".`,
      );
    }
    s.letters = flip(s.letters, c.letter, targetCharter);
    s.trace.push(key(s.letters, targetCharter));
  } else if (c.action === "seal" && s.phase === "Active") {
    if (
      enabled(s.letters, rules, targetCharter).length > 0 &&
      new Set(s.trace).size === s.trace.length
    ) {
      throw new ConflictException(
        "Hearing still has enabled transitions and no repeated state.",
      );
    }
    s.phase = "Sealed";
  } else if (c.action === "publish" && s.phase === "Sealed") {
    s.phase = "Published";
  } else {
    throw new ConflictException(
      `Unavailable transition "${c.action}" from phase "${s.phase}".`,
    );
  }
  s.version++;
  return s;
}

export function view(s: State, targetCharter: Charter = charter) {
  return {
    ...s,
    ...report(s.letters, compile([], targetCharter), targetCharter),
    title: targetCharter.title,
  };
}

/**
 * Generates a concise <=150-word formal tribunal ruling citing exact register words and versions.
 */
export function formatRuling(
  hearingId: string,
  state: State,
  events: { version: number; actor: string; command: Command }[],
  targetCharter: Charter = charter,
): { text: string; wordCount: number; hearingId: string; version: number } {
  const rep = report(state.letters, compile([], targetCharter), targetCharter);
  const openEv = events.find((e) => e.command.action === "open");
  const sealEv = events.find((e) => e.command.action === "seal");
  const pubEv = events.find((e) => e.command.action === "publish");
  const status = rep.alarm
    ? "alarm breach recorded"
    : rep.goal && rep.proof.unexplained.length === 0 && rep.terminal
      ? "grounded goal achieved"
      : rep.proof.unexplained.length > 0
        ? `ungrounded letters (${rep.proof.unexplained.join(", ")})`
        : rep.terminal
          ? "terminal register fails goal"
          : "hearing remains active";

  const sentences = [
    `Ruling for hearing ${hearingId} under "${targetCharter.title}".`,
    `At decision v${state.version} (${state.phase}), the register reads ${rep.bits} (${state.letters.join(", ") || "empty"}).`,
    openEv
      ? `Opened at v${openEv.version} from start #${openEv.command.start ?? 0} (${state.trace[0] || rep.bits}).`
      : `Hearing has not been opened.`,
    `Deliveries recorded: ${Math.max(0, state.trace.length - 1)}.`,
    sealEv ? `Transcript sealed by inspector at v${sealEv.version}.` : "",
    pubEv ? `Published by judge at v${pubEv.version}.` : "",
    `Finding: ${status}.`,
    rep.missingRequired.length
      ? `Missing required: ${rep.missingRequired.join(", ")}.`
      : "",
    rep.presentForbidden.length
      ? `Forbidden present: ${rep.presentForbidden.join(", ")}.`
      : "",
  ].filter(Boolean);

  let text = sentences.join(" ");
  let words = text.split(/\s+/).filter(Boolean);
  if (words.length > 150) {
    words = words.slice(0, 150);
    text = words.join(" ");
  }
  return { text, wordCount: words.length, hearingId, version: state.version };
}

export function normalizeCommandPayload(c: Command): string {
  return JSON.stringify({
    action: c.action,
    version: c.version,
    start: c.start ?? null,
    letter: c.letter ?? null,
  });
}
