"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

function startServer(envOverrides = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = envOverrides.DB_FILE
      ? path.dirname(envOverrides.DB_FILE)
      : fs.mkdtempSync(path.join(os.tmpdir(), "postmark-test-"));
    const port = 3400 + Math.floor(Math.random() * 500);
    const dbFile = envOverrides.DB_FILE || path.join(tmpDir, "test.sqlite");
    const child = spawn(process.execPath, ["dist/main.js"], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        DB_FILE: dbFile,
        DATABASE_URL: "",
        REDIS_URL: "",
        JWT_SECRET: "test-jwt-secret-key-at-least-32-chars-long",
        ...envOverrides,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const base = `http://127.0.0.1:${port}`;
    let exited = false;
    let stopped = false;
    child.on("exit", (code) => {
      exited = true;
      if (!stopped && code !== 0) reject(new Error(`Server exited early with code ${code}`));
    });

    const deadline = Date.now() + 30000;
    const poll = async () => {
      if (exited) return;
      try {
        const res = await fetch(`${base}/health`);
        if (res.ok) {
          resolve({
            base,
            dbFile,
            stop: async (cleanup = true) => {
              if (stopped) return;
              stopped = true;
              child.kill("SIGTERM");
              await new Promise((r) => setTimeout(r, 350));
              if (cleanup) fs.rmSync(tmpDir, { recursive: true, force: true });
            },
          });
          return;
        }
      } catch {
        // retry
      }
      if (Date.now() > deadline) {
        child.kill("SIGKILL");
        reject(new Error("Timed out waiting for test server"));
      } else {
        setTimeout(poll, 150);
      }
    };
    poll();
  });
}

