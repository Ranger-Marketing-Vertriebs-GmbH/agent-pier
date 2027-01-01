import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bridgeHome,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { iosRouter } from "../../server/features/device-bridges/client/ios/ios-router.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import { readFrames } from "../../server/features/device-bridges/protocol/mjpeg.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";
import {
  IPHONE_UDID,
  TEAM,
  archiveFetch,
  fakeJpeg,
  fakePng,
  fakeUsbmuxd,
  fakeWdaSource,
  fakeXcode,
} from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";

// WebDriverAgent on a bridge Mac's real iPhones (client/ios/iphone-runner.js,
// iphone-wda.js): built for the owner's team, run by `xcodebuild
// test-without-building`, reached through usbmux forwards on the Mac's loopback.
// The fake Xcode runs tests/fixtures/fake-wda.mjs for the phone and the fake
// usbmuxd routes the phone's ports to it; nothing reaches a real phone, Xcode or
// usbmuxd.
const timeout = 60_000;
const OTHER = "00008150-001234560A38801C";
const RUNNER_ID = "dev.agentpier.wda.abcde12345.xctrunner";
const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));
const codeOf = (code) => (error) => error.code === code;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function portRange(size = 8) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const first = 20000 + 2 * Math.floor(Math.random() * 10000);
    const free = await Promise.all(
      Array.from(
        { length: size },
        (_, i) =>
          new Promise((resolve) => {
            const server = net.createServer();
            server.once("error", () => resolve(false));
            server.listen(first + i, "127.0.0.1", () =>
              server.close(() => resolve(true)),
            );
          }),
      ),
    );
    if (free.every(Boolean)) return [first, first + size - 1];
  }
  throw new Error("no free ports");
}

async function iphoneMac(
  t,
  { iphones = [{ udid: IPHONE_UDID }], home: given, forgetUninstallMs } = {},
) {
  const fake = fakeXcode(t, { iphones, teams: [TEAM] });
  const muxd = await fakeUsbmuxd(t, fake);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iphone-wda-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, ...fake.env };
  const home =
    given ?? bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", iosTeam: TEAM.id });
  const source = await fakeWdaSource();
  const host = archiveFetch(new Map([[source.source.url, source.bytes]]));
  const ports = await portRange();
  const logs = [];
  const start = () =>
    startIphones({
      home,
      env,
      platform: "darwin",
      pollMs: 200,
      manifest: source.manifest,
      fetch: host.fetch,
      wdaPorts: ports,
      wdaStartMs: 10_000,
      ...(forgetUninstallMs && { wdaForgetUninstallMs: forgetUninstallMs }),
      log: (line) => logs.push(line),
    });
  const phones = await start();
  const router = iosRouter({
    simulators: { messages: {}, open: () => {} },
    iphones: phones,
  });
  const { server, client } = muxPair({
    onOpen: (channel, message) => router.open(channel, message),
  });
  for (const [type, handler] of Object.entries(router.messages))
    client.onMessage(type, handler);
  server.onMessage("iphones", () => {});
  server.onMessage("capabilities", () => {});
  let end;
  const ended = new Promise((resolve) => (end = resolve));
  await phones.welcomed({ mux: client, ended });
  t.after(async () => {
    end();
    await phones.stop();
    server.close();
    client.close();
    // The test sessions end with the bridge's stop.
    await until(() => sessions().every((pid) => !alive(pid)), 10_000).catch(() => {});
  });
  const ask = (type, fields = {}) =>
    server.request({ t: type, udid: IPHONE_UDID, ...fields }, { timeoutMs: 30_000 });
  const wdaLog = () => {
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
  const runnersFile = path.join(path.dirname(home.config), "ios", "iphone-runners.json");
  const runners = () => {
    try {
      return JSON.parse(fs.readFileSync(runnersFile, "utf8")).runners;
    } catch {
      return [];
    }
  };
  const sessions = () => runners().map((entry) => entry.pid);
  return {
    fake,
    muxd,
    home,
    phones,
    server,
    ask,
    wdaLog,
    runners,
    runnersFile,
    logs,
    env,
    start,
    sessions: () => fake.xcodebuildCalls("test-without-building"),
  };
}

const posted = (mac, route) =>
  mac.wdaLog().filter((entry) => entry.method === "POST" && entry.path.endsWith(route));

