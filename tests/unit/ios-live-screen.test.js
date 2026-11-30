import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { manualTimers } from "../helpers/manual-timers.js";
import { memoryDeviceSource } from "../helpers/memory-device-source.js";
import { memoryIosSource } from "../helpers/memory-ios-source.js";
import {
  DeviceLiveView,
  FRAME_MS,
} from "../../server/features/devices/device-live-view.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import { deviceError } from "../../server/features/devices/device-source.js";
import {
  IOS_OWNER_KEYS,
  OWNER_KEYS,
} from "../../server/features/devices/device-owner-input.js";
import {
  MIN_GAP_MS,
  jpegSize,
} from "../../server/features/devices/ios/ios-live-screen.js";

// The owner's live view of an iOS Simulator (ios/ios-live-screen.js through
// device-live-view.js and device-takeover.js) on a simulator source in memory: the
// bridge's `video` channel is a stream the test writes frames into, its
// screenshots and requests are scripted, and the clock is manual.
const image = "android-36-google_apis-r7";
const owner = { kind: "owner" };
const UDID = "5A1E0000-0000-4000-8000-0000000000E1";
const screen = { width: 1206, height: 2622, scale: 3 };

/** A JPEG's first bytes with a start-of-frame of `width` x `height`, marked `mark`. */
function jpeg(mark, width = 603, height = 1311) {
  const bytes = Buffer.alloc(32);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  bytes.writeUInt32BE(mark, 24);
  return bytes;
}
/** A frame as the bridge sends it on the `video` channel. */
function wire(bytes) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}
function parse(frame) {
  const length = frame.readUInt32BE(0);
  return {
    header: JSON.parse(frame.subarray(4, 4 + length).toString()),
    image: frame.subarray(4 + length),
  };
}
function viewer() {
  const seen = { states: [], frames: [], ended: [], drained: true };
  return {
    ...seen,
    seen,
    state: (state) => seen.states.push(state),
    frame: (bytes) => seen.frames.push(parse(bytes)),
    drained: () => seen.drained,
    end: (reason) => seen.ended.push(reason ?? null),
    last: () => seen.states.at(-1),
  };
}
const marks = (view) => view.frames.map((frame) => frame.image.readUInt32BE(24));

async function setup(t, { notReady = false } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ios-live-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const clock = manualTimers();
  const sdk = { available: () => null, manifest: { image: { id: image } } };
  const videos = [];
  const shots = { mark: 1000 };
  const driver = { ready: !notReady };
  const notReadyError = () =>
    deviceError("DEVICE_SIMULATOR_DRIVER_NOT_READY", { detail: "downloading" });
  const simulators = memoryIosSource({
    answers: {
      "ui.screen": () => {
        if (!driver.ready) throw notReadyError();
        return screen;
      },
      video: () => {
        const readable = new PassThrough();
        videos.push(readable);
        return readable;
      },
      screenshot: () =>
        Readable.from([
          Buffer.concat([jpeg(++shots.mark, 1206, 2622), Buffer.alloc(16)]),
        ]),
    },
  });
  const service = new DeviceService({
    dataDir,
    sdk,
    sources: { emulator: memoryDeviceSource({ image, sdk }), simulator: simulators },
    now: clock.now,
    timers: clock.timers,
  });
  const iphone = service.store.addSimulator({
    name: "iPhone",
    creator: owner,
    bridgeId: "b-000000000001",
    udid: UDID,
    owned: false,
  });
  simulators.present(iphone.id, { online: true, state: "running" });
  const live = new DeviceLiveView({
    devices: service,
    now: clock.now,
    timers: clock.timers,
  });
  t.after(() => live.close());
  // Writes frames `from`..`to` (marks) into the newest video channel.
  const send = (...list) => {
    for (const mark of list) videos.at(-1).write(wire(jpeg(mark)));
  };
  return { service, simulators, iphone, live, clock, videos, send, shots, driver };
}

test("jpegSize reads the start of frame, and nothing that is no JPEG", () => {
  assert.deepEqual(jpegSize(jpeg(1, 603, 1311)), { width: 603, height: 1311 });
  assert.equal(jpegSize(Buffer.from("not a jpeg")), null);
  assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0x00])), null);
});

