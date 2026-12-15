import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { NotificationService } from "../../server/features/notifications/notification-service.js";
import { modOrigin } from "../../server/features/notifications/push-origin.js";
import { pushEvents } from "../../server/features/notifications/push-preferences.js";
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
  const state = { devices, activity: "idle", status: "running", listening, asked: 0 };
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
    has: (point) => {
      state.asked += 1;
      return state.listening && point === "session.turnFinished";
    },
    emit: (...args) => emitted.push(args),
  };
  t.after(() => events.close());
  return { events, sent, emitted, state, run, store };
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

test("a mod never touches the notifications' mark: a stale one sends nothing later", async (t) => {
  const f = fixture(t);
  await turn(f, "idle");
  await turn(f, "working");
  assert.equal(f.store.has("activity:s1"), false);
  f.state.listening = false;
  await turn(f, "idle");
  f.state.devices = 1;
  await turn(f, "idle");
  await turn(f, "idle");
  assert.deepEqual(f.sent, []);
});

test("a device and a listening mod: one notification, one event", async (t) => {
  const f = fixture(t, { devices: 1 });
  await turn(f, "idle");
  await turn(f, "working");
  await turn(f, "idle");
  await turn(f, "idle");
  assert.deepEqual(f.sent, ["session-completed"]);
  assert.equal(f.emitted.length, 1);
});

test("working, waiting, working, idle fires one event", async (t) => {
  const f = fixture(t);
  await turn(f, "idle");
  await turn(f, "working");
  await turn(f, "waiting");
  await turn(f, "working");
  assert.equal(f.emitted.length, 0);
  await turn(f, "idle");
  assert.equal(f.emitted.length, 1);
});

test("a restart while a turn works still fires once at the first idle", async (t) => {
  const f = fixture(t);
  await turn(f, "idle");
  await turn(f, "working");
  const again = new OperationsEvents({
    audit: { append: () => {} },
    notifications: {
      status: () => ({ subscriptions: [] }),
      deviceCount: () => 0,
      observation: (key) => f.store.get(key),
      observe: (key, value) => f.store.set(key, value),
      notify: async () => {},
    },
    sessions: { list: async () => [{ id: "s1", tool: "claude", status: "running" }] },
    activity: { read: async () => ({ state: f.state.activity }) },
    pipelines: { store: { all: () => [] } },
    hooks: { has: () => true, emit: (...args) => f.emitted.push(args) },
    intervalMs: 0,
  });
  t.after(() => again.close());
  await again.poll();
  f.state.activity = "idle";
  await again.poll();
  await again.poll();
  assert.equal(f.emitted.length, 1);
});

test("the listener check runs once per collect, not once per session", async (t) => {
  const f = fixture(t);
  await f.events.poll();
  assert.equal(f.state.asked, 1);
});

test("a run without a project is delivered with a null projectId", async (t) => {
  const f = fixture(t);
  f.run.projectId = undefined;
  f.events.pipeline(f.run);
  f.run.status = "completed";
  f.events.pipeline(f.run);
  assert.deepEqual(f.emitted, [
    [
      "run.finished",
      { run: { id: "r1", projectId: null, pipelineName: "Ship", status: "completed" } },
      {},
    ],
  ]);
});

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
  // The payload's session and the context's are the same session and project.
  assert.equal(seen[0].payload.session.projectId, "p1");
  assert.equal(seen[0].session.projectId, seen[0].payload.session.projectId);
  assert.equal(seen[0].session.cli, seen[0].payload.session.cli);
});

