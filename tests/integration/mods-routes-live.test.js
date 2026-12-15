import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup, until } from "../helpers/mods.js";
import { LiveHub } from "../../server/features/live/live-hub.js";
import { liveGate } from "../../server/application/live-wiring.js";
import { createModService } from "../../server/features/mods/mod-service.js";
import { createModRoutes } from "../../server/features/mods/mod-routes-proxy.js";

const FIXTURE = new URL("../fixtures/mods/web-echo/", import.meta.url).pathname;
const CLIENT = new URL(
  "../../server/features/mods/client/agentpier-mod.mjs",
  import.meta.url,
).pathname;

// Installs the web-echo fixture (with the client library, as a mod folder carries it)
// under a service that has a fake live hub and a short route timeout.
async function install(
  t,
  { manifest = {}, hub = null, timeoutMs = 5000, supervisorOptions } = {},
) {
  const { f, cwd } = await setup(t);
  const dir = path.join(cwd, "web-echo");
  await fs.cp(FIXTURE, dir, { recursive: true });
  await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
  const file = path.join(dir, "mod.json");
  const current = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...current, ...manifest }));
  const invalidated = [];
  const mods = createModService(f.application, {
    dataDir: f.dataDir,
    routeTimeoutMs: timeoutMs,
    supervisorOptions,
    live: hub ?? { invalidate: (name) => invalidated.push(name) },
  });
  t.after(() => mods.close());
  await mods.submit({ sessionId: "s1", path: "web-echo" });
  await approveShown(mods, "web-echo");
  await mods.setEnabled("web-echo", true);
  await running(mods, "web-echo");
  const route = (method, urlPath, rest = {}) =>
    mods.callRoute("web-echo", { method, path: urlPath, ...rest });
  return { mods, route, invalidated, dir, cwd };
}

test("routes: a handler's value is the body of a 200", async (t) => {
  const { route } = await install(t);
  assert.deepEqual(await route("GET", "/items", { query: { page: "2" } }), {
    status: 200,
    body: { items: [1, 2], query: { page: "2" } },
  });
  assert.deepEqual(await route("POST", "/echo", { body: { a: 1 } }), {
    status: 200,
    body: { body: { a: 1 }, query: {} },
  });
});

test("routes: a :name segment arrives in params", async (t) => {
  const { route } = await install(t);
  assert.deepEqual(await route("GET", "/items/a%20b"), {
    status: 200,
    body: { id: "a b" },
  });
});

test("routes: an unknown path or method is a 404 from the client library", async (t) => {
  const { route } = await install(t);
  assert.equal((await route("GET", "/nope")).status, 404);
  assert.equal((await route("DELETE", "/items")).status, 404);
});

test("routes: a handler error carries its status and message, else 500", async (t) => {
  const { route } = await install(t);
  assert.deepEqual(await route("GET", "/conflict"), {
    status: 409,
    body: { error: "Already there" },
  });
  assert.deepEqual(await route("GET", "/broken"), {
    status: 500,
    body: { error: "boom" },
  });
});

test("routes: a handler error status counts only for 400-599 without 401 and 407", async (t) => {
  const { route } = await install(t);
  for (const [code, status] of [
    [400, 400],
    [404, 404],
    [599, 599],
    [401, 500],
    [407, 500],
    [302, 500],
    [200, 500],
    [600, 500],
  ])
    assert.equal((await route("GET", `/status/${code}`)).status, status, String(code));
});

test("routes: the host turns a mod's 401, 407 or other non-error status into 500", async () => {
  const store = {
    get: () => ({ revision: "r1", manifest: { permissions: ["routes"] } }),
  };
  for (const [sent, status] of [
    [200, 200],
    [409, 409],
    [401, 500],
    [407, 500],
    [302, 500],
    [204, 500],
  ]) {
    const routes = createModRoutes({
      store,
      supervisor: { call: async () => ({ status: sent, body: { error: "x" } }) },
    });
    const answer = await routes.callRoute("m", { method: "GET", path: "/a" });
    assert.equal(answer.status, status, String(sent));
  }
});

test("routes: a handler that never answers ends in MOD_TIMEOUT (504)", async (t) => {
  const { route } = await install(t, { timeoutMs: 400 });
  await assert.rejects(route("GET", "/hang"), { code: "MOD_TIMEOUT", status: 504 });
});

test("routes: a result over 512 KiB is MOD_ROUTE_RESULT (502)", async (t) => {
  const { route } = await install(t);
  await assert.rejects(route("GET", "/big"), { code: "MOD_ROUTE_RESULT", status: 502 });
});

