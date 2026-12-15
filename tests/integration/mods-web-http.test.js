import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { approveShown, running, setup } from "../helpers/mods.js";
import { signedInUser } from "../helpers/users.js";

const timeout = 60000;
const FIXTURE = new URL("../fixtures/mods/web-echo/", import.meta.url).pathname;
const CLIENT = new URL(
  "../../server/features/mods/client/agentpier-mod.mjs",
  import.meta.url,
).pathname;

// The web/ folder of an installed revision of web-echo.
const webRoot = (f, revision) =>
  path.join(f.dataDir, "mods", "installed", "web-echo", revision, "web");

// The web-echo fixture, submitted, approved and running inside a real application.
async function install(t, { enable = true } = {}) {
  const { f, cwd, mods } = await setup(t);
  const dir = path.join(cwd, "web-echo");
  await fs.cp(FIXTURE, dir, { recursive: true });
  await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
  await mods.submit({ sessionId: "s1", path: "web-echo" });
  await approveShown(mods, "web-echo");
  if (enable) {
    await mods.setEnabled("web-echo", true);
    await running(mods, "web-echo");
  }
  const revision = () => mods.get("web-echo").revision;
  const get = (urlPath, options) => f.request(`/api/mods/web-echo${urlPath}`, options);
  // A raw request keeps the path exactly as written (fetch would normalise `..`).
  const raw = (rawPath) =>
    new Promise((resolve, reject) => {
      const target = new URL(f.url);
      const request = http.request(
        {
          host: target.hostname,
          port: target.port,
          path: rawPath,
          headers: { cookie: f.cookie, origin: f.url },
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode));
        },
      );
      request.on("error", reject);
      request.end();
    });
  return { f, cwd, dir, mods, revision, get, raw };
}

test(
  "the entry is served with a fixed type, nosniff and the immutable cache header",
  {
    timeout,
  },
  async (t) => {
    const { get, revision, mods } = await install(t);
    const entry = mods.list()[0].web.entry;
    assert.equal(entry, `/api/mods/web-echo/web/${revision()}/main.mjs`);
    const response = await get(`/web/${revision()}/main.mjs`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/javascript/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    // The file read is rate-limited: 600 a minute for the owner.
    assert.match(response.headers.get("ratelimit"), /"600-in-1min"; r=\d+/);
    assert.equal(
      response.headers.get("cache-control"),
      "private, max-age=31536000, immutable",
    );
    assert.equal(
      await response.text(),
      await fs.readFile(path.join(FIXTURE, "web/main.mjs"), "utf8"),
    );
  },
);

test("a path that leaves web/ or names another file is a 404", { timeout }, async (t) => {
  const { f, get, raw, revision } = await install(t);
  const base = `/api/mods/web-echo/web/${revision()}`;
  const missing = [
    `${base}/..%2Fserver.mjs`,
    `${base}/%2e%2e/server.mjs`,
    `${base}/%2e%2e%2fserver.mjs`,
    `${base}/../server.mjs`,
    `${base}/..%5Cserver.mjs`,
    `${base}/nope.mjs`,
    `${base}/%00main.mjs`,
  ];
  for (const url of missing) assert.equal(await raw(url), 404, url);
  assert.equal((await get(`/web/${revision()}/mod.json`)).status, 404);
  // An extension outside the table, inside the installed folder.
  await fs.writeFile(path.join(webRoot(f, revision()), "page.html"), "<p>x</p>");
  assert.equal((await get(`/web/${revision()}/page.html`)).status, 404);
});

test("a symbolic link inside web/ that leaves it is a 404", { timeout }, async (t) => {
  const { f, get, revision, cwd } = await install(t);
  const outside = path.join(cwd, "secret.mjs");
  await fs.writeFile(outside, "export default 1;");
  await fs.symlink(outside, path.join(webRoot(f, revision()), "link.mjs"));
  assert.equal((await get(`/web/${revision()}/link.mjs`)).status, 404);
});

test(
  "an old revision, a disabled mod and a pending-only mod have no web files",
  {
    timeout,
  },
  async (t) => {
    const { get, revision, mods, dir } = await install(t);
    const first = revision();
    await fs.appendFile(path.join(dir, "web", "main.mjs"), "\n// changed\n");
    await mods.submit({ sessionId: "s1", path: "web-echo" });
    await approveShown(mods, "web-echo");
    assert.notEqual(revision(), first);
    assert.equal((await get(`/web/${first}/main.mjs`)).status, 404);
    assert.equal((await get(`/web/${revision()}/main.mjs`)).status, 200);
    await mods.setEnabled("web-echo", false);
    assert.equal((await get(`/web/${revision()}/main.mjs`)).status, 404);
  },
);

test("a mod that was never approved has no web files", { timeout }, async (t) => {
  const { f, cwd, mods } = await setup(t);
  const dir = path.join(cwd, "web-echo");
  await fs.cp(FIXTURE, dir, { recursive: true });
  await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
  await mods.submit({ sessionId: "s1", path: "web-echo" });
  const pending = mods.get("web-echo").pending.revision;
  assert.equal(
    (await f.request(`/api/mods/web-echo/web/${pending}/main.mjs`)).status,
    404,
  );
  assert.equal(mods.list()[0].web, null);
});

test("a restricted user reaches no web, route or live path", { timeout }, async (t) => {
  const { f, revision } = await install(t);
  const { cookie } = await signedInUser(f);
  for (const [method, p] of [
    ["GET", `/web/${revision()}/main.mjs`],
    ["GET", "/x/items"],
    ["POST", "/x/echo"],
    ["GET", "/live/status"],
  ]) {
    const response = await f.request(`/api/mods/web-echo${p}`, {
      method,
      headers: { cookie },
      body: method === "GET" ? undefined : {},
    });
    assert.equal(response.status, 404, `${method} ${p}`);
  }
});

test(
  "a mod route answers with the handler's JSON and forwards the query",
  {
    timeout,
  },
  async (t) => {
    const { get } = await install(t);
    const response = await get("/x/items?page=2&page=3");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { items: [1, 2], query: { page: "2" } });
    const posted = await get("/x/echo", { method: "POST", body: { a: 1 } });
    assert.deepEqual(await posted.json(), { body: { a: 1 }, query: {} });
    const conflict = await get("/x/conflict");
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), { error: "Already there" });
    const item = await get("/x/items/a%20b");
    assert.deepEqual(await item.json(), { id: "a b" });
  },
);

