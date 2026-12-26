import test from "node:test";
import assert from "node:assert/strict";
import { fakeDeviceService } from "../helpers/fake-device-service.js";
import { waitUntil } from "../helpers/fake-android-sdk.js";
import { fakeConfig, fakeDeviceName } from "../fixtures/fake-scrcpy-server.mjs";
import {
  MAX_SESSIONS,
  pushServer,
  startScrcpy,
} from "../../server/features/devices/scrcpy-session.js";
import { SCRCPY_REMOTE } from "../../server/features/devices/scrcpy-protocol.js";

// A scrcpy session (scrcpy-session.js) against the fake server on a fake device, as
// real processes and sockets: the push, the start, the dial through the adb server,
// both sockets, the control messages and every way a session ends.
async function fixture(t, options) {
  const base = await fakeDeviceService(t, options);
  const device = await base.running();
  const transport = base.service.transport(device.id);
  const sessions = [];
  base.onClose(async () => {
    for (const session of sessions) await session.close();
  });
  const start = async (options = {}) => {
    const session = await startScrcpy({
      transport,
      file: base.sdk.scrcpyServer().file,
      ...options,
    });
    sessions.push(session);
    return session;
  };
  return { ...base, device, transport, start, phone: base.phone(device.id) };
}
const types = (log) => log.map((entry) => entry.type);

test("a video session pushes the server, connects both sockets and delivers the stream", async (t) => {
  const f = await fixture(t);
  const events = [];
  const session = await f.start({ video: true, onVideo: (event) => events.push(event) });
  assert.equal(session.deviceName, fakeDeviceName);
  await waitUntil(() => events.length >= 3, { describe: "the first key frame" });
  assert.deepEqual(events[0], { type: "session", width: 720, height: 1600 });
  assert.deepEqual(events[1], { type: "config", data: fakeConfig });
  assert.equal(events[2].type, "frame");
  assert.equal(events[2].key, true);
  assert.equal(typeof events[2].pts, "bigint");
  assert.deepEqual(session.screen, { width: 720, height: 1600 });
  assert.deepEqual(session.config, fakeConfig);
  // The file went to the device, and the server was started as specified.
  const calls = f.fake.calls().map((call) => call.argv.slice(2));
  const push = calls.find((argv) => argv[0] === "push");
  // Under a name of its own first, then renamed: no start reads half a file.
  assert.deepEqual(push.slice(0, 2), ["push", f.sdk.scrcpyServer().file]);
  assert.ok(push[2].startsWith(`${SCRCPY_REMOTE}.`) && push[2].endsWith(".tmp"), push[2]);
  assert.ok(
    calls.some((argv) => argv.join(" ") === `shell mv -f ${push[2]} ${SCRCPY_REMOTE}`),
  );
  const [started] = f.helperLog(f.device.id);
  assert.equal(started.type, "start");
  assert.deepEqual(started.options, {
    scid: started.options.scid,
    log_level: "info",
    tunnel_forward: "true",
    audio: "false",
    control: "true",
    cleanup: "false",
    power_on: "false",
    clipboard_autosync: "false",
    video_codec: "h264",
    video_bit_rate: "4000000",
    max_fps: "30",
  });
  // Nothing was forwarded: no further port, only the adb server's own.
  assert.equal(
    calls.some((argv) => argv.includes("forward")),
    false,
  );

  // A touch, a key and a reset arrive as the bytes the server reads.
  assert.equal(session.touch("down", 360, 1200), true);
  assert.equal(session.touch("move", 360, 800), true);
  assert.equal(session.touch("up", 360, 800), true);
  session.key(66);
  // A point outside the screen is not sent.
  assert.equal(session.touch("down", 720, 10), false);
  assert.equal(session.touch("down", 10, -1), false);
  await waitUntil(() => f.phone.read().events.length === 4, { describe: "the input" });
  assert.deepEqual(f.phone.read().events, [
    "control touch down 360 1200",
    "control touch move 360 800",
    "control touch up 360 800",
    "control key 66",
  ]);
  const touches = f.helperLog(f.device.id).filter((entry) => entry.type === "touch");
  assert.deepEqual(
    touches.map(({ action, pointer, width, height, pressure, dropped }) => [
      action,
      pointer,
      width,
      height,
      pressure,
      dropped,
    ]),
    [
      [0, 0, 720, 1600, 0xffff, false],
      [2, 0, 720, 1600, 0xffff, false],
      [1, 0, 720, 1600, 0, false],
    ],
  );
  // Each input changed the screen: a frame followed it.
  await waitUntil(() => events.filter((event) => event.type === "frame").length === 5);
  const before = events.length;
  session.resetVideo();
  await waitUntil(() => events.length >= before + 3, {
    describe: "the reset's key frame",
  });
  assert.deepEqual(
    events.slice(before, before + 3).map((event) => [event.type, event.key]),
    [
      ["session", undefined],
      ["config", undefined],
      ["frame", true],
    ],
  );

  // Closing ends the server on the device and the child, and says so once.
  assert.equal(f.helpers().length, 1);
  await session.close();
  await session.close();
  assert.equal(session.ended, true);
  assert.deepEqual(f.helpers(), []);
  assert.equal(types(f.helperLog(f.device.id)).at(-1), "end");
  assert.throws(() => session.touch("down", 1, 1), { code: "DEVICE_HELPER_FAILED" });
});

