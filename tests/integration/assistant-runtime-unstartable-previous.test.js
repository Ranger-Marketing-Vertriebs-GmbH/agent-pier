import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RuntimeUpdates } from "../../server/features/assistants/runtime-updates.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";

// An installation updated from an AgentPier two pins back still selects an OpenClaw
// this build cannot start (2026.11.13 here): it is neither the pin nor its rollback
// target, so provisionTeamPlugin refuses it ("Incompatible assistant team
// runtime."), the Gateway reports START_FAILED, and the agents wait for the owner to
// activate the pin. When that activation fails after the stop (here: validation),
// the rollback used to restore 2026.11.6 and start it again (wasRunning is true, as
// "failed" is not "disabled"), which threw, so the update ended in
// recovery_required, recover() failed the same way and activate() was refused: no
// way forward from AgentPier (AGENTPIER-490). Found while qualifying the upgrade
// path from v2.19.0 (OpenClaw 2026.11.6) on real runtimes.
function fixture(
  t,
  { previous = "2026.11.6", startable = previous !== "2026.11.6" } = {},
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-unstartable-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const paths = runtimePaths(dataDir);
  const selected = path.join(paths.root, "runtime.json");
  const old = { version: previous, nodeVersion: "26.12.1" };
  const target = { version: "2026.12.18", nodeVersion: "26.12.1" };
  writePrivate(selected, old);
  fs.writeFileSync(path.join(paths.state, "history"), "before");
  const starts = [];
  // Like the real start: the previous selection fails before any Gateway runs, unless
  // it is one this build runs and nothing else keeps it from starting.
  // The version is the last one a start launched, as the supervisor keeps it
  // (runtime-supervisor.js): a stop leaves it.
  const runtime = {
    availability: "failed",
    version: null,
    failStarts: !startable,
    asserts: 0,
    stuckAt: 0,
    status() {
      return { availability: this.availability, version: this.version };
    },
    setState(patch) {
      Object.assign(this, patch);
    },
    async stop() {
      this.availability = "disabled";
    },
    async assertStopped() {
      if (++this.asserts === this.stuckAt) throw Error("Injected stuck Gateway");
    },
    async start() {
      const version = readJSON(selected).version;
      starts.push(version);
      this.version = version;
      if (version !== target.version && this.failStarts) {
        this.availability = "failed";
        throw Error("Incompatible assistant team runtime.");
      }
      this.availability = "ready";
    },
  };
  let rejectCandidate = true;
  const maintenance = {
    enter: async () => {},
    blockers: async () => [],
    quiesce: async () => {},
    leave: async () => {},
    async validate() {
      if (rejectCandidate && readJSON(selected).version === target.version)
        throw Error("Injected candidate validation failure");
    },
  };
  const options = {
    dataDir,
    runtime,
    maintenance,
    stage: async () => target,
    migrate: async () => {},
  };
  const updates = new RuntimeUpdates(options);
  return {
    updates,
    options,
    runtime,
    starts,
    paths,
    selected,
    old,
    target,
    accept: () => (rejectCandidate = false),
    // The owner's Stop or Start under Agents › Runtime (routes/assistants.js).
    async owner(action) {
      writePrivate(path.join(paths.root, "settings.json"), {
        enabled: action !== "stop",
      });
      if (action === "stop") await runtime.stop();
    },
  };
}

test("a failed activation from a runtime this build cannot start leaves a way to retry it", async (t) => {
  const f = fixture(t);
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  // The previous state and selection are back, and 2026.11.6 was never started.
  assert.deepEqual(readJSON(f.selected), f.old);
  assert.equal(fs.readFileSync(path.join(f.paths.state, "history"), "utf8"), "before");
  assert.deepEqual(f.starts, ["2026.12.18"]);
  assert.equal(f.runtime.availability, "disabled");
  const status = f.updates.status();
  assert.equal(status.phase, "rolled_back");
  assert.equal(status.recoveryRequired, false);
  assert.equal(status.diagnostic, "UPDATE_ROLLED_BACK");
  assert.equal(status.diagnosticStep, "validate");
  assert.equal(status.candidateReady, true);
  // The owner retries the pin; the agents were meant to run, so it starts.
  f.accept();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.deepEqual(readJSON(f.selected), f.target);
  assert.equal(f.runtime.availability, "ready");
});

