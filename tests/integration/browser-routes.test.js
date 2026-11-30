import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { applicationFixture } from "../helpers/application.js";
import { fakeChromium, fakePages } from "../helpers/fake-chromium-pipe.js";
import { openLive } from "../helpers/live-socket.js";
import { issue } from "../helpers/session-mcp.js";
import { signedInUser } from "../helpers/users.js";

// The owner's browsers over HTTP (routes/browsers.js, routes/session-browsers.js),
// their live topics and audit rows, on an application whose session browsers run as
// fake Chromium processes.
const timeout = 60000;
const executablePath = "/Applications/Fake Chromium.app/Contents/MacOS/Fake Chromium";
const json = async (response) => ({
  status: response.status,
  body: await response.json(),
});
const refused = (code, status) => ({ status, body: { code, error: code } });

async function browsersApp(t, { problem = () => null } = {}) {
  const pages = fakePages({ title: "Shop" });
  const fake = fakeChromium({ answer: pages.answer });
  const f = await applicationFixture(t, {
    sessionBrowsers: {
      detect: async () => ({
        name: "Fake Chromium",
        executablePath,
        visible: { available: true },
      }),
      problem,
      process: {
        spawn: fake.spawn,
        kill: fake.kill,
        commandOf: async () => "",
        graceMs: 50,
        keeper: () => ({ start: async () => {}, close() {} }),
      },
    },
  });
  f.application.chatDelivery.send = async () => ({ delivered: true });
  const call = (route, method = "GET", body) =>
    f.request(`/api${route}`, { method, ...(body !== undefined && { body }) });
  const create = async (body) => {
    const response = await call("/browsers", "POST", body);
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).browser;
  };
  const audited = (action) => f.application.audit.list({ action }).events;
  return { f, fake, pages, call, create, audited };
}

test(
  "create, rename and delete a browser, audited without its name",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = await a.create({ name: "Shop" });
    assert.match(browser.id, /^b-[0-9a-f]{12}$/);
    assert.equal(browser.name, "Shop");
    const listed = await a.call("/browsers");
    assert.equal(listed.headers.get("cache-control"), "no-store");
    const view = await listed.json();
    assert.deepEqual(view.browsers, [
      {
        id: browser.id,
        name: "Shop",
        headless: false,
        allowPrivateNetwork: false,
        projectIds: [],
        running: false,
        holder: null,
        held: false,
        sessions: [],
        takeoverRequests: [],
      },
    ]);
    assert.deepEqual(view.host, { available: true, problem: null, installing: false });

    // The same name, any case, is taken; nothing else is a browser.
    assert.deepEqual(
      await json(await a.call("/browsers", "POST", { name: "shop" })),
      refused("BROWSER_NAME_TAKEN", 409),
    );
    for (const body of [{}, { name: "" }, { name: "A", headless: "yes" }, []])
      assert.deepEqual(
        await json(await a.call("/browsers", "POST", body)),
        refused("BROWSER_INVALID", 400),
        JSON.stringify(body),
      );

    const renamed = await json(
      await a.call(`/browsers/${browser.id}`, "PATCH", { name: "Store", headless: true }),
    );
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.browser.name, "Store");
    assert.equal(renamed.body.browser.headless, true);
    assert.deepEqual(
      await json(await a.call("/browsers/b-000000000000", "PATCH", { name: "X" })),
      refused("BROWSER_NOT_FOUND", 404),
    );

    const removed = await a.call(`/browsers/${browser.id}`, "DELETE");
    assert.equal(removed.status, 204);
    assert.deepEqual((await (await a.call("/browsers")).json()).browsers, []);
    assert.deepEqual(
      await json(await a.call(`/browsers/${browser.id}`, "DELETE")),
      refused("BROWSER_NOT_FOUND", 404),
    );

    const [created] = a.audited("browser.created");
    assert.equal(created.resourceId, browser.id);
    assert.equal(created.outcome, "success");
    const [updated] = a.audited("browser.updated");
    assert.deepEqual(updated.details.fields, ["name", "headless"]);
    assert.equal(a.audited("browser.deleted").length, 1);
    const rows = JSON.stringify(a.f.application.audit.list({}).events);
    assert.doesNotMatch(rows, /Shop|Store/);
  },
);

