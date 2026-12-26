import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bridgeHome,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { runTool } from "../../server/features/device-bridges/client/ios/simctl.js";
import {
  IOS_CHANNEL_MS,
  IOS_REQUEST_MS,
} from "../../server/features/devices/simulator-source.js";
import { xcodeStatus } from "../../server/features/device-bridges/client/ios/xcode.js";
import { readFrames } from "../../server/features/device-bridges/protocol/mjpeg.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";
import { until } from "../helpers/live-hub-subscriber.js";

// The device bridge's iOS side against the real Xcode and the real, pinned
// WebDriverAgent runner (downloaded from GitHub). Opt-in only: it runs with
// AGENTPIER_IOS_CONTRACT=1 on a Mac whose Xcode has no problem, and is skipped
// everywhere else (CI has no Xcode).
//
// It works in a simulator set of its own (AGENTPIER_DEVICE_BRIDGE_SIM_SET, a temp
// folder): it creates one simulator there, uses it and deletes it and the folder
// afterwards, even when it fails. The owner's simulators in the default set are
// never listed, booted or touched. What it measures is printed as diagnostics.
const enabled =
  process.env.AGENTPIER_IOS_CONTRACT === "1" && process.platform === "darwin";
const dir = enabled
  ? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-contract-")))
  : null;
const set = dir && path.join(dir, "set");
if (set) fs.mkdirSync(set);
const env = { ...process.env, AGENTPIER_DEVICE_BRIDGE_SIM_SET: set };
delete env.AGENTPIER_DEVICE_BRIDGE_XCRUN;
// Even the check looks at this set only.
const status = enabled ? await xcodeStatus({ env, platform: "darwin" }) : null;
if (dir && status?.problem) fs.rmSync(dir, { recursive: true, force: true });
const skip = !enabled
  ? "needs macOS with Xcode and AGENTPIER_IOS_CONTRACT=1"
  : status?.problem
    ? `Xcode is not usable here (${status.problem})`
    : false;
// CI (ios-simulators.yml) sets AGENTPIER_IOS_CONTRACT_REQUIRED: there an Xcode that
// is not usable (licence, first launch, no runtime) fails instead of skipping.
const required = process.env.AGENTPIER_IOS_CONTRACT_REQUIRED === "1";

const ms = (start) => Math.round(performance.now() - start);

