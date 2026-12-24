import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { eventually, hermesFakeRuntime } from "../helpers/hermes-fake-runtime.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";
import { createHermesUpdates } from "../../server/features/assistants/runtimes/hermes/hermes-lifecycle.js";
import { HermesFleet } from "../../server/features/assistants/runtimes/hermes/hermes-fleet.js";
import { hermesPaths } from "../../server/features/assistants/runtimes/hermes/hermes-paths.js";
import { attachHermesFleet } from "../../server/features/assistants/runtimes/hermes/hermes-hosts.js";
import {
  hermesUpdateHost,
  hermesUpdateMaintenance,
} from "../../server/features/assistants/runtimes/hermes/wiring.js";

// A Hermes update through AgentPier's update path (runtimes/hermes/wiring.js: the
// fleet as the journal's host and its maintenance; runtime-updates.js) over the fake
// Hermes installation, whose gateway and bridge are real processes
// (helpers/hermes-fake-runtime.js). The new release counts only once the process sets
// that ran before the update are ready on it: one whose processes die rolls the
// update back and keeps the previous release.

const agent = (id, extra = {}) => ({
  id,
  name: id,
  runtime: "hermes",
  runtimeAgentId: `ap-${id}`,
  ...extra,
});

// A second installation beside the fake one, whose `hermes` is `source`.
function release(fake, name, source) {
  const directory = path.join(path.dirname(fake.runtime.directory), name);
  const bin = path.join(directory, "venv", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const hermesPath = path.join(bin, "hermes");
  fs.writeFileSync(hermesPath, `#!${process.execPath}\n${source}`, { mode: 0o755 });
  const pythonPath = path.join(bin, "python");
  fs.copyFileSync(fake.runtime.pythonPath, pythonPath);
  fs.chmodSync(pythonPath, 0o755);
  return { version: name, directory, hermesPath, pythonPath };
}
// The working gateway of the fake installation, as a release of its own.
const working = (fake) =>
  fs.readFileSync(fake.runtime.hermesPath, "utf8").split("\n").slice(1).join("\n");

function fixture(t, { agents, candidate, wait = {} }) {
  const fake = hermesFakeRuntime(t);
  const { dataDir } = fake;
  const paths = hermesPaths(dataDir);
  const selection = path.join(paths.root, "runtime.json");
  writePrivate(selection, fake.runtime);
  const fleet = new HermesFleet({
    dataDir,
    available: () => true,
    // Each start runs the selected installation, as hermes-install.js selects it.
    runtime: async () => readJSON(selection),
    stopTimeoutMs: 3000,
    backoff: { initialMs: 20, maxMs: 40 },
  });
  t.after(() => fleet.close());
  const supervisor = {};
  attachHermesFleet(supervisor, fleet);
  const services = {
    assistants: {
      runtime: supervisor,
      store: { listAssistants: () => agents },
      ledger: { pending: () => [] },
    },
  };
  const next = candidate(fake);
  const host = hermesUpdateHost(services, { pollMs: 20, ...wait });
  const updates = createHermesUpdates({
    dataDir,
    host: {
      ...host,
      install: async () => next,
      sameInstall: (a, b) => !!a && !!b && a.directory === b.directory,
    },
    maintenance: {
      ...hermesUpdateMaintenance(services, host),
      blockerItems: async () => [],
      blockers: async () => [],
    },
    freeSpace: async () => Number.MAX_SAFE_INTEGER,
  });
  const set = (a) => fleet.runtimeOf(a).host;
  const journal = () => readJSON(path.join(paths.root, "update.json"));
  return { fake, fleet, updates, selection, next, set, journal };
}

test("a Hermes update whose processes die at once rolls back to the previous release", async (t) => {
  const a = agent("a");
  const archived = agent("b", { archivedAt: "2026-11-01T00:00:00Z" });
  const f = fixture(t, {
    agents: [a, archived],
    candidate: (fake) => release(fake, "dying", "process.exit(3);"),
  });
  await f.fleet.start(a);
  assert.equal(f.set(a).ready(), true);
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), (e) => e.code === "UPDATE_ROLLED_BACK");
  const status = f.updates.status();
  assert.equal(status.phase, "rolled_back");
  assert.equal(status.diagnostic, "UPDATE_ROLLED_BACK");
  assert.equal(status.diagnosticStep, "start");
  assert.equal(status.diagnosticCheck, "roster:ap-a");
  assert.equal(status.diagnosticErrorCode, "HERMES_START_FAILED");
  // The previous release is selected, still installed, and runs the agent again.
  assert.equal(readJSON(f.selection).version, f.fake.runtime.version);
  assert.equal(fs.existsSync(f.fake.runtime.hermesPath), true);
  assert.equal(f.set(a).ready(), true);
  assert.equal(f.set(a).version(), f.fake.runtime.version);
  assert.equal(f.set(archived).status().availability, "disabled");
});

