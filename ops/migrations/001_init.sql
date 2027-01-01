-- Migration 001: Initialize Postmark v2 schema (idempotent)
-- Safe to re-run against an existing v1 database.
CREATE TABLE IF NOT EXISTS charter_revision (
  id varchar PRIMARY KEY,
  hash varchar NOT NULL,
  charter text NOT NULL,
  "createdAt" varchar NOT NULL
);

CREATE TABLE IF NOT EXISTS hearing (
  id varchar PRIMARY KEY,
  state text NOT NULL
);

CREATE TABLE IF NOT EXISTS decision (
  seq serial PRIMARY KEY,
  hearing varchar NOT NULL REFERENCES hearing(id),
  version integer NOT NULL,
  actor varchar NOT NULL,
  key varchar NOT NULL,
  command text NOT NULL,
  snapshot text NOT NULL,
  "at" varchar NOT NULL,
  UNIQUE(hearing, version),
  UNIQUE(hearing, key)
);

CREATE TABLE IF NOT EXISTS command_receipt (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL REFERENCES hearing(id),
  key varchar NOT NULL,
  actor varchar NOT NULL,
  "requestHash" varchar NOT NULL,
  version integer NOT NULL,
  response text NOT NULL,
  "createdAt" varchar NOT NULL,
  UNIQUE(hearing, key)
);

CREATE TABLE IF NOT EXISTS margin_note (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  actor varchar NOT NULL,
  payload text NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  version integer NOT NULL,
  sent boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  status varchar NOT NULL DEFAULT 'pending',
  "lastError" text
);

ALTER TABLE dispatch ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE dispatch ADD COLUMN IF NOT EXISTS status varchar NOT NULL DEFAULT 'pending';
ALTER TABLE dispatch ADD COLUMN IF NOT EXISTS "lastError" text;
CREATE INDEX IF NOT EXISTS idx_dispatch_pending ON dispatch (status, sent, version);

CREATE TABLE IF NOT EXISTS bulletin (
  uid varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  version integer NOT NULL,
  summary text NOT NULL,
  UNIQUE(hearing, version)
);

CREATE TABLE IF NOT EXISTS session_record (
  sid varchar PRIMARY KEY,
  role varchar NOT NULL,
  "refreshHash" varchar NOT NULL,
  generation integer NOT NULL DEFAULT 0,
  revoked boolean NOT NULL DEFAULT false,
  "expiresAt" varchar NOT NULL,
  "createdAt" varchar NOT NULL,
  "updatedAt" varchar NOT NULL
);

CREATE TABLE IF NOT EXISTS analysis_job (
  id varchar PRIMARY KEY,
  hearing varchar NOT NULL,
  actor varchar NOT NULL,
  status varchar NOT NULL,
  "nextMask" integer NOT NULL DEFAULT 0,
  "totalMasks" integer NOT NULL DEFAULT 0,
  "evaluatedRuleSets" integer NOT NULL DEFAULT 0,
  "bestPlans" text NOT NULL,
  "fencingToken" integer NOT NULL DEFAULT 0,
  "leaseOwner" varchar,
  "leaseUntil" varchar,
  error text,
  "createdAt" varchar NOT NULL,
  "updatedAt" varchar NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_analysis_job_hearing ON analysis_job (hearing, status);
