import test from "node:test";
import assert from "node:assert/strict";
import { fixture, owner, session } from "../helpers/device-service-fixture.js";
import { DeviceLiveView } from "../../server/features/devices/device-live-view.js";
import {
  VIDEO,
  packetMessage,
  sessionMessage,
} from "../../server/features/devices/device-video-stream.js";

// The video of the owner's views (device-video-stream.js) and the owner's input
// over its control socket (device-takeover.js), on a device service whose source
// lives in memory, a manual clock and a scrcpy that is driven by hand.
const hex = (text) => Buffer.from(text.replace(/\s+/g, ""), "hex");
const config = hex("00000001 6742c02a 00000001 68ce01a8");
const size = { type: "session", width: 720, height: 1600 };
const frame = (n, key = false) => ({
  type: "frame",
  key,
  pts: BigInt(n) * 33333n,
  data: Buffer.from([0, 0, 0, 1, key ? 0x65 : 0x61, n]),
});
const kinds = { 1: "size", 2: "config", 3: "key", 4: "delta" };
const png = (mark) => {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(720, 16);
  bytes.writeUInt32BE(1600, 20);
  bytes.writeUInt32BE(mark, 32);
  return bytes;
};

// A scrcpy whose one video session per device is driven by the test.
function manualScrcpy() {
  const scrcpy = {
    usable: true,
    fail: false,
    opened: 0,
    closed: 0,
    session: null,
    handlers: null,
    server: () => ({ file: "scrcpy-server", version: "5.0.1" }),
    available: () => scrcpy.usable,
    video: () => scrcpy.session,
    openVideo(_id, handlers) {
      scrcpy.opened++;
      scrcpy.handlers = handlers;
      if (scrcpy.fail) return Promise.reject(Error("no helper"));
      const made = {
        screen: null,
        resets: 0,
        touches: [],
        keys: [],
        broken: false,
        resetVideo: () => made.resets++,
        touch(action, x, y) {
          if (made.broken) throw Error("ended");
          if (!made.screen || x >= made.screen.width || y >= made.screen.height)
            return false;
          made.touches.push(`${action} ${x} ${y}`);
          return true;
        },
        key: (code) => made.keys.push(code),
      };
      scrcpy.session = made;
      return Promise.resolve(made);
    },
    closeVideo() {
      scrcpy.closed++;
      scrcpy.session = null;
    },
    /** The session sends `events`. */
    emit(...events) {
      for (const event of events) {
        if (event.type === "session")
          scrcpy.session.screen = { width: event.width, height: event.height };
        scrcpy.handlers.onVideo(event);
      }
    },
    /** The session ends by itself. */
    end() {
      scrcpy.session = null;
      scrcpy.handlers.onEnd("socket");
    },
  };
  return scrcpy;
}
function viewer() {
  const seen = { states: [], frames: [], packets: [], ended: [], slow: false };
  return Object.assign(seen, {
    state: (state) => seen.states.push(state),
    frame: () => seen.frames.push(true),
    video: (bytes) => {
      if (seen.slow) return false;
      seen.packets.push(bytes);
      return true;
    },
    // Whether what was sent to it has left: a slow view has a backlog.
    drained: () => !seen.slow,
    end: (reason) => seen.ended.push(reason ?? null),
    /** What arrived as video, by kind. */
    kinds: () => seen.packets.map((bytes) => kinds[bytes[0]]),
  });
}

async function setup(t, options = {}) {
  const f = fixture(t);
  const device = await f.create("Pixel");
  f.service.registerGrants("session", () => [{ deviceId: device.id, manage: false }]);
  const screen = { mark: 0, still: false };
  f.source.answer = (_record, args) =>
    args.join(" ") === "exec-out screencap -p"
      ? { stdout: png(screen.still ? screen.mark : ++screen.mark) }
      : null;
  const scrcpy = manualScrcpy();
  const typed = [];
  // `typing.hold()` makes the texts wait until the function it returns is called.
  let gate = Promise.resolve();
  const typing = {
    hold() {
      let open;
      gate = new Promise((resolve) => (open = resolve));
      return open;
    },
    type: async (id, text, context) => {
      // Its turn on the device's queue comes; only then is the caller admitted.
      await gate;
      context.caller.admit?.();
      typed.push({ id, text, start: context.start, max: context.max });
    },
  };
  const live = new DeviceLiveView({
    devices: f.service,
    now: f.clock.now,
    timers: f.clock.timers,
    scrcpy,
    typing,
    ...options,
  });
  t.after(() => live.close());
  await f.service.startDevice(device.id, { caller: owner });
  const captures = () =>
    f.source.log.filter(([name, , args]) => name === "exec" && /screencap/.test(args))
      .length;
  const join = (holder = "h1", { video = true } = {}) => {
    const seen = viewer();
    const view = live.subscribe(device.id, seen, { holder });
    if (video) view.video(true);
    // How many texts of the owner's are under way on this device.
    const takeoverTexts = () => live.streams.get(device.id).takeover.texts;
    return { seen, view, takeoverTexts };
  };
  return { ...f, device, live, scrcpy, typed, typing, screen, captures, join };
}

