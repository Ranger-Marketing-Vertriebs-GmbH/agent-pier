import test from "node:test";
import assert from "node:assert/strict";
import { readRoute, routePath } from "../../web/app/routes.js";
import {
  LONG_PRESS_MS,
  SWIPE_PX,
  devicePoint,
  gestureCommand,
  gestureOf,
  MAX_TYPED,
  typedText,
  moved,
  touchCommand,
} from "../../web/features/devices/view/device-pointer.js";
import {
  deviceStreamAddress,
  idleStream,
  leaseClock,
  leaseSeconds,
  reconnects,
  retryDelay,
  streamReducer,
  unopened,
  waitsUntilShown,
} from "../../web/features/devices/view/device-stream.js";
import { takeoverDeviceId } from "../../web/features/devices/view/device-takeover-href.js";
import { deviceViewRoute, devicesRoute } from "../../web/features/devices/routes.js";
import { takeoverUrl } from "../../web/features/assistants/browser/takeover-link.js";
import {
  deviceRowView,
  devicesInUse,
  userNames,
} from "../../web/features/devices/device-view.js";
import { setLanguage } from "../../web/lib/i18n/index.js";
import { device } from "../helpers/devices-fixture.js";

setLanguage("en");

// The pure rules of the owner's live view of a device (web/features/devices/view/):
// where a pointer is on the device, which gesture a press was, the stream's states
// and the lease's clock, the view's route and the take-over link.
const screen = { width: 720, height: 1600 };
const id = "d-0000000000a1";

test("a point of the picture is a device pixel at every scale and offset", () => {
  // The picture at a quarter of the device's size, somewhere on the page.
  const small = { left: 100, top: 50, width: 180, height: 400 };
  assert.deepEqual(devicePoint(small, screen, 100, 50), { x: 0, y: 0 });
  assert.deepEqual(devicePoint(small, screen, 190, 250), { x: 360, y: 800 });
  assert.deepEqual(devicePoint(small, screen, 145, 150), { x: 180, y: 400 });
  // The same place in a picture one and a half times the device's size.
  const large = { left: 0, top: 0, width: 1080, height: 2400 };
  assert.deepEqual(devicePoint(large, screen, 540, 1200), { x: 360, y: 800 });
  assert.deepEqual(devicePoint(large, screen, 270, 600), { x: 180, y: 400 });
  // Fractions of a CSS pixel (a high pixel density, a zoomed page) keep the place.
  const odd = { left: 12.5, top: 7.25, width: 233.33, height: 518.52 };
  assert.deepEqual(devicePoint(odd, screen, 12.5 + 233.33 / 2, 7.25 + 518.52 / 2), {
    x: 360,
    y: 800,
  });
  // The last pixel is inside; a point beyond the picture counts as its edge.
  assert.deepEqual(devicePoint(small, screen, 279.99, 449.99), { x: 719, y: 1599 });
  assert.deepEqual(devicePoint(small, screen, 280, 450), { x: 719, y: 1599 });
  assert.deepEqual(devicePoint(small, screen, 5000, 5000), { x: 719, y: 1599 });
  assert.deepEqual(devicePoint(small, screen, -20, 0), { x: 0, y: 0 });
  // Whole numbers within the screen, as the server demands.
  for (let step = 0; step <= 400; step += 7) {
    const point = devicePoint(small, screen, 100 + step * 0.45, 50 + step);
    assert.ok(Number.isInteger(point.x) && point.x >= 0 && point.x < 720);
    assert.ok(Number.isInteger(point.y) && point.y >= 0 && point.y < 1600);
  }
  // A landscape device.
  assert.deepEqual(
    devicePoint(
      { left: 0, top: 0, width: 800, height: 360 },
      { width: 1600, height: 720 },
      400,
      180,
    ),
    { x: 800, y: 360 },
  );
  // No size yet: no point.
  for (const [box, size] of [
    [null, screen],
    [{ left: 0, top: 0, width: 0, height: 400 }, screen],
    [small, null],
    [small, { width: 0, height: 1600 }],
    [small, { width: 720.5, height: 1600 }],
  ])
    assert.equal(devicePoint(box, size, 10, 10), null);
});