test(
  "a mod route POST needs the same origin and stays under 64 KiB",
  {
    timeout,
  },
  async (t) => {
    const { get } = await install(t);
    const foreign = await get("/x/echo", { method: "POST", body: {}, origin: null });
    assert.equal(foreign.status, 403);
    const big = await get("/x/echo", {
      method: "POST",
      body: { text: "x".repeat(70 * 1024) },
    });
    assert.equal(big.status, 413);
  },
);

test("a stopped mod answers 503 with its code", { timeout }, async (t) => {
  const { get, mods } = await install(t);
  await mods.setEnabled("web-echo", false);
  const response = await get("/x/items");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "MOD_NOT_RUNNING");
  const live = await get("/live/status");
  assert.equal(live.status, 503);
});

test(
  "a live read returns the reader's value, an unknown name is 404",
  {
    timeout,
  },
  async (t) => {
    const { get } = await install(t);
    const response = await get("/live/status");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, count: 1 });
    const other = await get("/live/other");
    assert.equal(other.status, 404);
    assert.equal((await other.json()).code, "MOD_LIVE_UNKNOWN");
    assert.equal((await get("/live/bad%20name")).status, 404);
  },
);

test(
  "the list shows web.entry for the active revision and drops it on disable",
  {
    timeout,
  },
  async (t) => {
    const { f, revision, mods } = await install(t);
    const listed = async () =>
      (await (await f.request("/api/mods")).json()).mods.find((m) => m.id === "web-echo");
    assert.equal(
      (await listed()).web.entry,
      `/api/mods/web-echo/web/${revision()}/main.mjs`,
    );
    await mods.setEnabled("web-echo", false);
    assert.equal((await listed()).web, null);
  },
);

