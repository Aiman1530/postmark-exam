import {
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Column,
  Index,
} from "typeorm";
import type { Charter, PlanCandidate } from "./engine";
import type { OrSetOp } from "./engine/crdt";
import type { Command, State } from "./hearing";

@Entity({ name: "charter_revision" })
export class CharterRevision {
  @PrimaryColumn() id!: string;
  @Column() hash!: string;
  @Column("simple-json") charter!: Charter;
  @Column() createdAt!: string;
}

@Entity({ name: "hearing" })
export class Hearing {
  @PrimaryColumn() id!: string;
  @Column("simple-json") state!: State;
}

@Entity({ name: "decision" })
@Index(["hearing", "version"], { unique: true })
@Index(["hearing", "key"], { unique: true })
export class Decision {
  @PrimaryGeneratedColumn() seq!: number;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column() actor!: string;
  @Column() key!: string;
  @Column("simple-json") command!: Command;
  @Column("simple-json") snapshot!: State;
  @Column() at!: string;
}

@Entity({ name: "command_receipt" })
@Index(["hearing", "key"], { unique: true })
export class CommandReceipt {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() key!: string;
  @Column() actor!: string;
  @Column() requestHash!: string;
  @Column() version!: number;
  @Column("simple-json") response!: object;
  @Column() createdAt!: string;
}

@Entity({ name: "margin_note" })
export class MarginNote {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() actor!: string;
  @Column("simple-json") payload!: OrSetOp;
}

@Entity({ name: "dispatch" })
export class Dispatch {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column({ default: false }) sent!: boolean;
  @Column({ default: 0 }) attempts!: number;
  @Column({ default: "pending" }) status!: string; // pending | sent | done | quarantined
  @Column({ nullable: true }) lastError?: string;
}

@Entity({ name: "bulletin" })
@Index(["hearing", "version"], { unique: true })
export class Bulletin {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column("simple-json") summary!: object;
}

@Entity({ name: "session_record" })
export class SessionRecord {
  @PrimaryColumn() sid!: string;
  @Column() role!: string;
  @Column() refreshHash!: string;
  @Column({ default: 0 }) generation!: number;
  @Column({ default: false }) revoked!: boolean;
  @Column() expiresAt!: string;
  @Column() createdAt!: string;
  @Column() updatedAt!: string;
}

@Entity({ name: "analysis_job" })
export class AnalysisJob {
  @PrimaryColumn() id!: string;
  @Column() hearing!: string;
  @Column() actor!: string;
  @Column() status!: string; // queued | running | completed | cancelled | failed
  @Column({ default: 0 }) nextMask!: number;
  @Column({ default: 0 }) totalMasks!: number;
  @Column({ default: 0 }) evaluatedRuleSets!: number;
  @Column("simple-json") bestPlans!: PlanCandidate[];
  @Column({ default: 0 }) fencingToken!: number;
  @Column({ nullable: true }) leaseOwner?: string;
  @Column({ nullable: true }) leaseUntil?: string;
  @Column({ nullable: true }) error?: string;
  @Column() createdAt!: string;
  @Column() updatedAt!: string;
}

export const ALL_ENTITIES = [
  CharterRevision,
  Hearing,
  Decision,
  CommandReceipt,
  MarginNote,
  Dispatch,
  Bulletin,
  SessionRecord,
  AnalysisJob,
];
