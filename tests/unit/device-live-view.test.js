import test from "node:test";
import assert from "node:assert/strict";
import { agent, fixture, owner, session } from "../helpers/device-service-fixture.js";
import { deferred } from "../helpers/memory-device-source.js";
import {
  DeviceLiveView,
  FRAME_MS,
  maxViewers,
} from "../../server/features/devices/device-live-view.js";

// The owner's live view of a device and the takeover (device-live-view.js,
// device-takeover.js) on a device service whose source lives in memory, with a
// manual clock.
const minute = 60000;
const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The start of a PNG of `width` by `height` whose content is `mark`. */
function picture(mark, width = 720, height = 1600) {
  const bytes = Buffer.alloc(40);
  Buffer.from(signature).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.writeUInt32BE(mark, 32);
  return bytes;
}
function parse(frame) {
  const length = frame.readUInt32BE(0);
  return {
    header: JSON.parse(frame.subarray(4, 4 + length).toString()),
    image: frame.subarray(4 + length),
  };
}
function viewer() {
  const seen = { states: [], frames: [], ended: [] };
  return {
    ...seen,
    state: (state) => seen.states.push(state),
    frame: (bytes) => seen.frames.push(parse(bytes)),
    end: (reason) => seen.ended.push(reason ?? null),
    last: () => seen.states.at(-1),
  };
}
const captures = (source) =>
  source.log.filter(([name, , args]) => name === "exec" && /screencap/.test(args)).length;

/**
 * A running device with a live view on it. The screen changes with every read
 * unless `screen.still` is set; `screen.mark` is what the next read shows.
 */
async function setup(t, options = {}) {
  const f = fixture(t, options.service);
  const device = await f.create("Pixel");
  f.service.registerGrants("session", () => [{ deviceId: device.id, manage: false }]);
  f.service.registerGrants("agent", () => [{ deviceId: device.id, manage: false }]);
  const screen = { mark: 0, still: false };
  f.source.answer = (_record, args) =>
    args.join(" ") === "exec-out screencap -p"
      ? { stdout: picture(screen.still ? screen.mark : ++screen.mark) }
      : null;
  const handBacks = [];
  const live = new DeviceLiveView({
    devices: f.service,
    now: f.clock.now,
    timers: f.clock.timers,
    onHandBack: (event) => handBacks.push(event),
    ...options.live,
  });
  t.after(() => live.close());
  if (options.start !== false) await f.service.startDevice(device.id, { caller: owner });
  return { ...f, device, live, screen, handBacks };
}