test(
  "the list names the sessions, the holder, the owner's hold and the requests",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = await a.create({ name: "Shop" });
    const issued = await issue(a.f, { session: { name: "Fix the login" } });
    const { session } = issued;
    const { sessionBrowserGrants: grants, browserLease: lease } = a.f.application;

    const put = await json(
      await a.call(`/sessions/${session.id}/browsers`, "PUT", {
        browserIds: [browser.id],
      }),
    );
    assert.deepEqual(put, {
      status: 200,
      body: { browserIds: [browser.id], inherited: [], tools: "ready", eligible: true },
    });
    const row = async () => (await (await a.call("/browsers")).json()).browsers[0];
    assert.deepEqual((await row()).sessions, [
      { id: session.id, name: "Fix the login", via: "session" },
    ]);

    lease.acquire(browser.id, session.id);
    lease.request(browser.id, session.id, "Sign in please");
    const held = await row();
    assert.deepEqual(held.holder, { sessionId: session.id, name: "Fix the login" });
    assert.equal(held.held, false);
    assert.deepEqual(
      held.takeoverRequests.map(({ sessionId, name, reason }) => ({
        sessionId,
        name,
        reason,
      })),
      [{ sessionId: session.id, name: "Fix the login", reason: "Sign in please" }],
    );
    // The owner's hold frees the lease; the browser still is not free.
    lease.ownerTake(browser.id);
    const owned = await row();
    assert.equal(owned.holder, null);
    assert.equal(owned.held, true);
    lease.ownerHandBack(browser.id);
    lease.request(browser.id, session.id, "Again");
    const dismissed = await a.call(`/browsers/${browser.id}/takeover-requests`, "DELETE");
    assert.equal(dismissed.status, 204);
    assert.deepEqual((await row()).takeoverRequests, []);

    // A project's browser reaches an owner-started session of that project.
    const binding = { projectId: "p-fixture", root: a.f.project };
    grants.record(
      { ...session, id: session.id },
      { browserIds: [], projectBinding: binding, inherit: true },
    );
    grants.validateBinding = async () => {};
    const other = await a.create({ name: "Docs", projectIds: ["p-fixture"] });
    const access = await (await a.call(`/sessions/${session.id}/browsers`)).json();
    assert.deepEqual(access.inherited, [
      { id: other.id, name: "Docs", projectId: "p-fixture" },
    ]);
    const list = (await (await a.call("/browsers")).json()).browsers;
    assert.deepEqual(list.find((item) => item.id === other.id).sessions, [
      { id: session.id, name: "Fix the login", via: "project" },
    ]);
  },
);

test(
  "PUT session browsers is audited as browser-grants, without browser names",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = await a.create({ name: "Secret shop" });
    const { session } = await issue(a.f);
    const route = `/sessions/${session.id}/browsers`;
    const saved = await a.call(route, "PUT", { browserIds: [browser.id] });
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.equal(saved.headers.get("cache-control"), "no-store");
    const [row] = a.audited("session.updated");
    assert.equal(row.sessionId, session.id);
    assert.equal(row.details.kind, "browser-grants");
    // The browser's own id, not any "b-" and 12 hex digits: a session's UUID may hold that.
    const text = JSON.stringify(row);
    assert.equal(text.includes("Secret shop"), false, text);
    assert.equal(text.includes(browser.id), false, text);

    for (const body of [
      { browserIds: ["b-000000000000"] },
      { browserIds: "all" },
      { browserIds: [browser.id], extra: 1 },
    ])
      assert.deepEqual(
        await json(await a.call(route, "PUT", body)),
        refused("BROWSER_ASSIGNMENT_INVALID", 400),
        JSON.stringify(body),
      );
    assert.equal((await a.call("/sessions/gone/browsers")).status, 404);

    // A stopped session keeps what it had, may lose it, and is given nothing new.
    await a.f.application.sessions.stop(session.id);
    const stopped = await (await a.call(route)).json();
    assert.equal(stopped.eligible, false);
    const other = await a.create({ name: "Other" });
    assert.deepEqual(
      await json(await a.call(route, "PUT", { browserIds: [other.id] })),
      refused("BROWSER_SESSION_INELIGIBLE", 409),
    );
    assert.equal((await a.call(route, "PUT", { browserIds: [] })).status, 200);
  },
);