test("a press is a tap, a long press or a swipe by how far it moved and how long it was held", () => {
  const start = { clientX: 200, clientY: 300, at: 1000 };
  const end = (dx, dy, ms) => ({ clientX: 200 + dx, clientY: 300 + dy, at: 1000 + ms });
  assert.equal(gestureOf(start, end(0, 0, 80)), "tap");
  // A shaky finger is still a tap, and still a long press.
  assert.equal(gestureOf(start, end(SWIPE_PX - 3, 0, LONG_PRESS_MS - 1)), "tap");
  assert.equal(gestureOf(start, end(0, 0, LONG_PRESS_MS)), "longPress");
  assert.equal(gestureOf(start, end(4, 4, 2000)), "longPress");
  // From the threshold on it is a swipe, however long it took.
  assert.equal(gestureOf(start, end(SWIPE_PX, 0, 80)), "swipe");
  assert.equal(gestureOf(start, end(0, -SWIPE_PX, 3000)), "swipe");
  assert.equal(gestureOf(start, end(8, 8, 80)), "swipe");
  assert.equal(moved(start, end(7, 7, 0)), false);
  assert.equal(moved(start, end(-8, 8, 0)), true);
});

test("one command goes out per gesture, in device pixels", () => {
  const box = { left: 100, top: 50, width: 180, height: 400 };
  const at = (x, y, ms) => ({ clientX: x, clientY: y, at: ms });
  assert.deepEqual(gestureCommand(box, screen, at(190, 250, 0), at(190, 250, 90)), {
    type: "tap",
    x: 360,
    y: 800,
  });
  assert.deepEqual(gestureCommand(box, screen, at(190, 250, 0), at(191, 250, 700)), {
    type: "tap",
    x: 360,
    y: 800,
    longPress: true,
  });
  assert.deepEqual(gestureCommand(box, screen, at(190, 350, 0), at(190, 150, 240.4)), {
    type: "swipe",
    x1: 360,
    y1: 1200,
    x2: 360,
    y2: 400,
    durationMs: 240,
  });
  // The duration stays within what the server takes; the end stays on the screen.
  assert.equal(
    gestureCommand(box, screen, at(190, 350, 0), at(190, 150, 12)).durationMs,
    50,
  );
  const long = gestureCommand(box, screen, at(190, 350, 0), at(900, -300, 60000));
  assert.equal(long.durationMs, 5000);
  assert.deepEqual([long.x2, long.y2], [719, 0]);
  assert.equal(gestureCommand(null, screen, at(1, 1, 0), at(1, 1, 1)), null);
  assert.equal(gestureCommand(box, null, at(1, 1, 0), at(1, 1, 1)), null);
});

test("a touch of a live gesture names its action and the device pixel under the pointer", () => {
  const box = { left: 100, top: 50, width: 180, height: 400 };
  const screen = { width: 720, height: 1600 };
  assert.deepEqual(touchCommand(box, screen, "down", 190, 250), {
    type: "touch",
    action: "down",
    x: 360,
    y: 800,
  });
  // A pointer that left the screen stays on its nearest edge.
  assert.deepEqual(touchCommand(box, screen, "move", 900, -300), {
    type: "touch",
    action: "move",
    x: 719,
    y: 0,
  });
  assert.deepEqual(touchCommand(box, screen, "up", 100, 50), {
    type: "touch",
    action: "up",
    x: 0,
    y: 0,
  });
  assert.equal(touchCommand(null, screen, "down", 1, 1), null);
  assert.equal(touchCommand(box, null, "down", 1, 1), null);
  // The text field sends what the server takes in one message.
  assert.equal(MAX_TYPED, 1000);
  // A text is cut to whole characters: never half of an emoji's surrogate pair,
  // which the device would refuse.
  assert.equal(typedText("abc"), "abc");
  assert.equal(typedText("x".repeat(1200)).length, 1000);
  const emoji = "😀".repeat(600);
  assert.equal(typedText(`x${emoji}`), `x${"😀".repeat(499)}`);
  assert.equal(typedText(`x${emoji}`).length, 999);
  assert.equal(typedText(emoji), "😀".repeat(500));
  // What a browser's own maxLength leaves of a pasted text: 999 units and a half.
  assert.equal(typedText(`x${emoji}`.slice(0, 1000)), `x${"😀".repeat(499)}`);
  assert.equal(typedText("ab😀", 3), "ab");
  assert.equal(typedText("ab😀", 4), "ab😀");
});

