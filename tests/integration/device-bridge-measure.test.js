import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { androidManifest } from "../../server/features/devices/android-manifest.js";
import { pixel } from "../helpers/fake-bridge.js";
import { fakeXcode } from "../helpers/fake-xcode.js";

// scripts/measure-device-bridge.mjs against the fake bridge process
// (tests/fixtures/fake-bridge.mjs) on loopback: it pairs, adds the phone, measures
// and ends with its table. Both are this test's own processes.
const root = path.resolve(import.meta.dirname, "../..");
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

function start(t, args) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: os.tmpdir() },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const done = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await done;
    clearTimeout(timer);
  });
  return { child, done, output: () => output };
}

test(
  "the measurement pairs a bridge, adds its phone, measures and prints its table",
  { timeout: 180_000 },
  async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "measure-test-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const state = path.join(dir, "state");
    fs.mkdirSync(state);
    fs.writeFileSync(
      path.join(state, `phone-${pixel.serial}.json`),
      JSON.stringify(pixel),
    );
    const scrcpy = path.join(dir, "scrcpy-server");
    fs.writeFileSync(scrcpy, `fake-scrcpy-server ${androidManifest.scrcpy.version}\n`);
    const port = await freePort();
    const measure = start(t, [
      "scripts/measure-device-bridge.mjs",
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--rounds",
      "2",
      "--video-ms",
      "1000",
      "--scrcpy-server",
      scrcpy,
      "--wait-ms",
      "60000",
    ]);
    const deadline = Date.now() + 60_000;
    let code = null;
    while (!code && Date.now() < deadline) {
      code = /Pairing code: ([A-Z2-9]{8})/.exec(measure.output())?.[1] ?? null;
      if (!code) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(code, measure.output());
    const bridge = start(t, [
      "tests/fixtures/fake-bridge.mjs",
      "--url",
      `http://127.0.0.1:${port}`,
      "--code",
      code,
      "--state",
      state,
    ]);
    const exit = await measure.done;
    assert.equal(exit, 0, measure.output() + bridge.output());
    const text = measure.output();
    assert.match(text, /\| What \| p50 \| p95 \| Notes \|/);
    for (const row of [
      "adb `shell true`",
      "UI overview",
      "tap",
      "type 30 ASCII",
      "type 30 with umlauts",
      "screenshot",
      "video 1 s",
      "owner tap (takeover)",
    ])
      assert.ok(text.includes(`| ${row} | `), row);
    bridge.child.kill("SIGTERM");
    assert.equal(await bridge.done, 0, bridge.output());
  },
);

test(
  "the iOS measurement creates its own simulator on a fake Mac, measures it and deletes it",
  { timeout: 180_000 },
  async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "measure-ios-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const state = path.join(dir, "state");
    fs.mkdirSync(state);
    // The owner's simulator, which the measurement leaves alone.
    const xcode = fakeXcode(t, {
      simulators: [
        { name: "Owner's iPhone", udid: "5A1E0000-0000-4000-8000-0000000000D1" },
      ],
    });
    const port = await freePort();
    const measure = start(t, [
      "scripts/measure-device-bridge.mjs",
      "--port",
      String(port),
      "--host",
      "127.0.0.1",
      "--ios",
      "--rounds",
      "2",
      "--video-ms",
      "1000",
      "--wait-ms",
      "60000",
    ]);
    const deadline = Date.now() + 60_000;
    let code = null;
    while (!code && Date.now() < deadline) {
      code = /Pairing code: ([A-Z2-9]{8})/.exec(measure.output())?.[1] ?? null;
      if (!code) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(code, measure.output());
    const bridge = start(t, [
      "tests/fixtures/fake-bridge.mjs",
      "--url",
      `http://127.0.0.1:${port}`,
      "--code",
      code,
      "--state",
      state,
      "--xcode",
      xcode.dir,
    ]);
    const exit = await measure.done;
    assert.equal(exit, 0, measure.output() + bridge.output());
    const text = measure.output();
    for (const row of [
      "create",
      "boot",
      "UI overview (source)",
      "tap",
      "type 30 ASCII",
      "type 30 with umlauts",
      "screenshot (PNG)",
      "live view 1 s",
      "owner tap (takeover)",
    ])
      assert.ok(text.includes(`| ${row} | `), row);
    // The live view got WebDriverAgent's frames.
    assert.match(text, /\| live view 1 s \| \d+ ms \| \d+ ms \| [1-9][\d.]* frames\/s/);
    // Only the owner's simulator is left on the Mac.
    const names = Object.values(xcode.devices().devices)
      .flat()
      .map((entry) => entry.name);
    assert.deepEqual(names, ["Owner's iPhone"]);
    bridge.child.kill("SIGTERM");
    assert.equal(await bridge.done, 0, bridge.output());
  },
);