test("routes: without the routes permission the mod is unknown (404)", async (t) => {
  const { route, mods } = await install(t, { manifest: { permissions: ["live"] } });
  await assert.rejects(route("GET", "/items"), { code: "MOD_UNKNOWN", status: 404 });
  assert.equal(await mods.readLive("web-echo", "status").then(() => "ok"), "ok");
});

test("routes: a mod that is not running is MOD_NOT_RUNNING (503)", async (t) => {
  const { route, mods } = await install(t);
  await mods.setEnabled("web-echo", false);
  await assert.rejects(route("GET", "/items"), { code: "MOD_NOT_RUNNING", status: 503 });
});

test("live: readLive returns the reader's value, an unknown name is 404", async (t) => {
  const { mods } = await install(t);
  assert.deepEqual(await mods.readLive("web-echo", "status"), { ok: true, count: 1 });
  assert.deepEqual(await mods.readLive("web-echo", "status"), { ok: true, count: 2 });
  await assert.rejects(mods.readLive("web-echo", "other"), {
    code: "MOD_LIVE_UNKNOWN",
    status: 404,
  });
});

test("live: host.live.signal invalidates the mod's topic, an undeclared name is refused", async (t) => {
  const { route, invalidated } = await install(t);
  const ok = await route("POST", "/signal", { body: { name: "status" } });
  assert.deepEqual(ok.body, { ok: true });
  assert.deepEqual(invalidated, ["mod.web-echo.status"]);
  const refused = await route("POST", "/signal", { body: { name: "other" } });
  assert.equal(refused.body.code, "MOD_LIVE_UNKNOWN");
  assert.deepEqual(invalidated, ["mod.web-echo.status"]);
});

const TOPIC = "mod.web-echo.status";
const topicHub = (t) => {
  const hub = new LiveHub({ gate: (principal, id) => liveGate(principal, id) });
  t.after(() => hub.close());
  return hub;
};
const follow = (hub, principal) => {
  const frames = [];
  hub.subscribe(principal, TOPIC, undefined, (frame) => frames.push(frame));
  return frames;
};

test("live topics: a running mod has its topic, stopping removes it, restarting defines it again", async (t) => {
  const hub = topicHub(t);
  const { mods } = await install(t, { hub });
  assert.ok(hub.topics.has(TOPIC));
  assert.equal(hub.topics.size, 1);
  await mods.setEnabled("web-echo", false);
  assert.equal(hub.topics.has(TOPIC), false);
  await mods.setEnabled("web-echo", true);
  await running(mods, "web-echo");
  assert.ok(hub.topics.has(TOPIC));
});

test("live topics: the owner follows the topic and reads the mod's value, a user does not", async (t) => {
  const hub = topicHub(t);
  await install(t, { hub });
  const owner = follow(hub, { role: "owner" });
  const user = follow(hub, { role: "user", id: "u1" });
  await until(() => owner.length > 0 && user.length > 0);
  assert.equal(owner[0].type, "snapshot");
  assert.equal(owner[0].data.ok, true);
  assert.deepEqual(
    user.map((frame) => frame.code),
    ["unknown-topic"],
  );
});

test("live topics: removal tells the followers, a mod without live topics has none", async (t) => {
  const hub = topicHub(t);
  const { mods } = await install(t, { hub });
  const frames = follow(hub, { role: "owner" });
  await mods.setEnabled("web-echo", false);
  assert.equal(frames.at(-1).code, "unknown-topic");
  const other = topicHub(t);
  await install(t, { hub: other, manifest: { permissions: ["routes"], live: [] } });
  assert.equal(other.topics.size, 0);
});

test("live topics: deleting the mod and closing the service remove the topic", async (t) => {
  const hub = topicHub(t);
  const { mods } = await install(t, { hub });
  await mods.remove("web-echo");
  assert.equal(hub.topics.size, 0);
  const closing = topicHub(t);
  const second = await install(t, { hub: closing });
  assert.equal(closing.topics.size, 1);
  await second.mods.close();
  assert.equal(closing.topics.size, 0);
});

test("routes: an unknown mod id is MOD_UNKNOWN (404), for routes and live reads", async (t) => {
  const { mods } = await install(t);
  await assert.rejects(mods.callRoute("nope", { method: "GET", path: "/" }), {
    code: "MOD_UNKNOWN",
    status: 404,
  });
  await assert.rejects(mods.readLive("nope", "x"), { code: "MOD_UNKNOWN", status: 404 });
  await assert.rejects(mods.readLive("Bad Id", "x"), {
    code: "MOD_UNKNOWN",
    status: 404,
  });
});

