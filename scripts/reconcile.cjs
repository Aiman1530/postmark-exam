#!/usr/bin/env node
/**
 * Reconciles durable bulletins against PostgreSQL decisions.
 * Detects skipped versions, duplicates, and mismatches; --repair rebuilds bulletins
 * from authoritative journal entries (safe even after a complete Redis wipe).
 *
 * Usage:
 *   node scripts/reconcile.cjs [hearing-id] [--repair]
 */
"use strict";

require("reflect-metadata");
const { init, db } = require("../dist/store");
const { PressService } = require("../dist/press.service");

async function main() {
  const args = process.argv.slice(2);
  const repair = args.includes("--repair");
  const hearing = args.find((a) => !a.startsWith("--"));

  await init();
  const press = new PressService();
  const report = await press.reconcile(hearing, repair);
  console.log(JSON.stringify(report, null, 2));
  await db.destroy();
  if (!report.ok && !repair) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