test(
  "the owner's tab writes web part failures and loads to the mod's log",
  { timeout },
  async (t) => {
    const { f, mods, revision, get } = await install(t);
    const report = (body, options = {}) =>
      get("/web-failures", { method: "POST", body, ...options });
    const webLines = () =>
      mods
        .logs("web-echo")
        .filter((line) => line.source === "agentpier" && line.text.startsWith("web: "))
        .map((line) => line.text);

    const loaded = await report({ revision: revision(), loaded: true });
    assert.deepEqual(await loaded.json(), { logged: true });
    const failed = await report({
      revision: revision(),
      where: "activate",
      message: `boom\n${"x".repeat(3000)}`,
    });
    assert.deepEqual(await failed.json(), { logged: true });
    const [first, second] = webLines();
    assert.equal(first, "web: loaded in the app");
    assert.match(second, /^web: activate: boom x+$/);
    assert.equal(second.length, "web: activate: ".length + 2000);

    // Only the active revision; a bad body is refused; a foreign origin too.
    const stale = await report({ revision: "old", where: "import", message: "x" });
    assert.deepEqual(await stale.json(), { logged: false });
    assert.equal((await report({ revision: revision() })).status, 400);
    assert.equal(
      (await report({ revision: revision(), loaded: true }, { origin: null })).status,
      403,
    );
    const { cookie } = await signedInUser(f);
    const user = await f.request("/api/mods/web-echo/web-failures", {
      method: "POST",
      headers: { cookie },
      body: { revision: revision(), loaded: true },
    });
    assert.equal(user.status, 404);

    // At most 20 lines per mod and minute.
    for (let index = 0; index < 25; index += 1)
      await report({ revision: revision(), where: "page /", message: `m${index}` });
    // 20 failure lines (one from above) and the load line.
    assert.equal(
      webLines().filter((line) => line !== "web: loaded in the app").length,
      20,
    );
    // A second load of the same revision (another page load) writes no second line.
    const again = await report({ revision: revision(), loaded: true });
    assert.deepEqual(await again.json(), { logged: false });
    assert.equal(
      webLines().filter((line) => line === "web: loaded in the app").length,
      1,
    );
  },
);

test(
  "a load line is written once per revision, also after a burst of failures",
  { timeout },
  async (t) => {
    const { mods, revision, get, dir } = await install(t);
    const report = (body) => get("/web-failures", { method: "POST", body });
    const loadLines = () =>
      mods
        .logs("web-echo")
        .filter(
          (line) => line.source === "agentpier" && line.text === "web: loaded in the app",
        ).length;
    for (let index = 0; index < 25; index += 1)
      await report({ revision: revision(), where: "page /", message: `m${index}` });
    assert.deepEqual(
      await (await report({ revision: revision(), loaded: true })).json(),
      {
        logged: true,
      },
    );
    assert.deepEqual(
      await (await report({ revision: revision(), loaded: true })).json(),
      {
        logged: false,
      },
    );
    assert.equal(loadLines(), 1);
    // A new revision writes one again.
    await fs.appendFile(path.join(dir, "web", "main.mjs"), "\n// changed\n");
    await mods.submit({ sessionId: "s1", path: "web-echo" });
    await approveShown(mods, "web-echo");
    assert.deepEqual(
      await (await report({ revision: revision(), loaded: true })).json(),
      {
        logged: true,
      },
    );
    assert.equal(loadLines(), 2);
  },
);

test(
  "in the real app a mod's topic is on the live hub and its signal reaches it",
  { timeout },
  async (t) => {
    const { f, get } = await install(t);
    // The app attaches its hub after the mod service exists (a bug once left both
    // the topic and the signal without a hub).
    const hub = f.application.live;
    assert.ok(hub.topics.has("mod.web-echo.status"));
    const invalidated = [];
    const invalidate = hub.invalidate.bind(hub);
    hub.invalidate = (name, ...rest) => {
      invalidated.push(name);
      return invalidate(name, ...rest);
    };
    const signalled = await get("/x/signal", {
      method: "POST",
      body: { name: "status" },
    });
    assert.equal(signalled.status, 200);
    assert.ok(invalidated.includes("mod.web-echo.status"), invalidated.join(","));
  },
);