test("the video messages carry their kind first, never the 00 of a picture", () => {
  assert.deepEqual(sessionMessage(720, 1600), hex("01 000002d0 00000640"));
  assert.deepEqual(
    packetMessage(VIDEO.config, 0n, config),
    Buffer.concat([hex("02 0000000000000000"), config]),
  );
  assert.deepEqual(
    packetMessage(VIDEO.key, 56756269n, hex("0000000165")),
    hex("03 000000000362082d 0000000165"),
  );
  assert.deepEqual(
    packetMessage(VIDEO.delta, 1n, hex("aa")),
    hex("04 0000000000000001 aa"),
  );
  assert.deepEqual(VIDEO, { session: 1, config: 2, key: 3, delta: 4 });
});

test("one session serves every view that asked for video; the others get pictures", async (t) => {
  const { scrcpy, clock, captures, join, service, device } = await setup(t);
  const a = join("h1");
  const b = join("h2");
  const plain = join("h3", { video: false });
  await clock.advance(0);
  assert.equal(scrcpy.opened, 1);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true), frame(2));
  for (const { seen } of [a, b]) {
    assert.deepEqual(seen.kinds(), ["size", "config", "key", "delta"]);
    assert.deepEqual(seen.packets[0], sessionMessage(720, 1600));
    assert.deepEqual(seen.packets[1], packetMessage(VIDEO.config, 0n, config));
    assert.deepEqual(
      seen.packets[2],
      packetMessage(VIDEO.key, 33333n, frame(1, true).data),
    );
    // A view that is shown video gets no picture.
    assert.equal(seen.frames.length, 0);
    // The state names the screen's size from the video.
    assert.deepEqual(seen.states.at(-1).screen, { width: 720, height: 1600 });
  }
  // The view that never asked is shown pictures, as before video existed.
  assert.equal(plain.seen.packets.length, 0);
  assert.ok(plain.seen.frames.length >= 1);
  await clock.advance(1000);
  assert.ok(plain.seen.frames.length >= 3);
  // Once it is gone, no screenshot is taken at all.
  plain.view.close();
  const before = captures();
  await clock.advance(5000);
  assert.equal(captures(), before);
  // Three views were viewers, two are; nothing of it is use of the device.
  assert.equal(service.device(device.id).viewers, 2);
});

test("a view that joins gets size and config at once and one key frame for all who ask", async (t) => {
  const { scrcpy, clock, join } = await setup(t);
  const first = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true), frame(2));
  // The first view was there from the start: it asked for nothing.
  assert.equal(scrcpy.session.resets, 0);
  const second = join("h2");
  const third = join("h3");
  assert.deepEqual(second.seen.kinds(), ["size", "config"]);
  // Both asked; the encoder restarts once.
  assert.equal(scrcpy.session.resets, 1);
  // Until the key frame comes, a delta is nothing a joiner could decode.
  scrcpy.emit(frame(3));
  assert.deepEqual(first.seen.kinds(), ["size", "config", "key", "delta", "delta"]);
  assert.deepEqual(second.seen.kinds(), ["size", "config"]);
  scrcpy.emit(size, { type: "config", data: config }, frame(4, true), frame(5));
  for (const { seen } of [second, third])
    assert.deepEqual(seen.kinds(), ["size", "config", "size", "config", "key", "delta"]);
  assert.deepEqual(first.seen.kinds().slice(5), ["size", "config", "key", "delta"]);
  // A further joiner right afterwards waits for the rest of the second: the
  // encoder is restarted for everyone, so at most once in keyFrameMs.
  const fourth = join("h4");
  assert.equal(scrcpy.session.resets, 1);
  await clock.advance(999);
  assert.equal(scrcpy.session.resets, 1);
  await clock.advance(1);
  assert.equal(scrcpy.session.resets, 2);
  // Nobody needs one any more: none is asked for.
  scrcpy.emit(frame(6, true));
  assert.equal(fourth.seen.kinds().at(-1), "key");
  await clock.advance(5000);
  assert.equal(scrcpy.session.resets, 2);
});

