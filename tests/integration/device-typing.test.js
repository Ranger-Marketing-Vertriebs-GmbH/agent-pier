import test from "node:test";
import assert from "node:assert/strict";
import { fakeDeviceService } from "../helpers/fake-device-service.js";
import { waitUntil } from "../helpers/fake-android-sdk.js";
import { DeviceScrcpy } from "../../server/features/devices/device-scrcpy.js";
import {
  DeviceTyping,
  MAX_OWNER_TEXT,
  MAX_TEXT,
  PASTE_SETTLE_MS,
  typingRoute,
} from "../../server/features/devices/device-typing.js";

// Typing on a device (device-typing.js) with the fake emulator, adb and scrcpy
// server as real processes: ASCII as keys, everything else through the clipboard,
// as one call on the device's queue.
const owner = { kind: "owner" };
const session = { kind: "session", id: "s1", name: "Checkout" };
const unicode = 'Grüße aus Köln – 你好 😀 "quotes" ñ';

async function fixture(t, { typing: options = {}, ...rest } = {}) {
  const base = await fakeDeviceService(t, rest);
  const device = await base.running();
  base.service.registerGrants("session", (id) =>
    id === session.id ? [{ deviceId: device.id, manage: false }] : [],
  );
  const scrcpy = new DeviceScrcpy({ devices: base.service });
  base.onClose(() => scrcpy.close());
  // A short pause keeps the tests quick; the paste of the fake takes 5 ms.
  const typing = new DeviceTyping({
    devices: base.service,
    scrcpy,
    settleMs: 60,
    ...options,
  });
  const phone = () => base.phone(device.id);
  const log = () => base.helperLog(device.id);
  const pushes = () =>
    base.fake.calls().filter((call) => call.argv.includes("push")).length;
  const type = (text, options = {}) =>
    typing.type(device.id, text, { caller: session, ...options });
  return { ...base, device, scrcpy, typing, phone, log, pushes, type };
}
const steps = (log) =>
  log
    .filter((entry) => entry.type !== "end")
    .map(({ type, paste, text }) =>
      type === "setClipboard" ? `set${paste ? "+paste" : ""} ${text}` : type,
    );

test("how a text is typed is decided by its characters, and its limits hold", () => {
  assert.equal(typingRoute("plain ASCII ~!"), "keys");
  for (const text of ["Grüße", "naïve", "你好", "😀", "two\nlines", "tab\there", "–"])
    assert.equal(typingRoute(text), "clipboard", text);
  // Control characters other than a line break and a tab, and half a pair.
  for (const text of ["nul\0", "esc\u001b", "del\u007f", "c1\u0085", "\ud83d", "x\udc00"])
    assert.throws(() => typingRoute(text), {
      code: "DEVICE_TEXT_UNSUPPORTED",
      status: 400,
    });
  for (const text of ["", undefined, 5, null, "x".repeat(MAX_TEXT + 1)])
    assert.throws(() => typingRoute(text), { code: "DEVICE_INPUT_INVALID", status: 400 });
  // A carriage return is a line break like the others.
  for (const text of ["cr\r", "crlf\r\n"]) assert.equal(typingRoute(text), "clipboard");
  assert.equal(typingRoute("x".repeat(MAX_TEXT)), "keys");
  assert.equal(typingRoute("ä".repeat(MAX_TEXT)), "clipboard");
  assert.throws(() => typingRoute("x".repeat(1001), MAX_OWNER_TEXT), {
    code: "DEVICE_INPUT_INVALID",
  });
  assert.equal(MAX_TEXT, 10000);
  assert.equal(MAX_OWNER_TEXT, 1000);
  // Fifteen times the shortest pause after which the field got the text.
  assert.equal(PASTE_SETTLE_MS, 300);
});

test("ASCII is typed as keys: no helper, no clipboard, also where pasting is blocked", async (t) => {
  const f = await fixture(t);
  f.phone().change((device) => ({ ...device, clipboard: "the owner's copy" }));
  f.fake.behaviour({ scrcpy: { pasteBlocked: true } });
  assert.deepEqual(await f.type("it's 100%sure; id"), { typed: 17, via: "keys" });
  assert.equal(f.phone().read().typed, "it's 100%sure; id");
  assert.equal(f.phone().read().clipboard, "the owner's copy");
  assert.deepEqual(f.log(), []);
  assert.equal(f.pushes(), 0);
});

