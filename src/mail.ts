import {
  IsIn,
  IsString,
  Min,
  IsInt,
  Length,
  Matches,
  IsArray,
  ArrayMaxSize,
} from "class-validator";
import { resolveOrSet, type OrSetOp, type VisibleNote } from "./engine/crdt";
export { MarginNote, Dispatch, Bulletin } from "./entities";

export class Note implements OrSetOp {
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/) tag!: string;
  @IsInt() @Min(0) version!: number;
  @IsString() @Length(1, 90) text!: string;
  @IsIn(["add", "remove"]) op!: "add" | "remove";
  @IsArray() @ArrayMaxSize(256) @IsString({ each: true }) seen!: string[];
}

export function visible(notes: OrSetOp[]): VisibleNote[] {
  return resolveOrSet(notes);
}

export type BulletinCoverage = {
  hearing: string;
  totalDecisions: number;
  storedBulletins: number;
  longestContiguousPrefix: number;
  highestStoredVersion: number;
  oldestGap: number | null;
  gaps: number[];
  duplicates: number[];
};

export function computeBulletinCoverage(
  hearing: string,
  decisionVersions: number[],
  bulletinVersions: number[],
): BulletinCoverage {
  const counts = new Map<number, number>();
  for (const v of bulletinVersions) {
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const uniqueSet = new Set(counts.keys());
  const duplicates = [...counts.entries()]
    .filter(([, c]) => c > 1)
    .map(([v]) => v)
    .sort((a, b) => a - b);

  const highestStoredVersion =
    uniqueSet.size > 0 ? Math.max(...uniqueSet) : 0;

  let longestContiguousPrefix = 0;
  while (uniqueSet.has(longestContiguousPrefix + 1)) {
    longestContiguousPrefix++;
  }

  const maxDecision =
    decisionVersions.length > 0 ? Math.max(...decisionVersions) : 0;
  const ceiling = Math.max(maxDecision, highestStoredVersion);
  const gaps: number[] = [];
  for (let v = 1; v <= ceiling; v++) {
    if (!uniqueSet.has(v)) gaps.push(v);
  }

  return {
    hearing,
    totalDecisions: decisionVersions.length,
    storedBulletins: bulletinVersions.length,
    longestContiguousPrefix,
    highestStoredVersion,
    oldestGap: gaps.length > 0 ? gaps[0] : null,
    gaps,
    duplicates,
  };
}
