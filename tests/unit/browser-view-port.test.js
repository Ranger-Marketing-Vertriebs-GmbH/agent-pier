import test from "node:test";
import assert from "node:assert/strict";
import { CdpPipe } from "../../server/features/browsers/cdp-pipe.js";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import { sessionBrowserAdapter } from "../../server/features/browsers/browser-view-port.js";
import { BrowserLiveView } from "../../server/features/assistants/browser-live-view.js";
import { fakeChromium, fakePages } from "../helpers/fake-chromium-pipe.js";

// The session browsers' side of the owner's live view: the control API and the
// screencast the live view reads from an agent's browser, served over the pipe.
const settle = async (rounds = 10) => {
  for (let n = 0; n < rounds; n++) await new Promise((r) => setImmediate(r));
};

function setup({ pages = fakePages({ title: "Shop" }) } = {}) {
  const fake = fakeChromium({ answer: pages.answer });
  const child = fake.spawn("chromium", [], {});
  const pipe = new CdpPipe({ input: child.input, output: child.output });
  const holds = [];
  const process = {
    pipe: () => (pipe.closed ? null : pipe),
    hold(reason) {
      const token = { reason, released: false };
      holds.push(token);
      return () => (token.released = true);
    },
    starts: 0,
    stops: [],
    start: async () => (process.starts += 1),
    stop: async (reason) => process.stops.push(reason),
  };
  const processes = {
    running: () => !pipe.closed,
    get: () => process,
  };
  const browsers = new Map([["b1", { id: "b1", name: "Shop" }]]);
  const store = { get: (id) => browsers.get(id) ?? null };
  const notes = [];
  const lease = new BrowserLease({ onNote: (note) => notes.push(note) });
  const adapter = sessionBrowserAdapter({
    store,
    processes,
    lease,
    sessionName: (id) => (id === "s1" ? "Fix the login" : null),
  });
  const active = () => holds.filter((h) => !h.released).map((h) => h.reason);
  return { pages, child, pipe, process, adapter, lease, notes, active };
}

test("request /tabs lists page targets over the pipe", async () => {
  const s = setup();
  s.pages.state.targets.push(
    { targetId: "W1", type: "service_worker", url: "https://a/sw.js", title: "" },
    { targetId: "D1", type: "page", url: "devtools://devtools/x", title: "DevTools" },
    { targetId: "T2", type: "page", url: "https://b/", title: "B" },
  );
  const port = s.adapter.port("b1");
  assert.deepEqual(await port.request({ method: "GET", path: "/" }), { running: true });
  const { tabs } = await port.request({ method: "GET", path: "/tabs" });
  assert.deepEqual(tabs, [
    { targetId: "T1", type: "page", title: "Shop", url: "https://example.com/" },
    { targetId: "T2", type: "page", title: "B", url: "https://b/" },
  ]);
  // Nothing of the browser-level switches the navigation guard owns (Ruling 4).
  const methods = s.child.received.map((m) => m.method);
  for (const forbidden of ["Target.setAutoAttach", "Fetch.enable", "Fetch.disable"])
    assert.equal(methods.includes(forbidden), false, forbidden);
});