test("a rollback whose previous release does not get ready either still ends rolled back", async (t) => {
  const a = agent("a");
  const f = fixture(t, {
    agents: [a],
    candidate: (fake) => release(fake, "dying", "process.exit(3);"),
  });
  await f.fleet.start(a);
  // From now on its gateway exits at every start, on the previous release too.
  f.fake.flag("ap-a", "fake-gateway-exit");
  await f.updates.stage();
  await assert.rejects(f.updates.activate(), (e) => e.code === "UPDATE_ROLLED_BACK");
  // Hermes has no recovery step: the restored release is selected and the set
  // reports its own failure.
  assert.equal(f.updates.status().phase, "rolled_back");
  assert.equal(f.updates.status().recoveryRequired, false);
  assert.equal(readJSON(f.selection).version, f.fake.runtime.version);
  assert.equal(f.set(a).ready(), false);
});

test("a Hermes update commits once the sets are ready, after a first start that died", async (t) => {
  const a = agent("a");
  const f = fixture(t, {
    agents: [a],
    // The first start of the new release exits; the supervisor's restart stays up.
    candidate: (fake) =>
      release(
        fake,
        "flaky",
        `const marker = require("node:path").join(process.env.HERMES_HOME, "fake-second-start");
if (!require("node:fs").existsSync(marker)) { require("node:fs").writeFileSync(marker, ""); process.exit(3); }
${working(fake)}`,
      ),
  });
  await f.fleet.start(a);
  await f.updates.stage();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(readJSON(f.selection).version, "flaky");
  assert.equal(f.set(a).ready(), true);
  assert.equal(f.set(a).version(), "flaky");
});

test("a Hermes update whose sets never get ready rolls back after the bounded wait", async (t) => {
  const a = agent("a");
  const f = fixture(t, {
    agents: [a],
    // Up, but never owning the home: the bridge never reports ready.
    candidate: (fake) => release(fake, "silent", "setInterval(() => {}, 1000);"),
    wait: { readyWaitMs: 400 },
  });
  await f.fleet.start(a);
  await f.updates.stage();
  const started = Date.now();
  await assert.rejects(f.updates.activate(), (e) => e.code === "UPDATE_ROLLED_BACK");
  // Far below the supervisor's own two minutes for one start.
  assert.ok(Date.now() - started < 30000);
  const status = f.updates.status();
  assert.equal(status.phase, "rolled_back");
  assert.equal(status.diagnosticStep, "start");
  assert.equal(status.diagnosticErrorCode, "HERMES_START_TIMEOUT");
  assert.equal(readJSON(f.selection).version, f.fake.runtime.version);
  assert.equal(f.set(a).ready(), true);
});

test("agents that did not run before a Hermes update neither block nor fail it", async (t) => {
  const a = agent("a");
  const broken = agent("c");
  const archived = agent("b", { archivedAt: "2026-11-01T00:00:00Z" });
  const f = fixture(t, {
    agents: [a, broken, archived],
    candidate: (fake) => release(fake, "next", working(fake)),
  });
  // Its gateway exits at every start, on either release.
  fs.mkdirSync(f.fake.home("ap-c"), { recursive: true });
  f.fake.flag("ap-c", "fake-gateway-exit");
  await f.fleet.start(a);
  await assert.rejects(f.fleet.start(broken));
  await f.updates.stage();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(f.set(a).ready(), true);
  assert.equal(f.set(a).version(), "next");
  assert.equal(f.set(broken).ready(), false);
  assert.equal(f.set(archived).status().availability, "disabled");
});

test("a Hermes update without a running agent commits", async (t) => {
  const f = fixture(t, {
    agents: [],
    candidate: (fake) => release(fake, "next", working(fake)),
  });
  await f.updates.stage();
  await f.updates.activate();
  assert.equal(f.updates.status().phase, "complete");
  assert.equal(readJSON(f.selection).version, "next");
});

test("a set that ends between its start and the check fails the validation", async (t) => {
  const a = agent("a");
  const f = fixture(t, {
    agents: [a],
    candidate: (fake) => release(fake, "next", working(fake)),
  });
  await f.fleet.start(a);
  const services = {
    assistants: {
      runtime: {},
      store: { listAssistants: () => [a] },
    },
  };
  attachHermesFleet(services.assistants.runtime, f.fleet);
  const host = hermesUpdateHost(services, { pollMs: 20 });
  const maintenance = hermesUpdateMaintenance(services, host);
  await host.stop();
  await host.start();
  await maintenance.validate();
  const [gateway] = f.fleet.sets.get("ap-a").supervisor.pids();
  process.kill(gateway, "SIGKILL");
  await eventually(() => !f.set(a).ready(), 5000, "the set's end");
  await assert.rejects(maintenance.validate(), (e) => {
    assert.equal(e.code, "HERMES_UPDATE_VALIDATION_FAILED");
    assert.equal(e.check, "roster:ap-a");
    return true;
  });
});