test("the stream's messages and closes become the view's state", () => {
  let view = idleStream;
  assert.equal(view.link, "connecting");
  assert.equal(view.state, null);
  view = streamReducer(view, { type: "open" });
  assert.equal(view.link, "open");
  view = streamReducer(view, {
    type: "state",
    state: {
      id,
      name: "Pixel",
      status: "live",
      failure: null,
      screen,
      frameMs: 350,
      control: { held: true, mine: true, warning: false, expiresAt: 5000 },
      takeoverRequests: [
        { kind: "agent", id: "a", name: "Home", reason: "Sign in" },
        null,
      ],
    },
  });
  assert.deepEqual(view.state, {
    name: "Pixel",
    platform: "android",
    keys: null,
    driver: null,
    status: "live",
    failure: null,
    presence: null,
    screen,
    control: { held: true, mine: true, warning: false, expiresAt: 5000 },
    takeoverRequests: [{ kind: "agent", id: "a", name: "Home", reason: "Sign in" }],
  });
  // A refusal shows until the next command goes out.
  view = streamReducer(view, { type: "error", code: "DEVICE_INPUT_DROPPED" });
  assert.equal(view.error, "DEVICE_INPUT_DROPPED");
  assert.equal(streamReducer(view, { type: "error" }).error, "DEVICE_INPUT_DROPPED");
  view = streamReducer(view, { type: "sent" });
  assert.equal(view.error, null);
  assert.equal(streamReducer(view, { type: "sent" }), view);
  assert.equal(streamReducer(view, { type: "unsent" }).error, "NOT_CONNECTED");
  assert.equal(streamReducer(view, { type: "something" }), view);
  // A drop: connecting again, and nobody holds from here meanwhile.
  const dropped = streamReducer(view, { type: "closed", code: 1006 });
  assert.equal(dropped.link, "waiting");
  assert.deepEqual(dropped.state.control, { held: false, mine: false });
  assert.equal(dropped.state.status, "live");
  assert.equal(streamReducer(view, { type: "closed", code: 1013 }).link, "full");
  assert.equal(streamReducer(view, { type: "closed", code: 1001 }).link, "waiting");
  // A new state after the reconnect is the truth again.
  assert.equal(
    streamReducer(dropped, { type: "state", state: { status: "stopped" } }).link,
    "open",
  );
  // The device was deleted, or the login ended: nothing more comes.
  const gone = streamReducer(view, { type: "closed", code: 1000 });
  assert.equal(gone.link, "ended");
  assert.equal(gone.state.status, "gone");
  assert.equal(
    streamReducer(idleStream, { type: "closed", code: 1000 }).state.status,
    "gone",
  );
  const ended = streamReducer(view, { type: "closed", code: 4401 });
  assert.deepEqual([ended.link, ended.error], ["ended", "ENDED"]);
  assert.deepEqual(ended.state.control, { held: false, mine: false });
  // The view and the server did not understand each other: a reload helps, the
  // login is fine.
  const protocol = streamReducer(view, { type: "closed", code: 4400 });
  assert.deepEqual([protocol.link, protocol.error], ["ended", "PROTOCOL"]);
  // 1008 is no code of the device stream: a drop like any other, tried again.
  assert.equal(streamReducer(view, { type: "closed", code: 1008 }).link, "waiting");
  assert.equal(streamReducer(idleStream, { type: "closed", code: 1006 }).state, null);
});