test("openStream emits binary frames in the agent frame format", async () => {
  const s = setup();
  const port = s.adapter.port("b1");
  const ticket = await port.request({
    method: "POST",
    path: "/screencast",
    body: { maxWidth: 1280, maxHeight: 1280, quality: 60 },
  });
  assert.equal(ticket.targetId, "T1");
  assert.match(ticket.wsPath, /^\/screencast\/[0-9a-f]{32}$/);
  const stream = port.openStream({ path: ticket.wsPath });
  // A ticket opens one stream only.
  assert.throws(() => port.openStream({ path: ticket.wsPath }), {
    code: "BROWSER_TICKET_INVALID",
  });
  const messages = [];
  const closes = [];
  stream.on("message", (data, binary) => messages.push({ data, binary }));
  stream.on("close", (code) => closes.push(code));
  await settle();
  const ready = JSON.parse(String(messages[0].data));
  assert.deepEqual(ready, {
    type: "ready",
    targetId: "T1",
    url: "https://example.com/",
    title: "Shop",
  });
  const attached = s.pages.state.attached.at(-1);
  const started = s.child.received.find((m) => m.method === "Page.startScreencast");
  assert.equal(started.sessionId, attached.sessionId);
  assert.deepEqual(started.params, {
    format: "jpeg",
    quality: 60,
    maxWidth: 1280,
    maxHeight: 1280,
  });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  s.child.event(
    "Page.screencastFrame",
    {
      data: jpeg.toString("base64"),
      sessionId: 7,
      metadata: {
        deviceWidth: 1000,
        deviceHeight: 800,
        pageScaleFactor: 1,
        offsetTop: 0,
        timestamp: 12.5,
      },
    },
    attached.sessionId,
  );
  s.child.event(
    "Page.frameNavigated",
    { frame: { id: "F1", url: "https://example.com/next" } },
    attached.sessionId,
  );
  await settle();
  const binary = messages.find((m) => m.binary).data;
  const length = binary.readUInt32BE(0);
  assert.deepEqual(JSON.parse(binary.subarray(4, 4 + length).toString()), {
    cssWidth: 1000,
    cssHeight: 800,
    pageScaleFactor: 1,
    offsetTop: 0,
    timestamp: 12.5,
  });
  assert.deepEqual(binary.subarray(4 + length), jpeg);
  const ack = s.child.received.find((m) => m.method === "Page.screencastFrameAck");
  assert.deepEqual(ack, {
    id: ack.id,
    method: "Page.screencastFrameAck",
    params: { sessionId: 7 },
    sessionId: attached.sessionId,
  });
  assert.deepEqual(JSON.parse(String(messages.at(-1).data)), {
    type: "meta",
    url: "https://example.com/next",
  });
  // The tab went away: 4004, as the agent's screencast closes.
  s.child.event("Target.detachedFromTarget", { sessionId: attached.sessionId });
  await settle();
  assert.deepEqual(closes, [4004]);
});

test("closing a stream stops its screencast and detaches only its own session", async () => {
  const s = setup();
  const port = s.adapter.port("b1");
  const ticket = await port.request({ method: "POST", path: "/screencast", body: {} });
  const stream = port.openStream({ path: ticket.wsPath });
  const closes = [];
  stream.on("close", (code) => closes.push(code));
  await settle();
  const own = s.pages.state.attached.at(-1).sessionId;
  stream.close();
  await settle();
  assert.deepEqual(closes, [1000]);
  const stop = s.child.received.find((m) => m.method === "Page.stopScreencast");
  assert.equal(stop.sessionId, own);
  assert.deepEqual(s.pages.state.detached, [own]);
});

test("navigate, focus and close a tab over the pipe; a private address is refused", async () => {
  const s = setup();
  s.pages.state.targets.push({ targetId: "T2", type: "page", url: "https://b/" });
  const port = s.adapter.port("b1");
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const adapter = sessionBrowserAdapter({
    store: { get: () => ({ id: "b1", allowPrivateNetwork: false }) },
    processes: { running: () => true, get: () => s.process },
    lease: s.lease,
    lookup,
  });
  const navigated = await adapter.port("b1").request({
    method: "POST",
    path: "/navigate",
    body: { url: "https://example.org/", targetId: "T2" },
  });
  assert.deepEqual(navigated, { ok: true, targetId: "T2", url: "https://example.org/" });
  assert.equal(s.pages.state.navigations.at(-1).url, "https://example.org/");
  await assert.rejects(
    adapter.port("b1").request({
      method: "POST",
      path: "/navigate",
      body: { url: "http://127.0.0.1:8080/" },
    }),
    { code: "BROWSER_NAVIGATION_BLOCKED" },
  );
  await port.request({ method: "POST", path: "/tabs/focus", body: { targetId: "T2" } });
  assert.deepEqual(s.pages.state.activated, ["T2"]);
  await port.request({ method: "DELETE", path: "/tabs/T2" });
  assert.deepEqual(
    s.pages.state.targets.map((t) => t.targetId),
    ["T1"],
  );
  await assert.rejects(port.request({ method: "DELETE", path: "/tabs/T9" }), {
    code: "BROWSER_NO_TAB",
  });
});