test("a view gets the state and frames, capped in rate", async (t) => {
  const { live, device, clock, source, service } = await setup(t);
  const a = viewer();
  live.subscribe(device.id, a, { holder: "h1" });
  assert.equal(a.states[0].status, "live");
  assert.equal(a.states[0].screen, null);
  assert.equal(a.states[0].frameMs, FRAME_MS);
  assert.equal(service.device(device.id).viewers, 1);
  await clock.advance(0);
  assert.equal(a.frames.length, 1);
  assert.deepEqual(a.frames[0].header, {
    seq: 1,
    width: 720,
    height: 1600,
    mimeType: "image/png",
  });
  assert.deepEqual([...a.frames[0].image.subarray(0, 8)], signature);
  // The state names the screen's size once a frame was read.
  assert.deepEqual(a.last().screen, { width: 720, height: 1600 });
  // Never more often than every FRAME_MS, however fast the device answers.
  await clock.advance(10 * FRAME_MS);
  assert.equal(captures(source), 11);
  assert.equal(a.frames.length, 11);
  assert.deepEqual(
    a.frames.map((frame) => frame.header.seq),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
  // Every frame was read as the owner, without starting anything, and is no use.
  assert.equal(source.peak.exec, 1);
});

test("a frame builds no view of the device: its state is read from memory", async (t) => {
  const { live, device, clock, service } = await setup(t);
  const a = viewer();
  live.subscribe(device.id, a, { holder: "h1" });
  await clock.advance(1000);
  let views = 0;
  const built = service.device.bind(service);
  service.device = (id) => {
    views++;
    return built(id);
  };
  const before = a.frames.length;
  await clock.advance(10000);
  assert.ok(a.frames.length - before >= 20, String(a.frames.length - before));
  assert.equal(views, 0);
  // A change of the device still shows, by one view of it.
  await service.stopDevice(device.id, { caller: owner });
  assert.equal(a.last().status, "stopped");
  assert.ok(views > 0);
});

test("an unchanged screen is not sent again and is read less often", async (t) => {
  const { live, device, clock, source, screen } = await setup(t, {
    live: { idleAfter: 3, idleFrameMs: 1000 },
  });
  screen.still = true;
  screen.mark = 7;
  const a = viewer();
  live.subscribe(device.id, a, { holder: "h1" });
  await clock.advance(0);
  assert.equal(a.frames.length, 1);
  // Three more equal reads at the ordinary pace, then one a second.
  await clock.advance(3 * FRAME_MS);
  assert.equal(captures(source), 4);
  assert.equal(a.frames.length, 1);
  await clock.advance(3000);
  assert.equal(captures(source), 7);
  assert.equal(a.frames.length, 1);
  // A change is sent, and the ordinary pace is back.
  screen.mark = 8;
  await clock.advance(1000);
  assert.equal(a.frames.length, 2);
  screen.still = false;
  const before = captures(source);
  await clock.advance(3 * FRAME_MS);
  assert.equal(captures(source) - before, 3);
});

test("a frame never waits in front of a tool call, and a call waits for one frame at most", async (t) => {
  const { live, device, clock, source, service } = await setup(t);
  const open = [];
  source.gates.exec = (_record, args) => {
    const waiting = deferred();
    open.push({ args: args.join(" "), release: waiting.resolve });
    return waiting.promise;
  };
  const a = viewer();
  live.subscribe(device.id, a, { holder: "h1" });
  await clock.advance(0);
  // The first frame is being read when an agent's call arrives.
  assert.deepEqual(
    open.map((call) => call.args),
    ["exec-out screencap -p"],
  );
  const call = service.adb(device.id, ["shell", "input tap 1 1"], {
    caller: agent("a1"),
  });
  const second = service.adb(device.id, ["shell", "input tap 2 2"], {
    caller: agent("a1"),
  });
  // They wait for that one frame only.
  await clock.advance(100);
  assert.equal(open.length, 1);
  open[0].release();
  // However long the calls wait and run, no further frame is asked for.
  await clock.advance(20 * FRAME_MS);
  assert.deepEqual(
    open.map((entry) => entry.args),
    ["exec-out screencap -p", "shell input tap 1 1"],
  );
  open[1].release();
  await call;
  await clock.advance(5 * FRAME_MS);
  assert.equal(open.at(-1).args, "shell input tap 2 2");
  assert.equal(open.length, 3);
  open[2].release();
  await second;
  // The queue is empty again: the view reads on.
  await clock.advance(FRAME_MS);
  assert.equal(open.at(-1).args, "exec-out screencap -p");
  assert.equal(source.peak.exec, 1);
});

test("a device that is busy without a gap still shows: one frame queues behind the calls", async (t) => {
  const { live, device, clock, source, service } = await setup(t, {
    live: { patienceMs: 1000 },
  });
  const a = viewer();
  live.subscribe(device.id, a, { holder: "h1" });
  await clock.advance(0);
  assert.equal(a.frames.length, 1);
  // Calls follow each other without a gap: each takes 150 ms and the next one is
  // waiting already when it ends.
  let busy = true;
  const order = [];
  source.gates.exec = async (_record, args) => {
    order.push(args.join(" "));
    if (args[0] === "shell") await new Promise((r) => clock.timers.setTimeout(r, 150));
  };
  const work = (async () => {
    while (busy) {
      const next = service.adb(device.id, ["shell", "x"], { caller: agent("a1") });
      service.adb(device.id, ["shell", "y"], { caller: agent("a1") }).catch(() => {});
      await next;
    }
  })();
  // Within the patience no frame is asked for.
  await clock.advance(900);
  assert.equal(order.includes("exec-out screencap -p"), false);
  // Afterwards frames take a turn behind the waiting calls, never two at once.
  await clock.advance(5000);
  const shots = order.filter((entry) => entry === "exec-out screencap -p").length;
  assert.ok(shots >= 2 && shots <= 5, String(shots));
  assert.ok(a.frames.length >= 3);
  for (let n = 1; n < order.length; n++)
    assert.ok(
      !(order[n] === order[n - 1] && order[n] === "exec-out screencap -p"),
      "two frames in a row while calls wait",
    );
  assert.equal(source.peak.exec, 1);
  busy = false;
  await clock.advance(1000);
  await work;
});

test("after a slow frame the device is left alone for as long as the frame took", async (t) => {
  const { live, device, clock, source } = await setup(t);
  const open = [];
  source.gates.exec = () => {
    const waiting = deferred();
    open.push(waiting.resolve);
    return waiting.promise;
  };
  live.subscribe(device.id, viewer(), { holder: "h1" });
  await clock.advance(0);
  assert.equal(open.length, 1);
  await clock.advance(900);
  open[0]();
  // The frame took 900 ms: the next one starts 900 ms after it ended, not before.
  await clock.advance(899);
  assert.equal(open.length, 1);
  await clock.advance(1);
  assert.equal(open.length, 2);
  assert.equal(captures(source), 2);
});

test("the capture pauses while every view is hidden or gone", async (t) => {
  const { live, device, clock, source, service } = await setup(t);
  const a = viewer();
  const b = viewer();
  const first = live.subscribe(device.id, a, { holder: "h1" });
  const second = live.subscribe(device.id, b, { holder: "h1" });
  await clock.advance(2 * FRAME_MS);
  // Several views share one capture.
  assert.equal(captures(source), 3);
  assert.equal(a.frames.length, 3);
  assert.equal(b.frames.length, 3);
  assert.equal(service.device(device.id).viewers, 2);
  // A hidden view gets nothing and is no viewer; the other one keeps the capture.
  first.visible(false);
  assert.equal(service.device(device.id).viewers, 1);
  await clock.advance(2 * FRAME_MS);
  assert.equal(a.frames.length, 3);
  assert.equal(b.frames.length, 5);
  second.visible(false);
  assert.equal(service.device(device.id).viewers, 0);
  const paused = captures(source);
  await clock.advance(20 * FRAME_MS);
  assert.equal(captures(source), paused);
  // Visible again: the newest frame at once, then the capture goes on.
  first.visible(true);
  assert.equal(a.frames.length, 4);
  assert.equal(a.frames.at(-1).header.seq, b.frames.at(-1).header.seq);
  await clock.advance(FRAME_MS);
  assert.ok(captures(source) > paused);
  // Without any view nothing is read, and nothing is left behind.
  first.close();
  second.close();
  first.close();
  const closed = captures(source);
  await clock.advance(20 * FRAME_MS);
  assert.equal(captures(source), closed);
  assert.equal(service.device(device.id).viewers, 0);
  assert.equal(live.streams.size, 0);
});

test("a device has a bounded number of views", async (t) => {
  const { live, device } = await setup(t);
  for (let i = 0; i < maxViewers; i++)
    live.subscribe(device.id, viewer(), { holder: "h1" });
  assert.throws(() => live.subscribe(device.id, viewer(), { holder: "h1" }), {
    code: "TOO_MANY_VIEWS",
  });
  assert.throws(() => live.subscribe("d-000000000000", viewer()), {
    code: "DEVICE_NOT_FOUND",
  });
});

test("a hidden view makes room for a new one; the views that are shown and the holder's stay", async (t) => {
  const { live, device, service } = await setup(t);
  const viewers = Array.from({ length: maxViewers }, () => viewer());
  const views = viewers.map((entry, index) =>
    live.subscribe(device.id, entry, { holder: index === 0 ? "h1" : "h2" }),
  );
  // The holder's tab and two others are in the background.
  views[0].take();
  for (const index of [0, 2, 5]) views[index].visible(false);
  assert.equal(service.device(device.id).viewers, maxViewers - 3);
  // A ninth view: the hidden view that is open longest ends and is told why; never
  // the holder's, whose lease would end with its last view.
  const ninth = viewer();
  live.subscribe(device.id, ninth, { holder: "h2" });
  assert.deepEqual(viewers[2].ended, ["hidden"]);
  assert.deepEqual(viewers[0].ended, []);
  assert.deepEqual(viewers[5].ended, []);
  assert.equal(ninth.last().status, "live");
  assert.equal(service.device(device.id).viewers, maxViewers - 2);
  // What the ended view still says changes nothing.
  views[2].visible(true);
  views[2].close();
  assert.equal(service.device(device.id).viewers, maxViewers - 2);
  // The next one takes the other hidden view's place, and then there is none to give:
  // eight views at most, all shown or the holder's.
  live.subscribe(device.id, viewer(), { holder: "h2" });
  assert.deepEqual(viewers[5].ended, ["hidden"]);
  assert.throws(() => live.subscribe(device.id, viewer(), { holder: "h2" }), {
    code: "TOO_MANY_VIEWS",
  });
  assert.deepEqual(viewers[0].ended, []);
  assert.equal(service.device(device.id).held, true);
});

test("a stopped device is shown as stopped and never started by a view", async (t) => {
  const { live, device, clock, source, service } = await setup(t, { start: false });
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  assert.equal(a.last().status, "stopped");
  await clock.advance(10 * FRAME_MS);
  assert.deepEqual(source.calls("start"), []);
  assert.equal(captures(source), 0);
  assert.throws(() => view.take(), { code: "DEVICE_NOT_RUNNING" });
  // The owner starts it: the view follows and frames arrive.
  await service.startDevice(device.id, { caller: owner });
  assert.equal(a.last().status, "live");
  await clock.advance(FRAME_MS);
  assert.ok(a.frames.length >= 1);
  // Stopped again: the state says so and the old picture is not kept.
  const seen = a.frames.length;
  await service.stopDevice(device.id, { caller: owner });
  assert.equal(a.last().status, "stopped");
  const again = viewer();
  live.subscribe(device.id, again, { holder: "h1" });
  assert.equal(again.frames.length, 0);
  await clock.advance(5 * FRAME_MS);
  assert.equal(a.frames.length, seen);
  // A reset shows as busy, a deleted device ends its views.
  const reset = deferred();
  source.gates.stop = () => reset.promise;
  await service.startDevice(device.id, { caller: owner });
  const resetting = service.reset(device.id, { caller: owner });
  assert.equal(a.last().status, "busy");
  reset.resolve();
  await resetting;
  await service.remove(device.id, { caller: owner });
  assert.equal(a.last().status, "gone");
  assert.deepEqual(a.ended, ["gone"]);
  assert.equal(live.streams.size, 0);
});

test("a watched device stops after an hour without use, and the view says so", async (t) => {
  const { live, device, clock, service } = await setup(t, {
    service: { idleMs: 15 * minute, idleCapMs: 60 * minute },
  });
  const a = viewer();
  live.subscribe(device.id, a, { holder: "h1" });
  await clock.advance(20 * minute);
  await service.sweep();
  // Viewed: not stopped after the ordinary 15 minutes.
  assert.equal(a.last().status, "live");
  assert.ok(a.frames.length > 100);
  await clock.advance(41 * minute);
  await service.sweep();
  assert.equal(a.last().status, "stopped");
  assert.equal(service.device(device.id).lastUsedAt, 0);
});

test("the owner takes a device over: the lease warns, is renewed and ends", async (t) => {
  const { live, device, clock, service, handBacks } = await setup(t);
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  assert.equal(a.last().control, null);
  view.take();
  assert.deepEqual(a.last().control, {
    holder: "h1",
    warning: false,
    expiresAt: 10 * minute,
  });
  assert.deepEqual(service.device(device.id).hold, { until: 10 * minute, by: "owner" });
  await assert.rejects(service.adb(device.id, ["shell", "x"], { caller: agent("a1") }), {
    code: "DEVICE_HELD",
  });
  // A minute before the end the owner is warned.
  await clock.advance(9 * minute - 1);
  assert.equal(a.last().control.warning, false);
  await clock.advance(1);
  assert.equal(a.last().control.warning, true);
  // Keeping it renews the lease for ten minutes from now.
  view.extend();
  assert.deepEqual(a.last().control, {
    holder: "h1",
    warning: false,
    expiresAt: 19 * minute,
  });
  // Input renews it too, at most every ten seconds.
  await clock.advance(5000);
  await view.input({ type: "key", key: "home" });
  assert.equal(a.last().control.expiresAt, 19 * minute);
  await clock.advance(5000);
  await view.input({ type: "key", key: "home" });
  assert.equal(a.last().control.expiresAt, 19 * minute + 10000);
  // Input during the warning renews at once.
  await clock.advance(9 * minute + 1000);
  assert.equal(a.last().control.warning, true);
  await clock.advance(1000);
  await view.input({ type: "key", key: "back" });
  assert.equal(a.last().control.warning, false);
  const until = a.last().control.expiresAt;
  assert.equal(until, clock.now() + 10 * minute);
  // Without input it ends by itself, and who was refused hears of it.
  assert.deepEqual(handBacks, []);
  await clock.advance(10 * minute);
  assert.equal(a.last().control, null);
  assert.equal(service.device(device.id).held, false);
  assert.deepEqual(handBacks, [
    {
      device: { id: device.id, name: "Pixel" },
      reason: "timeout",
      callers: [{ kind: "agent", id: "a1", name: "" }],
    },
  ]);
  assert.equal(
    (await service.adb(device.id, ["shell", "x"], { caller: agent("a1") })).code,
    0,
  );
});

test("a hand-back releases the device and tells who waited; nobody else is told", async (t) => {
  const { live, device, service, handBacks } = await setup(t);
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  // Nobody waited: nothing is announced.
  view.take();
  assert.equal(view.handBack(), true);
  assert.equal(view.handBack(), false);
  assert.deepEqual(handBacks, []);
  // A request is answered by the takeover; its caller and a refused one hear.
  service.requestTakeover(
    device.id,
    { ...session("s1"), name: "Checkout", context: { chat: "c1" } },
    { reason: "Sign in" },
  );
  assert.equal(a.last().takeoverRequests.length, 1);
  view.take();
  assert.equal(a.last().takeoverRequests.length, 0);
  await assert.rejects(
    service.adb(device.id, ["shell", "x"], { caller: { ...agent("a1"), name: "Home" } }),
    { code: "DEVICE_HELD" },
  );
  view.handBack();
  assert.deepEqual(handBacks, [
    {
      device: { id: device.id, name: "Pixel" },
      reason: "owner",
      callers: [
        { kind: "session", id: "s1", name: "Checkout", context: { chat: "c1" } },
        { kind: "agent", id: "a1", name: "Home" },
      ],
    },
  ]);
  assert.equal(a.last().control, null);
});

test("a lease belongs to one login session and survives a short absence", async (t) => {
  const { live, device, clock, service, handBacks } = await setup(t);
  const a = viewer();
  const b = viewer();
  const first = live.subscribe(device.id, a, { holder: "h1" });
  const second = live.subscribe(device.id, b, { holder: "h2" });
  const anonymous = live.subscribe(device.id, viewer());
  first.take();
  // Another login session neither takes it by accident nor sends input.
  assert.throws(() => second.take(), { code: "DEVICE_LEASE_HELD" });
  await assert.rejects(second.input({ type: "key", key: "home" }), {
    code: "DEVICE_NOT_HOLDER",
  });
  assert.throws(() => second.extend(), { code: "DEVICE_NOT_HOLDER" });
  assert.equal(second.handBack(), false);
  assert.throws(() => anonymous.take(), { code: "DEVICE_NOT_HOLDER" });
  // It may move it to itself; the first one's input stops.
  second.take({ move: true });
  assert.equal(b.last().control.holder, "h2");
  assert.equal(service.device(device.id).held, true);
  await assert.rejects(first.input({ type: "key", key: "home" }), {
    code: "DEVICE_NOT_HOLDER",
  });
  // The holder's views close: 30 seconds of grace, and a return keeps the lease.
  service.requestTakeover(device.id, agent("a1"));
  second.close();
  await clock.advance(29000);
  assert.equal(service.device(device.id).held, true);
  const back = live.subscribe(device.id, viewer(), { holder: "h2" });
  await clock.advance(60000);
  assert.equal(service.device(device.id).held, true);
  back.close();
  await clock.advance(30000);
  assert.equal(service.device(device.id).held, false);
  assert.equal(a.last().control, null);
  assert.equal(handBacks.at(-1).reason, "left");
  // With no view left, a lease in its grace keeps the stream, and its end drops it.
  first.take();
  first.close();
  anonymous.close();
  assert.equal(live.streams.size, 1);
  await clock.advance(30000);
  assert.equal(live.streams.size, 0);
  assert.equal(service.device(device.id).held, false);
});

test("a login that ended frees what it holds at once, and nobody else's lease", async (t) => {
  const { live, device, service, handBacks } = await setup(t);
  const first = live.subscribe(device.id, viewer(), { holder: "h1" });
  const second = live.subscribe(device.id, viewer(), { holder: "h2" });
  first.take();
  service.requestTakeover(device.id, agent("a1"));
  // Another login ended: the lease is not its own.
  second.leave();
  assert.equal(service.device(device.id).held, true);
  await assert.rejects(service.adb(device.id, ["shell", "x"], { caller: agent("a1") }), {
    code: "DEVICE_HELD",
  });
  first.leave();
  assert.equal(service.device(device.id).held, false);
  assert.deepEqual(
    handBacks.map((event) => event.reason),
    ["left"],
  );
  first.leave();
  assert.equal(handBacks.length, 1);
});

test("a held device that stops, is deleted or outlives AgentPier is released", async (t) => {
  const { live, device, service, handBacks } = await setup(t);
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  service.requestTakeover(device.id, agent("a1"));
  view.take();
  await service.stopDevice(device.id, { caller: owner });
  assert.equal(a.last().control, null);
  assert.equal(service.device(device.id).held, false);
  assert.equal(handBacks.at(-1).reason, "stopped");
  // Deleted while held: nobody is told that a device that is gone is theirs again.
  await service.startDevice(device.id, { caller: owner });
  service.requestTakeover(device.id, agent("a1"));
  view.take();
  await service.remove(device.id, { caller: owner });
  assert.equal(handBacks.length, 1);
  assert.deepEqual(a.ended, ["gone"]);
});

test("a reset under a hold tells who waited once it is over, and that the device was reset", async (t) => {
  const { live, device, service, handBacks, source } = await setup(t);
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  view.take();
  await assert.rejects(
    service.adb(device.id, ["shell", "x"], { caller: { ...agent("a1"), name: "Home" } }),
    { code: "DEVICE_HELD" },
  );
  // The reset ends the hold; while it runs a call answers DEVICE_BUSY, so nobody is
  // told to continue yet.
  const gate = deferred();
  const reset = source.reset.bind(source);
  source.reset = async (record) => {
    await gate.promise;
    return reset(record);
  };
  const done = service.reset(device.id, { caller: owner });
  assert.equal(a.last().control, null);
  assert.equal(a.last().status, "busy");
  assert.equal(service.device(device.id).held, false);
  await assert.rejects(service.adb(device.id, ["shell", "x"], { caller: agent("a1") }), {
    code: "DEVICE_BUSY",
  });
  assert.deepEqual(handBacks, []);
  gate.resolve();
  await done;
  assert.deepEqual(handBacks, [
    {
      device: { id: device.id, name: "Pixel" },
      reason: "reset",
      callers: [{ kind: "agent", id: "a1", name: "Home" }],
    },
  ]);
  // Once: a later change of the devices announces nothing again.
  await service.startDevice(device.id, { caller: owner });
  assert.equal(handBacks.length, 1);
});

test("a reset that failed says nothing of a reset, and a shutdown meanwhile says nothing", async (t) => {
  const { live, device, service, handBacks, source } = await setup(t);
  const view = live.subscribe(device.id, viewer(), { holder: "h1" });
  const refused = () =>
    assert.rejects(service.adb(device.id, ["shell", "x"], { caller: agent("a1") }), {
      code: "DEVICE_HELD",
    });
  // The reset fails: the device is as it was and free again, which is what they hear.
  view.take();
  await refused();
  const reset = source.reset.bind(source);
  source.reset = async () => {
    throw Object.assign(Error("no"), { code: "DEVICE_COMMAND_FAILED" });
  };
  await assert.rejects(service.reset(device.id, { caller: owner }));
  assert.deepEqual(
    handBacks.map((event) => event.reason),
    ["stopped"],
  );
  // AgentPier stops while a reset runs: nobody is told anything, as for every hold.
  assert.equal(service.device(device.id).state, "running");
  view.take();
  await refused();
  const gate = deferred();
  source.reset = async (record) => {
    await gate.promise;
    return reset(record);
  };
  const done = service.reset(device.id, { caller: owner });
  live.close();
  gate.resolve();
  await done;
  assert.equal(handBacks.length, 1);
});

test("closing the live view ends every takeover without a note", async (t) => {
  const { live, device, service, handBacks, clock } = await setup(t);
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  service.requestTakeover(device.id, agent("a1"));
  view.take();
  live.close();
  assert.equal(service.device(device.id).held, false);
  assert.equal(service.device(device.id).viewers, 0);
  assert.deepEqual(handBacks, []);
  assert.deepEqual(a.ended, [null]);
  // Only the device service's own sweep is left of the timers.
  await clock.advance(minute);
  assert.equal(live.streams.size, 0);
});

test("a closed live view takes no further view", async (t) => {
  const { live, device, service, clock } = await setup(t);
  live.close();
  // A view that connects again while AgentPier stops gets nothing and holds nothing.
  const late = viewer();
  assert.throws(() => live.subscribe(device.id, late, { holder: "h1" }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICES_SHUTTING_DOWN",
  });
  await clock.advance(2000);
  assert.deepEqual(late.states, []);
  assert.deepEqual(late.frames, []);
  assert.equal(live.streams.size, 0);
  assert.equal(service.device(device.id).viewers, 0);
  assert.equal(service.device(device.id).held, false);
});

test("the owner's input needs the lease and goes through the device's queue", async (t) => {
  const { live, device, source, clock, service } = await setup(t);
  const a = viewer();
  const view = live.subscribe(device.id, a, { holder: "h1" });
  await clock.advance(0);
  // Without the lease nothing reaches the device.
  await assert.rejects(view.input({ type: "tap", x: 1, y: 2 }), {
    code: "DEVICE_NOT_HOLDER",
    status: 403,
  });
  view.take();
  const shells = () =>
    source.log
      .filter(([name, , args]) => name === "exec" && args.startsWith("shell "))
      .map(([, , args]) => args.slice(6));
  await view.input({ type: "tap", x: 10, y: 20 });
  await view.input({ type: "tap", x: 719, y: 1599, longPress: true });
  await view.input({ type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4 });
  await view.input({ type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 50 });
  await view.input({ type: "key", key: "app_switch" });
  await view.input({ type: "text", text: 'it\'s 100%sure; $(reboot) `id` \\ "x"' });
  assert.deepEqual(shells(), [
    "input tap 10 20",
    "input swipe 719 1599 719 1599 800",
    "input swipe 1 2 3 4 300",
    "input swipe 1 2 3 4 50",
    "input keyevent KEYCODE_APP_SWITCH",
    // One quoted word per piece; `%s` never reaches `input text` as such. A small
    // command first, then larger ones (device-typing.js).
    "input text 'it'\\''s 100%' && input text 's'",
    "input text 'ure; $(reboot) `id` '",
    "input text '\\ \"x\"'",
  ]);
  // The owner's input is use of the device.
  assert.equal(service.device(device.id).lastUsedAt, clock.now());
  const before = shells().length;
  const bad = [
    null,
    [],
    {},
    { type: "shell", command: "reboot" },
    { type: "tap", x: 1 },
    { type: "tap", x: 1.5, y: 2 },
    { type: "tap", x: -1, y: 2 },
    { type: "tap", x: "1", y: 2 },
    // Outside the screen the view shows (720 by 1600).
    { type: "tap", x: 720, y: 2 },
    { type: "tap", x: 1, y: 1600 },
    { type: "tap", x: 1, y: 2, longPress: "yes" },
    { type: "tap", x: 1, y: 2, command: "reboot" },
    { type: "swipe", x1: 1, y1: 2, x2: 3 },
    { type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 10 },
    { type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: "1; reboot" },
    { type: "key", key: "KEYCODE_HOME" },
    { type: "key", key: "home; reboot" },
    { type: "key", key: "home", count: 5 },
    { type: "text" },
    { type: "text", text: "" },
    { type: "text", text: "x".repeat(1001) },
    { type: "text", text: 5 },
  ];
  for (const command of bad)
    await assert.rejects(
      view.input(command),
      { code: "DEVICE_INPUT_INVALID", status: 400 },
      JSON.stringify(command),
    );
  // Control characters other than a line break and a tab are never typed.
  for (const text of ["nul\0", "escape\u001b", "delete\u007f", "half \ud83d"])
    await assert.rejects(view.input({ type: "text", text }), {
      code: "DEVICE_TEXT_UNSUPPORTED",
      status: 400,
    });
  // Text beyond ASCII needs the helper on the device, which this installation lacks.
  for (const text of ["Grüße", "a\nb", "return\r", "tab\there", "emoji 🙂"])
    await assert.rejects(view.input({ type: "text", text }), {
      code: "DEVICE_TEXT_COMPONENT_MISSING",
    });
  assert.equal(shells().length, before);
  // The device refuses: the owner reads that.
  source.answer = () => ({ code: 1, stderr: "Error: no such thing" });
  await assert.rejects(view.input({ type: "key", key: "home" }), {
    code: "DEVICE_COMMAND_FAILED",
  });
});

test("the owner's waiting inputs are bounded, and none runs after the lease ended", async (t) => {
  const { live, device, source, clock } = await setup(t, { live: { maxInputs: 2 } });
  const view = live.subscribe(device.id, viewer(), { holder: "h1" });
  await clock.advance(0);
  view.take();
  const open = [];
  source.gates.exec = (_record, args) => {
    const waiting = deferred();
    open.push({ args: args.join(" "), release: waiting.resolve });
    return waiting.promise;
  };
  const first = view.input({ type: "tap", x: 1, y: 1 });
  const second = view.input({ type: "tap", x: 2, y: 2 });
  second.catch(() => {});
  await assert.rejects(view.input({ type: "tap", x: 3, y: 3 }), {
    code: "DEVICE_INPUT_DROPPED",
  });
  await clock.settle();
  assert.deepEqual(
    open.map((call) => call.args),
    ["shell input tap 1 1"],
  );
  // The lease ends while the second input waits: it does not run.
  view.handBack();
  open[0].release();
  await first;
  await assert.rejects(second, { code: "DEVICE_NOT_HOLDER" });
  await clock.advance(FRAME_MS);
  assert.equal(
    open.some((call) => call.args === "shell input tap 2 2"),
    false,
  );
});

test("after the owner's input the screen is read again at the ordinary pace", async (t) => {
  const { live, device, source, clock, screen } = await setup(t, {
    live: { idleAfter: 2, idleFrameMs: 5000 },
  });
  screen.still = true;
  const view = live.subscribe(device.id, viewer(), { holder: "h1" });
  await clock.advance(3 * FRAME_MS);
  const idle = captures(source);
  await clock.advance(1000);
  assert.equal(captures(source), idle);
  view.take();
  await view.input({ type: "key", key: "home" });
  await clock.advance(FRAME_MS);
  assert.ok(captures(source) > idle);
});