test("a control-only session reads and sets the clipboard and pastes", async (t) => {
  const f = await fixture(t);
  const session = await f.start({ video: false });
  assert.equal(f.helperLog(f.device.id)[0].options.video, "false");
  assert.equal(f.helperLog(f.device.id)[0].options.video_codec, undefined);
  // An empty clipboard answers nothing; the acknowledgement still comes.
  assert.deepEqual(await session.setClipboard("first", { read: true }), {
    previous: null,
  });
  assert.equal(f.phone.read().clipboard, "first");
  assert.equal(f.phone.read().typed, "");
  // The text it held before arrives ahead of the acknowledgement.
  const text = 'Grüße aus Köln – 你好 😀 "quotes" ñ';
  assert.deepEqual(await session.setClipboard(text, { read: true, paste: true }), {
    previous: "first",
  });
  await waitUntil(() => f.phone.read().typed === text, { describe: "the paste" });
  assert.deepEqual(await session.setClipboard("first"), { previous: null });
  assert.equal(f.phone.read().clipboard, "first");
  const log = f.helperLog(f.device.id).filter((entry) => entry.type !== "start");
  assert.deepEqual(
    log.map(({ type, paste, text: sent, sequence }) => [type, sequence, paste, sent]),
    [
      ["getClipboard", undefined, undefined, undefined],
      ["setClipboard", "1", false, "first"],
      ["getClipboard", undefined, undefined, undefined],
      ["setClipboard", "2", true, text],
      ["setClipboard", "3", false, "first"],
    ],
  );
  // Without a video there is no size, so no touch is sent.
  assert.equal(session.touch("down", 1, 1), false);
  // A call whose signal aborts, and one that is never acknowledged.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(session.setClipboard("x", { signal: controller.signal }), {
    code: "DEVICE_ADB_CANCELLED",
  });
  await session.close();
  await assert.rejects(session.setClipboard("x"), { code: "DEVICE_HELPER_FAILED" });
  assert.deepEqual(f.helpers(), []);
});

test("an acknowledgement that does not come is a timeout, and the end rejects what waits", async (t) => {
  const f = await fixture(t);
  f.fake.behaviour({ scrcpy: { noAck: true } });
  const session = await f.start();
  await assert.rejects(session.setClipboard("x", { timeoutMs: 80 }), {
    code: "DEVICE_HELPER_TIMEOUT",
  });
  const waiting = session.setClipboard("y", { timeoutMs: 20000 });
  const ended = [];
  session.onEnd = (reason) => ended.push(reason);
  session.end("closed");
  await assert.rejects(waiting, { code: "DEVICE_HELPER_FAILED" });
  await session.exited;
  assert.deepEqual(ended, ["closed"]);
  assert.deepEqual(f.helpers(), []);
});