test(
  "the runner is launched with USE_IP 127.0.0.1 and ports 47701 and 47702, and reached through the forward",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    assert.deepEqual(await mac.ask("ios.ui.screen"), {
      width: 1206,
      height: 2622,
      scale: 3,
    });
    const [session] = mac.sessions();
    assert.equal(session.argv[0], "test-without-building");
    const xctestrun = session.argv[session.argv.indexOf("-xctestrun") + 1];
    assert.ok(xctestrun.startsWith(path.join(mac.home.cache, "wda-device")));
    assert.equal(
      session.argv[session.argv.indexOf("-destination") + 1],
      `id=${IPHONE_UDID}`,
    );
    // A run folder of the bridge's own, never Xcode's DerivedData.
    const bundle = session.argv[session.argv.indexOf("-resultBundlePath") + 1];
    assert.ok(bundle.startsWith(path.join(mac.home.cache, "iphone-run")));
    // Without its own derived data, every test session leaves a
    // WebDriverAgent-<hash>/Logs folder in the owner's Xcode DerivedData.
    const derived = session.argv[session.argv.indexOf("-derivedDataPath") + 1];
    assert.ok(session.argv.includes("-derivedDataPath"));
    assert.equal(path.dirname(derived), path.dirname(bundle));
    assert.ok(
      [
        "TEST_RUNNER_USE_IP",
        "TEST_RUNNER_USE_PORT",
        "TEST_RUNNER_MJPEG_SERVER_PORT",
        "TEST_RUNNER_WDA_PRODUCT_BUNDLE_IDENTIFIER",
      ].every((name) => session.env.includes(name)),
    );
    assert.ok(!session.env.some((name) => name.startsWith("AGENTPIER_")));
    // The fake WDA refuses to start unless USE_IP is 127.0.0.1; it got the
    // phone's ports and reached the bridge through usbmuxd's Connect.
    const connects = mac.muxd.log().filter((entry) => entry.MessageType === "Connect");
    const ports = new Set(
      connects.map(({ PortNumber: n }) => ((n & 0xff) << 8) | (n >> 8)),
    );
    // WDA's ports, and Appium's default one asked before the start (free).
    assert.ok([...ports].every((port) => [47701, 47702, 8100].includes(port)));
    assert.ok(ports.has(47701) && ports.has(8100));
    assert.deepEqual(mac.fake.installed(IPHONE_UDID), [RUNNER_ID]);
    // The pid noted is our xcodebuild's.
    assert.equal(mac.runners().length, 1);
    assert.equal(mac.runners()[0].xctestrun, xctestrun);
    // Screenshot: the PNG from WDA, or that PNG as a JPEG through sips (a big
    // screen's PNG may pass the limit). Any other type is refused.
    const shot = await mac.server.open("ios", { op: "screenshot", udid: IPHONE_UDID });
    assert.deepEqual(await collect(shot.stream(0)), fakePng(IPHONE_UDID));
    const jpeg = await mac.server.open("ios", {
      op: "screenshot",
      udid: IPHONE_UDID,
      type: "jpeg",
    });
    assert.deepEqual(await collect(jpeg.stream(0)), fakeJpeg(IPHONE_UDID));
    const sips = mac.fake.calls().filter((entry) => entry.tool === "sips");
    assert.equal(sips.length, 1);
    assert.deepEqual(sips[0].argv.slice(0, 3), ["-s", "format", "jpeg"]);
    // Its files in the run folder are gone afterwards.
    const runDir = path.join(mac.home.cache, "ios-device-run");
    assert.deepEqual(
      fs.existsSync(runDir)
        ? fs.readdirSync(runDir).filter((name) => name.startsWith("shot-"))
        : [],
      [],
    );
    await assert.rejects(
      mac.server.open("ios", { op: "screenshot", udid: IPHONE_UDID, type: "gif" }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
    // Source: WDA's tree as it sent it.
    const opened = await mac.server.open("ios", { op: "source", udid: IPHONE_UDID });
    const [tree, exit] = await Promise.all([collect(opened.stream(0)), opened.exit]);
    assert.equal(exit.code, 0);
    assert.equal(JSON.parse(tree).value.label, "Home");
    // One session for all of it, and the capability says the driver is ready.
    assert.equal(mac.sessions().length, 1);
    assert.equal(mac.phones.capabilities()["ios-device"].wda.state, "ready");
    // The phone's Wi-Fi address WDA names in /status reaches no log line.
    assert.ok(
      mac.logs.every((line) => !line.includes("192.0.2.10")),
      mac.logs,
    );
  },
);

test(
  "a tap at pixel 300,600 on scale 3 reaches WDA as 100,200 points",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    await mac.ask("ios.ui.tap", { x: 300, y: 600 });
    const [action] = posted(mac, "/actions");
    const moves = action.body.actions[0].actions;
    assert.deepEqual({ x: moves[0].x, y: moves[0].y }, { x: 100, y: 200 });
    await mac.ask("ios.ui.swipe", {
      from: { x: 30, y: 60 },
      to: { x: 300, y: 60 },
      ms: 200,
    });
    await mac.ask("ios.ui.type", { text: "Grüße" });
    assert.deepEqual(posted(mac, "/wda/keys")[0].body, { value: ["Grüße"] });
  },
);