test("a socket that could not open is explained by one read of the devices", () => {
  const listed = { status: 200, devices: [{ id }, { id: "d-0000000000b2" }] };
  // The device is there and the login holds: a drop, tried again.
  assert.equal(unopened(id, listed), "retry");
  // The login ended (the upgrade was refused with 401).
  assert.equal(unopened(id, { status: 401 }), "ended");
  // The device is gone, or the devices are not this login's to see (404).
  assert.equal(unopened("d-00000000dead", listed), "gone");
  assert.equal(unopened(id, { status: 404 }), "gone");
  // The server cannot be reached or fails: nothing is known, so it is tried again.
  for (const answer of [{ status: 0 }, { status: 503 }, { status: 200 }, undefined])
    assert.equal(unopened(id, answer), "retry");
  // What the read says becomes the view's state, and nothing is tried again.
  const ended = streamReducer(idleStream, { type: "unopened", outcome: "ended" });
  assert.deepEqual([ended.link, ended.error], ["ended", "ENDED"]);
  const gone = streamReducer(idleStream, { type: "unopened", outcome: "gone" });
  assert.deepEqual([gone.link, gone.state.status], ["ended", "gone"]);
  const retry = streamReducer(idleStream, { type: "unopened", outcome: "retry" });
  assert.equal(retry.link, "waiting");
});

test("a hidden view that made room connects again only when it is shown", () => {
  const live = streamReducer(idleStream, {
    type: "state",
    state: {
      status: "live",
      control: { held: true, mine: true, warning: false, expiresAt: 5000 },
    },
  });
  const paused = streamReducer(live, { type: "closed", code: 4409 });
  // No problem to report, and nobody holds from a view that is gone.
  assert.equal(paused.link, "paused");
  assert.equal(paused.error, null);
  assert.deepEqual(paused.state.control, { held: false, mine: false });
  assert.equal(waitsUntilShown(4409), true);
  for (const code of [1000, 1001, 1006, 1013]) assert.equal(waitsUntilShown(code), false);
  // It is connected again (when shown), so it is no end of the view.
  assert.equal(reconnects(4409), true);
});

test("a state the build does not know is shown as far as it can be", () => {
  const shown = (state) => streamReducer(idleStream, { type: "state", state }).state;
  assert.equal(shown({ status: "levitating" }).status, "failed");
  for (const status of [
    "live",
    "starting",
    "stopping",
    "stopped",
    "failed",
    "busy",
    "gone",
  ])
    assert.equal(shown({ status }).status, status);
  assert.equal(shown({ status: "live" }).screen, null);
  assert.equal(
    shown({ status: "live", screen: { width: "720", height: 1600 } }).screen,
    null,
  );
  assert.deepEqual(shown({ status: "live" }).control, { held: false, mine: false });
  assert.deepEqual(shown({ status: "live", control: { held: true } }).control, {
    held: true,
    mine: false,
    warning: false,
    expiresAt: null,
  });
  assert.deepEqual(shown({ status: "live", takeoverRequests: "x" }).takeoverRequests, []);
  assert.deepEqual(
    shown({ status: "failed", failure: { code: "DEVICE_START_FAILED" } }).failure,
    {
      code: "DEVICE_START_FAILED",
    },
  );
});

test("a dropped view connects again with a growing wait, a deleted device never", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 9].map((attempt) => retryDelay(attempt, 1006)),
    [1000, 2000, 4000, 8000, 15000, 15000, 15000],
  );
  assert.equal(retryDelay(0, 1013), 10000);
  assert.equal(retryDelay(7, 1013), 10000);
  assert.equal(retryDelay(-1, 1001), 1000);
  for (const code of [1001, 1006, 1008, 1009, 1011, 1013, 4409])
    assert.equal(reconnects(code), true);
  for (const code of [1000, 4400, 4401]) assert.equal(reconnects(code), false);
  assert.equal(
    deviceStreamAddress(id, { protocol: "https:", host: "pier.example:8443" }),
    `wss://pier.example:8443/api/devices/${id}/stream`,
  );
  assert.equal(
    deviceStreamAddress(id, { protocol: "http:", host: "127.0.0.1:4380" }),
    `ws://127.0.0.1:4380/api/devices/${id}/stream`,
  );
});