test(
  "a simulator of an own set is read and operated through the pinned WebDriverAgent",
  { skip: required ? false : skip, timeout: 15 * 60_000 },
  async (t) => {
    assert.equal(skip, false, "the iOS contract is required here");
    const xcrun = (args, timeoutMs = 120_000) =>
      runTool("/usr/bin/xcrun", ["simctl", "--set", set, ...args], { timeoutMs });
    let udid = null;
    let ios = null;
    // What the bridge logged and what the test last did: told when the test fails,
    // since a hosted runner's failure cannot be looked at afterwards.
    const logs = [];
    let step = "start";
    let passed = false;
    t.after(() => {
      if (passed) return;
      t.diagnostic(`failed at: ${step}`);
      for (const line of logs.slice(-60)) t.diagnostic(`bridge: ${line}`);
    });
    // Runs after everything else, even when the test fails: the bridge stops (its
    // runner ends), then only this set's own simulator and the set itself go.
    t.after(async () => {
      await ios?.stop();
      if (udid) {
        await xcrun(["shutdown", udid]);
        await xcrun(["delete", udid]);
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "bridge") });
    writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", simulatorApps: false });
    ios = await startIos({
      home,
      env,
      platform: "darwin",
      pollMs: 2000,
      log: (line) => logs.push(`${new Date().toISOString().slice(11, 23)} ${line}`),
    });
    const { server, client } = muxPair({
      onOpen: (channel, message) => ios.open(channel, message),
    });
    for (const [type, handler] of Object.entries(ios.messages))
      client.onMessage(type, handler);
    server.onMessage("simulators", () => {});
    server.onMessage("capabilities", () => {});
    let end;
    await ios.welcomed({ mux: client, ended: new Promise((resolve) => (end = resolve)) });
    t.after(() => {
      end();
      server.close();
      client.close();
    });
    const ask = (type, fields = {}, timeoutMs = 180_000) =>
      server.request({ t: type, udid, ...fields }, { timeoutMs });
    const capability = () => ios.capabilities()["ios-simulator"];

    const runtime = capability().runtimes[0];
    const type =
      capability().deviceTypes.find((entry) => entry.name === "iPhone 17") ??
      capability().deviceTypes.find((entry) => entry.family === "iPhone");
    const name = `agentpier-contract-${randomBytes(4).toString("hex")}`;
    ({ udid } = await ask("ios.create", {
      name,
      deviceType: type.id,
      runtime: runtime.id,
    }));
    step = "boot";
    let start = performance.now();
    // A new simulator's first boot may take minutes on a slow Mac (CI's runner);
    // the bridge allows it, and AgentPier waits as long.
    await ask("ios.boot", {}, IOS_REQUEST_MS.boot);
    t.diagnostic(`boot: ${ms(start)} ms (${type.name}, iOS ${runtime.version})`);

    step = "runner download";
    start = performance.now();
    await ask("ios.prepare");
    await until(() => capability().wda.state !== "downloading", 5 * 60_000);
    assert.equal(capability().wda.state, "ready", JSON.stringify(capability().wda));
    t.diagnostic(`runner download and unpack: ${ms(start)} ms`);

    step = "first runner start";
    start = performance.now();
    // A first runner start that takes longer than a request waits for it goes on
    // and serves a later request (client/ios/wda-runner.js START_WAIT_MS).
    let screen = null;
    for (let attempt = 1; !screen; attempt++) {
      try {
        screen = await ask("ios.ui.screen");
      } catch (error) {
        if (
          error.code !== "DEVICE_SIMULATOR_DRIVER_NOT_READY" ||
          error.detail !== "starting" ||
          attempt === 10
        )
          throw error;
        t.diagnostic(`runner still starting at attempt ${attempt}`);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
    t.diagnostic(
      `first runner start (install, launch, /status, session): ${ms(start)} ms`,
    );
    assert.ok(screen.width > 0 && screen.height > 0 && screen.scale >= 2);

    // WDA listens on loopback only.
    const [runner] = JSON.parse(
      fs.readFileSync(
        path.join(path.dirname(home.config), "ios", "runners.json"),
        "utf8",
      ),
    ).runners;
    const listening = execFileSync(
      "lsof",
      ["-nP", "-a", "-p", String(runner.pid), "-iTCP", "-sTCP:LISTEN"],
      { encoding: "utf8" },
    );
    const addresses = [...listening.matchAll(/TCP (\S+):(\d+) \(LISTEN\)/g)];
    assert.deepEqual(
      addresses.map((match) => Number(match[2])).sort(),
      [runner.port, runner.mjpegPort].sort(),
    );
    for (const match of addresses) assert.equal(match[1], "127.0.0.1");

    // The element tree of the home screen.
    step = "source";
    start = performance.now();
    const source = await server.open(
      "ios",
      { op: "source", udid },
      { timeoutMs: IOS_CHANNEL_MS.source },
    );
    const tree = JSON.parse(await collect(source.stream(0)));
    t.diagnostic(`source: ${ms(start)} ms`);
    assert.equal(tree.value.type, "Application");

    // A screenshot through simctl and one through WDA.
    step = "screenshots";
    start = performance.now();
    const shot = await server.open(
      "ios",
      { op: "screenshot", udid },
      { timeoutMs: IOS_CHANNEL_MS.screenshot },
    );
    const png = await collect(shot.stream(0));
    t.diagnostic(`simctl screenshot: ${ms(start)} ms, ${png.length} bytes`);
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    start = performance.now();
    const wdaShot = await (
      await fetch(`http://127.0.0.1:${runner.port}/screenshot`)
    ).json();
    t.diagnostic(`WDA screenshot: ${ms(start)} ms`);
    // WDA's own refusal (it gives up a screenshot after 30 s) is told as it is.
    assert.equal(
      typeof wdaShot.value,
      "string",
      `WDA's screenshot: ${JSON.stringify(wdaShot).slice(0, 400)}`,
    );
    assert.equal(Buffer.from(wdaShot.value, "base64").subarray(1, 4).toString(), "PNG");

    // Spotlight (a swipe down on the home screen) takes typed text. A freshly
    // booted simulator may ignore the first swipe, so it is repeated until its
    // search field is up; the typed text is then looked for until it shows, compared
    // in one Unicode normal form.
    // Channels wait as long as AgentPier does (IOS_CHANNEL_MS): the mux's 15 s
    // default is too short for an element tree on CI's slow runner.
    const sourceTree = async () => {
      const channel = await server.open(
        "ios",
        { op: "source", udid },
        { timeoutMs: IOS_CHANNEL_MS.source },
      );
      try {
        return JSON.parse(await collect(channel.stream(0))).value;
      } finally {
        channel.close();
      }
    };
    const nodes = function* (node) {
      if (!node || typeof node !== "object") return;
      yield node;
      for (const child of node.children ?? []) yield* nodes(child);
    };
    // WDA cannot read the tree of an app that leaves the front while it reads
    // (Spotlight opening or closing): that read saw nothing.
    const stale = (error) =>
      error?.code === "DEVICE_SIMULATOR_DRIVER_FAILED" &&
      /^stale element reference/.test(error.detail ?? "");
    // Reads the tree until `look` finds what it wants and resolves that tree, or
    // null when a read that began after `timeoutMs` still does not show it. One
    // read takes 4 to 15 s on CI's runner: the time is not over while a read runs,
    // or a tree read before the screen changed would be the only one looked at.
    const poll = async (look, timeoutMs) => {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const began = Date.now();
        let tree = null;
        try {
          tree = await sourceTree();
        } catch (error) {
          if (!stale(error) || began > end) throw error;
          t.diagnostic("the tree was read while the app in front changed; read again");
        }
        if (tree && look(tree)) return tree;
        if (began > end) return null;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };
    // Spotlight's search field, with its keyboard unless a hardware keyboard hides it.
    const spotlightOpen = (tree) =>
      [...nodes(tree)].some((node) =>
        ["Keyboard", "SearchField", "TextField"].includes(node.type),
      );
    const middle = { x: Math.round(screen.width / 2), y: Math.round(screen.height / 2) };
    step = "Spotlight";
    let spotlight = null;
    for (let attempt = 1; attempt <= 4 && !spotlight; attempt++) {
      await ask("ios.ui.key", { key: "homescreen" });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await ask("ios.ui.swipe", {
        from: middle,
        to: { x: middle.x, y: middle.y + Math.round(screen.height / 4) },
        ms: 300,
      });
      spotlight = await poll(spotlightOpen, 5000);
      if (spotlight) t.diagnostic(`Spotlight open in attempt ${attempt}`);
    }
    assert.ok(spotlight, `Spotlight opens: ${JSON.stringify(await sourceTree())}`);
    const wanted = "Grüße 👋".normalize("NFC");
    const shows = (tree) =>
      [...nodes(tree)].some((node) =>
        [node.value, node.label].some(
          (text) => typeof text === "string" && text.normalize("NFC").includes(wanted),
        ),
      );
    step = "type";
    start = performance.now();
    await ask("ios.ui.type", { text: "Grüße 👋" });
    t.diagnostic(`type: ${ms(start)} ms`);
    const typed = await poll(shows, 10_000);
    assert.ok(typed, `the typed text shows: ${JSON.stringify(await sourceTree())}`);
    start = performance.now();
    await ask("ios.ui.tap", { x: 30, y: 30 });
    t.diagnostic(`tap: ${ms(start)} ms`);
    await ask("ios.ui.key", { key: "homescreen" });

    // MJPEG frames for 5 s, and for ten frames at least: the simulator of CI's
    // runner paints as few as 1.5 a second (24 on a Mac), so the test waits for the
    // frames, not for a rate.
    step = "video";
    const frames = [];
    const video = await server.open(
      "ios",
      { op: "video", udid },
      { timeoutMs: IOS_CHANNEL_MS.video },
    );
    // A video that ends by itself is told, not waited for.
    let videoEnded = null;
    const videoStream = video.stream(0);
    videoStream.on("error", (error) => (videoEnded ??= error?.code ?? String(error)));
    videoStream.on("close", () => (videoEnded ??= "closed"));
    videoStream.pipe(
      readFrames((frame) => frames.push({ at: performance.now(), frame })),
    );
    await until(() => frames.length > 0 || videoEnded !== null, 30_000);
    assert.equal(videoEnded, null, "the video ended before its first frame");
    const first = frames.length;
    const measured = performance.now() + 5000;
    await until(
      () =>
        videoEnded !== null ||
        (frames.length >= first + 10 && performance.now() >= measured),
      60_000,
    );
    assert.equal(videoEnded, null, `the video ended after ${frames.length} frames`);
    video.close();
    const counted = frames.slice(first - 1);
    const bytes = counted.reduce((sum, entry) => sum + entry.frame.length, 0);
    const seconds = (counted.at(-1).at - counted[0].at) / 1000;
    t.diagnostic(
      `MJPEG: ${(counted.length - 1) / seconds} fps, ${Math.round(bytes / seconds)} bytes/s`,
    );
    assert.ok(counted.length > 10);
    assert.equal(counted[0].frame[0], 0xff);

    // simctl's own paths still work beside WDA: logs and the app list.
    step = "logs and apps";
    const simulatorLogs = await server.open(
      "ios",
      { op: "logs", udid, last: "1m", maxBytes: 1 << 20 },
      { timeoutMs: IOS_CHANNEL_MS.logs },
    );
    assert.ok((await collect(simulatorLogs.stream(0))).length > 0);
    const { apps } = await ask("ios.apps", { all: true });
    assert.ok(apps.some((app) => app.bundleId === "com.apple.mobilesafari"));
    assert.ok(!apps.some((app) => app.bundleId.includes("WebDriverAgent")));

    // A shutdown through the bridge ends the runner.
    step = "shutdown";
    await ask("ios.shutdown");
    await until(() => {
      try {
        process.kill(runner.pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 30_000);
    await ask("ios.delete");
    udid = null;
    passed = true;
  },
);
