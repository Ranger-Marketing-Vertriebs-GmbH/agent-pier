import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  bridgeHome,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { readFrames } from "../../server/features/device-bridges/protocol/mjpeg.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";
import {
  fakePng,
  fakeWdaRunner,
  fakeXcode,
  releaseFetch,
  WDA_BUNDLE,
} from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";

// WebDriverAgent on a bridge Mac (client/ios/wda-runner.js): one runner per
// simulator, started with simctl from the pinned runner, on loopback ports of the
// bridge's range, and the typed UI operations and MJPEG frames over it. The fake
// Xcode starts tests/fixtures/fake-wda.mjs for the runner; nothing here reaches a
// real simulator or the network.
const timeout = 60_000;

// A free block of ports for one test's runners.
async function portRange(size = 8) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const first = 20000 + 2 * Math.floor(Math.random() * 10000);
    const free = await Promise.all(
      Array.from({ length: size }, (_, i) => portFree(first + i)),
    );
    if (free.every(Boolean)) return [first, first + size - 1];
  }
  throw new Error("no free ports");
}
function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function wdaMac(t, { served, hold = false, booted = true, apps = false } = {}) {
  const fake = fakeXcode(t);
  const udid = fake.simulator({
    name: "Owner's iPhone",
    state: booted ? "Booted" : "Shutdown",
  });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wda-bridge-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, ...fake.env };
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", simulatorApps: apps });
  const runner = await fakeWdaRunner();
  const host = releaseFetch(served ?? new Map([[runner.runner.url, runner.bytes]]));
  // A download that waits until the test lets it go on.
  let release = () => {};
  const held = new Promise((resolve) => (release = resolve));
  const fetchImpl = async (url, options) => {
    if (hold) await held;
    return host.fetch(url, options);
  };
  const ports = await portRange();
  const start = (more = {}) =>
    startIos({
      home,
      env,
      platform: "darwin",
      arch: "arm64",
      manifest: runner.manifest,
      fetch: fetchImpl,
      wdaPorts: ports,
      wdaStartMs: 3000,
      pollMs: 60_000,
      ...more,
    });
  const ios = await start();
  const told = [];
  const { server, client } = muxPair({
    onOpen: (channel, message) => ios.open(channel, message),
  });
  for (const [type, handler] of Object.entries(ios.messages))
    client.onMessage(type, handler);
  server.onMessage("capabilities", (message) =>
    told.push(message.capabilities["ios-simulator"].wda),
  );
  server.onMessage("simulators", () => {});
  let end;
  const ended = new Promise((resolve) => (end = resolve));
  await ios.welcomed({ mux: client, ended });
  t.after(async () => {
    end();
    await ios.stop();
    server.close();
    client.close();
  });
  const ask = (type, fields = {}) =>
    server.request({ t: type, udid, ...fields }, { timeoutMs: 30_000 });
  const log = () => {
    try {
      return fs
        .readFileSync(path.join(fake.state, "wda-log.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const runnersFile = path.join(path.dirname(home.config), "ios", "runners.json");
  const runners = () => {
    try {
      return JSON.parse(fs.readFileSync(runnersFile, "utf8")).runners;
    } catch {
      return [];
    }
  };
  const wdaPid = () => fake.apps(udid)[WDA_BUNDLE]?.running ?? null;
  return {
    fake,
    udid,
    home,
    ios,
    server,
    ask,
    told,
    log,
    runners,
    wdaPid,
    ports,
    host,
    release,
    start,
    env,
  };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const codeOf = (code) => (error) => error?.code === code;
const posted = (mac, route) =>
  mac.log().filter((entry) => entry.method === "POST" && entry.path.endsWith(route));

test(
  "the runner starts with USE_IP 127.0.0.1 and two ports from the range",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    // The first use fetches the runner; until it is there UI calls are not ready.
    await assert.rejects(mac.ask("ios.ui.screen"), (error) => {
      assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_NOT_READY");
      return true;
    });
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    const screen = await mac.ask("ios.ui.screen");
    assert.deepEqual(screen, { width: 1206, height: 2622, scale: 3 });
    // The fake runner refuses any USE_IP but 127.0.0.1, so it answering is the proof.
    const [entry] = mac.runners();
    assert.equal(entry.udid, mac.udid);
    assert.equal(entry.pid, mac.wdaPid());
    for (const port of [entry.port, entry.mjpegPort])
      assert.ok(port >= mac.ports[0] && port <= mac.ports[1], String(port));
    assert.notEqual(entry.port, entry.mjpegPort);
    // Installed from the bridge's checked cache, then launched by bundle id.
    const calls = mac.fake.simctlCalls();
    const install = calls.find((call) => call[0] === "install");
    assert.equal(install[1], mac.udid);
    assert.ok(install[2].startsWith(path.join(mac.home.cache, "wda")));
    assert.ok(
      calls.some(
        (call) =>
          call[0] === "launch" &&
          call.includes("--terminate-running-process") &&
          call.at(-1) === WDA_BUNDLE,
      ),
    );
    // The capability followed the runner's state.
    assert.deepEqual(
      mac.told.map((wda) => wda.state),
      ["downloading", "ready"],
    );
  },
);

test(
  "a tap at pixel 300,600 on scale 3 reaches WDA as 100,200 points",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.tap", { x: 300, y: 600 });
    await mac.ask("ios.ui.tap", { x: 30, y: 60, long: true });
    await mac.ask("ios.ui.swipe", {
      from: { x: 600, y: 1500 },
      to: { x: 600, y: 300 },
      ms: 400,
    });
    const [tap, long, swipe] = posted(mac, "/actions").map(
      (entry) => entry.body.actions[0],
    );
    assert.deepEqual(tap.actions, [
      { type: "pointerMove", duration: 0, x: 100, y: 200 },
      { type: "pointerDown", button: 0 },
      { type: "pause", duration: 50 },
      { type: "pointerUp", button: 0 },
    ]);
    assert.equal(tap.parameters.pointerType, "touch");
    assert.equal(long.actions[2].duration, 1000);
    assert.deepEqual(swipe.actions, [
      { type: "pointerMove", duration: 0, x: 200, y: 500 },
      { type: "pointerDown", button: 0 },
      { type: "pointerMove", duration: 400, x: 200, y: 100 },
      { type: "pointerUp", button: 0 },
    ]);
  },
);

test("typing Grüße 👋 reaches /wda/keys unchanged", { timeout }, async (t) => {
  const mac = await wdaMac(t);
  await mac.ask("ios.prepare");
  await until(
    () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
    10_000,
  );
  await mac.ask("ios.ui.type", { text: "Grüße 👋" });
  const [keys] = posted(mac, "/wda/keys");
  assert.deepEqual(keys.body, { value: ["Grüße 👋"] });
  assert.match(keys.path, /^\/session\/[0-9A-F-]+\/wda\/keys$/);
  // Text that is no text, or too long, never reaches WDA.
  for (const text of ["", "x".repeat(5_001)])
    await assert.rejects(
      mac.ask("ios.ui.type", { text }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
});

test(
  "home and lock reach WDA, and the next input unlocks first",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.key", { key: "homescreen" });
    await mac.ask("ios.ui.key", { key: "lock" });
    await mac.ask("ios.ui.tap", { x: 3, y: 3 });
    const routes = mac
      .log()
      .filter((entry) => entry.method === "POST" && /\/wda\/|\/actions/.test(entry.path))
      .map((entry) => entry.path.replace(/\/session\/[^/]+/, ""));
    assert.deepEqual(routes, ["/wda/homescreen", "/wda/lock", "/wda/unlock", "/actions"]);
    await assert.rejects(
      mac.ask("ios.ui.key", { key: "back" }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
  },
);

test("source streams WDA's element tree on the ios channel", { timeout }, async (t) => {
  const mac = await wdaMac(t);
  const tree = { type: "Application", label: "Settings", children: [] };
  fs.writeFileSync(path.join(mac.fake.state, "wda-source.json"), JSON.stringify(tree));
  await mac.ask("ios.prepare");
  await until(
    () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
    10_000,
  );
  const opened = await mac.server.open("ios", { op: "source", udid: mac.udid });
  const [bytes, exit] = await Promise.all([collect(opened.stream(0)), opened.exit]);
  assert.deepEqual(JSON.parse(bytes).value, tree);
  assert.equal(exit.code, 0);
});

test(
  "video sends WDA's JPEG frames, length-prefixed, with the MJPEG settings set once",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    const frames = [];
    for (let round = 0; round < 2; round++) {
      const opened = await mac.server.open("ios", { op: "video", udid: mac.udid });
      opened.stream(0).pipe(readFrames((frame) => frames.push(frame)));
      await until(() => frames.length >= 3 * (round + 1), 10_000);
      opened.close();
    }
    for (const frame of frames) {
      assert.equal(frame[0], 0xff);
      assert.equal(frame[1], 0xd8);
      assert.match(frame.toString("latin1"), new RegExp(`frame \\d+ ${mac.udid}`));
    }
    const settings = posted(mac, "/appium/settings");
    assert.equal(settings.length, 1);
    assert.deepEqual(settings[0].body, {
      settings: {
        mjpegServerFramerate: 50,
        mjpegServerScreenshotQuality: 50,
        mjpegScalingFactor: 50,
      },
    });
  },
);

test(
  "the runner of a simulator shut down outside AgentPier is restarted at the next call after boot, and a call while it is shut down answers DEVICE_NOT_RUNNING",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.tap", { x: 3, y: 3 });
    const first = mac.wdaPid();
    // The owner shuts it down in Simulator.app: its runner ends with it.
    mac.fake.setState(mac.udid, "Shutdown");
    await until(() => !alive(first), 10_000);
    await assert.rejects(
      mac.ask("ios.ui.tap", { x: 3, y: 3 }),
      codeOf("DEVICE_NOT_RUNNING"),
    );
    // Booted again: the next call starts a new runner instead of the dead one.
    mac.fake.setState(mac.udid, "Booted");
    await mac.ask("ios.ui.tap", { x: 3, y: 3 });
    assert.notEqual(mac.wdaPid(), first);
    assert.ok(alive(mac.wdaPid()));
    assert.equal(mac.runners().length, 1);
    assert.equal(mac.runners()[0].pid, mac.wdaPid());
  },
);

test(
  "a runner that dies is started again once at the next call",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.screen");
    const first = mac.wdaPid();
    process.kill(first, "SIGKILL");
    await until(() => !alive(first), 10_000);
    await mac.ask("ios.ui.tap", { x: 3, y: 3 });
    assert.notEqual(mac.wdaPid(), first);
  },
);

test(
  "a runner that never answers fails twice, then the capability says WDA_FAILED",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    // The runner takes longer to listen than the bridge waits.
    fs.writeFileSync(
      path.join(mac.fake.state, "wda-behaviour.json"),
      JSON.stringify({ startMs: 60_000 }),
    );
    await assert.rejects(mac.ask("ios.ui.screen"), (error) => {
      assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_NOT_READY");
      return true;
    });
    assert.equal(mac.fake.simctlCalls().filter((call) => call[0] === "launch").length, 2);
    assert.deepEqual(mac.ios.capabilities()["ios-simulator"].wda, {
      version: "16.15.3",
      state: "failed",
      problem: "WDA_FAILED",
    });
    // Nothing of the runners is left running.
    assert.deepEqual(mac.runners(), []);
    // Once it answers again, the next call works and the problem is gone.
    fs.rmSync(path.join(mac.fake.state, "wda-behaviour.json"));
    await mac.ask("ios.ui.screen");
    assert.equal(mac.ios.capabilities()["ios-simulator"].wda.problem, null);
  },
);

test(
  "WDA's own error answers DEVICE_SIMULATOR_DRIVER_FAILED with its message",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.screen");
    fs.writeFileSync(
      path.join(mac.fake.state, "wda-behaviour.json"),
      JSON.stringify({
        fail: {
          "POST /session/:id/wda/keys": {
            status: 500,
            error: "invalid element state",
            message: "Keyboard is not present",
          },
        },
      }),
    );
    await assert.rejects(mac.ask("ios.ui.type", { text: "a" }), (error) => {
      assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_FAILED");
      assert.match(error.detail, /Keyboard is not present/);
      return true;
    });
  },
);