test("a server that does not come up fails the start and leaves nothing running", async (t) => {
  const f = await fixture(t);
  const file = f.sdk.scrcpyServer().file;
  // The caller believed the file was there (after a reset it is not).
  await assert.rejects(f.start({ pushed: true }), (error) => {
    assert.equal(error.code, "DEVICE_HELPER_FAILED");
    assert.equal(error.missing, true);
    assert.match(error.detail, /ClassNotFoundException/);
    return true;
  });
  // A file of another version than the client names.
  await f.phone.push(file, SCRCPY_REMOTE);
  const other = f.phone.local(SCRCPY_REMOTE);
  (await import("node:fs")).writeFileSync(other, "fake-scrcpy-server 4.0\n");
  await assert.rejects(f.start({ pushed: true }), (error) => {
    assert.equal(error.code, "DEVICE_HELPER_FAILED");
    assert.equal(error.missing, undefined);
    assert.match(
      error.detail,
      /server version \(4\.0\) does not match the client \(5\.0\.1\)/,
    );
    return true;
  });
  // One that never listens, one that sends something else than the protocol, and a
  // start the caller gives up. The start's time covers the push too, and a push
  // that outlasts it is adb's timeout (DEVICE_ADB_TIMEOUT): the right file is put
  // there first, so the 300 ms are the server's alone.
  await pushServer(f.transport, file);
  f.fake.behaviour({ scrcpy: { silent: true } });
  await assert.rejects(f.start({ pushed: true, timeoutMs: 300 }), {
    code: "DEVICE_HELPER_TIMEOUT",
  });
  f.fake.behaviour({ scrcpy: { garbage: true } });
  await assert.rejects(f.start({ video: true }), { code: "DEVICE_HELPER_FAILED" });
  await assert.rejects(f.start(), { code: "DEVICE_HELPER_FAILED" });
  f.fake.behaviour({ scrcpy: { startMs: 5000 } });
  const controller = new AbortController();
  const starting = f.start({ signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(starting, { code: "DEVICE_ADB_CANCELLED" });
  await waitUntil(() => f.helpers().length === 0, { describe: "the helpers' end" });
  // A push that fails: the file is not there.
  f.fake.behaviour({ scrcpy: {} });
  await assert.rejects(startScrcpy({ transport: f.transport, file: `${file}.missing` }), {
    code: "DEVICE_HELPER_FAILED",
  });
  // And it works again afterwards.
  const session = await f.start();
  assert.deepEqual(await session.setClipboard("ok"), { previous: null });
});

test("a session ends with its device, with a packet too large and with its child", async (t) => {
  const f = await fixture(t);
  const ends = [];
  // A packet larger than the cap ends the session; nothing waits for its bytes.
  f.fake.behaviour({ scrcpy: { bigFrame: 2 * 2 ** 20 + 1 } });
  const big = await f.start({ video: true, onEnd: (reason) => ends.push(reason) });
  big.resetVideo();
  await big.over;
  assert.deepEqual(ends, ["protocol"]);
  await big.exited;
  // Session packets without end are not the protocol either: a few are forwarded,
  // then the session ends. A restart of the encoder or a turn of the screen sends
  // one each, and both are rare.
  f.fake.behaviour({ scrcpy: { bigFrame: 0, sessions: 5000 } });
  const sized = [];
  const flood = await f.start({
    video: true,
    onVideo: (event) => event.type === "session" && sized.push(event),
    onEnd: (reason) => ends.push(reason),
  });
  flood.resetVideo();
  await flood.over;
  assert.equal(ends.pop(), "protocol");
  assert.ok(sized.length <= MAX_SESSIONS + 1, String(sized.length));
  assert.equal(MAX_SESSIONS, 40);
  await flood.exited;
  // As many as the encoder's restarts make of them are fine.
  f.fake.behaviour({ scrcpy: { sessions: 0 } });
  const calm = await f.start({ video: true, onEnd: (reason) => ends.push(reason) });
  for (let n = 0; n < 12; n++) calm.resetVideo();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(calm.ended, false);
  await calm.close();
  assert.equal(ends.pop(), "closed");
  f.fake.behaviour({ scrcpy: {} });

  // The child is killed: the session ends by itself.
  const killed = await f.start({ video: true, onEnd: (reason) => ends.push(reason) });
  const [pid] = f.helpers();
  process.kill(pid, "SIGKILL");
  await killed.over;
  assert.equal(ends.length, 2);
  await killed.exited;

  // The device stops under a session.
  const session = await f.start({ video: true, onEnd: (reason) => ends.push(reason) });
  await f.service.stopDevice(f.device.id, { caller: { kind: "owner" } });
  await session.over;
  await session.exited;
  assert.equal(ends.length, 3);
  assert.deepEqual(f.helpers(), []);
  assert.equal(f.service.transport(f.device.id), null);
});

test("a session started with hold tells its video only when it is handed over, from the first event on", async (t) => {
  const f = await fixture(t);
  f.fake.behaviour({ scrcpy: { frames: 3 } });
  const events = [];
  const session = await f.start({
    video: true,
    hold: true,
    onVideo: (event) => events.push(event.type),
  });
  // The server sent its session, config and frames long before now.
  await waitUntil(() => session.held.length >= 6, { describe: "the held video" });
  assert.deepEqual(events, []);
  assert.deepEqual(session.screen, { width: 720, height: 1600 });
  session.deliver();
  assert.deepEqual(events.slice(0, 6), [
    "session",
    "config",
    "frame",
    "frame",
    "frame",
    "frame",
  ]);
  assert.equal(session.held, null);
  // What comes afterwards is told as it comes.
  const before = events.length;
  session.resetVideo();
  await waitUntil(() => events.length >= before + 3, { describe: "the next video" });
  assert.deepEqual(events.slice(before, before + 3), ["session", "config", "frame"]);
});