test(
  "the browsers and session.browsers topics push every change",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const { session } = await issue(a.f);
    const live = openLive(a.f);
    t.after(() => live.ws.terminate());
    await live.next((frame) => frame.type === "hello");
    const topic = `session.browsers:${session.id}`;
    live.send({ op: "sub", topic: "browsers" });
    live.send({ op: "sub", topic });
    const first = await live.next((frame) => frame.topic === "browsers", 5000);
    assert.deepEqual(first.data.browsers, []);
    assert.deepEqual((await live.next((frame) => frame.topic === topic, 5000)).data, {
      browserIds: [],
      inherited: [],
      tools: "ready",
      eligible: true,
    });
    const pushed = live.next(
      (frame) => frame.topic === "browsers" && frame.data?.browsers.length === 1,
      5000,
    );
    const browser = await a.create({ name: "Shop" });
    assert.equal((await pushed).data.browsers[0].id, browser.id);
    const granted = live.next(
      (frame) => frame.topic === topic && frame.data?.browserIds.length === 1,
      5000,
    );
    const listed = live.next(
      (frame) =>
        frame.topic === "browsers" && frame.data?.browsers[0].sessions.length === 1,
      5000,
    );
    await a.call(`/sessions/${session.id}/browsers`, "PUT", { browserIds: [browser.id] });
    await granted;
    await listed;
    const running = live.next(
      (frame) => frame.topic === "browsers" && frame.data?.browsers[0].running === true,
      5000,
    );
    const started = await a.call(`/browsers/${browser.id}/start`, "POST");
    assert.equal(started.status, 200, await started.clone().text());
    assert.equal((await started.json()).browser.running, true);
    await running;
    const asked = live.next(
      (frame) => frame.topic === "browsers" && frame.data?.browsers[0].held === true,
      5000,
    );
    a.f.application.browserLease.ownerTake(browser.id);
    await asked;
    const stopped = live.next(
      (frame) => frame.topic === "browsers" && frame.data?.browsers[0].running === false,
      5000,
    );
    assert.equal((await a.call(`/browsers/${browser.id}/stop`, "POST")).status, 200);
    await stopped;
  },
);

test(
  "DELETE while running answers after the process exited and the folder is gone",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = await a.create({ name: "Shop" });
    const { browserStore: store, browserLease: lease } = a.f.application;
    const folder = store.folder(browser.id);
    assert.equal((await a.call(`/browsers/${browser.id}/start`, "POST")).status, 200);
    assert.equal(fs.existsSync(path.join(folder, "user-data")), true);
    const { child } = a.fake.launches[0];
    let folderAtExit = null;
    child.once("exit", () => {
      folderAtExit = fs.existsSync(folder);
    });
    lease.ownerTake(browser.id);
    lease.request(browser.id, "s1", "please");
    const removed = await a.call(`/browsers/${browser.id}`, "DELETE");
    assert.equal(removed.status, 204);
    assert.equal(folderAtExit, true);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
    assert.equal(fs.existsSync(folder), false);
    // The owner's takeover and the requests ended with it.
    assert.equal(lease.held(browser.id), false);
    assert.deepEqual(lease.requests(browser.id), []);
  },
);