test("routes: an invalid method is a 404", async (t) => {
  const { route } = await install(t);
  await assert.rejects(route("TRACE", "/items"), { code: "MOD_UNKNOWN", status: 404 });
});

test("live: a mod with routes but without live cannot be read (404)", async (t) => {
  const { mods } = await install(t, { manifest: { permissions: ["routes"], live: [] } });
  await assert.rejects(mods.readLive("web-echo", "status"), {
    code: "MOD_UNKNOWN",
    status: 404,
  });
});

// The client library refuses what cannot be sent, so the call does not wait for the
// timeout (5 s here; the call must come back in under 2 s).
for (const [what, urlPath] of [
  ["a circular result", "/circular"],
  ["a 2 MiB result", "/huge"],
]) {
  test(`routes: ${what} is MOD_ROUTE_RESULT (502) at once`, async (t) => {
    const { mods } = await install(t, { timeoutMs: 5000 });
    const started = Date.now();
    await assert.rejects(mods.callRoute("web-echo", { method: "GET", path: urlPath }), {
      code: "MOD_ROUTE_RESULT",
      status: 502,
    });
    assert.ok(Date.now() - started < 2000);
  });
}

test("live topics: an update swaps the topic set, a rollback restores the earlier one", async (t) => {
  const hub = topicHub(t);
  const { mods, dir } = await install(t, { hub });
  const file = path.join(dir, "mod.json");
  const current = JSON.parse(await fs.readFile(file, "utf8"));
  await mods.update("web-echo", { developmentMode: true });
  await fs.writeFile(file, JSON.stringify({ ...current, live: ["other"] }));
  const result = await mods.submit({ sessionId: "s1", path: "web-echo" });
  assert.equal(result.outcome, "published");
  await running(mods, "web-echo");
  assert.deepEqual([...hub.topics.keys()], ["mod.web-echo.other"]);
  await mods.rollback("web-echo");
  await running(mods, "web-echo");
  assert.deepEqual([...hub.topics.keys()], [TOPIC]);
});

// Publishes another revision of the installed web-echo with `changes` in its manifest.
async function publishUpdate(mods, dir, changes) {
  const file = path.join(dir, "mod.json");
  const current = JSON.parse(await fs.readFile(file, "utf8"));
  await mods.update("web-echo", { developmentMode: true });
  await fs.writeFile(file, JSON.stringify({ ...current, ...changes }));
  const result = await mods.submit({ sessionId: "s1", path: "web-echo" });
  assert.equal(result.outcome, "published");
  await running(mods, "web-echo");
}

test("live topics: an update with the same live set keeps the topic defined and its followers", async (t) => {
  const hub = topicHub(t);
  const { mods, dir } = await install(t, { hub });
  const frames = follow(hub, { role: "owner" });
  await until(() => frames.length > 0);
  const before = mods.get("web-echo").revision;
  await publishUpdate(mods, dir, { description: "second revision" });
  assert.notEqual(mods.get("web-echo").revision, before);
  assert.ok(hub.topics.has(TOPIC));
  assert.equal(
    frames.some((frame) => frame.code === "unknown-topic"),
    false,
  );
});

test("live topics: an update keeps the names it still declares and drops the others", async (t) => {
  const hub = topicHub(t);
  const { mods, dir } = await install(t, { hub, manifest: { live: ["status", "gone"] } });
  assert.deepEqual([...hub.topics.keys()].sort(), ["mod.web-echo.gone", TOPIC]);
  const frames = follow(hub, { role: "owner" });
  await publishUpdate(mods, dir, { live: ["status", "added"] });
  assert.deepEqual([...hub.topics.keys()].sort(), ["mod.web-echo.added", TOPIC]);
  assert.equal(
    frames.some((frame) => frame.code === "unknown-topic"),
    false,
  );
});

test("live topics: disabling removes every topic of the mod", async (t) => {
  const hub = topicHub(t);
  const { mods } = await install(t, { hub, manifest: { live: ["status", "other"] } });
  assert.equal(hub.topics.size, 2);
  await mods.setEnabled("web-echo", false);
  assert.equal(hub.topics.size, 0);
});

test("live topics: a mod that used up its restarts loses its topics, a later start defines them again", async (t) => {
  const hub = topicHub(t);
  const { mods, route } = await install(t, {
    hub,
    supervisorOptions: { maxFailures: 1 },
  });
  await route("POST", "/crash");
  await until(() => mods.get("web-echo").status === "failed");
  assert.equal(hub.topics.size, 0);
  await mods.setEnabled("web-echo", false);
  await mods.setEnabled("web-echo", true);
  await running(mods, "web-echo");
  assert.deepEqual([...hub.topics.keys()], [TOPIC]);
});
