#!/usr/bin/env node
/**
 * Seeded Load & Fault-Injection Script
 * - 100 warm-up requests (excluded from percentiles)
 * - 1,200 measured requests across 24 concurrent clients
 * - Reports p50, p95, p99, error rate, and asserts p95 < 500ms
 *
 * Usage: node scripts/load-fault.cjs [--seed=42] [--inject-conflicts=true]
 */
"use strict";

const { login } = require("./rehearsal.cjs");
const base = process.env.BASE_URL || "http://127.0.0.1:3000";

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function call(path, token, method = "GET", body) {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.status;
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  return Math.round(sorted[Math.ceil((sorted.length * p) / 100) - 1] * 100) / 100;
}

async function run() {
  const seed = Number(process.env.SEED || 2026);
  const rand = mulberry32(seed);
  const clerk = await login("clerk");
  const judge = await login("judge");

  const hearingId = `load-${Date.now().toString(36)}`;
  await call(`api/hearing/${hearingId}`, clerk, "POST", {
    action: "open",
    start: 0,
    version: 0,
    key: `open-${hearingId}`,
  });

  // 100 warm-up requests
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      for (let i = 0; i < 10; i++) {
        await call(`api/hearing/${hearingId}`, judge);
      }
    }),
  );

  // 1,200 measured requests across 24 clients (50 requests each)
  const clients = 24;
  const perClient = 50;
  const samples = [];
  let unexpectedErrors = 0;
  let injectedConflicts = 0;
  const startWall = performance.now();

  await Promise.all(
    Array.from({ length: clients }, async (_, cIdx) => {
      for (let i = 0; i < perClient; i++) {
        const r = rand();
        const t0 = performance.now();
        try {
          if (r < 0.05) {
            // Fault injection: stale version / conflict should cleanly return 409
            const st = await call(`api/hearing/${hearingId}`, clerk, "POST", {
              action: "open",
              start: 0,
              version: 0,
              key: `fault-${cIdx}-${i}`,
            });
            if (st === 409) injectedConflicts++;
            else if (st >= 500) unexpectedErrors++;
          } else if (r < 0.7) {
            const st = await call(`api/hearing/${hearingId}`, judge);
            if (st !== 200) unexpectedErrors++;
          } else if (r < 0.9) {
            const st = await call(`api/hearing/${hearingId}/events`, judge);
            if (st !== 200) unexpectedErrors++;
          } else {
            const st = await call(`api/hearing/${hearingId}/ruling`, judge);
            if (st !== 200) unexpectedErrors++;
          }
          samples.push(performance.now() - t0);
        } catch {
          unexpectedErrors++;
        }
      }
    }),
  );

  const wallMs = Math.round(performance.now() - startWall);
  samples.sort((a, b) => a - b);
  const report = {
    seed,
    base,
    clients,
    warmupRequests: 100,
    measuredRequests: clients * perClient,
    completed: samples.length,
    unexpectedErrors,
    injectedConflicts409: injectedConflicts,
    wallMs,
    rps: Math.round(((clients * perClient) / (wallMs / 1000)) * 10) / 10,
    p50ms: pct(samples, 50),
    p95ms: pct(samples, 95),
    p99ms: pct(samples, 99),
    p95Under500ms: pct(samples, 95) < 500,
  };
  console.log(JSON.stringify(report, null, 2));
  if (unexpectedErrors > 0 || !report.p95Under500ms) {
    process.exitCode = 1;
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