test("a slow view loses packets, never queues them, and starts anew at a key frame once it caught up", async (t) => {
  const { scrcpy, clock, join } = await setup(t);
  const quick = join("h1");
  const slow = join("h2");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  slow.seen.slow = true;
  scrcpy.emit(frame(2), frame(3));
  assert.deepEqual(slow.seen.kinds(), ["size", "config", "key"]);
  // While its backlog stands, a key frame would be lost like the rest: none is
  // asked for, however long it takes.
  assert.equal(scrcpy.session.resets, 0);
  await clock.advance(3000);
  assert.equal(scrcpy.session.resets, 0);
  slow.seen.slow = false;
  // Deltas that follow a lost packet are useless to it; with the next one it is
  // seen to have caught up, and asks once.
  scrcpy.emit(frame(4));
  assert.deepEqual(slow.seen.kinds(), ["size", "config", "key"]);
  assert.equal(scrcpy.session.resets, 1);
  assert.deepEqual(quick.seen.kinds(), [
    "size",
    "config",
    "key",
    "delta",
    "delta",
    "delta",
  ]);
  scrcpy.emit(size, { type: "config", data: config }, frame(5, true), frame(6));
  assert.deepEqual(slow.seen.kinds().slice(3), ["size", "config", "key", "delta"]);
  // On a screen that does not move no packet comes to notice it by: a timer does.
  slow.seen.slow = true;
  scrcpy.emit(frame(7));
  slow.seen.slow = false;
  assert.equal(scrcpy.session.resets, 1);
  await clock.advance(1000);
  assert.equal(scrcpy.session.resets, 2);
  scrcpy.emit(frame(8, true));
  assert.equal(slow.seen.kinds().at(-1), "key");
  await clock.advance(60000);
  assert.equal(scrcpy.session.resets, 2);
});

test("a view that stalls restarts the encoder for nobody and is shown pictures after a while", async (t) => {
  const { scrcpy, clock, join, live } = await setup(t);
  const quick = join("h1");
  const slow = join("h2");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  slow.seen.slow = true;
  // Nine seconds of video the stalled view cannot take.
  for (let n = 2; n < 20; n++) {
    scrcpy.emit(frame(n));
    await clock.advance(500);
  }
  assert.equal(scrcpy.session.resets, 0);
  // The healthy view got every frame and not one key frame more.
  assert.deepEqual(quick.seen.kinds(), [
    "size",
    "config",
    "key",
    ...Array(18).fill("delta"),
  ]);
  assert.equal(slow.seen.frames.length, 0);
  assert.equal(live.videoStallMs, 10000);
  // After ten seconds of it the view is shown pictures, and the video goes on.
  await clock.advance(1500);
  assert.ok(slow.seen.frames.length >= 1);
  assert.equal(scrcpy.session.resets, 0);
  assert.equal(scrcpy.closed, 0);
  scrcpy.emit(frame(20));
  assert.equal(quick.seen.kinds().at(-1), "delta");
  assert.deepEqual(slow.seen.kinds(), ["size", "config", "key"]);
  // It is tried with video again after videoRetryMs, when it has caught up; still
  // behind, it stays with pictures until the next try.
  await clock.advance(live.videoRetryMs);
  assert.equal(scrcpy.session.resets, 0);
  slow.seen.slow = false;
  await clock.advance(live.videoRetryMs);
  assert.deepEqual(slow.seen.kinds().slice(3), ["size", "config"]);
  assert.equal(scrcpy.session.resets, 1);
  const pictures = slow.seen.frames.length;
  scrcpy.emit(size, { type: "config", data: config }, frame(21, true), frame(22));
  assert.deepEqual(slow.seen.kinds().slice(5), ["size", "config", "key", "delta"]);
  await clock.advance(3000);
  assert.equal(slow.seen.frames.length, pictures);
});

