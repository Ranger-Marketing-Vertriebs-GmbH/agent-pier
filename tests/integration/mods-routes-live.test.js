import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup } from "../helpers/mods.js";
import { createModService } from "../../server/features/mods/mod-service.js";

const FIXTURE = new URL("../fixtures/mods/web-echo/", import.meta.url).pathname;
const CLIENT = new URL(
  "../../server/features/mods/client/agentpier-mod.mjs",
  import.meta.url,
).pathname;

// Installs the web-echo fixture (with the client library, as a mod folder carries it)
// under a service that has a fake live hub and a short route timeout.
async function install(t, { manifest = {} } = {}) {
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
    routeTimeoutMs: 400,
    live: { invalidate: (name) => invalidated.push(name) },
  });
  t.after(() => mods.close());
  await mods.submit({ sessionId: "s1", path: "web-echo" });
  await approveShown(mods, "web-echo");
  await mods.setEnabled("web-echo", true);
  await running(mods, "web-echo");
  const route = (method, urlPath, rest = {}) =>
    mods.callRoute("web-echo", { method, path: urlPath, ...rest });
  return { mods, route, invalidated };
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

test("routes: a handler that never answers ends in MOD_TIMEOUT (504)", async (t) => {
  const { route } = await install(t);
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
// timeout (the routes timeout of this test is 400 ms; the assertion allows less).
for (const [what, urlPath] of [
  ["a circular result", "/circular"],
  ["a 2 MiB result", "/huge"],
]) {
  test(`routes: ${what} is MOD_ROUTE_RESULT (502) at once`, async (t) => {
    const { mods } = await install(t);
    const started = Date.now();
    await assert.rejects(mods.callRoute("web-echo", { method: "GET", path: urlPath }), {
      code: "MOD_ROUTE_RESULT",
      status: 502,
    });
    assert.ok(Date.now() - started < 350);
  });
}
