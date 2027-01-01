"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
require("reflect-metadata");

test("stale worker fencing token cannot overwrite newer analysis job progress", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "postmark-fence-"));
  process.env.DB_FILE = path.join(tmpDir, "fence.sqlite");
  process.env.DATABASE_URL = "";
  process.env.REDIS_URL = "";

  const { init, db } = require("../dist/store");
  const { AnalysisJobService } = require("../dist/jobs");
  const { computeBulletinCoverage } = require("../dist/mail");

  await init();
  t.after(async () => {
    if (db.isInitialized) await db.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const svc = new AnalysisJobService();
  const created = await svc.create("fence-h", "judge");

  // Worker A acquires lease with fencing token #1 (short lease = 10ms)
  const claimA = await svc.claimLease(created.id, "worker-a", 10);
  assert.ok(claimA);
  assert.equal(claimA.fencingToken, 1);

  // Wait for lease to expire, Worker B takes over with token #2
  await new Promise((r) => setTimeout(r, 25));
  const claimB = await svc.claimLease(created.id, "worker-b", 10_000);
  assert.ok(claimB);
  assert.equal(claimB.fencingToken, 2);

  // Stale Worker A tries to commit with outdated token #1 -> MUST BE REJECTED!
  const staleOk = await svc.commitProgress(created.id, claimA.fencingToken, {
    nextMask: 99,
    evaluatedRuleSets: 99,
    bestPlans: [],
    status: "completed",
  });
  assert.equal(staleOk, false);

  // Worker B commits with valid token #2 -> SUCCEEDS!
  const freshOk = await svc.commitProgress(created.id, claimB.fencingToken, {
    nextMask: 32,
    evaluatedRuleSets: 32,
    bestPlans: [],
    status: "running",
  });
  assert.equal(freshOk, true);

  const after = await svc.get("fence-h", created.id);
  assert.equal(after.nextMask, 32);
  assert.equal(after.fencingToken, 2);

  // Bulletin coverage detects gaps & duplicates accurately
  const cov = computeBulletinCoverage("fence-h", [1, 2, 3, 4, 5], [1, 2, 4, 4, 5]);
  assert.equal(cov.longestContiguousPrefix, 2);
  assert.equal(cov.highestStoredVersion, 5);
  assert.equal(cov.oldestGap, 3);
  assert.deepEqual(cov.duplicates, [4]);
});
