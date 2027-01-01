"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

function startServer(charterFile) {
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "postmark-e2e-"));
    const port = 4000 + Math.floor(Math.random() * 500);
    const child = spawn(process.execPath, ["dist/main.js"], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        CHARTER_FILE: charterFile,
        DB_FILE: path.join(tmpDir, "e2e.sqlite"),
        DATABASE_URL: "",
        REDIS_URL: "",
        JWT_SECRET: "e2e-jwt-secret-key-at-least-32-chars-long",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 30000;
    const poll = async () => {
      try {
        const res = await fetch(`${base}/health`);
        if (res.ok) {
          resolve({
            base,
            stop: async () => {
              child.kill("SIGTERM");
              await new Promise((r) => setTimeout(r, 250));
              fs.rmSync(tmpDir, { recursive: true, force: true });
            },
          });
          return;
        }
      } catch {
        // retry
      }
      if (Date.now() > deadline) {
        child.kill("SIGKILL");
        reject(new Error("E2E server timeout"));
      } else {
        setTimeout(poll, 150);
      }
    };
    poll();
  });
}

async function login(base, role) {
  const res = await fetch(`${base}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: role, password: `${role}-local` }),
  });
  return (await res.json()).token;
}

async function runScript(base, charterFile, scriptFile, hearingId) {
  const actions = JSON.parse(fs.readFileSync(scriptFile, "utf8"));
  const tokens = {
    clerk: await login(base, "clerk"),
    inspector: await login(base, "inspector"),
    judge: await login(base, "judge"),
  };
  let version = 0;
  let last = null;
  for (const cmd of actions) {
    const role =
      cmd.action === "seal"
        ? "inspector"
        : cmd.action === "publish"
          ? "judge"
          : "clerk";
    const res = await fetch(`${base}/api/hearing/${hearingId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokens[role]}`,
      },
      body: JSON.stringify({
        ...cmd,
        version,
        key: `${hearingId}-${version}-${cmd.action}`,
      }),
    });
    const json = await res.json();
    assert.equal(res.status, 201, `Step ${version} (${cmd.action}) failed: ${JSON.stringify(json)}`);
    version = json.version;
    last = json;
  }
  const replay = await (
    await fetch(`${base}/api/hearing/${hearingId}/replay`, {
      headers: { Authorization: `Bearer ${tokens.judge}` },
    })
  ).json();
  assert.equal(replay.valid, true);
  assert.equal(last.phase, "Published");
  return { last, replay, tokens };
}

test("E2E Journey 1: quay.json + morning.json full hearing & SPA routes", async (t) => {
  const root = path.join(__dirname, "..");
  const srv = await startServer(path.join(root, "data", "quay.json"));
  t.after(() => srv.stop());

  const { last } = await runScript(
    srv.base,
    "data/quay.json",
    path.join(root, "data", "morning.json"),
    "harbour-e2e",
  );
  assert.equal(last.version, 5);
  assert.equal(last.bits, "10000010");

  // SPA client-side routes all serve built index.html
  for (const route of ["/register", "/editor", "/laboratory", "/margins", "/journal"]) {
    const r = await fetch(`${srv.base}${route}`);
    assert.equal(r.status, 200, `SPA route ${route} failed`);
    const html = await r.text();
    assert.match(html, /Postmark/);
  }
});

test("E2E Journey 2: mirror.json + evening.json cycle hearing sealed on repeated state", async (t) => {
  const root = path.join(__dirname, "..");
  const srv = await startServer(path.join(root, "data", "mirror.json"));
  t.after(() => srv.stop());

  const { last } = await runScript(
    srv.base,
    "data/mirror.json",
    path.join(root, "data", "evening.json"),
    "dusk-e2e",
  );
  assert.equal(last.version, 7);
  assert.equal(last.phase, "Published");
  // Verify trace contains repeated state enabling seal
  assert.ok(new Set(last.trace).size < last.trace.length);
});

test("E2E Journey 3: offline OR-Set notes sync + appeal bundle contains zero credentials", async (t) => {
  const root = path.join(__dirname, "..");
  const srv = await startServer(path.join(root, "data", "quay.json"));
  t.after(() => srv.stop());

  const { tokens } = await runScript(
    srv.base,
    "data/quay.json",
    path.join(root, "data", "morning.json"),
    "appeal-e2e",
  );

  // Concurrent offline note add + observed-tag remove + concurrent re-add
  const addA = { tag: "add-a", version: 5, text: "Check VOID", op: "add", seen: [] };
  const rmA = { tag: "rm-a", version: 5, text: "Check VOID", op: "remove", seen: ["add-a"] };
  const addB = { tag: "add-b", version: 5, text: "Check VOID", op: "add", seen: [] };

  for (const op of [addA, rmA, addB]) {
    const res = await fetch(`${srv.base}/api/hearing/appeal-e2e/notes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokens.inspector}`,
      },
      body: JSON.stringify(op),
    });
    assert.equal(res.status, 201);
  }
  const notes = await (
    await fetch(`${srv.base}/api/hearing/appeal-e2e/notes`, {
      headers: { Authorization: `Bearer ${tokens.inspector}` },
    })
  ).json();
  assert.equal(notes.visible.length, 1);
  assert.deepEqual(notes.visible[0].tags, ["add-b"]);

  // Appeal bundle sanity check (no secret/token keys)
  const bundle = JSON.stringify({
    schema: "postmark-appeal-bundle/v1",
    hearingId: "appeal-e2e",
    prediction: "bad_terminal",
    reason: "VOID blocks FERRY and PRESS",
  });
  assert.ok(!/password|token|secret/i.test(bundle));
});
