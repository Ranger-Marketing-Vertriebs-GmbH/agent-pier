import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  journalNeedsRecovery,
  updateRecoveryPending,
} from "../../server/features/assistants/runtime-update-pending.js";

function folder(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-rup-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

test("a journal needs recovery unless its phase is terminal or staging", () => {
  for (const phase of ["idle", "staged", "complete", "rolled_back", "staging"])
    assert.equal(journalNeedsRecovery({ phase }), false, phase);
  for (const phase of [
    "recovery_required",
    "snapshotting",
    "activating",
    "rollback_committed",
  ])
    assert.equal(journalNeedsRecovery({ phase }), true, phase);
});

test("the state on disk: missing is none, unreadable or unfinished needs recovery", (t) => {
  const dataDir = folder(t);
  assert.equal(updateRecoveryPending(dataDir), false, "no assistants folder");
  assert.equal(fs.existsSync(path.join(dataDir, "assistants")), false, "nothing created");
  const root = path.join(dataDir, "assistants");
  fs.mkdirSync(root);
  assert.equal(updateRecoveryPending(dataDir), false, "no journal");
  const journal = path.join(root, "update.json");
  fs.writeFileSync(journal, JSON.stringify({ phase: "complete" }));
  assert.equal(updateRecoveryPending(dataDir), false);
  fs.writeFileSync(journal, JSON.stringify({ phase: "recovery_required" }));
  assert.equal(updateRecoveryPending(dataDir), true);
  fs.writeFileSync(journal, "{ broken");
  assert.equal(updateRecoveryPending(dataDir), true);
  fs.writeFileSync(journal, JSON.stringify({ phase: 3 }));
  assert.equal(updateRecoveryPending(dataDir), true);
  // Only a missing file means no update: a journal of null or no object needs one.
  for (const text of ["null", "0", '"idle"']) {
    fs.writeFileSync(journal, text);
    assert.equal(updateRecoveryPending(dataDir), true, text);
  }
  fs.writeFileSync(journal, JSON.stringify({ phase: "idle" }));
  // A maintenance intent left behind is a recovery as well (assistant-maintenance.js).
  fs.writeFileSync(path.join(root, "runtime-maintenance.json"), JSON.stringify({ x: 1 }));
  assert.equal(updateRecoveryPending(dataDir), true);
  fs.writeFileSync(path.join(root, "runtime-maintenance.json"), "{ broken");
  assert.equal(updateRecoveryPending(dataDir), true);
  fs.writeFileSync(path.join(root, "runtime-maintenance.json"), "null");
  assert.equal(updateRecoveryPending(dataDir), true);
});