test(
  "a locked phone answers DEVICE_LOCKED for tap and ui and starts no runner",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t, {
      iphones: [{ udid: IPHONE_UDID, locked: true, passcode: true }],
    });
    await assert.rejects(mac.ask("ios.ui.tap", { x: 3, y: 3 }), codeOf("DEVICE_LOCKED"));
    await assert.rejects(
      mac.server
        .open("ios", { op: "source", udid: IPHONE_UDID })
        .then((opened) => opened.exit),
      codeOf("DEVICE_LOCKED"),
    );
    assert.equal(mac.sessions().length, 0);
    // The owner unlocks it: the next call works without a restart of the bridge.
    mac.fake.iphone({ udid: IPHONE_UDID, locked: false });
    await mac.ask("ios.ui.tap", { x: 3, y: 3 });
    // Locked again while the runner runs: input is refused, nothing is tapped.
    mac.fake.iphone({ udid: IPHONE_UDID, locked: true });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const before = posted(mac, "/actions").length;
    await assert.rejects(mac.ask("ios.ui.tap", { x: 3, y: 3 }), codeOf("DEVICE_LOCKED"));
    await assert.rejects(mac.ask("ios.ui.type", { text: "x" }), codeOf("DEVICE_LOCKED"));
    await assert.rejects(
      mac.server.open("ios", { op: "screenshot", udid: IPHONE_UDID }),
      codeOf("DEVICE_LOCKED"),
    );
    assert.equal(posted(mac, "/actions").length, before);
  },
);

test(
  "home on a locked phone without passcode unlocks; with passcode answers DEVICE_LOCKED",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    await mac.ask("ios.ui.screen");
    mac.fake.iphone({ udid: IPHONE_UDID, locked: true, passcode: false });
    assert.deepEqual(await mac.ask("ios.ui.key", { key: "homescreen" }), {});
    assert.equal(mac.fake.iphones()[0].locked, false);
    mac.fake.iphone({ udid: IPHONE_UDID, locked: true, passcode: true });
    await assert.rejects(
      mac.ask("ios.ui.key", { key: "homescreen" }),
      codeOf("DEVICE_LOCKED"),
    );
    assert.equal(mac.fake.iphones()[0].locked, true);
    // Unlocked, home goes to the home screen.
    mac.fake.iphone({ udid: IPHONE_UDID, locked: false });
    await mac.ask("ios.ui.key", { key: "homescreen" });
    assert.equal(posted(mac, "/wda/homescreen").length, 1);
  },
);

test("volume_up presses volumeUp; power is refused", { timeout }, async (t) => {
  const mac = await iphoneMac(t);
  await mac.ask("ios.ui.key", { key: "volumeUp" });
  await mac.ask("ios.ui.key", { key: "volumeDown" });
  assert.deepEqual(
    posted(mac, "/wda/pressButton").map((entry) => entry.body),
    [{ name: "volumeUp" }, { name: "volumeDown" }],
  );
  await assert.rejects(
    mac.ask("ios.ui.key", { key: "lock" }),
    codeOf("DEVICE_KEY_NOT_SUPPORTED"),
  );
  await assert.rejects(
    mac.ask("ios.ui.key", { key: "power" }),
    codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
  );
  assert.equal(posted(mac, "/wda/lock").length, 0);
});