test("recover() ends a rollback stranded on a runtime this build cannot start", async (t) => {
  const f = fixture(t);
  await f.updates.stage();
  // The rollback (the second stop check) fails once after the snapshot, as the old
  // rollback did at the start of 2026.11.6: the journal records recovery_required
  // with the snapshot to restore.
  f.runtime.stuckAt = 2;
  await assert.rejects(f.updates.activate(), { code: "UPDATE_RECOVERY_REQUIRED" });
  assert.equal(f.updates.status().phase, "recovery_required");
  // Like a restart of AgentPier with a journal the previous build wrote, which knew
  // nothing of a failed Gateway: a new journal reader over the same files.
  const file = path.join(f.paths.root, "update.json");
  const journal = readJSON(file);
  delete journal.wasFailed;
  writePrivate(file, journal);
  const updates = new RuntimeUpdates(f.options);
  await assert.rejects(updates.activate(), { code: "UPDATE_RECOVERY_REQUIRED" });
  const recovered = await updates.recover();
  assert.equal(recovered.phase, "rolled_back");
  assert.equal(recovered.recoveryRequired, false);
  assert.deepEqual(readJSON(f.selected), f.old);
  assert.equal(fs.readFileSync(path.join(f.paths.state, "history"), "utf8"), "before");
  assert.deepEqual(f.starts, ["2026.12.18"]);
  f.accept();
  await updates.activate();
  assert.equal(updates.status().phase, "complete");
  assert.equal(f.runtime.availability, "ready");
});

test("the rollback target is restarted after a failed activation as before", async (t) => {
  const f = fixture(t, { previous: "2026.11.13" });
  f.runtime.availability = "ready";
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  assert.deepEqual(f.starts, ["2026.12.18", "2026.11.13"]);
  assert.equal(f.runtime.availability, "ready");
  assert.equal(f.updates.status().phase, "rolled_back");
});

test("a rollback target that failed before the activation and fails again is left as it was", async (t) => {
  const f = fixture(t, { previous: "2026.11.13", startable: false });
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  assert.deepEqual(f.starts, ["2026.12.18", "2026.11.13"]);
  const status = f.updates.status();
  assert.equal(status.phase, "rolled_back");
  assert.equal(status.recoveryRequired, false);
  assert.deepEqual(readJSON(f.selected), f.old);
  f.accept();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(f.runtime.availability, "ready");
});

test("a rollback target that was running and fails to start again requires recovery", async (t) => {
  const f = fixture(t, { previous: "2026.11.13", startable: false });
  f.runtime.availability = "ready";
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_RECOVERY_REQUIRED" });
  assert.equal(f.updates.status().phase, "recovery_required");
});

test("the status never reports the version a rollback left behind", async (t) => {
  const f = fixture(t);
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  // The candidate's start set its version; the restored selection is 2026.11.6.
  assert.deepEqual(f.starts, ["2026.12.18"]);
  assert.equal(f.updates.host.status().version, "2026.11.6");
  assert.equal(f.updates.host.version(), "2026.11.6");
});

test("an owner who stops the agents after a rollback keeps them stopped on the retry", async (t) => {
  const f = fixture(t);
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  assert.equal(f.runtime.availability, "disabled");
  await f.owner("stop");
  f.accept();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.deepEqual(f.starts, ["2026.12.18", "2026.12.18"]);
  assert.equal(f.runtime.availability, "disabled");
});

test("an owner who stopped the agents before the first attempt keeps them stopped", async (t) => {
  const f = fixture(t);
  await f.owner("stop");
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  f.accept();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(f.runtime.availability, "disabled");
});

test("the wish that the agents run survives an attempt refused before the stop", async (t) => {
  const f = fixture(t);
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), { code: "UPDATE_ROLLED_BACK" });
  // The retry is refused before anything stops: open work blocks it.
  const blockers = f.options.maintenance.blockers;
  f.options.maintenance.blockers = async () => ["chat_turn"];
  await assert.rejects(f.updates.activate(), { code: "UPDATE_BLOCKED" });
  f.options.maintenance.blockers = blockers;
  f.accept();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(f.runtime.availability, "ready");
});