test(
  "reset ends the owner's takeover, stops the browser and clears its profile",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = await a.create({ name: "Shop" });
    const { browserStore: store, browserLease: lease } = a.f.application;
    assert.equal((await a.call(`/browsers/${browser.id}/start`, "POST")).status, 200);
    const view = await ownerView(t, a.f, browser.id);
    await view.until(
      (m) => m.type === "state" && m.state.targetId === "T1",
      "state with the tab",
    );
    view.send({ type: "take" });
    await view.until((m) => m.type === "state" && m.state.control?.mine, "the take");
    assert.equal(lease.held(browser.id), true);
    lease.request(browser.id, "s1", "please");

    const reset = await json(await a.call(`/browsers/${browser.id}/reset`, "POST"));
    assert.equal(reset.status, 200);
    assert.equal(reset.body.browser.id, browser.id);
    assert.equal(reset.body.browser.running, false);
    assert.equal(lease.held(browser.id), false);
    assert.deepEqual(lease.requests(browser.id), []);
    await view.until(
      (m) => m.type === "state" && m.state.control && !m.state.control.held,
      "the takeover's end",
    );
    assert.equal(fs.existsSync(path.join(store.folder(browser.id), "user-data")), false);
    assert.equal(store.get(browser.id).name, "Shop");
    assert.equal(a.audited("browser.reset").length, 1);
    assert.deepEqual(
      await json(await a.call("/browsers/b-000000000000/reset", "POST")),
      refused("BROWSER_NOT_FOUND", 404),
    );
  },
);

test("the host reports its problem by code only", { timeout }, async (t) => {
  const a = await browsersApp(t, {
    problem: () => ({ code: "BROWSER_NO_APP", message: "No browser app is installed." }),
  });
  const { host } = await (await a.call("/browsers")).json();
  assert.deepEqual(host, {
    available: false,
    problem: { code: "BROWSER_NO_APP" },
    installing: false,
  });
  a.f.application.installer.records.chromium = { status: "running" };
  assert.equal((await (await a.call("/browsers")).json()).host.installing, true);
  // The install itself is the tools' route; there is none of the browsers'.
  assert.equal((await a.call("/browsers/install", "POST")).status, 404);
});

test(
  "a restricted user reaches neither the routes nor the topics",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = await a.create({ name: "Shop" });
    const { session } = await issue(a.f);
    const { cookie } = await signedInUser(a.f);
    for (const [route, method, body] of [
      ["/api/browsers", "GET"],
      ["/api/browsers", "POST", { name: "Mine" }],
      [`/api/browsers/${browser.id}`, "PATCH", { name: "Mine" }],
      [`/api/browsers/${browser.id}`, "DELETE"],
      [`/api/browsers/${browser.id}/reset`, "POST"],
      [`/api/sessions/${session.id}/browsers`, "GET"],
      [`/api/sessions/${session.id}/browsers`, "PUT", { browserIds: [] }],
    ]) {
      const response = await a.f.request(route, {
        method,
        headers: { cookie },
        ...(body && { body }),
      });
      // Owner-only routes answer a user like an unknown route (route-access.js).
      assert.equal(response.status, 404, `${method} ${route}`);
      assert.doesNotMatch(await response.text(), /BROWSER|Shop/);
    }
    assert.equal(a.f.application.browserStore.list().length, 1);
    const live = openLive(a.f, cookie);
    t.after(() => live.ws.terminate());
    await live.next((frame) => frame.type === "hello");
    for (const topic of ["browsers", `session.browsers:${session.id}`]) {
      live.send({ op: "sub", topic });
      assert.deepEqual(await live.next((frame) => frame.topic === topic), {
        type: "error",
        topic,
        code: "unknown-topic",
      });
    }
  },
);

// The owner's socket on /api/browsers/:id/stream: its state messages, a wait for one.
async function ownerView(t, f, id) {
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/api/browsers/${id}/stream`, {
    origin: f.url,
    headers: { cookie: f.cookie },
  });
  t.after(() => ws.terminate());
  const messages = [];
  const waiters = new Set();
  ws.on("message", (data, binary) => {
    if (binary) return;
    messages.push(JSON.parse(String(data)));
    for (const waiter of [...waiters]) waiter();
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("unexpected-response", (_req, res) =>
      reject(Error(`refused with ${res.statusCode}`)),
    );
  });
  const until = (match, what) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const index = messages.findIndex(match);
        if (index < 0) return;
        const [found] = messages.splice(0, index + 1).slice(-1);
        waiters.delete(check);
        clearTimeout(timer);
        resolve(found);
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(Error(`no ${what}: ${JSON.stringify(messages.at(-1))}`));
      }, 10000);
      waiters.add(check);
      check();
    });
  return { until, send: (command) => ws.send(JSON.stringify(command)) };
}