test("ASCII too long for keys goes through the clipboard and arrives whole", async (t) => {
  const f = await fixture(t);
  f.phone().change((device) => ({ ...device, clipboard: "the owner's copy" }));
  // 200 characters are keys still; one more is pasted.
  const short = "k".repeat(200);
  assert.deepEqual(await f.type(short), { typed: 200, via: "keys" });
  assert.deepEqual(f.log(), []);
  // Several commands, each a call of adb of its own: a small one first, then
  // larger ones while the device is quick, none of more than 50 characters.
  const commands = f.fake
    .calls()
    .map((call) => /^input text '(k+)'$/.exec(call.argv.at(-1))?.[1].length)
    .filter(Boolean);
  assert.deepEqual(commands, [10, 20, 40, 50, 50, 30]);
  let long = "";
  for (let n = 0; long.length < 3000; n++) long += `${n}. it's 100%sure; `;
  long = long.slice(0, 3000);
  f.phone().change((device) => ({ ...device, typed: "" }));
  assert.deepEqual(await f.type(long), {
    typed: 3000,
    via: "clipboard",
    clipboard: "restored",
  });
  assert.equal(f.phone().read().typed, long);
  assert.equal(f.phone().read().clipboard, "the owner's copy");
  // Line breaks of every kind are typed as one line break.
  f.phone().change((device) => ({ ...device, typed: "" }));
  assert.equal((await f.type("one\r\ntwo\rthree\nfour")).typed, 18);
  assert.equal(f.phone().read().typed, "one\ntwo\nthree\nfour");
});

test("without the helper a long ASCII text is typed as keys in commands, up to a bound", async (t) => {
  const f = await fixture(t, { scrcpy: false });
  let text = "";
  for (let n = 0; text.length < 2000; n++) text += `${n}. it's 100%sure; `;
  text = text.slice(0, 2000);
  assert.deepEqual(await f.type(text), { typed: 2000, via: "keys" });
  assert.equal(f.phone().read().typed, text);
  assert.equal(
    f.fake.calls().filter((call) => /^input text /.test(call.argv.at(-1))).length,
    42,
  );
  // One character more could not finish inside a call: refused, with a stopped
  // device left stopped.
  await f.service.stopDevice(f.device.id, { caller: owner });
  const calls = f.fake.calls().length;
  await assert.rejects(f.type(`${text}x`), { code: "DEVICE_TEXT_TOO_LONG", status: 400 });
  assert.equal(f.service.device(f.device.id).state, "stopped");
  assert.equal(f.fake.calls().length, calls);
});

test("text beyond ASCII arrives identically and the clipboard holds again what it held", async (t) => {
  const f = await fixture(t);
  f.phone().change((device) => ({ ...device, clipboard: "OWNER COPIED THIS" }));
  // An app handles the PASTE key a moment after the server sent it.
  f.fake.behaviour({ scrcpy: { pasteMs: 25 } });
  assert.deepEqual(await f.type(unicode), {
    typed: unicode.length,
    via: "clipboard",
    clipboard: "restored",
  });
  assert.equal(f.phone().read().typed, unicode);
  assert.equal(f.phone().read().clipboard, "OWNER COPIED THIS");
  // Read, set with the paste, and set back; a control-only server for the call.
  assert.deepEqual(steps(f.log()), [
    "start",
    "getClipboard",
    `set+paste ${unicode}`,
    "set OWNER COPIED THIS",
  ]);
  assert.equal(f.log()[0].options.video, "false");
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  // Line breaks and tabs go the same way, and an empty clipboard is empty again.
  f.phone().change((device) => ({ ...device, typed: "", clipboard: null }));
  const lines = "line one\nline two\ttabbed\n終わり";
  assert.equal((await f.type(lines)).clipboard, "restored");
  assert.equal(f.phone().read().typed, lines);
  assert.equal(f.phone().read().clipboard, "");
  // The file went to the device once for this run of it.
  assert.equal(f.pushes(), 1);
  // The longest text.
  const long = "ä€😀 ".repeat(2000);
  assert.equal(long.length, MAX_TEXT);
  f.phone().change((device) => ({ ...device, typed: "" }));
  assert.equal((await f.type(long)).typed, MAX_TEXT);
  assert.equal(f.phone().read().typed, long);
});

test("the clipboard is set back only after the pause: at once, the field gets the old clipboard", async (t) => {
  // What the pause is for, as the real device showed it.
  const f = await fixture(t, { typing: { settleMs: 0 } });
  f.fake.behaviour({ scrcpy: { pasteMs: 40 } });
  f.phone().change((device) => ({ ...device, clipboard: "OLD" }));
  await f.type(unicode);
  await waitUntil(() => f.phone().read().typed !== "", { describe: "the paste" });
  assert.equal(f.phone().read().typed, "OLD");
});