test("the only view of the video that stalls ends the session until it is tried again", async (t) => {
  const { scrcpy, clock, join, live } = await setup(t);
  const slow = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  slow.seen.slow = true;
  scrcpy.emit(frame(2));
  await clock.advance(live.videoStallMs);
  assert.equal(scrcpy.closed, 1);
  assert.ok(slow.seen.frames.length >= 1);
  slow.seen.slow = false;
  await clock.advance(live.videoRetryMs);
  assert.equal(scrcpy.opened, 2);
  // A session of its own begins with a key frame: nothing is asked for.
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  assert.deepEqual(slow.seen.kinds().slice(3), ["size", "config", "key"]);
  assert.equal(scrcpy.session.resets, 0);
});

test("a view that keeps asking for key frames gets them ever more rarely", async (t) => {
  const { scrcpy, clock, join } = await setup(t);
  const quick = join("h1");
  const flaky = join("h2");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  // It loses a packet every second and has caught up right afterwards, for a
  // minute. Each key frame it asks for is one for the healthy view as well.
  let n = 2;
  for (let second = 0; second < 60; second++) {
    flaky.seen.slow = true;
    scrcpy.emit(frame(n++));
    flaky.seen.slow = false;
    scrcpy.emit(frame(n++));
    if (scrcpy.session.resets > quick.seen.kinds().filter((k) => k === "key").length - 1)
      scrcpy.emit(frame(n++, true));
    await clock.advance(1000);
  }
  // At 0, 1, 3, 7 and 15 seconds, then every 16: not sixty times.
  assert.ok(scrcpy.session.resets <= 8, String(scrcpy.session.resets));
  assert.ok(scrcpy.session.resets >= 5, String(scrcpy.session.resets));
  // A page that asks for video again and again is bounded the same way.
  const { scrcpy: other, clock: time, join: enter } = await setup(t);
  enter("h1");
  const eager = enter("h2");
  await time.advance(0);
  other.emit(size, { type: "config", data: config }, frame(1, true));
  for (let tenth = 0; tenth < 300; tenth++) {
    eager.view.video(true);
    await time.advance(100);
  }
  assert.ok(other.session.resets <= 7, String(other.session.resets));
  // After a quiet while a view asks at once again.
  await clock.advance(60000);
  const before = scrcpy.session.resets;
  flaky.seen.slow = true;
  scrcpy.emit(frame(n++));
  flaky.seen.slow = false;
  scrcpy.emit(frame(n++));
  assert.equal(scrcpy.session.resets, before + 1);
});

test("the session ends with the last view that is shown video, and a hidden view is none", async (t) => {
  const { scrcpy, clock, join, service, device } = await setup(t);
  const a = join("h1");
  const b = join("h2");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  a.view.visible(false);
  assert.equal(scrcpy.closed, 0);
  // Hidden, it gets nothing and is no viewer.
  scrcpy.emit(frame(2));
  assert.deepEqual(a.seen.kinds(), ["size", "config", "key"]);
  assert.equal(service.device(device.id).viewers, 1);
  b.view.close();
  assert.equal(scrcpy.closed, 1);
  assert.equal(scrcpy.opened, 1);
  // Shown again: a new session, from its start.
  a.view.visible(true);
  await clock.advance(0);
  assert.equal(scrcpy.opened, 2);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  assert.deepEqual(a.seen.kinds().slice(3), ["size", "config", "key"]);
  // A view that says it cannot decode after all is shown pictures.
  a.view.video(false);
  assert.equal(scrcpy.closed, 2);
  await clock.advance(400);
  assert.ok(a.seen.frames.length >= 1);
});