test("the lease counts down in whole seconds and never below zero", () => {
  assert.equal(leaseSeconds(600000, 0), 600);
  assert.equal(leaseSeconds(600000, 1), 600);
  assert.equal(leaseSeconds(600000, 1000), 599);
  assert.equal(leaseSeconds(600000, 599001), 1);
  assert.equal(leaseSeconds(600000, 600000), 0);
  assert.equal(leaseSeconds(600000, 700000), 0);
  assert.equal(leaseSeconds(null, 0), null);
  assert.equal(leaseSeconds(undefined, 0), null);
  assert.deepEqual([600, 599, 61, 60, 59, 9, 0].map(leaseClock), [
    "10:00",
    "9:59",
    "1:01",
    "1:00",
    "0:59",
    "0:09",
    "0:00",
  ]);
});

test("a device's view has its own address below the device list", () => {
  assert.equal(routePath(devicesRoute()), "/devices");
  assert.equal(routePath(deviceViewRoute(id)), `/devices/${id}`);
  assert.equal(
    routePath(deviceViewRoute(id, { takeover: true })),
    `/devices/${id}?takeover=1`,
  );
  const read = (pathname, search = "") => readRoute({ pathname, search, hash: "" });
  assert.deepEqual(read(`/devices/${id}`), { view: "devices", deviceId: id });
  assert.deepEqual(read(`/devices/${id}/`), { view: "devices", deviceId: id });
  assert.equal(read(`/devices/${id}`, "?takeover=1").takeover, true);
  assert.equal(read(`/devices/${id}`, "?takeover=yes").takeover, undefined);
  assert.equal(
    routePath(read(`/devices/${id}`, "?takeover=1")),
    `/devices/${id}?takeover=1`,
  );
  // The list keeps its address and knows no device.
  assert.deepEqual(read("/devices"), { view: "devices" });
  assert.deepEqual(read("/devices", "?takeover=1"), { view: "devices" });
  // No other id, nothing below a view, and nothing of it under Settings any more.
  for (const pathname of [
    "/devices/pixel",
    "/devices/d-00000000000",
    "/devices/d-0000000000A1",
    `/devices/${id}/more`,
    "/settings/devices",
    `/settings/devices/${id}`,
    `/settings/backups/${id}`,
  ])
    assert.equal(read(pathname).view, "missing", pathname);
});

test("a device's take-over link passes the chat's URL check, and nothing like it", () => {
  const link = `agentpier:device-takeover/${id}`;
  assert.equal(takeoverDeviceId(link), id);
  assert.equal(takeoverUrl(link), link);
  assert.equal(takeoverUrl("agentpier:browser-takeover"), "agentpier:browser-takeover");
  for (const url of [
    "agentpier:device-takeover/",
    "agentpier:device-takeover/pixel",
    `agentpier:device-takeover/${id}/x`,
    `agentpier:device-takeover/${id}?takeover=1`,
    `AGENTPIER:device-takeover/${id}`,
    ` agentpier:device-takeover/${id}`,
    "agentpier:device-takeover/d-0000000000a1\njavascript:alert(1)",
    "javascript:alert(1)",
    null,
    42,
  ]) {
    assert.equal(takeoverDeviceId(url), null, String(url));
    if (typeof url === "string") assert.equal(takeoverUrl(url), "", url);
  }
  assert.equal(takeoverUrl("https://example.org/a"), "https://example.org/a");
});