test("a field that blocks pasting stays empty, and nobody is told", async (t) => {
  const f = await fixture(t);
  f.fake.behaviour({ scrcpy: { pasteBlocked: true } });
  assert.deepEqual(await f.type(unicode), {
    typed: unicode.length,
    via: "clipboard",
    clipboard: "restored",
  });
  assert.equal(f.phone().read().typed, "");
});

test("without the installed helper, text beyond ASCII is refused before anything starts", async (t) => {
  const f = await fixture(t, { scrcpy: false });
  await f.service.stopDevice(f.device.id, { caller: owner });
  const calls = f.fake.calls().length;
  for (const text of [unicode, "two\nlines"])
    await assert.rejects(f.type(text), {
      code: "DEVICE_TEXT_COMPONENT_MISSING",
      status: 409,
    });
  // The device was not even started for it.
  assert.equal(f.service.device(f.device.id).state, "stopped");
  assert.equal(f.fake.calls().length, calls);
  // ASCII is typed as before.
  assert.deepEqual(await f.type("plain"), { typed: 5, via: "keys" });
  assert.equal(f.phone().read().typed, "plain");
});

test("typing keeps the rules of the device's queue and of the owner's hold", async (t) => {
  const f = await fixture(t);
  // Calls run in the order they came, typing among them.
  const order = [];
  const done = (name) => () => order.push(name);
  await Promise.all([
    f.type("ä one").then(done("first")),
    f.service
      .adb(f.device.id, ["shell", "input tap 1 2"], { caller: session })
      .then(done("tap")),
    f.type("ö two").then(done("second")),
  ]);
  assert.deepEqual(order, ["first", "tap", "second"]);
  assert.equal(f.phone().read().typed, "ä oneö two");
  // While the owner holds the device, an agent's or a session's typing is refused,
  // ASCII or not, and the owner's own runs.
  const hold = f.service.hold(f.device.id, { ms: 60000, by: "owner" });
  for (const text of ["plain", unicode])
    await assert.rejects(f.type(text), { code: "DEVICE_HELD" });
  await f.type(" ü owner", { caller: owner });
  assert.equal(f.phone().read().typed, "ä oneö two ü owner");
  hold.release("owner");
  // A takeover ends a typing call that runs: it answers DEVICE_HELD, and its
  // helper is gone.
  f.fake.behaviour({ scrcpy: { noAck: true } });
  const running = f.type(unicode);
  await waitUntil(() => f.helpers().length === 1, { describe: "the helper" });
  await waitUntil(() =>
    f.log().some((entry) => entry.type === "setClipboard" && entry.paste),
  );
  const taken = f.service.hold(f.device.id, { ms: 60000, by: "owner" });
  await assert.rejects(running, { code: "DEVICE_HELD" });
  taken.release("owner");
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  // A caller that gave up starts nothing.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.type(unicode, { signal: controller.signal }), {
    code: "DEVICE_ADB_CANCELLED",
  });
  // A caller without the device is refused like for every call.
  await assert.rejects(
    f.typing.type(f.device.id, unicode, { caller: { kind: "session", id: "other" } }),
    { code: "DEVICE_FORBIDDEN" },
  );
});

test("whatever fails after the paste was sent leaves the text uncertain, and a helper that does not start says so", async (t) => {
  const f = await fixture(t, { typing: { ackTimeoutMs: 150 } });
  f.fake.behaviour({ scrcpy: { noAck: true } });
  await assert.rejects(f.type(unicode), { code: "DEVICE_TEXT_UNCERTAIN", status: 409 });
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  // The helper ends after it took the paste: the text may be in the field (here
  // it is), so the answer is never that nothing was typed.
  f.typing.ackTimeoutMs = 5000;
  f.phone().change((device) => ({ ...device, typed: "" }));
  const pasting = f.type(unicode);
  await waitUntil(
    () => f.log().filter((entry) => entry.type === "setClipboard").length === 2,
    { describe: "the paste" },
  );
  await waitUntil(() => f.phone().read().typed === unicode, { describe: "the text" });
  for (const pid of f.helpers()) process.kill(pid, "SIGKILL");
  await assert.rejects(pasting, { code: "DEVICE_TEXT_UNCERTAIN" });
  f.phone().change((device) => ({ ...device, typed: "" }));
  // The helper does not come up: nothing was typed, by its own code.
  f.fake.behaviour({ scrcpy: { garbage: true } });
  await assert.rejects(f.type(unicode), { code: "DEVICE_HELPER_FAILED" });
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  // The device can be used afterwards.
  f.fake.behaviour({ scrcpy: {} });
  f.phone().change((device) => ({ ...device, typed: "" }));
  assert.equal((await f.type(unicode)).via, "clipboard");
  assert.equal(f.phone().read().typed, unicode);
});