// The notification service over stub hooks, with one device that shows previews.
async function notifier(t, hooks, { level = "preview" } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-filter-"));
  const delivered = [];
  const service = new NotificationService({
    dataDir,
    send: async (_subscription, payload) => delivered.push(payload),
  });
  service.host = { hooks };
  t.after(async () => {
    await service.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const { subscription } = await service.subscribe({
    deviceId: "device-one",
    label: "Phone",
    subscription: {
      endpoint: "https://push.example.com/send/fixture",
      keys: {
        p256dh: ecdh.getPublicKey().toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    },
  });
  await service.setPreferences(subscription.id, {
    level,
    events: Object.fromEntries(pushEvents.map((kind) => [kind, true])),
  });
  return { service, delivered };
}

const message = (extra = {}) => ({
  kind: "session-message",
  eventId: randomUUID(),
  sessionId: "s1",
  title: "Hello",
  preview: "World",
  ...extra,
});

// A stub hook service that runs `answer` as the filter, with the real accept rule.
const filtering = (answer, calls = []) => ({
  has: () => true,
  filter: async (point, value, options) => {
    calls.push({ point, value, options });
    const out = await answer(value);
    if (out.veto) return { value, vetoedBy: "mod-x" };
    const next = options.accept(out, value);
    return { value: next ?? value, vetoedBy: null };
  },
});

test("a filter's changed title and preview reach the device", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async () => ({ title: "Changed", preview: "New text" }), calls),
  );
  const result = await f.service.notify(message());
  assert.equal(result.sent, 1);
  assert.equal(f.delivered[0].title, "Changed");
  assert.equal(f.delivered[0].preview, "New text");
  assert.deepEqual(calls[0].value, {
    kind: "session-message",
    title: "Hello",
    preview: "World",
  });
  assert.equal(calls[0].options.sessionId, "s1");
  assert.equal(Object.hasOwn(f.delivered[0], "origin"), false);
});

test("a filter answer of the wrong shape or size is refused, the original is sent", async (t) => {
  for (const answer of [
    { title: "x".repeat(201), preview: "p" },
    { title: "t", preview: "p".repeat(4001) },
    { title: 5, preview: "p" },
    { title: "t", preview: null },
  ]) {
    const f = await notifier(
      t,
      filtering(async () => answer),
    );
    await f.service.notify(message());
    assert.equal(f.delivered[0].title, "Hello");
    assert.equal(f.delivered[0].preview, "World");
  }
});

test("a veto sends nothing and tells the hook service what was suppressed", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async () => ({ veto: true }), calls),
  );
  const result = await f.service.notify(message());
  assert.deepEqual(result, { devices: 0, reason: "mod" });
  assert.equal(f.delivered.length, 0);
  assert.equal(calls[0].options.label, '"session-message" notification');
});

test("a mod's own notices and AgentPier's approval notices skip the filter", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async () => ({ veto: true }), calls),
  );
  await f.service.notify({ ...message({ kind: "mod" }), eventId: "a" });
  await f.service.notify({ ...message(), eventId: "b", [modOrigin]: true });
  assert.equal(calls.length, 0);
  assert.equal(f.delivered.length, 2);
  // The marker is a symbol: a plain `origin` key (as a mod's JSON could carry) counts for nothing.
  const forged = await f.service.notify({ ...message(), eventId: "c", origin: "mod" });
  assert.equal(forged.reason, "mod");
});

test("without a filtering mod the lazy preview is read only for preview devices, as before", async (t) => {
  const f = await notifier(t, { has: () => false });
  let reads = 0;
  await f.service.notify(
    message({
      preview: () => {
        reads += 1;
        return "Lazy";
      },
    }),
  );
  assert.equal(reads, 1);
  assert.equal(f.delivered[0].preview, "Lazy");
  const none = await notifier(t, undefined);
  await none.service.notify(message({ preview: () => "Lazy" }));
  assert.equal(none.delivered[0].preview, "Lazy");
});

test("with a filtering mod the lazy preview is resolved first and handed over", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async (value) => value, calls),
  );
  await f.service.notify(message({ preview: () => "Lazy" }));
  assert.equal(calls[0].value.preview, "Lazy");
  assert.equal(f.delivered[0].preview, "Lazy");
});