test(
  "a restarted client ends only the runners its own runners.json names",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.screen");
    const own = mac.wdaPid();
    // A runner of the same kind that this bridge did not start (the owner's Appium).
    const other = mac.fake.simulator({ name: "Owner's iPad", state: "Booted" });
    mac.fake.addApp(other, { CFBundleIdentifier: WDA_BUNDLE, CFBundleName: "WDA" });
    const [free] = await portRange(2);
    const foreign = await new Promise((resolve, reject) => {
      import("node:child_process").then(({ spawn }) => {
        const child = spawn(
          mac.fake.xcrun,
          ["simctl", "--set", mac.fake.set, "launch", other, WDA_BUNDLE],
          {
            env: {
              ...mac.env,
              SIMCTL_CHILD_USE_IP: "127.0.0.1",
              SIMCTL_CHILD_USE_PORT: String(free),
              SIMCTL_CHILD_MJPEG_SERVER_PORT: String(free + 1),
            },
          },
        );
        child.once("error", reject);
        child.once("close", () => resolve(mac.fake.apps(other)[WDA_BUNDLE].running));
      });
    });
    t.after(() => {
      try {
        process.kill(foreign, "SIGKILL");
      } catch {}
    });
    // The bridge starts again after a crash (the first one never stopped): its
    // runner still runs.
    assert.ok(alive(own));
    const again = await mac.start();
    t.after(() => again.stop());
    await until(() => !alive(own), 10_000);
    assert.ok(alive(foreign));
    assert.deepEqual(mac.runners(), []);
  },
);

