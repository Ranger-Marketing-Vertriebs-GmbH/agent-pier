import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { OperationsEvents } from "../../server/application/operations-events.js";
import { createModService } from "../../server/features/mods/mod-service.js";
import { approveShown, running, setup, until } from "../helpers/mods.js";

const FIXTURES = new URL("../fixtures/mods/", import.meta.url).pathname;
const CLIENT = new URL(
  "../../server/features/mods/client/agentpier-mod.mjs",
  import.meta.url,
).pathname;

// Operations events over stubs: `devices` registered push devices, a stub hook service.
function fixture(t, { devices = 0, listening = true } = {}) {
  const sent = [];
  const emitted = [];
  const store = new Map();
  const state = { devices, activity: "idle", status: "running", listening };
  const session = { id: "s1", tool: "claude", name: "Work", status: "running" };
  const run = { id: "r1", projectId: "p1", pipelineName: "Ship", status: "running" };
  const services = {
    audit: { append: () => {} },
    notifications: {
      status: () => ({ subscriptions: state.devices ? [{}] : [] }),
      deviceCount: () => state.devices,
      observation: (key) => store.get(key),
      observe: (key, value) => store.set(key, value),
      notify: async (value) => sent.push(value.kind),
    },
    sessions: { list: async () => [{ ...session, status: state.status }] },
    activity: { read: async () => ({ state: state.activity }) },
    pipelines: { store: { all: () => [run] } },
    sessionMcp: { grantFor: () => ({ projectIds: ["p1"] }) },
    intervalMs: 0,
  };
  const events = new OperationsEvents(services);
  // Late: the hook service appears after the events were built.
  services.hooks = {
    has: (point) => state.listening && point === "session.turnFinished",
    emit: (...args) => emitted.push(args),
  };
  t.after(() => events.close());
  return { events, sent, emitted, state, run };
}

const turn = async ({ events, state }, to) => {
  state.activity = to;
  await events.poll();
};

for (const devices of [0, 1]) {
  test(`session.turnFinished fires once per working -> idle turn (${devices} devices)`, async (t) => {
    const f = fixture(t, { devices });
    await turn(f, "idle");
    await turn(f, "idle");
    assert.equal(f.emitted.length, 0);
    await turn(f, "working");
    assert.equal(f.emitted.length, 0);
    await turn(f, "idle");
    await turn(f, "idle");
    assert.deepEqual(f.emitted, [
      [
        "session.turnFinished",
        { session: { id: "s1", cli: "claude", projectId: "p1", name: "Work" } },
        { sessionId: "s1" },
      ],
    ]);
    // Notifications are exactly as before: only with a device.
    assert.deepEqual(f.sent, devices ? ["session-completed"] : []);
    await turn(f, "working");
    await turn(f, "idle");
    assert.equal(f.emitted.length, 2);
  });
}

test("a session that stops mid-turn fires nothing; no listener means no tracking", async (t) => {
  const f = fixture(t);
  await turn(f, "working");
  f.state.status = "stopped";
  await turn(f, "idle");
  assert.equal(f.emitted.length, 0);
  const quiet = fixture(t, { listening: false });
  await turn(quiet, "working");
  await turn(quiet, "idle");
  assert.equal(quiet.emitted.length, 0);
  assert.equal(quiet.sent.length, 0);
});

test("a pushed turn start is remembered without a device when a mod listens", async (t) => {
  const f = fixture(t);
  f.events.nativeActivity("s1", "UserPromptSubmit");
  await f.events.again;
  await turn(f, "idle");
  assert.equal(f.emitted.length, 1);
});

for (const status of ["completed", "failed", "cancelled"])
  test(`run.finished fires once for a ${status} run`, async (t) => {
    const f = fixture(t);
    f.events.pipeline(f.run);
    f.run.status = status;
    f.events.pipeline(f.run);
    f.events.pipeline(f.run);
    const runs = f.emitted.filter(([point]) => point === "run.finished");
    assert.deepEqual(runs, [
      [
        "run.finished",
        { run: { id: "r1", projectId: "p1", pipelineName: "Ship", status } },
        { projectId: "p1" },
      ],
    ]);
  });

test("a gate or a running run fires no run.finished", async (t) => {
  const f = fixture(t);
  f.events.pipeline(f.run);
  f.run.status = "awaiting-human";
  f.events.pipeline(f.run);
  assert.equal(f.emitted.length, 0);
});

test("end to end: an owner session's turn reaches a mod, a stage session's does not", async (t) => {
  const { f, cwd } = await setup(t);
  const app = f.application;
  const SESSIONS = {
    s1: { id: "s1", tool: "claude", status: "running" },
    stage: { id: "stage", tool: "claude", pipeline: "p", status: "running" },
  };
  app.sessions.get = async (id) => (SESSIONS[id] ? { ...SESSIONS[id], cwd } : null);
  app.sessionMcp.grantFor = () => ({ projectIds: ["p1"] });
  const mods = createModService(app, { dataDir: f.dataDir });
  t.after(() => mods.close());
  const dir = path.join(cwd, "hook-echo");
  await fs.cp(path.join(FIXTURES, "hook-echo"), dir, { recursive: true });
  await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
  await mods.submit({ sessionId: "s1", path: "hook-echo" });
  await approveShown(mods, "hook-echo");
  await mods.setEnabled("hook-echo", true);
  await running(mods, "hook-echo");

  let activity = "idle";
  const listed = Object.values(SESSIONS).map((s) => ({ ...s, cwd }));
  const store = new Map();
  const events = new OperationsEvents({
    audit: { append: () => {} },
    notifications: {
      status: () => ({ subscriptions: [] }),
      deviceCount: () => 0,
      observation: (key) => store.get(key),
      observe: (key, value) => store.set(key, value),
      notify: async () => {},
    },
    sessions: { list: async () => listed },
    activity: { read: async () => ({ state: activity }) },
    pipelines: { store: { all: () => [] } },
    sessionMcp: app.sessionMcp,
    hooks: mods.hooks,
    intervalMs: 0,
  });
  t.after(() => events.close());
  await events.poll();
  activity = "working";
  await events.poll();
  activity = "idle";
  await events.poll();
  const file = path.join(f.dataDir, "mods", "storage", "hook-echo", "seen.jsonl");
  const seen = await until(async () => {
    const lines = (await fs.readFile(file, "utf8").catch(() => "")).split("\n");
    const rows = lines.filter(Boolean).map((line) => JSON.parse(line));
    return rows.length ? rows : null;
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const after = (await fs.readFile(file, "utf8")).split("\n").filter(Boolean);
  assert.equal(after.length, 1);
  assert.equal(seen[0].payload.session.id, "s1");
  assert.equal(seen[0].session.id, "s1");
});