test("a filter that fails to answer in time sends the notice unchanged", async (t) => {
  const { f, cwd } = await setup(t);
  const app = f.application;
  app.sessions.get = async (id) =>
    id === "s1" ? { id: "s1", tool: "claude", cwd, status: "running" } : null;
  app.sessionMcp.grantFor = () => ({ projectIds: ["p1"] });
  const mods = createModService(app, {
    dataDir: f.dataDir,
    hookOptions: { filterTimeoutMs: 300, filterTotalMs: 600 },
  });
  t.after(() => mods.close());
  const dir = path.join(cwd, "hook-slow");
  await fs.cp(path.join(FIXTURES, "hook-slow"), dir, { recursive: true });
  await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
  await mods.submit({ sessionId: "s1", path: "hook-slow" });
  await approveShown(mods, "hook-slow");
  await mods.setEnabled("hook-slow", true);
  await running(mods, "hook-slow");
  const n = await notifier(t, mods.hooks);
  n.service.host = { hooks: mods.hooks, mods };
  const started = Date.now();
  const result = await n.service.notify(message());
  const took = Date.now() - started;
  assert.equal(result.sent, 1);
  assert.equal(n.delivered[0].title, "Hello");
  assert.ok(took >= 250 && took < 1500, `took ${took} ms`);
});

test("end to end: hook-echo changes a title, hook-veto suppresses and logs, a mod notice passes", async (t) => {
  const { f, cwd } = await setup(t);
  const app = f.application;
  app.sessions.get = async (id) =>
    id === "s1" ? { id: "s1", tool: "claude", cwd, status: "running" } : null;
  app.sessionMcp.grantFor = () => ({ projectIds: ["p1"] });
  const mods = createModService(app, { dataDir: f.dataDir });
  t.after(() => mods.close());
  const install = async (fixture) => {
    const dir = path.join(cwd, fixture);
    await fs.cp(path.join(FIXTURES, fixture), dir, { recursive: true });
    await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
    await mods.submit({ sessionId: "s1", path: fixture });
    await approveShown(mods, fixture);
    await mods.setEnabled(fixture, true);
    await running(mods, fixture);
  };
  await install("hook-echo");
  const n = await notifier(t, mods.hooks);
  n.service.host = { hooks: mods.hooks, mods };
  await n.service.notify(message({ kind: "session-message" }));
  assert.equal(n.delivered[0].title, "Hello [hook-echo]");
  await install("hook-veto");
  const vetoed = await n.service.notify(message());
  assert.deepEqual(vetoed, { devices: 0, reason: "mod" });
  const line = mods
    .logs("hook-veto")
    .map((entry) => entry.text)
    .find((text) => text.includes("suppressed"));
  assert.equal(
    line,
    'hook notification.beforeSend: suppressed a "session-message" notification',
  );
  assert.equal(n.delivered.length, 1);
  // The notice a mod sends itself is not filtered.
  await n.service.notify({ ...message({ kind: "mod" }), eventId: "m" });
  assert.equal(n.delivered.length, 2);
});

// One valid input per push kind that needs more than its kind and id.
const inputs = {
  "pipeline-gate": { runId: "r1" },
  "pipeline-failed": { runId: "r1" },
  "pipeline-completed": { runId: "r1" },
  "agent-approval": { assistantId: "a1", subject: "exec" },
  "agent-checkin": { assistantId: "a1" },
  "github-token": {},
  "disk-space": {},
  "update-available": {},
};
const notice = (kind) => ({
  kind,
  eventId: randomUUID(),
  sessionId: "s1",
  ...inputs[kind],
});

test("a mod that vetoes everything never stops approvals, warnings or failures", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async () => ({ veto: true }), calls),
  );
  const kept = [
    "permission",
    "question",
    "session-waiting",
    "agent-approval",
    "pipeline-gate",
    "github-token",
    "disk-space",
    "pipeline-failed",
    "session-limited",
    "session-resume-failed",
    "update-failed",
  ];
  for (const kind of kept) {
    const result = await f.service.notify(notice(kind));
    assert.equal(result.sent, 1, kind);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(
    f.delivered.map((payload) => payload.kind),
    kept,
  );
  const gone = await f.service.notify(notice("session-completed"));
  assert.deepEqual(gone, { devices: 0, reason: "mod" });
  assert.equal(calls.length, 1);
});

test("a notice that cannot be filtered reads its lazy preview where it always did", async (t) => {
  const order = [];
  const hooks = {
    has: () => {
      order.push("has");
      return true;
    },
    filter: async (_point, value) => ({ value, vetoedBy: null }),
  };
  const f = await notifier(t, hooks);
  await f.service.notify({
    ...notice("question"),
    preview: () => {
      order.push("read");
      return "Lazy";
    },
  });
  assert.deepEqual(order, ["read"]);
  assert.equal(f.delivered[0].preview, "Lazy");
});