test("the clipboard keeps the typed text when it cannot be set back", async (t) => {
  // The pause is cut short (the call's deadline, a takeover): the field comes first.
  let cut = null;
  const f = await fixture(t, {
    typing: {
      wait: () => new Promise((_, reject) => (cut = () => reject(Error("aborted")))),
    },
  });
  f.phone().change((device) => ({ ...device, clipboard: "OLD" }));
  const typed = f.type(unicode);
  await waitUntil(() => cut, { describe: "the pause" });
  cut();
  assert.deepEqual(await typed, {
    typed: unicode.length,
    via: "clipboard",
    clipboard: "kept",
  });
  await waitUntil(() => f.phone().read().typed === unicode, { describe: "the paste" });
  assert.equal(f.phone().read().clipboard, unicode);
  assert.deepEqual(steps(f.log()), ["start", "getClipboard", `set+paste ${unicode}`]);
});

test("typing uses the control socket of a running video session, which stays", async (t) => {
  const f = await fixture(t);
  const video = await f.scrcpy.openVideo(f.device.id);
  assert.equal(f.scrcpy.video(f.device.id), video);
  await f.type(unicode);
  await f.type("zwei ü");
  assert.equal(f.phone().read().typed, `${unicode}zwei ü`);
  // One server did it all: the video session's.
  assert.deepEqual(f.log().filter((entry) => entry.type === "start").length, 1);
  assert.equal(f.helpers().length, 1);
  assert.equal(video.ended, false);
  // Closed while a call still uses it: it ends when that call is through.
  const typing = f.type(" drei ö");
  await waitUntil(() => f.log().some((entry) => entry.text === " drei ö"), {
    describe: "the call's paste",
  });
  f.scrcpy.closeVideo(f.device.id);
  assert.equal(video.ended, false);
  assert.equal((await typing).clipboard, "restored");
  await video.over;
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  // The next call starts a server of its own again.
  await f.type(" vier ä");
  assert.equal(f.phone().read().typed, `${unicode}zwei ü drei ö vier ä`);
  assert.equal(f.log().filter((entry) => entry.type === "start").length, 2);
});

test("the file is pushed once per run of a device, and again after a reset wiped it", async (t) => {
  const f = await fixture(t);
  // A device from before its first boot turned Android's paste note off.
  f.phone().change((device) => ({ ...device, settings: {} }));
  await f.type("ä");
  await f.type("ö");
  assert.equal(f.pushes(), 1);
  // With the push the note is turned off, once per run.
  assert.deepEqual(f.phone().read().settings, {
    "secure/clipboard_show_access_notifications": "0",
  });
  assert.equal(
    f.fake.calls().filter((call) => /clipboard_show_access/.test(call.argv.join(" ")))
      .length,
    2,
  );
  await f.service.reset(f.device.id, { caller: owner });
  await f.type("ü");
  assert.equal(f.pushes(), 2);
  assert.equal(f.phone().read().typed, "ü");
  // A stop is a new run as well: the file is still there, and pushing it is cheap.
  await f.service.stopDevice(f.device.id, { caller: owner });
  await f.type("ß");
  assert.equal(f.pushes(), 3);
  // Wiped under a running device: the start finds no file, pushes and tries again.
  const { rmSync } = await import("node:fs");
  rmSync(f.phone().local("/data/local/tmp/agentpier-scrcpy-server.jar"));
  await f.type("é");
  assert.equal(f.pushes(), 4);
  assert.equal(f.phone().read().typed, "üßé");
});