test("without the helper, when it fails and when it ends, the views are shown pictures", async (t) => {
  const { scrcpy, clock, join, screen, live } = await setup(t);
  // Not installed: nothing is even tried.
  scrcpy.usable = false;
  const a = join("h1");
  await clock.advance(400);
  assert.equal(scrcpy.opened, 0);
  assert.ok(a.seen.frames.length >= 1);
  a.view.close();
  // It does not start: pictures, and another try after videoRetryMs.
  scrcpy.usable = true;
  scrcpy.fail = true;
  const b = join("h2");
  await clock.advance(400);
  assert.equal(scrcpy.opened, 1);
  assert.ok(b.seen.frames.length >= 1);
  await clock.advance(live.videoRetryMs - 500);
  assert.equal(scrcpy.opened, 1);
  scrcpy.fail = false;
  await clock.advance(200);
  assert.equal(scrcpy.opened, 2);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  assert.deepEqual(b.seen.kinds(), ["size", "config", "key"]);
  // While the video runs no picture comes.
  const pictures = b.seen.frames.length;
  await clock.advance(2000);
  assert.equal(b.seen.frames.length, pictures);
  // It ends by itself on a screen that does not change: the view still gets a
  // picture, not the silence of an unchanged screen.
  screen.still = true;
  scrcpy.end();
  await clock.advance(400);
  assert.equal(b.seen.frames.length, pictures + 1);
  await clock.advance(live.videoRetryMs);
  assert.equal(scrcpy.opened, 3);
});

test("a device that stops takes its video along, and nothing of the earlier run shows", async (t) => {
  const { scrcpy, clock, join, service, device } = await setup(t);
  const a = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  await service.stopDevice(device.id, { caller: owner });
  assert.equal(scrcpy.closed, 1);
  assert.equal(a.seen.states.at(-1).status, "stopped");
  // The size of the earlier run is not the next one's.
  assert.equal(a.seen.states.at(-1).screen, null);
  await service.startDevice(device.id, { caller: owner });
  await clock.advance(0);
  assert.equal(scrcpy.opened, 2);
  // The new session starts for the view at its own key frame.
  scrcpy.emit(size, { type: "config", data: config }, frame(2));
  assert.deepEqual(a.seen.kinds().slice(3), ["size", "config"]);
  scrcpy.emit(frame(3, true));
  assert.equal(a.seen.kinds().at(-1), "key");
  // A reset and a delete end it as well.
  await service.reset(device.id, { caller: owner });
  assert.equal(scrcpy.closed, 2);
});

test("watching video is no use: the device still stops after its hour", async (t) => {
  const { scrcpy, clock, join, service, device } = await setup(t);
  join("h1");
  await clock.advance(0);
  const used = service.device(device.id).lastUsedAt;
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  for (let n = 2; n < 50; n++) scrcpy.emit(frame(n));
  assert.equal(service.device(device.id).lastUsedAt, used);
  // Watched, it outlives the 15 minutes of an unwatched device, and not the hour.
  await clock.advance(20 * 60000);
  await service.sweep();
  assert.equal(service.device(device.id).state, "running");
  await clock.advance(41 * 60000);
  await service.sweep();
  assert.equal(service.device(device.id).state, "stopped");
  assert.equal(scrcpy.closed, 1);
});

test("the owner's touch is a live gesture over the control socket, and needs the lease", async (t) => {
  const { scrcpy, clock, join, service, device, source } = await setup(t);
  const a = join("h1");
  const other = join("h2");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  const { session: video } = scrcpy;
  const touch = (view, action, x, y) => view.input({ type: "touch", action, x, y });
  // Without the lease nothing reaches the device.
  await assert.rejects(touch(a.view, "down", 10, 20), {
    code: "DEVICE_NOT_HOLDER",
    status: 403,
  });
  a.view.take();
  await assert.rejects(touch(other.view, "down", 10, 20), { code: "DEVICE_NOT_HOLDER" });
  assert.deepEqual(video.touches, []);
  await clock.advance(5000);
  const before = service.device(device.id).lastUsedAt;
  await touch(a.view, "down", 360, 1200);
  await touch(a.view, "move", 360, 1000);
  await touch(a.view, "move", 360, 600);
  await touch(a.view, "up", 360, 600);
  assert.deepEqual(video.touches, [
    "down 360 1200",
    "move 360 1000",
    "move 360 600",
    "up 360 600",
  ]);
  // It went beside the queue, as no command of the device's shell, and is use.
  assert.equal(
    source.log.filter(([name, , args]) => name === "exec" && /input/.test(args)).length,
    0,
  );
  assert.equal(service.device(device.id).lastUsedAt, clock.now());
  assert.ok(clock.now() > before);
  // A move or a lift without a finger down belongs to no gesture.
  await touch(a.view, "move", 1, 1);
  await touch(a.view, "up", 1, 1);
  assert.equal(video.touches.length, 4);
  // Malformed, or outside the screen the video shows.
  for (const command of [
    { type: "touch", action: "down", x: 720, y: 1 },
    { type: "touch", action: "down", x: 1, y: 1600 },
    { type: "touch", action: "down", x: 1.5, y: 1 },
    { type: "touch", action: "press", x: 1, y: 1 },
    { type: "touch", action: "down", x: 1 },
    { type: "touch", action: "down", x: 1, y: 1, pointer: 2 },
  ])
    await assert.rejects(a.view.input(command), { code: "DEVICE_INPUT_INVALID" });
  assert.equal(video.touches.length, 4);
});