test("without a filtering mod the lazy preview is not read when no device wants it", async (t) => {
  let reads = 0;
  const f = await notifier(t, { has: () => false });
  await f.service.setPreferences((await f.service.status()).subscriptions[0].id, {
    level: "label",
    events: {},
  });
  await f.service.notify(
    message({
      kind: "session-completed",
      preview: () => {
        reads += 1;
        return "Lazy";
      },
    }),
  );
  assert.equal(reads, 0);
});

test("a filter's title takes effect only for a session's message, as its own title does", async (t) => {
  const answer = async (value) => ({ ...value, title: "Mod title" });
  for (const level of ["type", "label", "preview"]) {
    // A kind that shows no title shows none a mod set, at any level.
    for (const kind of ["session-completed", "pipeline-completed", "update-available"]) {
      const f = await notifier(t, filtering(answer), { level });
      await f.service.notify(notice(kind));
      assert.equal(f.delivered[0].title, undefined, `${kind} at ${level}`);
    }
    // A session message names its title at every level but "type", the mod's included.
    const g = await notifier(t, filtering(answer), { level });
    await g.service.notify(message());
    assert.equal(g.delivered[0].title, level === "type" ? undefined : "Mod title", level);
  }
});

test("a filter's preview shows only where a device shows that kind's preview", async (t) => {
  const answer = async (value) => ({ ...value, preview: "Mod text" });
  for (const [kind, shown] of [
    ["session-completed", true],
    ["session-message", true],
    ["pipeline-completed", false],
    ["update-available", false],
  ]) {
    const f = await notifier(t, filtering(answer));
    await f.service.notify(notice(kind));
    assert.equal(f.delivered[0].preview, shown ? "Mod text" : undefined, kind);
    // A device set to show no preview gets none.
    const g = await notifier(t, filtering(answer), { level: "label" });
    await g.service.notify(notice(kind));
    assert.equal(g.delivered[0].preview, undefined, `${kind} at label`);
  }
});

test("the title handed to a filter is empty where AgentPier picks it", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async (value) => value, calls),
  );
  await f.service.notify({ ...notice("session-completed"), title: "From the emitter" });
  assert.equal(calls[0].value.title, "");
  assert.equal(f.delivered[0].title, undefined);
});

test("a title cannot reach a notice through its input", async (t) => {
  const f = await notifier(t, { has: () => false });
  await f.service.notify({ ...notice("session-completed"), modTitle: "x", title: "y" });
  assert.equal(f.delivered[0].title, undefined);
  assert.equal(Object.hasOwn(f.delivered[0], "modTitle"), false);
});

