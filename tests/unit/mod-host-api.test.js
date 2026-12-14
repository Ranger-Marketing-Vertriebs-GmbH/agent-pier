import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createModHostApi } from "../../server/features/mods/mod-host-api.js";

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
  const api = createModHostApi(services, { store, now: () => clock.at });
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
    },
  );
  assert.equal(calls.reload.length, 0);

  assert.deepEqual(
    await api.handle("demo", "sessions.start", { sessionId: "stop", text: "b" }),
    {
      sessionId: "stop",
      started: "resumed",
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
    { sessionId: "new1", started: "new" },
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
  });

  services.launch = async () => {
    throw new Error("boom");
  };
  assert.deepEqual(
    await api.handle("demo", "sessions.start", { projectId: "p9", text: "e" }),
    { sessionId: null, started: "notified" },
  );
  assert.equal(calls.notify.at(-1).preview, "e");
  assert.equal(calls.notify.at(-1).kind, "mod");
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
    },
  );
  assert.equal(calls.launch.length, 6);
  // The notification does not use the notify.send budget.
  for (let i = 0; i < 30; i++) await api.handle("demo", "notify.send", { title: "t" });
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