test(
  "WDA's bundle id cannot be launched, stopped, installed or reached through apps",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t, { apps: true });
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.screen");
    for (const [type, fields] of [
      ["ios.launch", { bundleId: WDA_BUNDLE }],
      ["ios.terminate", { bundleId: WDA_BUNDLE }],
      ["ios.launch", { bundleId: WDA_BUNDLE.toUpperCase() }],
      ["ios.push", { bundleId: WDA_BUNDLE, path: "/x", blob: "0".repeat(64) }],
    ])
      await assert.rejects(
        mac.ask(type, fields),
        codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
        type,
      );
    // The runner is no app of the simulator's for AgentPier.
    const { apps } = await mac.ask("ios.apps", { all: true });
    assert.ok(!apps.some((app) => app.bundleId === WDA_BUNDLE));
    // Only the bridge's own launch of the runner happened, with its loopback address.
    assert.equal(mac.fake.simctlCalls().filter((call) => call[0] === "launch").length, 1);
  },
);

test(
  "a shutdown through the bridge ends its runner, and screenshots need no runner",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t, { hold: true });
    // While the runner downloads, UI calls are not ready, and simctl's still work.
    const prepared = await mac.ask("ios.prepare");
    assert.equal(prepared.wda.state, "downloading");
    await assert.rejects(mac.ask("ios.ui.tap", { x: 1, y: 1 }), (error) => {
      assert.equal(error.code, "DEVICE_SIMULATOR_DRIVER_NOT_READY");
      assert.equal(error.detail, "downloading");
      return true;
    });
    const shot = await mac.server.open("ios", { op: "screenshot", udid: mac.udid });
    assert.deepEqual(await collect(shot.stream(0)), fakePng(mac.udid));
    mac.release();
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.screen");
    const pid = mac.wdaPid();
    await mac.ask("ios.shutdown");
    await until(() => !alive(pid), 10_000);
    assert.deepEqual(mac.runners(), []);
    await assert.rejects(mac.ask("ios.ui.screen"), codeOf("DEVICE_NOT_RUNNING"));
  },
);