test("a finger never stays on the screen: it is lifted with its view, the lease and the video", async (t) => {
  const { scrcpy, clock, join } = await setup(t);
  const a = join("h1");
  const b = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  const { session: video } = scrcpy;
  a.view.take();
  const down = (view, x) => view.input({ type: "touch", action: "down", x, y: 5 });
  // The hand-back ends the gesture where it is.
  await down(a.view, 10);
  a.view.handBack();
  assert.deepEqual(video.touches, ["down 10 5", "up 10 5"]);
  // So does a view that is hidden or closed, and a refused input of it (lift()).
  a.view.take();
  await down(a.view, 20);
  a.view.visible(false);
  assert.deepEqual(video.touches.slice(2), ["down 20 5", "up 20 5"]);
  a.view.visible(true);
  await down(a.view, 30);
  b.view.lift();
  assert.equal(video.touches.at(-1), "down 30 5");
  a.view.lift();
  assert.equal(video.touches.at(-1), "up 30 5");
  // A second finger of the same login's other view ends the first gesture.
  await down(a.view, 40);
  await down(b.view, 50);
  assert.deepEqual(video.touches.slice(-3), ["down 40 5", "up 40 5", "down 50 5"]);
  // A move of the view whose gesture ended is ignored.
  await a.view.input({ type: "touch", action: "move", x: 41, y: 5 });
  assert.equal(video.touches.at(-1), "down 50 5");
  // The video ends under a finger: the next touch is dropped, never queued.
  scrcpy.end();
  await assert.rejects(down(b.view, 60), { code: "DEVICE_INPUT_DROPPED" });
});

test("keys go over the control socket while a video runs, and as commands otherwise", async (t) => {
  const { scrcpy, clock, join, source, typed, device, service } = await setup(t);
  const a = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  a.view.take();
  const shells = () =>
    source.log
      .filter(([name, , args]) => name === "exec" && args.startsWith("shell "))
      .map(([, , args]) => args.slice(6));
  await a.view.input({ type: "key", key: "back" });
  await a.view.input({ type: "key", key: "app_switch" });
  assert.deepEqual(scrcpy.session.keys, [4, 187]);
  assert.deepEqual(shells(), []);
  await assert.rejects(a.view.input({ type: "key", key: "KEYCODE_HOME" }), {
    code: "DEVICE_INPUT_INVALID",
  });
  // Text is typed by the tools' own typing, as the owner, without a start.
  await a.view.input({ type: "text", text: "Grüße 😀" });
  assert.deepEqual(typed, [{ id: device.id, text: "Grüße 😀", start: false, max: 1000 }]);
  // A view that is shown pictures still taps and swipes with commands.
  await a.view.input({ type: "tap", x: 5, y: 6 });
  assert.deepEqual(shells(), ["input tap 5 6"]);
  // Without a video: a key is a command again, and a touch is dropped.
  a.view.video(false);
  await a.view.input({ type: "key", key: "home" });
  assert.deepEqual(shells(), ["input tap 5 6", "input keyevent KEYCODE_HOME"]);
  await assert.rejects(a.view.input({ type: "touch", action: "down", x: 1, y: 1 }), {
    code: "DEVICE_INPUT_DROPPED",
  });
  // A session's call is refused all the while.
  await assert.rejects(
    service.adb(device.id, ["shell", "id"], { caller: session("s1") }),
    { code: "DEVICE_HELD" },
  );
});