test(
  "a WDA whose status names another bundle is not used and not terminated",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    // The owner's own WebDriverAgent on the phone's port.
    const foreign = spawn(
      process.execPath,
      [
        path.join(fixtures, "fake-wda.mjs"),
        "--udid",
        IPHONE_UDID,
        "--state",
        mac.fake.state,
        "--iphone",
        "--parent",
        String(process.pid),
        "--device-port",
        "47701",
        "--device-mjpeg-port",
        "47702",
      ],
      {
        env: {
          PATH: process.env.PATH,
          USE_IP: "127.0.0.1",
          USE_PORT: "0",
          MJPEG_SERVER_PORT: "0",
        },
        stdio: "ignore",
      },
    );
    t.after(() => foreign.kill("SIGTERM"));
    await until(() => {
      try {
        return !!JSON.parse(
          fs.readFileSync(path.join(mac.fake.state, "ports.json"), "utf8"),
        )[IPHONE_UDID]?.["47701"];
      } catch {
        return false;
      }
    }, 10_000);
    await assert.rejects(mac.ask("ios.ui.screen"), codeOf("DEVICE_IPHONE_DRIVER_IN_USE"));
    assert.equal(mac.sessions().length, 0);
    assert.ok(alive(foreign.pid));
    assert.ok(posted(mac, "/session").length === 0);
  },
);

test(
  "unplugging during video closes the channel with DEVICE_IPHONE_DISCONNECTED within a second",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    const frames = [];
    const opened = await mac.server.open("ios", { op: "video", udid: IPHONE_UDID });
    opened.stream(0).pipe(readFrames((frame) => frames.push(frame)));
    await until(() => frames.length >= 3, 10_000);
    assert.match(frames[0].toString("latin1"), new RegExp(`frame \\d+ ${IPHONE_UDID}`));
    const pid = mac.runners()[0].pid;
    const unplugged = Date.now();
    mac.fake.unplug(IPHONE_UDID);
    await assert.rejects(opened.exit, codeOf("DEVICE_IPHONE_DISCONNECTED"));
    assert.ok(Date.now() - unplugged < 1000, `${Date.now() - unplugged} ms`);
    // The runner record and its test session end.
    await until(() => !alive(pid), 5000);
    await until(() => mac.runners().length === 0, 5000);
    await assert.rejects(mac.ask("ios.ui.screen"), codeOf("DEVICE_IPHONE_DISCONNECTED"));
    // Plugged in again, the runner starts again on demand.
    mac.fake.iphone({ udid: IPHONE_UDID, transport: "wired" });
    // Once the tracker lists it again (it polls every 200 ms here).
    let screen = null;
    for (let attempt = 0; attempt < 50 && !screen; attempt++)
      screen = await mac
        .ask("ios.ui.screen")
        .catch(() => new Promise((resolve) => setTimeout(() => resolve(null), 200)));
    assert.equal(screen.scale, 3);
    assert.equal(mac.sessions().length, 2);
  },
);

test("forget terminates and uninstalls only the runner", { timeout }, async (t) => {
  const mac = await iphoneMac(t);
  await mac.ask("ios.ui.screen");
  const pid = mac.runners()[0].pid;
  assert.deepEqual(await mac.ask("ios.forget"), { removed: true });
  await until(() => !alive(pid), 5000);
  assert.deepEqual(mac.fake.installed(IPHONE_UDID), []);
  const uninstalls = mac.fake
    .devicectlCalls()
    .filter((call) => call[0] === "device" && call[1] === "uninstall");
  assert.deepEqual(uninstalls, [
    ["device", "uninstall", "app", "-d", IPHONE_UDID, RUNNER_ID],
  ]);
  assert.deepEqual(mac.runners(), []);
  // Unplugged, nothing can be removed: said so, nothing fails.
  mac.fake.unplug(IPHONE_UDID);
  assert.deepEqual(await mac.ask("ios.forget"), { removed: false });
  // A simulator's udid is no iPhone's.
  await assert.rejects(
    mac.ask("ios.forget", { udid: "4A1F3C2B-1111-4222-8333-444455556666" }),
    codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
  );
});

test("reclaim terminates only our runner pid", { timeout }, async (t) => {
  const mac = await iphoneMac(t);
  await mac.ask("ios.ui.screen");
  const [{ xctestrun }] = mac.runners();
  await mac.phones.stop();
  // A crashed bridge left a session of ours, and the pid of something else.
  const keep = (args) =>
    spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", ...args], {
      stdio: "ignore",
      detached: true,
    });
  const ours = keep(["test-without-building", "-xctestrun", xctestrun]);
  const theirs = keep([
    "test-without-building",
    "-xctestrun",
    "/elsewhere/other.xctestrun",
  ]);
  const unrelated = keep([]);
  t.after(() => [ours, theirs, unrelated].forEach((child) => child.kill("SIGKILL")));
  fs.writeFileSync(
    mac.runnersFile,
    JSON.stringify({
      runners: [
        { udid: IPHONE_UDID, pid: ours.pid, xctestrun },
        { udid: IPHONE_UDID, pid: theirs.pid, xctestrun: "/elsewhere/other.xctestrun" },
        { udid: IPHONE_UDID, pid: unrelated.pid, xctestrun },
      ],
    }),
  );
  const again = await mac.start();
  t.after(() => again.stop());
  await until(() => !alive(ours.pid), 5000);
  assert.ok(alive(theirs.pid));
  assert.ok(alive(unrelated.pid));
  assert.deepEqual(mac.runners(), []);
});

