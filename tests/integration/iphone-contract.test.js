import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bridgeHome,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { iosRouter } from "../../server/features/device-bridges/client/ios/ios-router.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import { readFrames } from "../../server/features/device-bridges/protocol/mjpeg.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";
import { until } from "../helpers/live-hub-subscriber.js";

// The device bridge's iPhone screen against a real iPhone, the Mac's Xcode, its
// keychain and usbmuxd: WebDriverAgent built from the pinned source for the
// owner's team, run by xcodebuild's test session, reached through usbmux
// forwards (which it checks listen on the Mac's loopback only). Opt-in only: it runs with AGENTPIER_IPHONE_CONTRACT=<the phone's
// hardware UDID> and AGENTPIER_IPHONE_CONTRACT_TEAM=<a paid team Xcode lists> on a
// Mac with the phone plugged in, unlocked, trusted and in Developer Mode, and is
// skipped everywhere else. The build needs the owner's desktop session (run it in
// Terminal there, or as a job of `launchctl bootstrap gui/<uid>`).
//
// It works in a bridge home of its own (a temp folder, removed afterwards with the
// build in it) and stops every test session it started, even when it fails. On
// the phone it installs and runs only AgentPier's runner app
// (dev.agentpier.wda.<team>.xctrunner), removes it once through `ios.forget` and
// installs it again, so the app stays as after any use. It never presses a button
// or types; it taps once, only on a spot of the home screen that holds no element
// (and not at all when another app is in front). What it measures is printed as
// diagnostics.
const udid = process.env.AGENTPIER_IPHONE_CONTRACT;
const team = process.env.AGENTPIER_IPHONE_CONTRACT_TEAM;
const skip =
  process.platform !== "darwin" || !udid || !team
    ? "needs macOS, AGENTPIER_IPHONE_CONTRACT=<udid> and AGENTPIER_IPHONE_CONTRACT_TEAM=<team>"
    : false;
const ms = (start) => Math.round(performance.now() - start);

// The elements of WDA's tree whose rect holds point (x, y) in points, containers
// of the whole screen aside.
function elementsAt(node, x, y, found = []) {
  const rect = node?.rect;
  const inside =
    rect &&
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height;
  if (inside && !["Application", "Window", "Other"].includes(node.type))
    found.push(node.type);
  for (const child of node?.children ?? []) elementsAt(child, x, y, found);
  return found;
}

// Whether `node` or an element below it is of `type`.
const hasType = (node, type) =>
  node?.type === type || (node?.children ?? []).some((child) => hasType(child, type));