test("an iOS view gets JPEG picture frames with the device pixel size", async (t) => {
  const { live, iphone, clock, send, simulators, service } = await setup(t);
  const a = viewer();
  live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  assert.equal(a.states[0].platform, "ios");
  // The screen's size first, then the video channel, beside the device's queue.
  assert.deepEqual(
    simulators.ops("ios").map(([op]) => op),
    ["ui.screen"],
  );
  assert.ok(simulators.ops("iosStream").some(([op]) => op === "video"));
  send(1);
  await clock.advance(0);
  const video = a.frames.find(
    (frame) =>
      frame.header.mimeType === "image/jpeg" && frame.image.readUInt32BE(24) === 1,
  );
  assert.ok(video, JSON.stringify(a.frames.map((frame) => frame.header)));
  assert.equal(video.header.width, 1206);
  assert.equal(video.header.height, 2622);
  assert.deepEqual(a.last().screen, { width: 1206, height: 2622 });
  assert.equal(a.last().driver, "video");
  // A visible view counts as a viewer, as on Android.
  assert.equal(service.device(iphone.id).viewers, 1);
  // Once frames come, no screenshot is read any more.
  const shots = simulators.ops("iosStream").filter(([op]) => op === "screenshot").length;
  send(2, 3);
  await clock.advance(10 * FRAME_MS);
  assert.equal(
    simulators.ops("iosStream").filter(([op]) => op === "screenshot").length,
    shots,
  );
  assert.ok(marks(a).includes(3));
});

test("a stalled viewer gets the newest frame when it drains, not a backlog", async (t) => {
  const { live, iphone, clock, send } = await setup(t);
  const a = viewer();
  live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  send(1);
  await clock.advance(MIN_GAP_MS);
  assert.deepEqual(
    marks(a).filter((mark) => mark < 1000),
    [1],
  );
  a.seen.drained = false;
  for (let mark = 2; mark <= 40; mark++) {
    send(mark);
    await clock.advance(5);
  }
  assert.deepEqual(
    marks(a).filter((mark) => mark < 1000),
    [1],
  );
  a.seen.drained = true;
  await clock.advance(100);
  // Only the newest one of all that came meanwhile.
  assert.deepEqual(
    marks(a).filter((mark) => mark < 1000),
    [1, 40],
  );
});

test("frames reach a view at 30 a second at most, the newest each time", async (t) => {
  const { live, iphone, clock, send } = await setup(t);
  const a = viewer();
  live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  // 100 frames a second for a second.
  for (let mark = 1; mark <= 100; mark++) {
    send(mark);
    await clock.advance(10);
  }
  const video = marks(a).filter((mark) => mark < 1000);
  assert.ok(video.length <= 31 && video.length >= 25, String(video.length));
  assert.equal(video.at(-1) >= 97, true, String(video.at(-1)));
  assert.deepEqual(
    [...video].sort((x, y) => x - y),
    video,
  );
});

test("no visible viewer closes the video channel; a visible one opens it again", async (t) => {
  const { live, iphone, clock, videos, send, service } = await setup(t);
  const a = viewer();
  const view = live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  send(1);
  await clock.advance(0);
  assert.equal(videos.length, 1);
  view.visible(false);
  await clock.advance(0);
  assert.equal(videos[0].destroyed, true);
  assert.equal(service.device(iphone.id).viewers, 0);
  view.visible(true);
  await clock.advance(0);
  assert.equal(videos.length, 2);
  view.close();
  await clock.advance(0);
  assert.equal(videos[1].destroyed, true);
});

test("the owner's input in a takeover becomes the bridge's UI operations in pixels", async (t) => {
  const { live, iphone, clock, send, simulators } = await setup(t);
  const a = viewer();
  const view = live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  send(1);
  await clock.advance(0);
  // Input needs the lease.
  await assert.rejects(view.input({ type: "tap", x: 300, y: 600 }), {
    code: "DEVICE_NOT_HOLDER",
  });
  view.take();
  const before = simulators.ops("ios").length;
  await view.input({ type: "tap", x: 300, y: 600 });
  await view.input({ type: "tap", x: 30, y: 60, longPress: true });
  await view.input({
    type: "swipe",
    x1: 600,
    y1: 2000,
    x2: 600,
    y2: 400,
    durationMs: 250,
  });
  await view.input({ type: "text", text: "Grüße 👋" });
  await view.input({ type: "key", key: "home" });
  await view.input({ type: "key", key: "enter" });
  assert.deepEqual(simulators.ops("ios").slice(before), [
    ["ui.tap", { x: 300, y: 600, long: false }],
    ["ui.tap", { x: 30, y: 60, long: true }],
    ["ui.swipe", { from: { x: 600, y: 2000 }, to: { x: 600, y: 400 }, ms: 250 }],
    ["ui.type", { text: "Grüße 👋" }],
    ["ui.key", { key: "homescreen" }],
    ["ui.type", { text: "\n" }],
  ]);
  // Outside the screen, a key the simulator lacks, and a live finger are refused.
  await assert.rejects(view.input({ type: "tap", x: 1206, y: 10 }), {
    code: "DEVICE_INPUT_INVALID",
  });
  await assert.rejects(view.input({ type: "key", key: "back" }), {
    code: "DEVICE_KEY_NOT_SUPPORTED",
  });
  await assert.rejects(view.input({ type: "touch", action: "down", x: 1, y: 1 }), {
    code: "DEVICE_INPUT_INVALID",
  });
  assert.equal(simulators.ops("ios").length, before + 6);
  // The takeover holds the simulator as it holds a phone: an agent waits.
  assert.ok(a.last().control);
  view.handBack();
  assert.equal(a.last().control, null);
});

