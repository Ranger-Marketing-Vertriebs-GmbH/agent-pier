import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { fakeDeviceService } from "../helpers/fake-device-service.js";
import { waitUntil } from "../helpers/fake-android-sdk.js";
import { DeviceLiveView } from "../../server/features/devices/device-live-view.js";
import { DeviceScrcpy } from "../../server/features/devices/device-scrcpy.js";
import { startScrcpy } from "../../server/features/devices/scrcpy-session.js";

// Who owns a device's video session (device-video-stream.js on the real
// device-scrcpy.js), with a fake scrcpy server that takes a moment to come up, as
// real processes: a view that asks for video and takes it back while the session
// still starts, in any order, and a shutdown meanwhile.
const startMs = 300;

async function fixture(t) {
  const base = await fakeDeviceService(t);
  const device = await base.running();
  const scrcpy = new DeviceScrcpy({ devices: base.service });
  // A retry would hide a video that failed: none comes within a test.
  const live = new DeviceLiveView({
    devices: base.service,
    scrcpy,
    videoRetryMs: 10 * 60000,
  });
  base.onClose(async () => {
    live.close();
    await scrcpy.close();
  });
  base.fake.behaviour({ scrcpy: { startMs } });
  const seen = { packets: [], frames: 0 };
  const view = live.subscribe(
    device.id,
    {
      state() {},
      frame: () => seen.frames++,
      video: (bytes) => seen.packets.push(bytes) > 0,
      end() {},
    },
    { holder: "h1" },
  );
  const starts = () =>
    base.helperLog(device.id).filter((entry) => entry.type === "start").length;
  return { ...base, device, scrcpy, live, view, seen, starts };
}

test("video asked for and taken back while it starts leaves no session behind", async (t) => {
  const f = await fixture(t);
  // On, off, on, off, each before the first server is up.
  for (const wanted of [true, false, true, false]) {
    f.view.video(wanted);
    await delay(20);
  }
  await waitUntil(() => f.helpers().length === 0, { describe: "the helpers' end" });
  // Long enough for a session nobody owns to come up.
  await delay(startMs * 3);
  assert.deepEqual(f.helpers(), []);
  assert.equal(f.scrcpy.videos.size, 0);
  assert.equal(f.scrcpy.video(f.device.id), null);
  // Nothing of it counts as a failure: asked again, the video comes at once.
  f.view.video(true);
  await waitUntil(() => f.seen.packets.length >= 3, { describe: "the video" });
  assert.equal(f.helpers().length, 1);
  assert.equal(f.scrcpy.video(f.device.id).ended, false);
  f.view.video(false);
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
});

test("the last of several quick changes decides: on, off, on is a video", async (t) => {
  const f = await fixture(t);
  for (const wanted of [true, false, true]) {
    f.view.video(wanted);
    await delay(20);
  }
  await waitUntil(() => f.seen.packets.length >= 3, { describe: "the video" });
  // One server serves it; the one that was taken back is gone.
  await waitUntil(() => f.helpers().length === 1, { describe: "one helper" });
  assert.equal(f.scrcpy.video(f.device.id).ended, false);
  // Off and on again under a session that is up.
  f.view.video(false);
  f.view.video(true);
  const before = f.seen.packets.length;
  await waitUntil(() => f.seen.packets.length >= before + 3, { describe: "the video" });
  await waitUntil(() => f.helpers().length === 1, { describe: "one helper" });
});

test("a shutdown waits for a session that is still starting, and leaves no helper", async (t) => {
  const f = await fixture(t);
  f.view.video(true);
  await waitUntil(() => f.starts() === 1, { describe: "the helper's start" });
  f.live.close();
  await f.scrcpy.close();
  assert.deepEqual(f.helpers(), []);
  await delay(startMs * 2);
  assert.deepEqual(f.helpers(), []);
  assert.equal(f.scrcpy.videos.size, 0);
});

test("closing the video while it starts ends the start, and a view that is closed owns nothing", async (t) => {
  const f = await fixture(t);
  f.view.video(true);
  await waitUntil(() => f.starts() === 1, { describe: "the helper's start" });
  f.view.close();
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  await delay(startMs * 2);
  assert.deepEqual(f.helpers(), []);
  assert.equal(f.scrcpy.videos.size, 0);
});

test("no packet reaches a view before its session is up, however slowly its control socket connects", async (t) => {
  // The server sends the video as soon as its first socket is taken; the control
  // socket is dialled only then, and on a loaded host that takes its time. Until
  // it is there the session is not up: nobody can touch through it, and it may
  // still fail.
  const base = await fakeDeviceService(t);
  const device = await base.running();
  let dials = 0;
  const scrcpy = new DeviceScrcpy({
    devices: base.service,
    start: (options) =>
      startScrcpy({
        ...options,
        transport: {
          ...options.transport,
          connect: async (...args) => {
            // The second dial of a video session is its control socket.
            if (options.video && ++dials % 2 === 0) await delay(400);
            return options.transport.connect(...args);
          },
        },
      }),
  });
  const live = new DeviceLiveView({
    devices: base.service,
    scrcpy,
    videoRetryMs: 600000,
  });
  base.onClose(async () => {
    live.close();
    await scrcpy.close();
  });
  const seen = [];
  const view = live.subscribe(
    device.id,
    {
      state() {},
      frame() {},
      video(bytes) {
        seen.push({
          kind: bytes[0],
          registered: scrcpy.video(device.id) !== null,
          owned: live.streams.get(device.id).video.session !== null,
        });
        return true;
      },
      end() {},
    },
    { holder: "h1" },
  );
  view.video(true);
  await waitUntil(() => seen.length >= 3, { describe: "the video" });
  // The session's size, its config and the key frame, in that order, and each
  // came through a session that was registered and owned.
  assert.deepEqual(
    seen.slice(0, 3).map(({ kind }) => kind),
    [1, 2, 3],
  );
  assert.deepEqual(
    seen.filter(({ registered, owned }) => !registered || !owned),
    [],
  );
  // So the owner's finger works from the first picture on.
  view.take();
  await view.input({ type: "touch", action: "down", x: 10, y: 10 });
  await view.input({ type: "touch", action: "up", x: 10, y: 10 });
  view.close();
  await waitUntil(() => base.helpers().length === 0, { describe: "the helper's end" });
});