test(
  "a profile without this phone rebuilds once with registration",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t, { iphones: [{ udid: IPHONE_UDID }, { udid: OTHER }] });
    await mac.ask("ios.ui.screen");
    assert.deepEqual(mac.fake.registered(), { [TEAM.id]: [IPHONE_UDID] });
    // The second phone is not in the team's profile yet: its session fails, the
    // runner is built again with it registered, and it starts.
    assert.deepEqual(await mac.ask("ios.ui.screen", { udid: OTHER }), {
      width: 1206,
      height: 2622,
      scale: 3,
    });
    assert.equal(mac.fake.xcodebuildCalls("build-for-testing").length, 2);
    assert.deepEqual(mac.fake.registered(), { [TEAM.id]: [IPHONE_UDID, OTHER] });
    assert.deepEqual(
      mac.sessions().map((call) => call.argv[call.argv.indexOf("-destination") + 1]),
      [`id=${IPHONE_UDID}`, `id=${OTHER}`, `id=${OTHER}`],
    );
  },
);

test(
  "a first session that times out enabling UI automation is tried once more",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    mac.fake.behaveSession({
      fail: "The test runner failed to initialize for UI testing. (Underlying Error: Timed out while enabling automation mode.)",
      once: true,
    });
    await mac.ask("ios.ui.screen");
    assert.equal(mac.sessions().length, 2);
    // Every time: DEVICE_IPHONE_DRIVER_NOT_READY with the hint's detail.
    await mac.ask("ios.forget");
    mac.fake.behaveSession({ fail: "Timed out while enabling automation mode." });
    await assert.rejects(mac.ask("ios.ui.screen"), (error) => {
      assert.equal(error.code, "DEVICE_IPHONE_DRIVER_NOT_READY");
      assert.equal(error.detail, "automation");
      return true;
    });
  },
);

test(
  "a phone on the network only answers DEVICE_IPHONE_SCREEN_NEEDS_USB and starts nothing",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t, {
      iphones: [{ udid: IPHONE_UDID, transport: "localNetwork" }],
    });
    await assert.rejects(
      mac.ask("ios.ui.screen"),
      codeOf("DEVICE_IPHONE_SCREEN_NEEDS_USB"),
    );
    assert.equal(mac.sessions().length, 0);
    assert.equal(mac.fake.xcodebuildCalls("build-for-testing").length, 0);
  },
);

test(
  "a slow source that overlaps a screenshot keeps the runner: WDA serves one route at a time",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    await mac.ask("ios.ui.screen");
    const pid = mac.runners()[0].pid;
    // A tree that takes longer than a /status probe may wait.
    fs.writeFileSync(
      path.join(mac.fake.state, "wda-behaviour.json"),
      JSON.stringify({ sourceMs: 3000 }),
    );
    const source = mac.server
      .open("ios", { op: "source", udid: IPHONE_UDID }, { timeoutMs: 30_000 })
      .then((opened) => collect(opened.stream(0)));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const shot = mac.server
      .open("ios", { op: "screenshot", udid: IPHONE_UDID }, { timeoutMs: 30_000 })
      .then((opened) => collect(opened.stream(0)));
    const [tree, png] = await Promise.all([source, shot]);
    assert.equal(JSON.parse(tree).value.label, "Home");
    assert.deepEqual(png, fakePng(IPHONE_UDID));
    // Still the first runner and its one test session.
    assert.equal(mac.sessions().length, 1);
    assert.equal(mac.runners()[0]?.pid, pid);
    assert.ok(alive(pid));
  },
);

test(
  "a start outlives one slow answer of a WDA that already said it is ready",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    fs.writeFileSync(
      path.join(mac.fake.state, "wda-behaviour.json"),
      JSON.stringify({ slowStatus: { nth: 2, ms: 3000 } }),
    );
    assert.equal((await mac.ask("ios.ui.screen")).scale, 3);
    assert.equal(mac.sessions().length, 1);
  },
);