test("the devices an agent or a session works with: who asks first, then the latest use", () => {
  const access = {
    devices: [
      { id: "d-1", name: "Old", usedAt: 100, takeoverRequested: false },
      { id: "d-2", name: "Unused", usedAt: null, takeoverRequested: false },
      { id: "d-3", name: "New", usedAt: 300, takeoverRequested: false },
      { id: "d-4", name: "Asks", usedAt: 50, takeoverRequested: true },
      { id: "d-5", name: "Asks unused", usedAt: null, takeoverRequested: true },
      null,
      { name: "No id", usedAt: 500 },
    ],
  };
  assert.deepEqual(
    devicesInUse(access).map((entry) => entry.name),
    ["Asks", "Asks unused", "New", "Old"],
  );
  for (const none of [null, undefined, {}, { devices: null }, { devices: [] }])
    assert.deepEqual(devicesInUse(none), []);
});

test("a device's row says who holds it until when, who watches and who used it", () => {
  const options = {
    availability: { available: true, reason: null },
    bytes: (value) => `${value} B`,
    time: (at) => `T${at}`,
  };
  const row = deviceRowView(
    device({
      state: "running",
      held: true,
      hold: { until: 1234, by: "owner" },
      viewers: 2,
      recentUsers: [
        { kind: "agent", id: "home", name: "Home", at: 3 },
        { kind: "session", id: "s1", name: "Deploy", at: 2 },
        { kind: "agent", id: "ops", name: "Ops", at: 1 },
        { kind: "agent", id: "more", name: "More", at: 0 },
      ],
    }),
    options,
  );
  assert.deepEqual(row.details.slice(1), [
    "You control this device until T1234",
    "2 open views",
    "Recently used by agent Home, session Deploy, agent Ops",
  ]);
  // A hold without its end, and a server that only says `held`.
  for (const patch of [{ hold: { by: "owner" } }, { held: true }])
    assert.ok(
      deviceRowView(device(patch), options).details.includes(
        "You are holding this device",
      ),
    );
  assert.equal(
    deviceRowView(device(), options).details.some((line) =>
      /hold|control|Recently/.test(line),
    ),
    false,
  );
  assert.equal(userNames(null), "");
  assert.equal(
    userNames([
      { kind: "session", id: "s9" },
      { kind: "other", name: "X" },
    ]),
    "session s9, X",
  );
});

test("a phone's presence reaches the view's state", () => {
  const view = streamReducer(idleStream, {
    type: "state",
    state: {
      name: "Pixel 9",
      status: "stopped",
      presence: { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
    },
  });
  assert.deepEqual(view.state.presence, {
    online: false,
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  const odd = streamReducer(idleStream, {
    type: "state",
    state: { name: "Emu", status: "live", presence: { online: "yes" } },
  });
  assert.equal(odd.state.presence, null);
});

test("a simulator's platform, keys and driver reach the view's state", () => {
  const view = streamReducer(idleStream, {
    type: "state",
    state: {
      name: "iPhone",
      status: "live",
      platform: "ios",
      keys: ["home", "enter", "tab", "delete", "power", 7],
      driver: "preparing",
      presence: { online: true, reason: null },
    },
  });
  assert.equal(view.state.platform, "ios");
  assert.deepEqual(view.state.keys, ["home", "enter", "tab", "delete", "power"]);
  assert.equal(view.state.driver, "preparing");
  const inUse = streamReducer(view, {
    type: "state",
    state: { name: "iPhone", status: "live", platform: "ios", driver: "in-use" },
  });
  assert.equal(inUse.state.driver, "in-use");
  const odd = streamReducer(idleStream, {
    type: "state",
    state: { name: "Emu", status: "live", platform: "tv", keys: "home", driver: "x" },
  });
  assert.equal(odd.state.platform, "android");
  assert.equal(odd.state.keys, null);
  assert.equal(odd.state.driver, null);
});

test("an iPhone's driver states reach the view's state; it has no screenshots to show meanwhile", () => {
  for (const driver of ["starting", "locked", "trust", "automation", "needs-usb"]) {
    const view = streamReducer(idleStream, {
      type: "state",
      state: { name: "Phone", status: "live", platform: "ios", driver },
    });
    assert.equal(view.state.driver, driver);
  }
});
