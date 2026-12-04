import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { BridgeAdb } from "../../server/features/devices/bridge-adb.js";
import { deviceError } from "../../server/features/devices/device-source.js";
import { applicationFixture } from "../helpers/application.js";
import { fakeBridge } from "../helpers/fake-bridge.js";
import { pattern } from "../helpers/device-bridge-link.js";
import { until } from "../helpers/live-hub-subscriber.js";

// adb over a device bridge's link (devices/bridge-adb.js on AgentPier's side,
// client/adb-channels.js on the bridge's), with the real client in this process and
// the fake adb behind it.
const timeout = 60_000;
const pixel = {
  serial: "PIXEL7USB",
  state: "device",
  serialno: "PIXEL7SERIAL",
  model: "Pixel 7",
  manufacturer: "Google",
  release: "16",
  sdk: "36",
  transport: "usb",
};

async function fixture(t) {
  const f = await applicationFixture(t);
  const bridge = await fakeBridge(t, f, { phones: [pixel] });
  await bridge.start().online();
  const { hub } = f.application.deviceBridges;
  await until(() => hub.route(bridge.bridgeId, "PIXEL7SERIAL") === "PIXEL7USB", 10_000);
  const adb = new BridgeAdb({
    link: () => hub.connection(bridge.bridgeId),
    offline: () => deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OFFLINE" }),
  });
  const behave = (value) =>
    fs.writeFileSync(path.join(bridge.state, "behaviour.json"), JSON.stringify(value));
  const host = path.join(bridge.dir, "host");
  fs.mkdirSync(host);
  return { f, bridge, hub, adb, behave, host };
}

const opened = (hub, bridgeId) => hub.connection(bridgeId).mux.openChannels;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test(
  "exec of shell echo returns stdout and code 0, and closes its channel",
  { timeout },
  async (t) => {
    const { adb, hub, bridge } = await fixture(t);
    const answer = await adb.exec("PIXEL7USB", ["shell", "echo hello"]);
    assert.deepEqual(answer, {
      stdout: "echo hello\n",
      stderr: "",
      code: 0,
      truncated: false,
    });
    const buffer = await adb.exec("PIXEL7USB", ["shell", "getprop ro.serialno"], {
      encoding: "buffer",
    });
    assert.equal(buffer.stdout.toString(), "PIXEL7SERIAL\n");
    await until(() => opened(hub, bridge.bridgeId) === 0, 10_000);
    // The call ran on the bridge's own adb, never on port 5037 or the user's HOME.
    const call = bridge.calls().find((entry) => entry.argv.includes("echo hello"));
    assert.equal(call.env.ANDROID_ADB_SERVER_PORT, String(bridge.adbPort));
    assert.equal(call.env.HOME, path.join(path.dirname(bridge.home.config), "adb"));
  },
);

test(
  "push of a host file uploads it once: a second push of the same file sends no upload channel",
  { timeout },
  async (t) => {
    const { adb, bridge, host, hub } = await fixture(t);
    const mux = hub.connection(bridge.bridgeId).mux;
    const kinds = [];
    const open = mux.open.bind(mux);
    mux.open = (kind, ...rest) => (kinds.push(kind), open(kind, ...rest));
    const file = path.join(host, "notes.txt");
    fs.writeFileSync(file, "the notes");
    const pushed = path.join(
      bridge.state,
      "files-phone-PIXEL7SERIAL",
      "sdcard",
      "Download",
    );
    fs.mkdirSync(pushed, { recursive: true });
    const first = await adb.exec("PIXEL7USB", ["push", file, "/sdcard/Download/"]);
    assert.equal(first.code, 0, first.stderr);
    // adb's words name the file, never the bridge's staging folder.
    assert.match(first.stderr, /^notes\.txt: 1 file pushed/);
    const blobs = fs.readdirSync(path.join(bridge.home.cache, "blobs"));
    assert.equal(blobs.length, 1);
    const stamp = fs.statSync(path.join(bridge.home.cache, "blobs", blobs[0])).ino;
    assert.deepEqual(kinds, ["upload", "exec"]);
    const second = await adb.exec("PIXEL7USB", [
      "push",
      file,
      "/sdcard/Download/again.txt",
    ]);
    assert.equal(second.code, 0);
    assert.deepEqual(kinds, ["upload", "exec", "exec"]);
    assert.equal(fs.statSync(path.join(bridge.home.cache, "blobs", blobs[0])).ino, stamp);
    assert.equal(fs.readFileSync(path.join(pushed, "notes.txt"), "utf8"), "the notes");
    assert.equal(fs.readFileSync(path.join(pushed, "again.txt"), "utf8"), "the notes");
    // Each staging folder is gone after its command.
    assert.deepEqual(fs.readdirSync(path.join(bridge.home.cache, "run")), []);
  },
);