for (const phase of ["build", "session"])
  test(
    `forget during a start (${phase}) ends it and leaves no runner installed or running`,
    { timeout },
    async (t) => {
      const mac = await iphoneMac(t);
      // The start is under way when forget comes: a slow build, or a WDA that
      // takes a while to listen.
      if (phase === "build") mac.fake.behaveBuild({ delayMs: 1500 });
      else
        fs.writeFileSync(
          path.join(mac.fake.state, "wda-behaviour.json"),
          JSON.stringify({ startMs: 2000 }),
        );
      const screen = mac.ask("ios.ui.screen").then(
        () => null,
        (error) => error,
      );
      await until(
        () =>
          phase === "build"
            ? mac.fake.xcodebuildCalls("build-for-testing").length === 1
            : mac.runners().length === 1,
        20_000,
      );
      assert.deepEqual(await mac.ask("ios.forget"), { removed: true });
      const error = await screen;
      assert.equal(error?.code, "DEVICE_IPHONE_DRIVER_NOT_READY");
      // Nothing started after the forget, and nothing of ours is left.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await until(() => mac.runners().length === 0, 5000);
      assert.deepEqual(mac.fake.installed(IPHONE_UDID), []);
      assert.equal(posted(mac, "/session").length, 0);
      assert.equal(mac.sessions().length, phase === "build" ? 0 : 1);
      // The phone can be used again afterwards.
      mac.fake.behaveBuild({});
      fs.writeFileSync(path.join(mac.fake.state, "wda-behaviour.json"), "{}");
      assert.equal((await mac.ask("ios.ui.screen")).scale, 3);
    },
  );

test(
  "another XCTest runner on the phone, or a WDA on Appium's port 8100, is left alone: DEVICE_IPHONE_DRIVER_IN_USE",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t);
    // The owner's UI tests run on the phone.
    mac.fake.iphoneApp(IPHONE_UDID, {
      bundleId: "com.example.UITests.xctrunner",
      name: "UITests-Runner",
    });
    mac.fake.iphone({
      udid: IPHONE_UDID,
      running: { "com.example.UITests.xctrunner": 4242 },
    });
    await assert.rejects(mac.ask("ios.ui.screen"), codeOf("DEVICE_IPHONE_DRIVER_IN_USE"));
    assert.equal(mac.sessions().length, 0);
    assert.deepEqual(mac.fake.phone(IPHONE_UDID).running, {
      "com.example.UITests.xctrunner": 4242,
    });
    // They end; the owner's Appium WDA listens on its default port instead.
    mac.fake.iphone({ udid: IPHONE_UDID, running: {} });
    const appium = net.createServer((socket) => socket.destroy());
    await new Promise((resolve) => appium.listen(0, "127.0.0.1", resolve));
    t.after(() => appium.close());
    mac.muxd.route(IPHONE_UDID, 8100, appium.address().port);
    await assert.rejects(mac.ask("ios.ui.screen"), codeOf("DEVICE_IPHONE_DRIVER_IN_USE"));
    assert.equal(mac.sessions().length, 0);
  },
);

test(
  "forget uninstalls only ids of AgentPier's runner form, within its time",
  { timeout },
  async (t) => {
    const mac = await iphoneMac(t, { forgetUninstallMs: 1500 });
    const file = path.join(path.dirname(mac.home.config), "ios", "iphone-installed.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // A file someone changed: the owner's apps never leave the phone.
    fs.writeFileSync(
      file,
      JSON.stringify({
        [IPHONE_UDID]: ["com.apple.mobilesafari", "dev.agentpier.wda.x", RUNNER_ID],
      }),
    );
    assert.deepEqual(await mac.ask("ios.forget"), { removed: true });
    const uninstalls = mac.fake
      .devicectlCalls()
      .filter((call) => call[0] === "device" && call[1] === "uninstall");
    assert.deepEqual(uninstalls, [
      ["device", "uninstall", "app", "-d", IPHONE_UDID, RUNNER_ID],
    ]);
    // Uninstalls that hang are cut off by forget's own total, inside its budget.
    fs.writeFileSync(file, JSON.stringify({ [IPHONE_UDID]: [RUNNER_ID] }));
    mac.fake.behave({
      devicectl: { delayMs: { "device uninstall app": 5000 } },
    });
    const started = Date.now();
    assert.deepEqual(await mac.ask("ios.forget"), { removed: false });
    assert.ok(Date.now() - started < 4000, `${Date.now() - started} ms`);
  },
);