test("the owner's keys and touches stay behind the text that was sent before them", async (t) => {
  const { scrcpy, clock, join, typed, typing } = await setup(t);
  const a = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  a.view.take();
  const { session: video } = scrcpy;
  const order = [];
  const sent = (name) => () => order.push(name);
  // The text is on its way to the device; enter and a tap follow at once.
  const release = typing.hold();
  const text = a.view.input({ type: "text", text: "hello" }).then(sent("text"));
  const enter = a.view.input({ type: "key", key: "enter" }).then(sent("enter"));
  const down = a.view
    .input({ type: "touch", action: "down", x: 5, y: 6 })
    .then(sent("down"));
  const up = a.view.input({ type: "touch", action: "up", x: 5, y: 6 }).then(sent("up"));
  await clock.advance(0);
  assert.deepEqual([typed.length, video.keys, video.touches], [0, [], []]);
  release();
  await Promise.all([text, enter, down, up]);
  assert.deepEqual(order, ["text", "enter", "down", "up"]);
  assert.deepEqual(
    [typed.length, video.keys, video.touches],
    [1, [66], ["down 5 6", "up 5 6"]],
  );
  // With no text under way a key is sent at once, as before.
  a.view.input({ type: "key", key: "back" });
  assert.deepEqual(video.keys, [66, 4]);
  // A text that fails holds nothing up, and what waits behind a text is bounded.
  const open = typing.hold();
  const failing = a.view.input({ type: "text", text: "second" });
  const waiting = Array.from({ length: 70 }, () =>
    a.view.input({ type: "key", key: "back" }).then(
      () => "sent",
      (error) => error.code,
    ),
  );
  a.view.handBack();
  open();
  await assert.rejects(failing, { code: "DEVICE_NOT_HOLDER" });
  const outcomes = await Promise.all(waiting);
  // The lease ended meanwhile: nothing of it reaches the device.
  assert.equal(outcomes.filter((outcome) => outcome === "DEVICE_NOT_HOLDER").length, 64);
  assert.equal(
    outcomes.filter((outcome) => outcome === "DEVICE_INPUT_DROPPED").length,
    6,
  );
  assert.deepEqual(video.keys, [66, 4]);
});

test("a touch that is refused as malformed lifts the finger that was down", async (t) => {
  const { scrcpy, clock, join } = await setup(t);
  const a = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  a.view.take();
  const { session: video } = scrcpy;
  await a.view.input({ type: "touch", action: "down", x: 700, y: 1500 });
  // The device was rotated under the finger: where it lifts is outside the screen.
  scrcpy.emit({ type: "session", width: 1600, height: 720 });
  await assert.rejects(a.view.input({ type: "touch", action: "up", x: 700, y: 1500 }), {
    code: "DEVICE_INPUT_INVALID",
  });
  // Lifted at the point of the screen that is nearest to where it was.
  assert.deepEqual(video.touches, ["down 700 1500", "up 700 719"]);
  await a.view.input({ type: "touch", action: "down", x: 10, y: 20 });
  await assert.rejects(a.view.input({ type: "touch", action: "up", x: 1600, y: 20 }), {
    code: "DEVICE_INPUT_INVALID",
  });
  assert.deepEqual(video.touches.slice(2), ["down 10 20", "up 10 20"]);
  // The gesture is over: a further move of it is ignored.
  await a.view.input({ type: "touch", action: "move", x: 11, y: 20 });
  assert.equal(video.touches.length, 4);
});

test("a screen that changes its size over and over reaches the views a few times a second", async (t) => {
  const { scrcpy, clock, join, live } = await setup(t);
  const a = join("h1");
  const b = join("h2");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  await clock.advance(1000);
  const states = () => [a.seen.states.length, b.seen.states.length];
  const before = states();
  // Twenty turns of the screen in one moment.
  const turned = { type: "session", width: 1600, height: 720 };
  for (let n = 0; n < 10; n++) scrcpy.emit(turned, size);
  // The first is told at once, the rest as one, a moment later.
  assert.deepEqual(states(), [before[0] + 1, before[1] + 1]);
  assert.deepEqual(a.seen.states.at(-1).screen, { width: 1600, height: 720 });
  assert.equal(live.sizeMs, 250);
  await clock.advance(249);
  assert.deepEqual(states(), [before[0] + 1, before[1] + 1]);
  await clock.advance(1);
  assert.deepEqual(states(), [before[0] + 2, before[1] + 2]);
  assert.deepEqual(a.seen.states.at(-1).screen, { width: 720, height: 1600 });
  // The owner's input is checked against the newest size at once, also while the
  // views have not heard of it yet.
  a.view.take();
  scrcpy.emit(turned);
  assert.deepEqual(a.seen.states.at(-1).screen, { width: 720, height: 1600 });
  await a.view.input({ type: "touch", action: "down", x: 1000, y: 5 });
  assert.deepEqual(scrcpy.session.touches, ["down 1000 5"]);
  await assert.rejects(a.view.input({ type: "touch", action: "move", x: 5, y: 1000 }), {
    code: "DEVICE_INPUT_INVALID",
  });
  await clock.advance(250);
  assert.deepEqual(a.seen.states.at(-1).screen, { width: 1600, height: 720 });
});