test(
  "install hands adb the file under its own .apk name and the fake records install -r",
  { timeout },
  async (t) => {
    const { adb, bridge, host } = await fixture(t);
    const apk = path.join(host, "app-debug.apk");
    fs.writeFileSync(apk, "fake-apk:com.example.shop\n");
    const answer = await adb.exec("PIXEL7USB", ["install", "-r", apk]);
    assert.equal(answer.code, 0, answer.stderr);
    assert.match(answer.stdout, /Success/);
    const call = bridge.calls().find((entry) => entry.argv.includes("install"));
    assert.deepEqual(call.argv.slice(0, 4), ["-s", "PIXEL7USB", "install", "-r"]);
    assert.equal(path.basename(call.argv[4]), "app-debug.apk");
    assert.equal(
      bridge.device("PIXEL7SERIAL").packages["com.example.shop"],
      ".MainActivity",
    );
  },
);

test(
  "exec with timeoutMs 100 on a sleeping command rejects DEVICE_ADB_TIMEOUT and the command on the bridge is gone",
  { timeout },
  async (t) => {
    const { adb, bridge, behave } = await fixture(t);
    behave({ shell: { stdout: "late\n", delayMs: 5000 } });
    await assert.rejects(
      adb.exec("PIXEL7USB", ["shell", "sleep 5"], { timeoutMs: 100 }),
      (error) => error.code === "DEVICE_ADB_TIMEOUT",
    );
    // On a loaded host the 100 ms may pass before the fake adb has started and
    // recorded its call: the bridge then ended it before it ran, and no call shows.
    const sleeping = () => bridge.calls().find((entry) => entry.argv.includes("sleep 5"));
    await until(() => sleeping(), 2000).catch(() => {});
    const call = sleeping();
    if (call) await until(() => !alive(call.pid), 10_000);
    // A call already cancelled runs nothing.
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      adb.exec("PIXEL7USB", ["shell", "true"], { signal: controller.signal }),
      (error) => error.code === "DEVICE_ADB_CANCELLED",
    );
  },
);

test(
  "onData with maxBytes cuts at maxBytes and reports truncated",
  { timeout },
  async (t) => {
    const { adb, behave } = await fixture(t);
    behave({ shell: { stdout: "x".repeat(200_000) } });
    const chunks = [];
    const answer = await adb.exec("PIXEL7USB", ["shell", "cat big"], {
      maxBytes: 1000,
      onData: (chunk) => chunks.push(chunk),
    });
    assert.equal(answer.truncated, true);
    assert.equal(answer.code, null);
    assert.equal(Buffer.concat(chunks).length, 1000);
  },
);

test(
  "spawnClient output streams, and kill ends it with close",
  { timeout },
  async (t) => {
    const { adb, bridge, behave } = await fixture(t);
    const quick = await adb.spawnClient("PIXEL7USB", ["shell", "echo streamed"]);
    let text = "";
    quick.stdout.on("data", (chunk) => (text += chunk));
    const [code] = await new Promise((resolve) =>
      quick.once("close", (...args) => resolve(args)),
    );
    assert.equal(code, 0);
    assert.equal(text, "echo streamed\n");
    behave({ shell: { stdout: "never\n", delayMs: 20_000 } });
    const slow = await adb.spawnClient("PIXEL7USB", ["shell", "sleep long"]);
    const closed = new Promise((resolve) =>
      slow.once("close", (...args) => resolve(args)),
    );
    await until(
      () => bridge.calls().some((entry) => entry.argv.includes("sleep long")),
      10_000,
    );
    slow.kill("SIGTERM");
    assert.deepEqual(await closed, [null, "SIGTERM"]);
    const call = bridge.calls().find((entry) => entry.argv.includes("sleep long"));
    await until(() => !alive(call.pid), 10_000);
  },
);

