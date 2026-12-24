import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { RuntimeUpdates } from "../../server/features/assistants/runtime-updates.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";

// A Gateway that crashes right at the commit: the activation cannot leave
// maintenance and ends `committed` with UPDATE_RESUME_REQUIRED. The supervisor
// restarts the Gateway by itself; once it is ready the journal finishes the update
// without the owner's "Continue recovery", and never restores the snapshot.

async function fixture(t, { leave }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-resume-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const paths = runtimePaths(dataDir);
  const selection = path.join(paths.root, "runtime.json");
  writePrivate(selection, { version: "2026.11.13", nodeVersion: "26.12.1" });
  const history = path.join(paths.state, "history");
  fs.writeFileSync(history, "before");
  const calls = [];
  // The supervisor as the host sub-port follows it: status events and a status.
  const runtime = Object.assign(new EventEmitter(), {
    availability: "ready",
    status() {
      return { availability: this.availability };
    },
    async stop() {
      this.availability = "disabled";
    },
    async start() {
      calls.push("start");
      this.availability = "ready";
    },
    report(availability) {
      this.availability = availability;
      this.emit("status", this.status());
    },
  });
  const maintenance = {
    enter: async () => calls.push("enter"),
    blockers: async () => [],
    quiesce: async () => {},
    validate: async () => calls.push("validate"),
    leave: async () => leave(calls),
  };
  const updates = new RuntimeUpdates({
    dataDir,
    runtime,
    maintenance,
    stage: async () => ({ version: "2026.11.13", nodeVersion: "26.13.0" }),
    freeSpace: async () => Number.MAX_SAFE_INTEGER,
  });
  await updates.stage();
  const settled = async () => {
    // The resume runs from the status event; wait until the journal is idle again.
    for (let i = 0; i < 400 && (updates.busy || i < 2); i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
  };
  return { updates, runtime, calls, selection, history, settled };
}

test("a committed update whose resume failed finishes once the Gateway is ready again", async (t) => {
  let crashed = false;
  const f = await fixture(t, {
    leave: (calls) => {
      if (!crashed) {
        crashed = true;
        throw Error("the Gateway is gone");
      }
      calls.push("leave");
    },
  });
  await assert.rejects(f.updates.activate(), (e) => e.code === "UPDATE_RESUME_REQUIRED");
  assert.equal(f.updates.status().phase, "committed");
  assert.equal(f.updates.status().diagnostic, "UPDATE_RESUME_REQUIRED");
  assert.equal(f.updates.status().recoveryRequired, true);
  // Written on the new version since the commit: recovery must keep it.
  fs.writeFileSync(f.history, "after");
  f.calls.length = 0;
  // Still restarting: nothing is tried.
  f.runtime.report("reconnecting");
  await f.settled();
  assert.deepEqual(f.calls, []);
  assert.equal(f.updates.status().phase, "committed");
  f.runtime.report("ready");
  await f.settled();
  assert.deepEqual(f.calls, ["enter", "start", "validate", "leave"]);
  const status = f.updates.status();
  assert.equal(status.phase, "complete");
  assert.equal(status.diagnostic, null);
  assert.equal(status.recoveryRequired, false);
  assert.equal(readJSON(f.selection).nodeVersion, "26.13.0");
  assert.equal(fs.readFileSync(f.history, "utf8"), "after");
  // The journal no longer follows the Gateway.
  f.calls.length = 0;
  f.runtime.report("reconnecting");
  f.runtime.report("ready");
  await f.settled();
  assert.deepEqual(f.calls, []);
  assert.equal(f.runtime.listenerCount("status"), 0);
});

test("the automatic resume gives up after three attempts and leaves it to the owner", async (t) => {
  let failing = true;
  const f = await fixture(t, {
    leave: (calls) => {
      if (failing) throw Error("still not possible");
      calls.push("leave");
    },
  });
  await assert.rejects(f.updates.activate(), (e) => e.code === "UPDATE_RESUME_REQUIRED");
  f.calls.length = 0;
  for (let round = 0; round < 5; round++) {
    f.runtime.report("reconnecting");
    f.runtime.report("ready");
    await f.settled();
  }
  assert.equal(f.calls.filter((c) => c === "enter").length, 3);
  assert.equal(f.updates.status().phase, "committed");
  assert.equal(f.updates.status().recoveryRequired, true);
  // The owner's "Continue recovery" still finishes it.
  failing = false;
  await f.updates.recover();
  assert.equal(f.updates.status().phase, "complete");
});

test("an update that completes never follows the Gateway", async (t) => {
  const f = await fixture(t, { leave: (calls) => calls.push("leave") });
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(f.runtime.listenerCount("status"), 0);
});