test("the retry of a failed video is not skipped by a timer that fires a moment early", async (t) => {
  const { scrcpy, clock, join, live } = await setup(t);
  // A clock that still reads one millisecond less when the timer fires, as
  // Node's timers do now and then.
  let early = 0;
  live.now = () => clock.now() - early;
  scrcpy.fail = true;
  const a = join("h1");
  await clock.advance(0);
  assert.equal(scrcpy.opened, 1);
  scrcpy.fail = false;
  early = 1;
  await clock.advance(live.videoRetryMs);
  assert.equal(scrcpy.opened, 2);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  assert.deepEqual(a.seen.kinds(), ["size", "config", "key"]);
});

test("a view that joined and gets no key frame is shown pictures after a while, too", async (t) => {
  const { scrcpy, clock, join, live } = await setup(t);
  join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  // It joins a running session and asks; the encoder never answers.
  const late = join("h2");
  assert.equal(scrcpy.session.resets, 1);
  assert.deepEqual(late.seen.kinds(), ["size", "config"]);
  await clock.advance(live.videoStallMs - 1);
  assert.equal(late.seen.frames.length, 0);
  await clock.advance(400);
  assert.ok(late.seen.frames.length >= 1);
  // It asked a few times meanwhile, ever more rarely, and no more from here on.
  const asked = scrcpy.session.resets;
  assert.ok(asked >= 3 && asked <= 5, String(asked));
  await clock.advance(5000);
  assert.equal(scrcpy.session.resets, asked);
});

test("what waits behind a text goes before an input that comes when the text has ended", async (t) => {
  const { scrcpy, clock, join, typing } = await setup(t);
  const a = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  a.view.take();
  const { session: video } = scrcpy;
  // Enter is sent in the moment the text has ended: no text is under way any
  // more, and the keys that waited for it have not all had their turn yet.
  const release = typing.hold();
  const text = a.view.input({ type: "text", text: "hello" });
  const keys = ["dpad_up", "dpad_down", "dpad_left", "dpad_right", "tab", "escape"].map(
    (key) => a.view.input({ type: "key", key }),
  );
  release();
  // Tried at every step of the hand-over from the text to what waits behind it.
  let enter = null;
  for (let step = 0; step < 50 && !enter; step++) {
    if (!a.takeoverTexts()) enter = a.view.input({ type: "key", key: "enter" });
    else await Promise.resolve();
  }
  await Promise.all([text, ...keys, enter]);
  assert.deepEqual(video.keys, [19, 20, 21, 22, 61, 111, 66]);
});

test("a touch that is refused when its turn comes lifts the finger that was down", async (t) => {
  const { scrcpy, clock, join, typing } = await setup(t);
  const a = join("h1");
  await clock.advance(0);
  scrcpy.emit(size, { type: "config", data: config }, frame(1, true));
  a.view.take();
  const { session: video } = scrcpy;
  await a.view.input({ type: "touch", action: "down", x: 700, y: 100 });
  // A move waits behind a text; the screen turns before its turn comes.
  const release = typing.hold();
  const text = a.view.input({ type: "text", text: "hello" });
  const move = a.view.input({ type: "touch", action: "move", x: 710, y: 1500 });
  scrcpy.emit({ type: "session", width: 1600, height: 720 });
  release();
  await text;
  await assert.rejects(move, { code: "DEVICE_INPUT_DROPPED" });
  // Lifted at the nearest point of the screen, not left down.
  assert.deepEqual(video.touches, ["down 700 100", "up 700 100"]);
  await a.view.input({ type: "touch", action: "up", x: 5, y: 5 });
  assert.equal(video.touches.length, 2);
});