test("while WebDriverAgent is not ready the view shows screenshots and says so", async (t) => {
  const { live, iphone, clock, send, simulators, driver } = await setup(t, {
    notReady: true,
  });
  const a = viewer();
  live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  assert.equal(a.last().driver, "preparing");
  await clock.advance(3 * FRAME_MS);
  const pictures = a.frames.filter((frame) => frame.image.readUInt32BE(24) > 1000);
  assert.ok(pictures.length >= 2, String(pictures.length));
  assert.deepEqual(pictures[0].header, {
    seq: pictures[0].header.seq,
    width: 1206,
    height: 2622,
    mimeType: "image/jpeg",
  });
  assert.equal(simulators.ops("iosStream").filter(([op]) => op === "video").length, 0);
  // Ready on the Mac: the next try streams, and the screenshots stop.
  driver.ready = true;
  await clock.advance(2000);
  send(1);
  await clock.advance(0);
  assert.equal(a.last().driver, "video");
  const shots = simulators.ops("iosStream").filter(([op]) => op === "screenshot").length;
  await clock.advance(5 * FRAME_MS);
  assert.equal(
    simulators.ops("iosStream").filter(([op]) => op === "screenshot").length,
    shots,
  );
  assert.ok(marks(a).includes(1));
});

test("a video that ends by itself falls back to screenshots and is tried again", async (t) => {
  const { live, iphone, clock, send, videos } = await setup(t);
  const a = viewer();
  live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  send(1);
  await clock.advance(0);
  videos[0].destroy(deviceError("DEVICE_SIMULATOR_FAILED"));
  await clock.advance(0);
  assert.equal(a.last().driver, "failed");
  const before = a.frames.length;
  await clock.advance(2 * FRAME_MS);
  assert.ok(a.frames.slice(before).some((frame) => frame.image.readUInt32BE(24) > 1000));
  await clock.advance(30000);
  assert.equal(videos.length, 2);
});

test("the snapshot lists home and power only for iOS, every key for Android", async (t) => {
  const { live, iphone, clock } = await setup(t);
  const a = viewer();
  live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  assert.deepEqual(a.last().keys, IOS_OWNER_KEYS);
  assert.ok(a.last().keys.includes("home") && a.last().keys.includes("power"));
  for (const key of ["back", "app_switch", "volume_up", "volume_down", "menu"])
    assert.equal(a.last().keys.includes(key), false, key);
  assert.ok(OWNER_KEYS.includes("back"));
});

test("a simulator shut down or a Mac that goes offline ends the video and the takeover", async (t) => {
  const { live, iphone, clock, send, videos, simulators } = await setup(t);
  const a = viewer();
  const view = live.subscribe(iphone.id, a, { holder: "h1" });
  await clock.advance(0);
  send(1);
  await clock.advance(0);
  view.take();
  simulators.present(iphone.id, { online: true, state: "stopped" });
  await clock.advance(0);
  assert.equal(a.last().status, "stopped");
  assert.equal(a.last().control, null);
  assert.equal(a.last().driver, null);
  assert.equal(videos[0].destroyed, true);
  // Booted again: a new video.
  simulators.present(iphone.id, { online: true, state: "running" });
  await clock.advance(0);
  assert.equal(videos.length, 2);
  send(2);
  await clock.advance(0);
  view.take();
  simulators.present(iphone.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  await clock.advance(0);
  assert.equal(a.last().status, "stopped");
  assert.deepEqual(a.last().presence, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  assert.equal(a.last().control, null);
  assert.equal(videos[1].destroyed, true);
});
