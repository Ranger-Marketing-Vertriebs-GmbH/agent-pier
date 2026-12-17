import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModHostApi } from "../../server/features/mods/mod-host-api.js";
import { launchDefaults } from "../../server/features/assistants/coding-sessions/session-options.js";

const ALL = ["notify", "sessions.read", "sessions.send", "sessions.start", "storage"];

function setup({ permissions = ALL, revision = "rev1", startLimitPerHour = 6 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mod-host-"));
  const record = {
    id: "demo",
    revision,
    manifest: { id: "demo", name: "Demo", permissions },
    startLimitPerHour,
  };
  const store = {
    get: () => record,
    storageDir: (id) => path.join(dir, "storage", id),
  };
  const sessions = new Map([
    [
      "run",
      {
        id: "run",
        name: "Runner",
        tool: "claude",
        accountId: "a1",
        cwd: "/w/a",
        status: "running",
      },
    ],
    [
      "stop",
      {
        id: "stop",
        name: "Stopper",
        tool: "codex",
        accountId: "a2",
        cwd: "/w/b",
        status: "stopped",
      },
    ],
  ]);
  const calls = { notify: [], send: [], reload: [], launch: [] };
  const clock = { at: 1_000_000 };
  const services = {
    sessions: {
      list: async () => [...sessions.values()],
      get: async (id) => {
        if (!sessions.has(id)) throw Object.assign(new Error("no"), { status: 404 });
        return sessions.get(id);
      },
    },
    sessionMcp: {
      grantFor: (id) => (id === "run" ? { projectIds: ["p1", "p2"] } : null),
    },
    notifications: {
      notify: async (event) => {
        calls.notify.push(event);
        return { sent: 1 };
      },
    },
    chatDelivery: {
      send: async (id, body) => {
        calls.send.push({ id, ...body });
        return { status: "delivered" };
      },
    },
    reload: {
      request: async (id, body) => {
        calls.reload.push({ id, ...body });
        sessions.get(id).status = "running";
        return { state: "completed" };
      },
      status: async () => ({ state: "completed" }),
    },
    memory: { project: (id) => ({ id, name: "Shop", cwd: `/projects/${id}` }) },
    launch: async (body) => {
      calls.launch.push(body);
      const session = { id: "new1", ...body, status: "running" };
      sessions.set("new1", session);
      return session;
    },
  };
  const api = createModHostApi(services, { store, now: () => clock.at, pollMs: 0 });
  return { api, services, calls, clock, dir, sessions, record, store };
}
const rejects = (promise, code, status) =>
  assert.rejects(promise, (error) => error.code === code && error.status === status);

test("every method is refused without its permission, and without an active revision", async () => {
  const cases = [
    ["notify.send", { title: "x" }],
    ["sessions.list", {}],
    ["sessions.send", { sessionId: "run", text: "hi" }],
    ["sessions.start", { sessionId: "run", text: "hi" }],
    ["storage.get", { key: "k" }],
    ["storage.set", { key: "k", value: 1 }],
    ["storage.delete", { key: "k" }],
    ["storage.list", {}],
  ];
  const { api } = setup({ permissions: [] });
  for (const [method, params] of cases)
    await rejects(api.handle("demo", method, params), "MOD_PERMISSION", 403);
  const needed = {
    "notify.send": "notify",
    "sessions.list": "sessions.read",
    "sessions.send": "sessions.send",
    "sessions.start": "sessions.start",
  };
  for (const [method, params] of cases) {
    const permission = needed[method] ?? "storage";
    const others = setup({ permissions: ALL.filter((name) => name !== permission) });
    await rejects(others.api.handle("demo", method, params), "MOD_PERMISSION", 403);
  }
  const draft = setup({ revision: null });
  await rejects(draft.api.handle("demo", "storage.list", {}), "MOD_PERMISSION", 403);
});

test("an unknown method and invalid parameters are refused", async () => {
  const { api } = setup();
  await rejects(api.handle("demo", "shell.run", {}), "MOD_METHOD_UNKNOWN", 404);
  await rejects(
    api.handle("demo", "notify.send", { title: "" }),
    "MOD_PARAMS_INVALID",
    400,
  );
  await rejects(
    api.handle("demo", "notify.send", { title: "x", extra: 1 }),
    "MOD_PARAMS_INVALID",
    400,
  );
  await rejects(
    api.handle("demo", "sessions.start", { text: "hi" }),
    "MOD_PARAMS_INVALID",
    400,
  );
  await rejects(
    api.handle("demo", "sessions.send", { sessionId: "run", text: "x".repeat(32001) }),
    "MOD_PARAMS_INVALID",
    400,
  );
});

test("notify.send reaches the owner and is limited to 30 per hour", async () => {
  const { api, calls, clock } = setup();
  assert.deepEqual(
    await api.handle("demo", "notify.send", { title: "Hi", message: "m" }),
    {
      sent: true,
    },
  );
  assert.equal(calls.notify[0].kind, "mod");
  assert.equal(calls.notify[0].title, "Hi");
  assert.equal(calls.notify[0].preview, "m");
  // A tap on the notice opens the mod.
  assert.equal(calls.notify[0].modId, "demo");
  for (let i = 1; i < 30; i++) await api.handle("demo", "notify.send", { title: "n" });
  await rejects(api.handle("demo", "notify.send", { title: "n" }), "MOD_RATE_LIMIT", 429);
  clock.at += 3_600_001;
  assert.deepEqual(await api.handle("demo", "notify.send", { title: "n" }), {
    sent: true,
  });
});

test("sessions.list maps sessions with their project", async () => {
  const { api } = setup();
  const list = await api.handle("demo", "sessions.list", {});
  assert.deepEqual(list[0], {
    id: "run",
    name: "Runner",
    cli: "claude",
    projectId: "p1",
    status: "running",
  });
  assert.equal(list[1].projectId, null);
});

test("sessions.send delivers to a running session only", async () => {
  const { api, calls } = setup();
  assert.deepEqual(
    await api.handle("demo", "sessions.send", { sessionId: "run", text: "hello" }),
    { delivered: true },
  );
  assert.equal(calls.send[0].text, "hello");
  assert.equal(calls.send[0].submit, true);
  await rejects(
    api.handle("demo", "sessions.send", { sessionId: "stop", text: "hello" }),
    "MOD_SESSION_NOT_RUNNING",
    409,
  );
  await rejects(
    api.handle("demo", "sessions.send", { sessionId: "nope", text: "hello" }),
    "MOD_SESSION_UNKNOWN",
    404,
  );
});

test("sessions.start delivers, resumes, launches new and falls back to a notification", async () => {
  const { api, calls, services, sessions } = setup();
  assert.deepEqual(
    await api.handle("demo", "sessions.start", { sessionId: "run", text: "a" }),
    {
      sessionId: "run",
      started: "delivered",
      delivered: true,
    },
  );
  assert.equal(calls.reload.length, 0);

  assert.deepEqual(
    await api.handle("demo", "sessions.start", { sessionId: "stop", text: "b" }),
    {
      sessionId: "stop",
      started: "resumed",
      delivered: true,
    },
  );
  assert.equal(calls.reload[0].mode, "now");
  assert.equal(calls.send.at(-1).text, "b");

  assert.deepEqual(
    await api.handle("demo", "sessions.start", {
      projectId: "p9",
      cli: "codex",
      text: "c",
    }),
    { sessionId: "new1", started: "new", delivered: true },
  );
  assert.equal(calls.launch[0].cwd, "/projects/p9");
  assert.equal(calls.launch[0].tool, "codex");
  assert.equal(calls.send.at(-1).id, "new1");

  // A session that cannot be resumed continues as a new one in the same place.
  sessions.get("stop").status = "stopped";
  services.reload.request = async () => {
    throw new Error("not eligible");
  };
  const again = await api.handle("demo", "sessions.start", {
    sessionId: "stop",
    text: "d",
  });
  assert.equal(again.started, "new");
  assert.deepEqual(calls.launch.at(-1), {
    cwd: "/w/b",
    accountId: "a2",
    tool: "codex",
    name: "Stopper",
    agentbus: true,
    agentpierTools: false,
  });

  services.launch = async () => {
    throw new Error("boom");
  };
  assert.deepEqual(
    await api.handle("demo", "sessions.start", { projectId: "p9", text: "e" }),
    { sessionId: null, started: "notified", delivered: false },
  );
  assert.equal(calls.notify.at(-1).preview, "e");
  assert.equal(calls.notify.at(-1).kind, "mod");
  assert.equal(calls.notify.at(-1).modId, "demo");
});

test("sessions.start notifies at the 7th start in an hour; deliveries do not count", async () => {
  const { api, calls, clock } = setup();
  for (let i = 0; i < 10; i++)
    await api.handle("demo", "sessions.start", { sessionId: "run", text: "x" });
  assert.equal(calls.launch.length, 0);
  for (let i = 0; i < 6; i++)
    assert.equal(
      (await api.handle("demo", "sessions.start", { projectId: "p", text: "n" })).started,
      "new",
    );
  assert.deepEqual(
    await api.handle("demo", "sessions.start", { projectId: "p", text: "n" }),
    {
      sessionId: null,
      started: "notified",
      delivered: false,
    },
  );
  assert.equal(calls.launch.length, 6);
  // The fallback notice counts against the notify window of 30 per hour.
  for (let i = 0; i < 29; i++) await api.handle("demo", "notify.send", { title: "t" });
  await rejects(api.handle("demo", "notify.send", { title: "t" }), "MOD_RATE_LIMIT", 429);
  clock.at += 3_600_001;
  assert.equal(
    (await api.handle("demo", "sessions.start", { projectId: "p", text: "n" })).started,
    "new",
  );
});

test("the start limit is the owner's setting of the mod", async () => {
  const { api } = setup({ startLimitPerHour: 1 });
  assert.equal(
    (await api.handle("demo", "sessions.start", { projectId: "p", text: "n" })).started,
    "new",
  );
  assert.equal(
    (await api.handle("demo", "sessions.start", { projectId: "p", text: "n" })).started,
    "notified",
  );
});

test("storage keeps values in kv.json, across API instances", async () => {
  const { api, services, store, dir } = setup();
  assert.deepEqual(await api.handle("demo", "storage.get", { key: "a" }), {
    value: null,
  });
  await api.handle("demo", "storage.set", { key: "a", value: { n: [1, 2] } });
  await api.handle("demo", "storage.set", { key: "__proto__", value: 5 });
  assert.deepEqual((await api.handle("demo", "storage.list", {})).keys.sort(), [
    "__proto__",
    "a",
  ]);
  const again = createModHostApi(services, { store });
  assert.deepEqual(await again.handle("demo", "storage.get", { key: "a" }), {
    value: { n: [1, 2] },
  });
  assert.deepEqual(await again.handle("demo", "storage.delete", { key: "a" }), {
    deleted: true,
  });
  assert.deepEqual(await again.handle("demo", "storage.delete", { key: "a" }), {
    deleted: false,
  });
  assert.ok(fs.existsSync(path.join(dir, "storage", "demo", "kv.json")));
});

test("storage limits: key, value and file size", async () => {
  const { api } = setup();
  await rejects(
    api.handle("demo", "storage.set", { key: "k".repeat(201), value: 1 }),
    "MOD_PARAMS_INVALID",
    400,
  );
  await rejects(
    api.handle("demo", "storage.set", { key: "big", value: "x".repeat(256 * 1024) }),
    "MOD_STORAGE_LIMIT",
    413,
  );
  await api.handle("demo", "storage.set", { key: "ok", value: "x".repeat(200 * 1024) });
  // 16 MiB of 200 KiB values is about 82 keys.
  let error;
  for (let i = 0; i < 100 && !error; i++)
    error = await api
      .handle("demo", "storage.set", { key: `k${i}`, value: "x".repeat(200 * 1024) })
      .then(
        () => null,
        (e) => e,
      );
  assert.equal(error?.code, "MOD_STORAGE_LIMIT");
  assert.equal(error.status, 413);
});

test("cli must be a registered coding CLI: shell and unknown ids are refused before any launch", async () => {
  const { api, calls } = setup();
  for (const cli of ["shell", "bash", ""])
    await rejects(
      api.handle("demo", "sessions.start", { projectId: "p", cli, text: "rm -rf" }),
      "MOD_PARAMS_INVALID",
      400,
    );
  assert.equal(calls.launch.length, 0);
  assert.equal(calls.send.length, 0);
});

test("without cli the launch uses a registered coding CLI", async () => {
  const { api, calls } = setup();
  await api.handle("demo", "sessions.start", { projectId: "p", text: "go" });
  assert.ok(["claude", "codex", "opencode"].includes(calls.launch[0].tool));
});

test("only the owner's interactive coding sessions are visible to a mod", async () => {
  const { api, calls, sessions } = setup();
  const base = { tool: "claude", accountId: "a", cwd: "/w", status: "running" };
  sessions.set("pipe", { ...base, id: "pipe", name: "P", pipeline: { runId: "r" } });
  sessions.set("login", { ...base, id: "login", name: "L", purpose: "login" });
  sessions.set("agent", {
    ...base,
    id: "agent",
    name: "A",
    startedBy: { kind: "agent", assistantId: "a1", name: "Bot" },
  });
  sessions.set("shell", { ...base, id: "shell", name: "S", tool: "shell" });
  sessions.set("user", { ...base, id: "user", name: "U", userId: "u1" });
  const ids = (await api.handle("demo", "sessions.list", {})).map((s) => s.id);
  assert.deepEqual(ids.sort(), ["run", "stop"]);
  for (const id of ["pipe", "login", "agent", "shell", "user"]) {
    await rejects(
      api.handle("demo", "sessions.send", { sessionId: id, text: "x" }),
      "MOD_SESSION_UNKNOWN",
      404,
    );
    // Like a missing session: with no project there is nothing to start.
    assert.deepEqual(
      await api.handle("demo", "sessions.start", { sessionId: id, text: "x" }),
      { sessionId: null, started: "notified", delivered: false },
    );
  }
  assert.equal(calls.send.length, 0);
  assert.equal(calls.reload.length, 0);
  assert.equal(calls.launch.length, 0);
  // With a project it starts a new session in that project, never in the hidden one.
  await api.handle("demo", "sessions.start", {
    sessionId: "pipe",
    projectId: "p",
    text: "x",
  });
  assert.equal(calls.launch[0].cwd, "/projects/p");
  assert.equal(calls.launch[0].accountId, undefined);
});

test("a failed delivery after a launch reports the real session and uses one slot", async () => {
  const { api, calls, services } = setup({ startLimitPerHour: 2 });
  services.chatDelivery.send = async () => {
    throw new Error("down");
  };
  const result = await api.handle("demo", "sessions.start", {
    projectId: "p",
    text: "t",
  });
  assert.deepEqual(result, { sessionId: "new1", started: "new", delivered: false });
  assert.equal(calls.notify.at(-1).preview, "t");
  assert.equal(calls.launch.length, 1);
  await api.handle("demo", "sessions.start", { projectId: "p", text: "t" });
  assert.equal(calls.launch.length, 2);
  assert.equal(
    (await api.handle("demo", "sessions.start", { projectId: "p", text: "t" })).started,
    "notified",
  );
});

test("a missing or invalid startLimitPerHour limits at 6", async () => {
  for (const value of [undefined, 0, -1, 1.5, "9"]) {
    const { api, calls, record } = setup();
    record.startLimitPerHour = value;
    for (let i = 0; i < 8; i++)
      await api.handle("demo", "sessions.start", { projectId: "p", text: "t" });
    assert.equal(calls.launch.length, 6, String(value));
  }
});

test("resume does not hang on a frozen clock while the reload stays active", async () => {
  const { api, services, calls } = setup();
  services.reload.request = async () => ({ state: "reloading" });
  services.reload.status = async () => ({ state: "reloading" });
  const started = await api.handle("demo", "sessions.start", {
    sessionId: "stop",
    text: "t",
  });
  assert.equal(started.started, "new");
  assert.equal(calls.launch.length, 1);
});

test("sessions.start fallback notices share the notify window of 30 per hour", async () => {
  const { api, calls, clock } = setup({ permissions: ["sessions.start"] });
  const results = [];
  for (let i = 0; i < 500; i++)
    results.push(
      await api.handle("demo", "sessions.start", { sessionId: "nope", text: "x" }),
    );
  assert.equal(calls.notify.length, 30);
  assert.deepEqual(results[0], {
    sessionId: null,
    started: "notified",
    delivered: false,
  });
  assert.deepEqual(results[30], {
    sessionId: null,
    started: "notified",
    delivered: false,
    notified: false,
  });
  clock.at += 3_600_001;
  await api.handle("demo", "sessions.start", { sessionId: "nope", text: "x" });
  assert.equal(calls.notify.length, 31);
});

test("a replacement keeps the sandbox, launch mode, AgentBus and tools, without mods:author", async () => {
  const { api, calls, services, sessions } = setup();
  services.reload.request = async () => {
    throw new Error("not eligible");
  };
  const selection = {
    scopes: ["catalog:read", "mods:author"],
    currentProject: true,
    projectIds: [],
    accountIds: [],
    connectionIds: [],
  };
  Object.assign(sessions.get("stop"), {
    sandbox: { profile: "agentpier-strict" },
    launchMode: "plan",
    agentbus: { enabled: false },
    agentpierTools: { enabled: true, generation: "g", selection },
  });
  await api.handle("demo", "sessions.start", { sessionId: "stop", text: "x" });
  assert.deepEqual(calls.launch.at(-1), {
    cwd: "/w/b",
    accountId: "a2",
    tool: "codex",
    name: "Stopper",
    nonoProfile: "agentpier-strict",
    launchMode: "plan",
    agentbus: false,
    agentpierTools: { ...selection, scopes: ["catalog:read"] },
  });
  // Tools granted only for writing mods: none at all.
  sessions.get("stop").status = "stopped";
  sessions.get("stop").agentpierTools.selection = {
    ...selection,
    scopes: ["mods:author"],
  };
  await api.handle("demo", "sessions.start", { sessionId: "stop", text: "x" });
  assert.equal(calls.launch.at(-1).agentpierTools, false);
  // Tools the owner revoked stay off.
  sessions.get("stop").status = "stopped";
  sessions.get("stop").agentpierTools = { enabled: false, selection };
  await api.handle("demo", "sessions.start", { sessionId: "stop", text: "x" });
  assert.equal(calls.launch.at(-1).agentpierTools, false);
});

test("a replacement is never less sandboxed than the session it replaces", async () => {
  const { api, calls, services, sessions } = setup();
  services.reload.request = async () => {
    throw new Error("not eligible");
  };
  for (const profile of ["agentpier-strict", "custom-profile"]) {
    sessions.get("stop").status = "stopped";
    sessions.get("stop").sandbox = { profile };
    await api.handle("demo", "sessions.start", { sessionId: "stop", text: "x" });
    assert.equal(calls.launch.at(-1).nonoProfile, profile);
  }
});

test("a start by project uses the defaults of a launch with untouched options", async () => {
  const { api, calls } = setup();
  await api.handle("demo", "sessions.start", {
    projectId: "p9",
    cli: "codex",
    text: "x",
  });
  assert.deepEqual(calls.launch.at(-1), {
    cwd: "/projects/p9",
    tool: "codex",
    name: "Shop",
    launchMode: launchDefaults.launchMode.codex,
    agentbus: launchDefaults.agentbus,
    agentpierTools: launchDefaults.agentpierTools,
  });
});

test("Autopilot and automatic ticket-sequence sessions are out of a mod's reach", async () => {
  const { api, calls, services, sessions } = setup();
  const base = { tool: "claude", accountId: "a", cwd: "/w", status: "running" };
  const ticket = { source: "github", key: "o/r#1", title: "T", url: "" };
  sessions.set("auto", { ...base, id: "auto", name: "Auto" });
  sessions.set("seq", { ...base, id: "seq", name: "Seq", ticket });
  sessions.set("byhand", { ...base, id: "byhand", name: "By hand", ticket });
  services.autopilot = { sessionOrder: (id) => (id === "auto" ? { id: "o1" } : null) };
  services.ticketSequenceStore = { holdsSession: (id) => id === "seq" };
  const ids = (await api.handle("demo", "sessions.list", {})).map((s) => s.id);
  assert.deepEqual(ids.sort(), ["byhand", "run", "stop"]);
  for (const id of ["auto", "seq"]) {
    await rejects(
      api.handle("demo", "sessions.send", { sessionId: id, text: "x" }),
      "MOD_SESSION_UNKNOWN",
      404,
    );
    assert.equal(
      (await api.handle("demo", "sessions.start", { sessionId: id, text: "x" })).started,
      "notified",
    );
  }
  assert.equal(calls.send.length, 0);
  await api.handle("demo", "sessions.send", { sessionId: "byhand", text: "x" });
  assert.equal(calls.send.length, 1);
});

test("sessions.start passes an explicit launch mode to a new and a replacement launch", async () => {
  const { api, calls, services, sessions } = setup();
  await api.handle("demo", "sessions.start", {
    projectId: "p9",
    cli: "claude",
    launchMode: "bypass",
    text: "x",
  });
  assert.equal(calls.launch.at(-1).launchMode, "bypass");
  services.reload.request = async () => {
    throw new Error("not eligible");
  };
  sessions.get("stop").launchMode = "default";
  await api.handle("demo", "sessions.start", {
    sessionId: "stop",
    launchMode: "yolo",
    text: "x",
  });
  assert.equal(calls.launch.at(-1).launchMode, "yolo");
});

test("sessions.start never changes a running or resumed session's launch mode", async () => {
  const { api, calls } = setup();
  const running = await api.handle("demo", "sessions.start", {
    sessionId: "run",
    launchMode: "bypass",
    text: "x",
  });
  assert.equal(running.started, "delivered");
  const resumed = await api.handle("demo", "sessions.start", {
    sessionId: "stop",
    launchMode: "yolo",
    text: "x",
  });
  assert.equal(resumed.started, "resumed");
  assert.equal(calls.launch.length, 0);
});

test("sessions.start refuses a launch mode the CLI does not offer and names the valid ones", async () => {
  const { api, calls } = setup();
  for (const params of [
    { projectId: "p", cli: "claude", launchMode: "yolo", text: "x" },
    { projectId: "p", cli: "codex", launchMode: "plan", text: "x" },
    { sessionId: "stop", launchMode: "bypass", text: "x" },
  ])
    await assert.rejects(
      api.handle("demo", "sessions.start", params),
      (error) =>
        error.code === "MOD_LAUNCH_MODE_INVALID" &&
        error.status === 400 &&
        /default/.test(error.message),
    );
  await assert.rejects(
    api.handle("demo", "sessions.start", {
      projectId: "p",
      cli: "claude",
      launchMode: "yolo",
      text: "x",
    }),
    /default, auto, bypass/,
  );
  assert.equal(calls.launch.length, 0);
  assert.equal(calls.notify.length, 0);
});

test("a start by project uses the launch mode the owner last selected for the CLI", async () => {
  const { api, calls, services } = setup();
  const remembered = { codex: "default" };
  services.preferences = { lastLaunchMode: (tool) => remembered[tool] ?? null };
  await api.handle("demo", "sessions.start", { projectId: "p", cli: "codex", text: "x" });
  assert.equal(calls.launch.at(-1).launchMode, "default");
  await api.handle("demo", "sessions.start", {
    projectId: "p",
    cli: "claude",
    text: "x",
  });
  assert.equal(calls.launch.at(-1).launchMode, launchDefaults.launchMode.claude);
});

const kvFile = (dir) => path.join(dir, "storage", "demo", "kv.json");
const onDisk = (dir) => JSON.parse(fs.readFileSync(kvFile(dir), "utf8"));

test("storage: a value written is on disk when the call resolves", async () => {
  const { api, dir } = setup();
  await api.handle("demo", "storage.set", { key: "a", value: 1 });
  assert.deepEqual(onDisk(dir), { a: 1 });
  await api.handle("demo", "storage.delete", { key: "a" });
  assert.deepEqual(onDisk(dir), {});
});

test("storage: concurrent writes end with the last value, in memory and on disk", async () => {
  const { api, dir } = setup();
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      api.handle("demo", "storage.set", { key: "n", value: i }),
    ),
  );
  assert.deepEqual(onDisk(dir), { n: 19 });
  assert.deepEqual(await api.handle("demo", "storage.get", { key: "n" }), { value: 19 });
  assert.deepEqual(
    fs.readdirSync(path.dirname(kvFile(dir))).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("storage keeps one copy in memory until the mod is released", async () => {
  const { api, dir } = setup();
  await api.handle("demo", "storage.set", { key: "a", value: 1 });
  // An edit behind a running mod's back is not seen (and not supported) ...
  fs.writeFileSync(kvFile(dir), JSON.stringify({ a: 2 }));
  assert.deepEqual(await api.handle("demo", "storage.get", { key: "a" }), { value: 1 });
  // ... until the copy is dropped, as when the mod stops or its data is deleted.
  await api.releaseStorage("demo");
  assert.deepEqual(await api.handle("demo", "storage.get", { key: "a" }), { value: 2 });
});

test("storage: a refused value leaves the copy unchanged", async () => {
  const { api, dir } = setup();
  for (let i = 0; i < 81; i++)
    await api.handle("demo", "storage.set", {
      key: `k${i}`,
      value: "x".repeat(200 * 1024),
    });
  // Nearly full: a few KiB are left.
  await api.handle("demo", "storage.set", { key: "pad", value: "p".repeat(180 * 1024) });
  const before = fs.readFileSync(kvFile(dir), "utf8");
  await rejects(
    api.handle("demo", "storage.set", { key: "k0", value: "y".repeat(210 * 1024) }),
    "MOD_STORAGE_LIMIT",
    413,
  );
  await rejects(
    api.handle("demo", "storage.set", { key: "new", value: "y".repeat(200 * 1024) }),
    "MOD_STORAGE_LIMIT",
    413,
  );
  assert.equal(fs.readFileSync(kvFile(dir), "utf8"), before);
  assert.equal((await api.handle("demo", "storage.get", { key: "new" })).value, null);
  assert.equal(
    (await api.handle("demo", "storage.get", { key: "k0" })).value,
    "x".repeat(200 * 1024),
  );
  await api.flushStorage();
});

test("storage: after a failed write the next call reads the file again, on one queue", async () => {
  const { api, dir } = setup();
  await api.handle("demo", "storage.set", { key: "x", value: 1 });
  // A folder in kv.json's place: renaming the new file onto it fails.
  const saved = fs.readFileSync(kvFile(dir));
  fs.rmSync(kvFile(dir));
  fs.mkdirSync(path.join(kvFile(dir), "block"), { recursive: true });
  let results;
  try {
    results = await Promise.allSettled([
      api.handle("demo", "storage.set", { key: "x", value: 2 }),
      api.handle("demo", "storage.set", { key: "y", value: 3 }),
    ]);
  } finally {
    fs.rmSync(kvFile(dir), { recursive: true });
    fs.writeFileSync(kvFile(dir), saved);
  }
  assert.deepEqual(
    results.map((result) => result.status),
    ["rejected", "rejected"],
  );
  // The copy follows the file again: what failed is not served.
  assert.deepEqual(await api.handle("demo", "storage.get", { key: "x" }), { value: 1 });
  assert.deepEqual(await api.handle("demo", "storage.get", { key: "y" }), {
    value: null,
  });
  await api.handle("demo", "storage.set", { key: "z", value: 4 });
  assert.deepEqual(onDisk(dir), { x: 1, z: 4 });
});

test("storage: a write queued before a failure never lands after a later write", async () => {
  const { services, store, dir } = setup();
  let writes = 0;
  const writeText = async (file, text) => {
    const n = ++writes;
    if (n === 1) throw new Error("disk error");
    if (n === 2) await new Promise((resolve) => setTimeout(resolve, 50));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const api = createModHostApi(services, { store, writeText });
  const first = api.handle("demo", "storage.set", { key: "a", value: 1 });
  const second = api.handle("demo", "storage.set", { key: "b", value: 2 });
  await assert.rejects(first, /disk error/);
  // The failure is known while the second write still runs.
  await api.handle("demo", "storage.set", { key: "c", value: 3 });
  await second;
  await api.flushStorage();
  assert.deepEqual(onDisk(dir), { a: 1, b: 2, c: 3 });
  assert.deepEqual((await api.handle("demo", "storage.list", {})).keys.sort(), [
    "a",
    "b",
    "c",
  ]);
});