test(
  "connect reaches a socket on the phone and carries 8 MiB both ways beside a paused reader",
  { timeout },
  async (t) => {
    const { adb, bridge } = await fixture(t);
    // A program on the phone that echoes what it gets (`localabstract:scrcpy_<id>`, as
    // the fake adb pipes it).
    const echo = net.createServer((socket) => socket.pipe(socket));
    await new Promise((resolve) => echo.listen(0, "127.0.0.1", resolve));
    t.after(() => echo.close());
    for (const name of ["scrcpy_0000000a", "scrcpy_0000000b"])
      fs.writeFileSync(
        path.join(bridge.state, `scrcpy-PIXEL7USB-${name}.json`),
        JSON.stringify({ port: echo.address().port }),
      );
    await assert.rejects(
      adb.connect("PIXEL7USB", "localabstract:scrcpy_000000ff"),
      (error) => error.code === "DEVICE_ADB_FAILED" && /closed/.test(error.detail),
    );
    // One stream nobody reads stays full; the other one must not wait for it.
    const stalled = await adb.connect("PIXEL7USB", "localabstract:scrcpy_0000000b");
    stalled.write(pattern(2, 1 << 20));
    const socket = await adb.connect("PIXEL7USB", "localabstract:scrcpy_0000000a");
    const bytes = pattern(1, 8 << 20);
    const received = [];
    let size = 0;
    const done = new Promise((resolve) =>
      socket.on("data", (chunk) => {
        received.push(chunk);
        size += chunk.length;
        if (size >= bytes.length) resolve();
      }),
    );
    socket.resume();
    socket.write(bytes);
    await done;
    assert.ok(Buffer.concat(received).equals(bytes));
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.destroy();
    await closed;
    stalled.destroy();
  },
);

test(
  "closing the link mid-exec rejects with DEVICE_UNAVAILABLE / DEVICE_BRIDGE_OFFLINE at once",
  { timeout },
  async (t) => {
    const { adb, bridge, behave } = await fixture(t);
    behave({ shell: { stdout: "late\n", delayMs: 10_000 } });
    const call = adb.exec("PIXEL7USB", ["shell", "sleep on"], { timeoutMs: 30_000 });
    await until(
      () => bridge.calls().some((entry) => entry.argv.includes("sleep on")),
      10_000,
    );
    const dropped = Date.now();
    bridge.dropLink();
    await assert.rejects(
      call,
      (error) =>
        error.code === "DEVICE_UNAVAILABLE" && error.reason === "DEVICE_BRIDGE_OFFLINE",
    );
    assert.ok(Date.now() - dropped < 500, `${Date.now() - dropped} ms`);
    // The bridge ended the command when its link went.
    const started = bridge.calls().find((entry) => entry.argv.includes("sleep on"));
    await until(() => !alive(started.pid), 10_000);
    // Without a link nothing is sent.
    await assert.rejects(
      adb.exec("PIXEL7USB", ["shell", "true"]),
      (error) => error.reason === "DEVICE_BRIDGE_OFFLINE",
    );
  },
);

test(
  "a phone the bridge no longer sees is DEVICE_PHONE_DISCONNECTED",
  { timeout },
  async (t) => {
    const { adb, bridge } = await fixture(t);
    await assert.rejects(
      adb.exec("SOMEOTHER", ["shell", "true"]),
      (error) =>
        error.code === "DEVICE_UNAVAILABLE" &&
        error.reason === "DEVICE_PHONE_DISCONNECTED",
    );
    await assert.rejects(
      adb.exec("PIXEL7USB", ["pull", "/sdcard/x", "/tmp/x"]),
      (error) => error.code === "DEVICE_ADB_FAILED" && /VERB_REFUSED/.test(error.detail),
    );
    assert.equal(
      bridge.calls().some((entry) => entry.argv.includes("pull")),
      false,
    );
  },
);