test(
  "a real iPhone is read and operated through WebDriverAgent built for the owner's team",
  { skip, timeout: 20 * 60_000 },
  async (t) => {
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "iphone-contract-")),
    );
    const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "bridge") });
    writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", iosTeam: team });
    const env = { ...process.env };
    for (const name of [
      "AGENTPIER_DEVICE_BRIDGE_XCRUN",
      "AGENTPIER_DEVICE_BRIDGE_USBMUXD",
    ])
      delete env[name];
    const logs = [];
    const phones = await startIphones({
      home,
      env,
      platform: "darwin",
      pollMs: 2000,
      log: (line) => logs.push(line),
    });
    const { server, client } = muxPair({
      onOpen: (channel, message) => router.open(channel, message),
    });
    const router = iosRouter({
      simulators: { messages: {}, open: () => {} },
      iphones: phones,
    });
    for (const [type, handler] of Object.entries(router.messages))
      client.onMessage(type, handler);
    let list = [];
    server.onMessage("iphones", (message) => (list = message.list));
    server.onMessage("capabilities", () => {});
    let end;
    const ended = new Promise((resolve) => (end = resolve));
    // Runs after everything else, even when the test fails: the bridge stops (its
    // test sessions end), then the temp home goes.
    t.after(async () => {
      end();
      await phones.stop();
      server.close();
      client.close();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      fs.rmSync(dir, { recursive: true, force: true });
      t.diagnostic(`bridge log: ${JSON.stringify(logs)}`);
    });
    await phones.welcomed({ mux: client, ended });
    const ask = (type, fields = {}) =>
      server.request({ t: type, udid, ...fields }, { timeoutMs: 120_000 });
    await until(() => list.some((entry) => entry.udid === udid), 30_000);
    const phone = list.find((entry) => entry.udid === udid);
    assert.equal(phone.state, "ready", JSON.stringify(phone.state));
    assert.equal(phone.transport, "usb");
    assert.equal(phones.capabilities()["ios-device"].problem, null);

    // The build, with this phone as the destination.
    let start = performance.now();
    await ask("ios.prepare", { target: "iphone" });
    await until(
      () => ["ready", "failed"].includes(phones.capabilities()["ios-device"].wda.state),
      15 * 60_000,
    );
    const wda = phones.capabilities()["ios-device"].wda;
    assert.equal(wda.state, "ready", JSON.stringify(wda));
    t.diagnostic(`build (fetch + xcodebuild build-for-testing): ${ms(start)} ms`);

    // The runner's start: test session, forwards, /status, session.
    start = performance.now();
    const screen = await ask("ios.ui.screen");
    t.diagnostic(
      `runner start to first answer: ${ms(start)} ms, screen ${JSON.stringify(screen)}`,
    );
    assert.ok(screen.width > 0 && screen.scale >= 2);
    start = performance.now();
    await ask("ios.ui.screen");
    t.diagnostic(`ui.screen with the runner up: ${ms(start)} ms`);

    // The forwards listen on the Mac's loopback only, in the bridge's port range
    // (the bridge runs in this process).
    const listening = execFileSync(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(process.pid), "-iTCP", "-sTCP:LISTEN"],
      { encoding: "utf8" },
    );
    const forwards = listening.split("\n").filter((line) => /:477\d\d\b/.test(line));
    assert.ok(forwards.length >= 2, listening);
    for (const line of forwards) assert.match(line, /\b127\.0\.0\.1:477\d\d\b/, line);

    start = performance.now();
    const shot = await server.open(
      "ios",
      { op: "screenshot", udid },
      { timeoutMs: 120_000 },
    );
    const png = await collect(shot.stream(0));
    t.diagnostic(`screenshot: ${ms(start)} ms, ${png.length} bytes`);
    assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]);

    start = performance.now();
    const source = await server.open(
      "ios",
      { op: "source", udid },
      { timeoutMs: 120_000 },
    );
    const tree = JSON.parse(await collect(source.stream(0))).value;
    t.diagnostic(`source: ${ms(start)} ms`);
    assert.ok(tree && typeof tree === "object");

    // One tap, on an empty spot of the home screen only.
    const spot = { x: 220, y: 740 };
    // The home screen is the one with app icons (WDA names SpringBoard's root
    // " "); a spot there that no element holds is empty.
    const springboard = hasType(tree, "Icon");
    const hit = elementsAt(tree, spot.x, spot.y);
    if (springboard && hit.length === 0) {
      start = performance.now();
      await ask("ios.ui.tap", { x: spot.x * screen.scale, y: spot.y * screen.scale });
      t.diagnostic(`tap on an empty spot: ${ms(start)} ms`);
    } else
      t.diagnostic(
        `no tap: home screen ${springboard}, elements at the spot ${hit.join(",")}`,
      );

    // Video through the forward.
    const frames = [];
    const opened = await server.open(
      "ios",
      { op: "video", udid },
      { timeoutMs: 120_000 },
    );
    const videoStart = performance.now();
    let first = null;
    opened.stream(0).pipe(
      readFrames((frame) => {
        first ??= ms(videoStart);
        frames.push(frame.length);
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 6000));
    opened.close();
    const fps = (frames.length / 6).toFixed(1);
    const kb = Math.round(
      frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length) / 1024,
    );
    t.diagnostic(`video: ${fps} fps, first frame ${first} ms, about ${kb} KiB per frame`);
    assert.ok(frames.length > 30);

    // One test session of ours is noted for a bridge that starts again.
    const noted = JSON.parse(
      fs.readFileSync(
        path.join(path.dirname(home.config), "ios", "iphone-runners.json"),
        "utf8",
      ),
    ).runners;
    assert.equal(noted.length, 1);
    assert.equal(noted[0].udid, udid);

    // Forget removes the runner app; the next use installs it again.
    start = performance.now();
    assert.deepEqual(await ask("ios.forget"), { removed: true });
    t.diagnostic(`forget (end + uninstall): ${ms(start)} ms`);
    start = performance.now();
    await ask("ios.ui.screen");
    t.diagnostic(`runner start after forget (reinstall): ${ms(start)} ms`);
    assert.ok(
      logs.every((line) => !/\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(line)),
      "no address logged",
    );
  },
);
