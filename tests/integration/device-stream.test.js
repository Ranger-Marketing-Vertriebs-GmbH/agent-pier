import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { fakeDevice } from "../fixtures/fake-android-device.mjs";
import { devicesApp } from "../helpers/devices-app.js";
import { waitUntil } from "../helpers/fake-android-sdk.js";
import { openLive } from "../helpers/live-socket.js";
import { signedInUser, upgradeStatus } from "../helpers/users.js";

// The owner's device view over its WebSocket (/api/devices/:id/stream,
// device-websocket.js) on an application whose devices run on the fake SDK: fake
// emulator and adb processes.
const timeout = 90000;
const owner = { kind: "owner" };
const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Opens the stream of device `id` and records what arrives: `states`, `frames`
 * (`{ header, image }`), `errors`; `until(check)` waits for something recorded,
 * `closed` resolves with the close code, `refused` with the status of a refused
 * upgrade.
 */
function openStream(f, id, { cookie = f.cookie, origin = f.url } = {}) {
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/api/devices/${id}/stream`, {
    origin,
    headers: cookie ? { cookie } : {},
  });
  const seen = { states: [], frames: [], errors: [] };
  ws.on("message", (data, binary) => {
    if (binary) {
      const bytes = Buffer.from(data);
      const length = bytes.readUInt32BE(0);
      seen.frames.push({
        header: JSON.parse(bytes.subarray(4, 4 + length).toString()),
        image: bytes.subarray(4 + length),
      });
      return;
    }
    const message = JSON.parse(String(data));
    if (message.type === "state") seen.states.push(message.state);
    else if (message.type === "error") seen.errors.push(message);
    else throw Error(`unexpected message ${message.type}`);
  });
  ws.on("error", () => {});
  const refused = new Promise((resolve) => {
    ws.once("unexpected-response", (_req, res) => {
      res.destroy();
      resolve(res.statusCode);
    });
    ws.once("open", () => resolve(null));
  });
  const closed = new Promise((resolve) => ws.once("close", (code) => resolve(code)));
  return {
    ws,
    ...seen,
    refused,
    closed,
    send: (message) =>
      ws.send(typeof message === "string" ? message : JSON.stringify(message)),
    state: () => seen.states.at(-1),
    until: (check, what) => waitUntil(check, { describe: what }),
  };
}

async function app(t, view = {}) {
  const a = await devicesApp(t, { options: { view: { frameMs: 40, ...view } } });
  const device = await (
    await a.f.request("/api/devices", { method: "POST", body: { name: "Pixel" } })
  ).json();
  const phone = fakeDevice(a.fake.state, `emulator-${a.ports.consolePorts.first}`);
  const start = () => a.devices.startDevice(device.id, { caller: owner });
  const view_ = async () =>
    (await (await a.f.request("/api/devices")).json()).devices.find(
      (entry) => entry.id === device.id,
    );
  return { ...a, device, phone, start, deviceView: view_ };
}

test(
  "the device stream is the owner's alone, behind the login and the origin check",
  { timeout },
  async (t) => {
    const { f, device } = await app(t);
    // Without the login cookie, or from a foreign origin, nothing is streamed.
    assert.equal(await openStream(f, device.id, { cookie: null }).refused, 401);
    assert.equal(
      await openStream(f, device.id, { origin: "https://evil.example" }).refused,
      403,
    );
    // A restricted user gets what an unknown path gets, for a device that exists.
    const user = await signedInUser(f);
    assert.equal(
      await upgradeStatus(f, `/api/devices/${device.id}/stream`, user.cookie),
      404,
    );
    // A device that does not exist is an unknown path for the owner too.
    assert.equal(await openStream(f, "d-000000000000").refused, 404);
    const stream = openStream(f, device.id);
    assert.equal(await stream.refused, null);
    await stream.until(() => stream.states.length > 0, "the first state");
    stream.ws.close();
    await stream.closed;
  },
);

test(
  "the owner watches a device: its state, frames when the screen changes, and a pause",
  { timeout },
  async (t) => {
    const { f, device, devices, start, deviceView, fake } = await app(t);
    const stream = openStream(f, device.id);
    await stream.until(() => stream.states.length > 0, "the first state");
    // Stopped: the view says so and starts nothing.
    assert.equal(stream.state().status, "stopped");
    assert.equal(stream.state().name, "Pixel");
    assert.deepEqual(stream.state().control, { held: false, mine: false });
    assert.equal(stream.state().frameMs, 40);
    assert.equal((await deviceView()).viewers, 1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await deviceView()).state, "stopped");
    assert.equal(stream.frames.length, 0);
    await start();
    await stream.until(() => stream.frames.length > 0, "the first frame");
    assert.equal(stream.state().status, "live");
    const [first] = stream.frames;
    assert.deepEqual(first.header, {
      seq: 1,
      width: 720,
      height: 1600,
      mimeType: "image/png",
    });
    assert.deepEqual([...first.image.subarray(0, 8)], png);
    await stream.until(() => stream.state().screen, "the screen's size");
    assert.deepEqual(stream.state().screen, { width: 720, height: 1600 });
    // The screen does not change: it is read again and again, and sent once.
    const reads = () =>
      fake.calls().filter(({ argv }) => argv.join(" ").endsWith("exec-out screencap -p"))
        .length;
    const before = reads();
    await stream.until(() => reads() >= before + 3, "further reads of the screen");
    assert.equal(stream.frames.length, 1);
    // Something happens on the device: the next frame arrives.
    await devices.adb(device.id, ["shell", "input tap 5 6"], { caller: owner });
    await stream.until(() => stream.frames.length === 2, "the changed frame");
    assert.equal(stream.frames[1].header.seq, 2);
    // Reading the screen was no use of the device.
    const used = (await deviceView()).lastUsedAt;
    await stream.until(() => reads() >= before + 6, "reads after the tap");
    assert.equal((await deviceView()).lastUsedAt, used);
    // A hidden tab is no viewer and nothing is read for it.
    stream.send({ type: "visible", visible: false });
    await stream.until(async () => (await deviceView()).viewers === 0, "no viewer");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const paused = reads();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(reads(), paused);
    // Shown again: the newest frame at once.
    stream.send({ type: "visible", visible: true });
    await stream.until(() => stream.frames.length === 3, "the frame on return");
    assert.equal(stream.frames[2].header.seq, 2);
    assert.equal((await deviceView()).viewers, 1);
    // Closed: no viewer, no reads.
    stream.ws.close();
    await stream.closed;
    await stream.until(async () => (await deviceView()).viewers === 0, "no viewer");
    await new Promise((resolve) => setTimeout(resolve, 150));
    const closed = reads();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(reads(), closed);
  },
);

test(
  "the owner takes a device over, operates it and hands it back",
  { timeout },
  async (t) => {
    const a = await app(t);
    const { f, device, devices, phone, deviceView } = a;
    await a.start();
    devices.registerGrants("session", (id) =>
      id === "s1" ? [{ deviceId: device.id, manage: false }] : [],
    );
    const session = { kind: "session", id: "s1", name: "Checkout" };
    const handBacks = [];
    f.application.deviceLiveView.onHandBack = (event) => handBacks.push(event);
    const live = openLive(f);
    await live.next((frame) => frame.type === "hello");
    live.send({ op: "sub", topic: "devices" });
    const stream = openStream(f, device.id);
    await stream.until(() => stream.frames.length > 0, "the first frame");
    // Input without the lease reaches nothing.
    stream.send({ type: "tap", x: 5, y: 6 });
    await stream.until(() => stream.errors.length === 1, "the refusal");
    assert.deepEqual(stream.errors[0], { type: "error", code: "DEVICE_NOT_HOLDER" });
    assert.deepEqual(phone.read().events, []);
    // A session asks for the takeover; the view and the topic show it.
    devices.requestTakeover(device.id, session, { reason: "Sign in to the shop" });
    await stream.until(
      () => stream.state().takeoverRequests.length === 1,
      "the request in the view",
    );
    assert.deepEqual(
      stream
        .state()
        .takeoverRequests.map(({ kind, id, name, reason }) => [kind, id, name, reason]),
      [["session", "s1", "Checkout", "Sign in to the shop"]],
    );
    const pushed = (check) =>
      live.next((frame) => {
        const entry = frame.data?.devices?.find((item) => item.id === device.id);
        return frame.topic === "devices" && entry && check(entry);
      }, 10000);
    stream.send({ type: "take" });
    await stream.until(() => stream.state().control.held, "the lease");
    const { control } = stream.state();
    assert.equal(control.mine, true);
    assert.equal(control.warning, false);
    assert.ok(control.expiresAt > Date.now() + 9 * 60000);
    assert.ok(control.expiresAt <= Date.now() + 10 * 60000);
    // The device view and its topic say that it is held, until when and by whom.
    const held = await pushed((entry) => entry.held);
    const entry = held.data.devices.find((item) => item.id === device.id);
    assert.deepEqual(entry.hold, { until: control.expiresAt, by: "owner" });
    assert.deepEqual(entry.takeoverRequests, []);
    assert.equal((await deviceView()).held, true);
    // Agents and sessions wait meanwhile.
    await assert.rejects(devices.adb(device.id, ["shell", "id"], { caller: session }), {
      code: "DEVICE_HELD",
    });
    // The holder's input arrives as it was meant, whatever the text contains.
    const text = 'it\'s 100%sure; $(reboot) `id` "x" \\ #';
    stream.send({ type: "tap", x: 5, y: 6 });
    stream.send({ type: "tap", x: 7, y: 8, longPress: true });
    stream.send({ type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 100 });
    stream.send({ type: "key", key: "back" });
    await stream.until(() => phone.read().events.length === 4, "the four inputs");
    stream.send({ type: "text", text });
    await stream.until(() => phone.read().typed === text, "the typed text");
    assert.deepEqual(phone.read().events, [
      "tap 5 6",
      "swipe 7 8 7 8 800",
      "swipe 1 2 3 4 100",
      "keyevent KEYCODE_BACK",
    ]);
    // What it changed shows.
    const shown = stream.frames.length;
    await stream.until(() => stream.frames.length > shown || shown > 1, "a new frame");
    // Malformed, out of the screen or not typeable: refused by its code, nothing sent.
    stream.send({ type: "tap", x: 720, y: 1 });
    stream.send({ type: "key", key: "home; reboot" });
    stream.send({ type: "text", text: "Grüße" });
    await stream.until(() => stream.errors.length === 4, "three refusals");
    assert.deepEqual(
      stream.errors.slice(1).map((error) => error.code),
      ["DEVICE_INPUT_INVALID", "DEVICE_INPUT_INVALID", "DEVICE_TEXT_UNSUPPORTED"],
    );
    assert.equal(phone.read().events.length, 4);
    // Hand-back: free again, and who waited is announced.
    stream.send({ type: "handBack" });
    await stream.until(() => !stream.state().control.held, "the release");
    await pushed((item) => !item.held && item.hold === null);
    assert.deepEqual(handBacks, [
      {
        device: { id: device.id, name: "Pixel" },
        reason: "owner",
        callers: [{ kind: "session", id: "s1", name: "Checkout" }],
      },
    ]);
    assert.equal(
      (await devices.adb(device.id, ["shell", "id"], { caller: session })).code,
      0,
    );
    // The session shows as a recent user of the device.
    assert.deepEqual(
      (await deviceView()).recentUsers.map(({ kind, id, name }) => [kind, id, name]),
      [["session", "s1", "Checkout"]],
    );
    live.ws.close();
    stream.ws.close();
    await stream.closed;
  },
);

test("the owner's input is bounded in rate", { timeout }, async (t) => {
  const a = await app(t);
  const { f, device, phone } = a;
  await a.start();
  const stream = openStream(f, device.id);
  await stream.until(() => stream.states.length > 0, "the first state");
  stream.send({ type: "take" });
  await stream.until(() => stream.state().control.held, "the lease");
  for (let i = 0; i < 60; i++) stream.send({ type: "key", key: "volume_up" });
  await stream.until(() => stream.errors.length >= 36, "the dropped inputs");
  assert.ok(stream.errors.every((error) => error.code === "DEVICE_INPUT_DROPPED"));
  // At most the burst and what was refilled meanwhile was accepted, and of those
  // only a few wait for the device at once.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(phone.read().events.length <= 24, String(phone.read().events.length));
  assert.ok(phone.read().events.length >= 1);
  stream.ws.close();
  await stream.closed;
});

test(
  "a message that is too large, binary, no JSON or unknown closes the stream",
  { timeout },
  async (t) => {
    const { f, device } = await app(t);
    // 4400: the view and the server do not speak the same protocol. Never the code
    // of a login that ended (4401).
    for (const [message, code] of [
      [JSON.stringify({ type: "text", text: "x".repeat(9000) }), 1009],
      [Buffer.from([1, 2, 3]), 4400],
      ["not json", 4400],
      [JSON.stringify({ type: "shell", command: "reboot" }), 4400],
      [JSON.stringify({ type: "start" }), 4400],
    ]) {
      const stream = openStream(f, device.id);
      await stream.until(() => stream.states.length > 0, "the first state");
      stream.ws.send(message);
      assert.equal(await stream.closed, code, String(message).slice(0, 40));
    }
  },
);

test(
  "a lease whose holder went away ends after its grace; a device has few views",
  { timeout },
  async (t) => {
    const a = await app(t, { graceMs: 300 });
    const { f, device, deviceView } = a;
    await a.start();
    const stream = openStream(f, device.id);
    await stream.until(() => stream.states.length > 0, "the first state");
    stream.send({ type: "take" });
    await stream.until(() => stream.state().control.held, "the lease");
    stream.ws.close();
    await stream.closed;
    assert.equal((await deviceView()).held, true);
    await waitUntil(async () => !(await deviceView()).held, {
      describe: "the release after the grace",
    });
    // Eight views at once; a ninth is asked to try again later.
    const views = [];
    for (let i = 0; i < 8; i++) {
      const view = openStream(f, device.id);
      await view.until(() => view.states.length > 0, "a view's state");
      views.push(view);
    }
    assert.equal((await deviceView()).viewers, 8);
    assert.equal(await openStream(f, device.id).closed, 1013);
    // A tab in the background makes room for a ninth view and is told to come back
    // when it is shown (4409).
    views[3].send({ type: "visible", visible: false });
    await waitUntil(async () => (await deviceView()).viewers === 7, {
      describe: "the hidden view",
    });
    const ninth = openStream(f, device.id);
    await ninth.until(() => ninth.states.length > 0, "the ninth view's state");
    assert.equal(await views[3].closed, 4409);
    views[3] = ninth;
    assert.equal((await deviceView()).viewers, 8);
    // A deleted device ends its views.
    await f.request(`/api/devices/${device.id}/stop`, { method: "POST" });
    assert.equal(
      (await f.request(`/api/devices/${device.id}`, { method: "DELETE" })).status,
      204,
    );
    assert.deepEqual(
      await Promise.all(views.map((view) => view.closed)),
      Array(8).fill(1000),
    );
    assert.equal(views[0].state().status, "gone");
  },
);

test("the owner dismisses takeover requests", { timeout }, async (t) => {
  const { f, device, devices, deviceView } = await app(t);
  devices.registerGrants("agent", () => [{ deviceId: device.id, manage: false }]);
  devices.requestTakeover(device.id, { kind: "agent", id: "a1", name: "Home" });
  assert.equal((await deviceView()).takeoverRequests.length, 1);
  const route = `/api/devices/${device.id}/takeover-requests`;
  assert.equal((await f.request(route, { method: "DELETE" })).status, 204);
  assert.deepEqual((await deviceView()).takeoverRequests, []);
  assert.equal((await f.request(route, { method: "DELETE" })).status, 204);
  const unknown = await f.request("/api/devices/d-000000000000/takeover-requests", {
    method: "DELETE",
  });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).code, "DEVICE_NOT_FOUND");
  const user = await signedInUser(f);
  const foreign = await fetch(`${f.url}${route}`, {
    method: "DELETE",
    headers: { cookie: user.cookie, origin: f.url },
  });
  assert.equal(foreign.status, 404);
});

test("the views close when AgentPier stops", { timeout }, async (t) => {
  const a = await app(t);
  const { f, device, devices } = a;
  await a.start();
  const stream = openStream(f, device.id);
  await stream.until(() => stream.states.length > 0, "the first state");
  stream.send({ type: "take" });
  await stream.until(() => stream.state().control.held, "the lease");
  f.application.deviceLiveView.close();
  assert.equal(await stream.closed, 1001);
  assert.equal(devices.device(device.id).held, false);
  assert.equal(devices.device(device.id).viewers, 0);
  // The page connects again a second later: while AgentPier stops there is no view.
  const again = openStream(f, device.id);
  assert.equal(await again.refused, 503);
  assert.equal(devices.device(device.id).held, false);
  assert.equal(devices.device(device.id).viewers, 0);
});

test(
  "a refused view that sends an oversized message does not take the server down",
  { timeout },
  async (t) => {
    // An error on a socket nobody listens to would be an uncaught exception of the
    // server process, which the test shares.
    const uncaught = [];
    const onUncaught = (error) => uncaught.push(error?.message || String(error));
    process.on("uncaughtException", onUncaught);
    t.after(() => process.off("uncaughtException", onUncaught));
    const { f, device } = await app(t);
    const views = [];
    for (let i = 0; i < 8; i++) {
      const view = openStream(f, device.id);
      await view.until(() => view.states.length > 0, "a view's state");
      views.push(view);
    }
    // The ninth view is refused; what it sends before the close is over is too large.
    for (let attempt = 0; attempt < 20; attempt++) {
      const view = openStream(f, device.id);
      view.ws.once("open", () => {
        try {
          view.ws.send("x".repeat(20000));
          view.ws.send(Buffer.alloc(20000));
        } catch {
          // Closed meanwhile.
        }
      });
      const code = await view.closed;
      if (attempt === 0) assert.equal(code, 1013);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(uncaught, []);
    for (const view of views) view.ws.close();
    await Promise.all(views.map((view) => view.closed));
  },
);

test(
  "a login that ends closes its views as such and releases the device at once",
  { timeout },
  async (t) => {
    // The default grace of 30 s: the release below is not the grace's.
    const a = await app(t);
    const { f, device, devices } = a;
    await a.start();
    devices.registerGrants("session", () => [{ deviceId: device.id, manage: false }]);
    const handBacks = [];
    f.application.deviceLiveView.onHandBack = (event) => handBacks.push(event);
    const stream = openStream(f, device.id);
    await stream.until(() => stream.states.length > 0, "the first state");
    stream.send({ type: "take" });
    await stream.until(() => stream.state().control.held, "the lease");
    await assert.rejects(
      devices.adb(device.id, ["shell", "id"], { caller: { kind: "session", id: "s1" } }),
      { code: "DEVICE_HELD" },
    );
    assert.equal((await f.request("/auth/logout", { method: "POST" })).status, 204);
    assert.equal(await stream.closed, 4401);
    assert.equal(devices.device(device.id).held, false);
    // Who waited hears that the device is free, as after any other end of the lease.
    assert.deepEqual(
      handBacks.map((event) => [event.reason, event.callers.map((caller) => caller.id)]),
      [["left", ["s1"]]],
    );
  },
);

test(
  "a device that went away between the upgrade and the view closes as deleted",
  { timeout },
  async (t) => {
    const { f, device } = await app(t);
    const live = f.application.deviceLiveView;
    const subscribe = live.subscribe.bind(live);
    live.subscribe = () => {
      throw Object.assign(Error("DEVICE_NOT_FOUND"), {
        code: "DEVICE_NOT_FOUND",
        status: 404,
      });
    };
    assert.equal(await openStream(f, device.id).closed, 1000);
    // Anything else that keeps a view from starting is the server's fault, not the
    // login's: the page tries again.
    live.subscribe = () => {
      throw Error("unexpected");
    };
    assert.equal(await openStream(f, device.id).closed, 1011);
    live.subscribe = subscribe;
  },
);