test("a typing call and a video start at once push the file once, under another name first", async (t) => {
  const f = await fixture(t);
  // Both find a device whose run has no file yet.
  const [video] = await Promise.all([
    f.scrcpy.openVideo(f.device.id),
    f.type("ä"),
    f.typing.type(f.device.id, "ö", { caller: owner }),
  ]);
  assert.equal(video.ended, false);
  assert.equal(f.phone().read().typed, "äö");
  assert.equal(f.pushes(), 1);
  // Nobody starts a file that is half written: it arrives under a name of its
  // own and is renamed on the device.
  const calls = f.fake.calls().map((call) => call.argv.slice(2));
  const remote = "/data/local/tmp/agentpier-scrcpy-server.jar";
  const [, , pushedTo] = calls.find((argv) => argv[0] === "push");
  assert.match(
    pushedTo,
    /^\/data\/local\/tmp\/agentpier-scrcpy-server\.jar\.[0-9a-f]{8}\.tmp$/,
  );
  assert.equal(
    calls.filter((argv) => argv.join(" ") === `shell mv -f ${pushedTo} ${remote}`).length,
    1,
  );
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(f.phone().local(pushedTo)), false);
  assert.equal(existsSync(f.phone().local(remote)), true);
  // The note about a pasted clipboard is turned off once with the push, after
  // the device's first boot did so.
  assert.equal(
    calls.filter((argv) => /clipboard_show_access/.test(argv.join(" "))).length,
    2,
  );
  f.scrcpy.closeVideo(f.device.id);
  await video.over;
  await f.type("à");
  assert.equal(f.pushes(), 1);
  // The owner updated the component under the running device: its next helper
  // gets the new file.
  const installed = f.sdk.scrcpyServer();
  f.scrcpy.sdk = { scrcpyServer: () => ({ ...installed, version: "5.0.1-next" }) };
  await f.type("ü");
  assert.equal(f.pushes(), 2);
  await f.type("é");
  assert.equal(f.pushes(), 2);
});

test("a push that fails is tried again by the next call", async (t) => {
  const f = await fixture(t);
  const installed = f.sdk.scrcpyServer();
  f.scrcpy.sdk = {
    scrcpyServer: () => ({ ...installed, file: `${installed.file}.missing` }),
  };
  await assert.rejects(f.type("ä"), { code: "DEVICE_HELPER_FAILED" });
  f.scrcpy.sdk = f.sdk;
  await f.type("ö");
  assert.equal(f.phone().read().typed, "ö");
});

test("the helpers end with their device and when AgentPier stops", async (t) => {
  const f = await fixture(t);
  const ends = [];
  await f.scrcpy.openVideo(f.device.id, { onEnd: (reason) => ends.push(reason) });
  // A second video session of one device is refused; the first is the device's.
  await assert.rejects(f.scrcpy.openVideo(f.device.id), { code: "DEVICE_HELPER_FAILED" });
  await f.service.reset(f.device.id, { caller: owner });
  await waitUntil(() => ends.length === 1, { describe: "the session's end" });
  assert.equal(f.scrcpy.video(f.device.id), null);
  assert.equal(f.scrcpy.available(f.device.id), false);
  await waitUntil(() => f.helpers().length === 0, { describe: "the helper's end" });
  // Deleted under a session.
  await f.service.startDevice(f.device.id, { caller: owner });
  const second = await f.scrcpy.openVideo(f.device.id);
  await f.service.remove(f.device.id, { caller: owner });
  await second.over;
  // A session that was closed while it started is waited for by the next one: a
  // view that is hidden and shown again at once gets its video.
  const again = await f.running("Again");
  const first = f.scrcpy.openVideo(again.id);
  first.catch(() => {});
  f.scrcpy.closeVideo(again.id);
  const next = await f.scrcpy.openVideo(again.id);
  // The open that was taken back says so, and owns nothing.
  await assert.rejects(first, { code: "DEVICE_HELPER_FAILED", cancelled: true });
  assert.equal(next.ended, false);
  assert.equal(f.scrcpy.video(again.id), next);
  f.scrcpy.closeVideo(again.id);
  await next.over;
  await f.service.remove(again.id, { caller: owner });
  // The shutdown ends what runs and starts nothing more.
  const other = await f.running("Other");
  f.fake.behaviour({ scrcpy: { noAck: true } });
  const third = await f.scrcpy.openVideo(other.id);
  // A paste that was sent when the helper ended may or may not have arrived.
  const waiting = assert.rejects(f.typing.type(other.id, unicode, { caller: owner }), {
    code: "DEVICE_TEXT_UNCERTAIN",
  });
  await waitUntil(() =>
    f.helperLog(other.id).some((entry) => entry.type === "setClipboard"),
  );
  await f.scrcpy.close();
  assert.equal(third.ended, true);
  await waiting;
  assert.deepEqual(f.helpers(), []);
  await assert.rejects(f.scrcpy.openVideo(other.id), { code: "DEVICE_HELPER_FAILED" });
  await assert.rejects(f.typing.type(other.id, unicode, { caller: owner }), {
    code: "DEVICE_HELPER_FAILED",
  });
});