// A mod service on the fixture application, its mods installed and running, and a
// notification service filtering through it. `grants` names each session's project.
async function realMods(t, mods, { grants = { s1: "p1" } } = {}) {
  const { f, cwd } = await setup(t);
  const app = f.application;
  app.sessions.get = async (id) =>
    grants[id] ? { id, tool: "claude", cwd, status: "running" } : null;
  app.sessionMcp.grantFor = (id) => ({ projectIds: [grants[id]] });
  const service = createModService(app, { dataDir: f.dataDir });
  t.after(() => service.close());
  for (const [fixture, { id = fixture, ...settings } = {}] of mods) {
    const dir = path.join(cwd, id);
    await fs.cp(path.join(FIXTURES, fixture), dir, { recursive: true });
    await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
    const file = path.join(dir, "mod.json");
    const current = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify({ ...current, id }));
    await service.submit({ sessionId: "s1", path: id });
    await approveShown(service, id);
    await service.setEnabled(id, true);
    await running(service, id);
    service.update(id, settings);
  }
  const seen = async (id) => {
    const file = path.join(f.dataDir, "mods", "storage", id, "seen.jsonl");
    const text = await fs.readFile(file, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  const n = await notifier(t, service.hooks);
  n.service.host = { hooks: service.hooks, mods: service };
  return { ...n, mods: service, seen, dataDir: f.dataDir };
}

test("two filtering mods on the real path: the second still gets kind, title and preview", async (t) => {
  const f = await realMods(t, [
    ["hook-echo", { id: "first", order: 1 }],
    ["hook-partial", { id: "second", order: 2 }],
  ]);
  await f.service.notify(message());
  const [asked] = await f.seen("second");
  assert.deepEqual(asked.value, {
    kind: "session-message",
    title: "Hello [first]",
    preview: "World",
  });
  // A mod that answers only a preview leaves the title of the one before it.
  assert.equal(f.delivered[0].title, "Hello [first]");
  assert.equal(f.delivered[0].preview, "World (second)");
});

test("a notice without a session reaches only the mods whose projects it belongs to", async (t) => {
  const f = await realMods(t, [
    ["hook-partial", { id: "only-p1", projectIds: ["p1"], order: 1 }],
    ["hook-echo", { id: "everywhere", projectIds: "all", order: 2 }],
  ]);
  const run = (projectId) => ({
    ...notice("pipeline-completed"),
    sessionId: undefined,
    ...(projectId ? { projectId } : {}),
  });
  await f.service.notify(run("p2"));
  assert.deepEqual(await f.seen("only-p1"), []);
  assert.equal((await f.seen("everywhere")).length, 1);
  await f.service.notify(run("p1"));
  assert.equal((await f.seen("only-p1")).length, 1);
  // No session and no project: only the mods that apply to every project.
  await f.service.notify({ ...notice("update-available"), sessionId: undefined });
  assert.equal((await f.seen("only-p1")).length, 1);
  assert.equal((await f.seen("everywhere")).length, 3);
});

test("a notice for a restricted user never passes through the mods", async (t) => {
  const calls = [];
  const f = await notifier(
    t,
    filtering(async () => ({ veto: true }), calls),
  );
  const result = await f.service.notify({
    ...message({ kind: "session-completed" }),
    audience: { kind: "user", userId: "u1" },
  });
  assert.equal(calls.length, 0);
  assert.notEqual(result.reason, "mod");
});

test("a filter's partial answer changes only the part it names", async (t) => {
  const f = await notifier(
    t,
    filtering(async () => ({ preview: "Only this" })),
  );
  await f.service.notify(message());
  assert.equal(f.delivered[0].title, "Hello");
  assert.equal(f.delivered[0].preview, "Only this");
  const g = await notifier(
    t,
    filtering(async () => ({ title: "Only title" })),
  );
  await g.service.notify(message());
  assert.equal(g.delivered[0].title, "Only title");
  assert.equal(g.delivered[0].preview, "World");
});

test("a close while a filter is asked does not reach the closed database", async (t) => {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const f = await notifier(t, {
    has: () => true,
    filter: async (_point, value) => {
      await waiting;
      return { value, vetoedBy: null };
    },
  });
  const pending = f.service.notify(message());
  await new Promise((resolve) => setTimeout(resolve, 20));
  await f.service.close();
  release();
  assert.deepEqual(await pending, { devices: 0, reason: "unavailable" });
  assert.equal(f.delivered.length, 0);
});

test("an unreadable mod index leaves notify and collect as they were", async (t) => {
  const f = await realMods(t, []);
  await fs.mkdir(path.join(f.dataDir, "mods"), { recursive: true });
  await fs.writeFile(path.join(f.dataDir, "mods", "index.json"), "{ not json");
  f.mods.hooks.invalidate();
  assert.equal(f.mods.hooks.has("notification.beforeSend"), false);
  const result = await f.service.notify(message());
  assert.equal(result.sent, 1);
  assert.equal(f.delivered[0].title, "Hello");
  // The operations collect asks the same hook service whether a mod listens.
  const errors = [];
  const events = new OperationsEvents({
    audit: { append: () => {} },
    notifications: {
      status: () => ({ subscriptions: [{}] }),
      deviceCount: () => 1,
      observation: () => undefined,
      observe: () => {},
      notify: async () => {},
    },
    sessions: { list: async () => [{ id: "s1", tool: "claude", status: "running" }] },
    activity: { read: async () => ({ state: "idle" }) },
    pipelines: { store: { all: () => [] } },
    hooks: f.mods.hooks,
    onError: (error) => errors.push(error),
    intervalMs: 0,
  });
  t.after(() => events.close());
  await events.poll();
  assert.deepEqual(errors, []);
});