test(
  "the adb command pairs a phone for wireless debugging with the bridge's own adb, and only while the bridge runs",
  { timeout },
  async (t) => {
    const { bridge } = await fixture(t);
    const { adbCommand } =
      await import("../../server/features/device-bridges/client/android.js");
    let out = "";
    let err = "";
    const c = {
      home: bridge.home,
      env: bridge.env,
      platform: process.platform,
      fetch: globalThis.fetch,
      out: (text) => (out += text),
      err: (text) => (err += text),
    };
    assert.equal(
      await adbCommand(c, ["pair", "192.168.1.20:37099", "123456"], { running: 4242 }),
      0,
    );
    assert.match(out, /Successfully paired to 192\.168\.1\.20:37099/);
    const call = bridge.calls().find((entry) => entry.argv.includes("pair"));
    assert.deepEqual(call.argv, [
      "-P",
      String(bridge.adbPort),
      "pair",
      "192.168.1.20:37099",
      "123456",
    ]);
    assert.equal(call.env.HOME, path.join(path.dirname(bridge.home.config), "adb"));
    out = "";
    assert.equal(await adbCommand(c, ["devices"], { running: 4242 }), 0);
    assert.match(out, /PIXEL7USB\tdevice/);
    assert.equal(await adbCommand(c, ["devices"], { running: null }), 1);
    assert.match(err, /not running/);
    for (const words of [
      ["shell", "id"],
      ["pair", "x"],
      ["kill-server"],
      ["connect", "a b"],
    ])
      assert.equal(await adbCommand(c, words, { running: 4242 }), 2, words.join(" "));
  },
);

test(
  "five pushes of different files at once each upload, two at a time, and all arrive",
  { timeout },
  async (t) => {
    const { adb, bridge, host, hub } = await fixture(t);
    const mux = hub.connection(bridge.bridgeId).mux;
    let open = 0;
    let most = 0;
    const original = mux.open.bind(mux);
    mux.open = async (kind, ...rest) => {
      if (kind !== "upload") return original(kind, ...rest);
      open++;
      most = Math.max(most, open);
      const channel = await original(kind, ...rest);
      channel.closed.then(() => open--);
      return channel;
    };
    const pushed = path.join(bridge.state, "files-phone-PIXEL7SERIAL", "sdcard");
    fs.mkdirSync(pushed, { recursive: true });
    const answers = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => {
        const file = path.join(host, `file-${n}.bin`);
        fs.writeFileSync(file, Buffer.alloc(300_000, n));
        return adb.exec("PIXEL7USB", ["push", file, "/sdcard/"], { timeoutMs: 30_000 });
      }),
    );
    assert.deepEqual(
      answers.map((answer) => answer.code),
      [0, 0, 0, 0, 0],
    );
    assert.ok(most <= 2, `${most} uploads at once`);
    assert.equal(fs.readdirSync(pushed).length, 5);
  },
);

test(
  "an upload the bridge cannot keep answers with the bridge's code and is logged with its cause",
  { timeout },
  async (t) => {
    const { adb, bridge, host } = await fixture(t);
    const blobs = path.join(bridge.home.cache, "blobs");
    fs.chmodSync(blobs, 0o500);
    t.after(() => fs.existsSync(blobs) && fs.chmodSync(blobs, 0o700));
    const file = path.join(host, "kept.txt");
    fs.writeFileSync(file, "cannot be kept");
    fs.mkdirSync(path.join(bridge.state, "files-phone-PIXEL7SERIAL", "sdcard"), {
      recursive: true,
    });
    await assert.rejects(
      adb.exec("PIXEL7USB", ["push", file, "/sdcard/"]),
      (error) =>
        error.code === "DEVICE_ADB_FAILED" &&
        error.detail === "DEVICE_BRIDGE_BLOB_WRITE_FAILED",
    );
    assert.match(
      bridge.log(),
      /Could not keep an uploaded file \(DEVICE_BRIDGE_BLOB_WRITE_FAILED, EACCES\)/,
    );
    fs.chmodSync(blobs, 0o700);
    const again = await adb.exec("PIXEL7USB", ["push", file, "/sdcard/"]);
    assert.equal(again.code, 0, again.stderr);
  },
);