async function req(base, p, { method = "GET", token, body } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

test("API lifecycle: auth/refresh/logout, idempotency, concurrency, historical reads, replay, ruling, fenced jobs, and bulletin reconciliation", async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  // 1. Health & OpenAPI & structured headers
  const h = await req(srv.base, "/health");
  assert.equal(h.status, 200);
  assert.ok(h.headers.get("x-request-id"));
  assert.ok(h.headers.get("x-instance-id"));
  assert.ok(h.headers.get("traceparent"));

  const oa = await req(srv.base, "/api/openapi.json");
  assert.equal(oa.status, 200);
  assert.equal(oa.body.openapi, "3.1.0");

  // 2. Reject unknown role & unknown field
  const badRole = await req(srv.base, "/login", {
    method: "POST",
    body: { name: "admin", password: "clerk-local" },
  });
  assert.equal(badRole.status, 400);

  const extraField = await req(srv.base, "/login", {
    method: "POST",
    body: { name: "clerk", password: "clerk-local", extra: true },
  });
  assert.equal(extraField.status, 400);

  // 3. Login for all 3 roles + refresh token rotation + reuse detection + logout
  const clerkLogin = await req(srv.base, "/login", {
    method: "POST",
    body: { name: "clerk", password: "clerk-local" },
  });
  assert.equal(clerkLogin.status, 201);
  assert.ok(clerkLogin.body.token);
  assert.ok(clerkLogin.body.refreshToken);

  const oldRefresh = clerkLogin.body.refreshToken;
  const refreshed = await req(srv.base, "/refresh", {
    method: "POST",
    body: { refreshToken: oldRefresh },
  });
  assert.equal(refreshed.status, 201);
  assert.notEqual(refreshed.body.refreshToken, oldRefresh);

  // Reuse old refresh token must fail 401 and revoke session
  const reuse = await req(srv.base, "/refresh", {
    method: "POST",
    body: { refreshToken: oldRefresh },
  });
  assert.equal(reuse.status, 401);

  const afterRevoke = await req(srv.base, "/api/charter", {
    token: refreshed.body.token,
  });
  assert.equal(afterRevoke.status, 401);

  // Fresh sessions for the hearing journey
  const clerk = (
    await req(srv.base, "/login", {
      method: "POST",
      body: { name: "clerk", password: "clerk-local" },
    })
  ).body.token;
  const inspector = (
    await req(srv.base, "/login", {
      method: "POST",
      body: { name: "inspector", password: "inspector-local" },
    })
  ).body.token;
  const judge = (
    await req(srv.base, "/login", {
      method: "POST",
      body: { name: "judge", password: "judge-local" },
    })
  ).body.token;

  // 4. Role separation (403)
  const forbidden = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: judge,
    body: { action: "open", start: 0, version: 0, key: "k-bad" },
  });
  assert.equal(forbidden.status, 403);

  // 5. Open hearing + idempotent retry (lost-reply recovery)
  const openCmd = { action: "open", start: 0, version: 0, key: "open-key-1" };
  const r1 = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: clerk,
    body: openCmd,
  });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.version, 1);

  // Deliver BELL (advances to v2)
  const r2 = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: clerk,
    body: { action: "deliver", letter: "BELL", version: 1, key: "del-1" },
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.body.version, 2);

  // Retry openCmd AFTER v2 -> MUST return original v1 receipt, NOT v2!
  const retryOpen = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: clerk,
    body: openCmd,
  });
  assert.equal(retryOpen.status, 201);
  assert.equal(retryOpen.body.version, 1);

  // Reuse key with different payload -> MUST return 409!
  const conflictKey = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: clerk,
    body: { action: "open", start: 1, version: 0, key: "open-key-1" },
  });
  assert.equal(conflictKey.status, 409);

  // Concurrent conflicting writes at v2 -> exactly one wins, one gets 409
  const [c1, c2] = await Promise.all([
    req(srv.base, "/api/hearing/demo-1", {
      method: "POST",
      token: clerk,
      body: { action: "deliver", letter: "VOID", version: 2, key: "race-1" },
    }),
    req(srv.base, "/api/hearing/demo-1", {
      method: "POST",
      token: clerk,
      body: { action: "deliver", letter: "VOID", version: 2, key: "race-2" },
    }),
  ]);
  const statuses = [c1.status, c2.status].sort();
  assert.deepEqual(statuses, [201, 409]);

  // 6. Historical time-travel read (?at=1) must NOT overwrite head cache
  const hist1 = await req(srv.base, "/api/hearing/demo-1?at=1", { token: judge });
  assert.equal(hist1.body.version, 1);
  const head = await req(srv.base, "/api/hearing/demo-1", { token: judge });
  assert.equal(head.body.version, 3);

  // 7. Seal + Publish (morning.json flow complete!)
  const seal = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: inspector,
    body: { action: "seal", version: 3, key: "seal-1" },
  });
  assert.equal(seal.status, 201);
  assert.equal(seal.body.phase, "Sealed");

  const pub = await req(srv.base, "/api/hearing/demo-1", {
    method: "POST",
    token: judge,
    body: { action: "publish", version: 4, key: "pub-1" },
  });
  assert.equal(pub.status, 201);
  assert.equal(pub.body.phase, "Published");

  // 8. Replay & formal <=150-word ruling
  const replay = await req(srv.base, "/api/hearing/demo-1/replay", { token: judge });
  assert.equal(replay.body.valid, true);
  assert.equal(replay.body.replayedTo, 5);

  const ruling = await req(srv.base, "/api/hearing/demo-1/ruling", { token: judge });
  assert.ok(ruling.body.wordCount <= 150);
  assert.match(ruling.body.text, /demo-1/);
  assert.match(ruling.body.text, /v5/);

  // 9. Permit analysis job runs asynchronously to completion
  const job = await req(srv.base, "/api/hearing/demo-1/jobs", {
    method: "POST",
    token: judge,
  });
  assert.equal(job.status, 201);
  let finished = job.body;
  for (let i = 0; i < 40 && finished.status !== "completed"; i++) {
    await new Promise((r) => setTimeout(r, 100));
    finished = (
      await req(srv.base, `/api/hearing/demo-1/jobs/${job.body.id}`, {
        token: judge,
      })
    ).body;
  }
  assert.equal(finished.status, "completed");
  assert.ok(finished.fencingToken >= 1);
  assert.deepEqual(finished.bestPlans[0].ids, ["A", "D"]);

  // 10. Bulletin coverage before repair shows gap 1..5; after reconcile --repair shows contiguous prefix 5
  const covBefore = await req(srv.base, "/api/hearing/demo-1/bulletins/coverage", {
    token: judge,
  });
  assert.equal(covBefore.body.longestContiguousPrefix, 0);
  assert.equal(covBefore.body.oldestGap, 1);

  // Stop live SQL.js server so the separate reconcile CLI modifies the durable file cleanly,
  // then restart on the exact same DB file (mirroring shared PostgreSQL durability).
  await srv.stop(false);

  const { stdout } = await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["scripts/reconcile.cjs", "demo-1", "--repair"], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, DB_FILE: srv.dbFile, DATABASE_URL: "" },
    });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) =>
      code === 0 ? resolve({ stdout: out }) : reject(new Error(`reconcile exit ${code}`)),
    );
  });
  const rec = JSON.parse(stdout);
  assert.equal(rec.repaired, 5);

  const srv2 = await startServer({ DB_FILE: srv.dbFile });
  t.after(() => srv2.stop(true));
  const judge2 = (
    await req(srv2.base, "/login", {
      method: "POST",
      body: { name: "judge", password: "judge-local" },
    })
  ).body.token;

  const covAfter = await req(srv2.base, "/api/hearing/demo-1/bulletins/coverage", {
    token: judge2,
  });
  assert.equal(covAfter.body.longestContiguousPrefix, 5);
  assert.equal(covAfter.body.oldestGap, null);

  // 11. Logout revokes session
  await req(srv2.base, "/logout", { method: "POST", token: judge2 });
  const afterLogout = await req(srv2.base, "/api/charter", { token: judge2 });
  assert.equal(afterLogout.status, 401);
});