test(
  "a failed download is DEVICE_SIMULATOR_DRIVER_NOT_READY until prepare retries",
  { timeout },
  async (t) => {
    const served = new Map();
    const mac = await wdaMac(t, { served });
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "failed",
      10_000,
    );
    assert.equal(
      mac.ios.capabilities()["ios-simulator"].wda.problem,
      "WDA_DOWNLOAD_FAILED",
    );
    // The simulators themselves are still served.
    assert.equal(mac.ios.capabilities()["ios-simulator"].problem, null);
    await assert.rejects(mac.ask("ios.ui.screen"), (error) => {
      assert.equal(error.detail, "failed");
      return true;
    });
    const runner = await fakeWdaRunner();
    served.set(runner.runner.url, runner.bytes);
    await mac.ask("ios.prepare", { retry: true });
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    await mac.ask("ios.ui.screen");
  },
);

test(
  "another WebDriverAgent on the simulator (the owner's Appium) is refused, not replaced",
  { timeout },
  async (t) => {
    const mac = await wdaMac(t);
    await mac.ask("ios.prepare");
    await until(
      () => mac.ios.capabilities()["ios-simulator"].wda.state === "ready",
      10_000,
    );
    // The owner's runner, launched on this simulator outside the bridge.
    mac.fake.addApp(mac.udid, { CFBundleIdentifier: WDA_BUNDLE, CFBundleName: "WDA" });
    const [free] = await portRange(2);
    const { spawnSync } = await import("node:child_process");
    spawnSync(
      mac.fake.xcrun,
      ["simctl", "--set", mac.fake.set, "launch", mac.udid, WDA_BUNDLE],
      {
        env: {
          ...mac.env,
          SIMCTL_CHILD_USE_IP: "127.0.0.1",
          SIMCTL_CHILD_USE_PORT: String(free),
          SIMCTL_CHILD_MJPEG_SERVER_PORT: String(free + 1),
        },
      },
    );
    const owners = mac.wdaPid();
    t.after(() => {
      try {
        process.kill(owners, "SIGKILL");
      } catch {}
    });
    await until(() => alive(owners), 5000);
    const launches = () =>
      mac.fake.simctlCalls().filter((call) => call[0] === "launch").length;
    const before = launches();
    await assert.rejects(
      mac.ask("ios.ui.screen"),
      codeOf("DEVICE_SIMULATOR_DRIVER_IN_USE"),
    );
    assert.equal(launches(), before);
    assert.ok(alive(owners));
    assert.ok(!mac.fake.simctlCalls().some((call) => call[0] === "install"));
  },
);