test("a stopped browser answers not running; an unknown browser has no view", async () => {
  const s = setup();
  assert.deepEqual(s.adapter.viewProfile("nope"), null);
  assert.equal(s.adapter.viewReason("nope"), "missing");
  const view = s.adapter.viewProfile("b1");
  assert.equal(view.name, "b1");
  // One connect per browser, so a takeover keeps its input channel.
  assert.equal(s.adapter.viewProfile("b1").connect, view.connect);
  s.pipe.close();
  const port = s.adapter.port("b1");
  assert.deepEqual(await port.request({ method: "GET", path: "/" }), { running: false });
  await assert.rejects(port.request({ method: "GET", path: "/tabs" }), {
    code: "BROWSER_NOT_RUNNING",
  });
  await assert.rejects(view.connect(), { code: "BROWSER_NOT_RUNNING" });
});

test("a full viewer and a takeover hold the browser until they end", async () => {
  const s = setup();
  s.adapter.watched("b1", { full: true, since: 0 });
  s.adapter.watched("b1", { full: true, since: 0 });
  assert.deepEqual(s.active(), ["viewer"]);
  s.adapter.watched("b1", { full: false, since: 0 });
  assert.deepEqual(s.active(), []);
  s.adapter.watched("b1", { full: true, since: 0 });
  s.adapter.unwatched("b1");
  assert.deepEqual(s.active(), []);
  s.lease.acquire("b1", "s1");
  s.adapter.taken("b1");
  assert.deepEqual(s.active(), ["takeover"]);
  assert.throws(() => s.lease.acquire("b1", "s1"), { code: "BROWSER_HELD" });
  assert.deepEqual(s.notes, [{ browserId: "b1", sessionIds: ["s1"], kind: "taken" }]);
  s.adapter.returned("b1", "owner");
  assert.deepEqual(s.active(), []);
  assert.deepEqual(s.notes.at(-1), {
    browserId: "b1",
    sessionIds: ["s1"],
    kind: "returned",
  });
  s.lease.acquire("b1", "s1");
});

test("the holder is the session holding the lease, by name", () => {
  const s = setup();
  assert.equal(s.adapter.holder("b1"), null);
  s.lease.acquire("b1", "s1");
  assert.deepEqual(s.adapter.holder("b1"), { sessionId: "s1", name: "Fix the login" });
});

test("the owner starts and stops a session browser from the view", async () => {
  const s = setup();
  await s.adapter.ownerStart("b1");
  assert.equal(s.process.starts, 1);
  await assert.rejects(s.adapter.ownerStart("nope"), { code: "BROWSER_NOT_FOUND" });
  await s.adapter.ownerStop("b1");
  assert.deepEqual(s.process.stops, ["owner"]);
});

test("a session live view holds the lease while the owner takes over", async () => {
  const s = setup();
  const live = new BrowserLiveView({
    browsers: s.adapter,
    pollMs: 60_000,
    onTake: (id) => s.adapter.taken(id),
    onRelease: (id, reason) => s.adapter.returned(id, reason),
    cdpInput: (port, options) => ({
      port,
      options,
      dispatch: async () => [],
      close() {},
    }),
  });
  s.lease.acquire("b1", "s1");
  const states = [];
  const view = live.subscribe(
    "b1",
    { state: (state) => states.push(state), frame() {}, end() {} },
    { holder: "h" },
  );
  await settle(30);
  assert.deepEqual(states.at(-1).holder, { sessionId: "s1", name: "Fix the login" });
  assert.equal(states.at(-1).targetId, "T1");
  view.take();
  assert.equal(s.notes.at(-1).kind, "taken");
  assert.deepEqual(s.active().sort(), ["takeover", "viewer"]);
  // The owner's input goes over the pipe, never a port.
  const { channel } = live.streams.get("b1").takeover.target();
  assert.equal(channel.port, null);
  assert.equal(channel.options.connect, s.adapter.viewProfile("b1").connect);
  view.handBack();
  assert.equal(s.notes.at(-1).kind, "returned");
  view.close();
  assert.deepEqual(s.active(), []);
  live.close();
});
