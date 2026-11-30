import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { BlobCache } from "../../server/features/device-bridges/client/blob-cache.js";
import {
  bridgeHome,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { iosRouter } from "../../server/features/device-bridges/client/ios/ios-router.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";
import { zip } from "../helpers/fake-android-sdk.js";
import { IPHONE_UDID, TEAM, fakeXcode } from "../helpers/fake-xcode.js";

// What AgentPier may do with an iPhone on a bridge's Mac besides its screen: apps,
// files, crash reports and logs (client/ios/iphone-ops.js through
// client/ios/iphone-channels.js), driven by AgentPier's side of a mux pair through
// the one `ios.*` table (client/ios/ios-router.js). The fake devicectl answers in
// the captured schema (tests/fixtures/fake-devicectl.mjs); no real phone is reached.
const timeout = 60_000;
const APP = "com.example.Demo";
const RUNNER = "dev.agentpier.wda.abcde12345.xctrunner";
const DAY = 24 * 60 * 60_000;
const codeOf = (code) => (error) => error?.code === code;

async function bridgeMac(t, { phone = {}, apps = [], simulatorApps } = {}) {
  const fake = fakeXcode(t, {
    iphones: [{ udid: IPHONE_UDID, ...phone }],
    teams: [TEAM],
  });
  for (const app of apps) fake.iphoneApp(IPHONE_UDID, app);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "iphone-ops-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, ...fake.env };
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  writeConfig(home, {
    url: "http://127.0.0.1:1",
    name: "Mac",
    iosTeam: TEAM.id,
    ...(simulatorApps !== undefined && { simulatorApps }),
  });
  const cache = new BlobCache({ dir: path.join(home.cache, "blobs") });
  const logs = [];
  const log = (line) => logs.push(line);
  const ios = await startIos({ home, env, platform: "darwin", pollMs: 60_000, log });
  const phones = await startIphones({
    home,
    env,
    platform: "darwin",
    pollMs: 60_000,
    cache,
    log,
  });
  const router = iosRouter({ simulators: ios, iphones: phones });
  const { server, client } = muxPair({
    onOpen: (channel, message) => router.open(channel, message),
  });
  for (const [type, handler] of Object.entries(router.messages))
    client.onMessage(type, handler);
  let end;
  const ended = new Promise((resolve) => (end = resolve));
  await ios.welcomed({ mux: client, ended });
  await phones.welcomed({ mux: client, ended });
  t.after(async () => {
    end();
    await ios.stop();
    await phones.stop();
    server.close();
    client.close();
  });
  const blob = async (bytes) => {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await cache.write(sha256, bytes.length, Readable.from([bytes]));
    return sha256;
  };
  const ask = (type, fields) =>
    server.request({ t: type, udid: IPHONE_UDID, ...fields }, { timeoutMs: 30_000 });
  const channel = async (fields) => {
    const opened = await server.open("ios", { udid: IPHONE_UDID, ...fields });
    const [bytes, exit] = await Promise.all([collect(opened.stream(0)), opened.exit]);
    if (!opened.done) opened.close();
    await opened.closed;
    return { bytes, exit };
  };
  const runDir = path.join(home.cache, "ios-device-run");
  const list = () => {
    try {
      return fs.readdirSync(runDir);
    } catch {
      return [];
    }
  };
  // What is left in the run folder once the calls under way (a list read again
  // after a failure, whose answer file exists while it runs) are over.
  const leftovers = async () => {
    for (const end = Date.now() + 3000; Date.now() < end;) {
      if (!list().some((name) => name.startsWith("devicectl-"))) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return list();
  };
  // The devicectl commands so far, as their words before the options.
  const commands = () =>
    fake.devicectlCalls().map((argv) => argv.filter((arg) => !arg.startsWith("-")));
  return { fake, phones, ask, channel, blob, logs, leftovers, commands, home };
}

// An app bundle zip as app-package.js sends it: `<name>/Info.plist` and more.
const appZip = ({
  platforms = ["iPhoneOS"],
  bundleId = APP,
  name = "Demo.app",
  profile = true,
} = {}) =>
  zip([
    {
      name: `${name}/Info.plist`,
      content: JSON.stringify({
        CFBundleIdentifier: bundleId,
        CFBundleName: "Demo",
        CFBundleExecutable: "Demo",
        CFBundleSupportedPlatforms: platforms,
      }),
      mode: 0o644,
    },
    { name: `${name}/Demo`, content: "binary", mode: 0o755 },
    ...(profile
      ? [{ name: `${name}/embedded.mobileprovision`, content: "profile", mode: 0o644 }]
      : []),
  ]);

test(
  "apps lists developer apps, all apps with all, and never AgentPier's runner",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      apps: [
        { bundleId: APP, name: "Demo" },
        { bundleId: RUNNER, name: "WebDriverAgentRunner-Runner" },
        { bundleId: "com.example.store", name: "Store App", developer: false },
        { bundleId: "com.apple.mobilesafari", name: "Safari", system: true },
      ],
    });
    assert.deepEqual(await mac.ask("ios.apps", {}), {
      apps: [{ bundleId: APP, name: "Demo", type: "user" }],
    });
    assert.deepEqual(await mac.ask("ios.apps", { all: true }), {
      apps: [
        { bundleId: APP, name: "Demo", type: "user" },
        { bundleId: "com.apple.mobilesafari", name: "Safari", type: "system" },
        { bundleId: "com.example.store", name: "Store App", type: "user" },
      ],
    });
  },
);

test(
  "a simulator .app is refused DEVICE_APP_WRONG_PLATFORM and nothing is installed",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const blob = await mac.blob(await appZip({ platforms: ["iPhoneSimulator"] }));
    await assert.rejects(
      mac.ask("ios.install", { blob }),
      (error) =>
        error.code === "DEVICE_APP_WRONG_PLATFORM" && error.detail === "iPhoneSimulator",
    );
    assert.ok(!mac.commands().some((words) => words.join(" ") === "device install app"));
    assert.deepEqual(await mac.leftovers(), []);
  },
);

test(
  "an app without embedded.mobileprovision is refused DEVICE_APP_NOT_SIGNED_FOR_DEVICE",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const blob = await mac.blob(await appZip({ profile: false }));
    await assert.rejects(
      mac.ask("ios.install", { blob }),
      (error) =>
        error.code === "DEVICE_APP_NOT_SIGNED_FOR_DEVICE" && error.detail === "unsigned",
    );
    assert.ok(!mac.commands().some((words) => words.join(" ") === "device install app"));
  },
);

test(
  "a devicectl signing error maps to DEVICE_APP_NOT_SIGNED_FOR_DEVICE and the unpacked folder is gone",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.fake.behave({
      devicectl: {
        fail: {
          "device install app": {
            domain: "com.apple.dt.CoreDeviceError",
            code: 3002,
            description: "Failed to install the app on the device.",
            underlying: {
              domain: "MIInstallerErrorDomain",
              code: 13,
              description:
                "Failed to verify code signature of /private/var/installd/Demo.app : 0xe8008015 (A valid provisioning profile for this executable was not found.)",
            },
          },
        },
      },
    });
    const blob = await mac.blob(await appZip());
    await assert.rejects(
      mac.ask("ios.install", { blob }),
      (error) =>
        error.code === "DEVICE_APP_NOT_SIGNED_FOR_DEVICE" &&
        // Only the domain and code reach AgentPier, never devicectl's words.
        error.detail === "com.apple.dt.CoreDeviceError 3002",
    );
    assert.deepEqual(await mac.leftovers(), []);
    // Another failure keeps the plain devicectl code.
    mac.fake.behave({
      devicectl: { fail: { "device install app": { code: 3002 } } },
    });
    await assert.rejects(
      mac.ask("ios.install", { blob }),
      codeOf("DEVICE_IPHONE_FAILED"),
    );
    assert.deepEqual(await mac.leftovers(), []);
  },
);

test(
  "a signed iphoneos app installs, also while simulator apps are off, and is listed",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { simulatorApps: false });
    const blob = await mac.blob(await appZip());
    assert.deepEqual(await mac.ask("ios.install", { blob }), { bundleId: APP });
    assert.deepEqual((await mac.ask("ios.apps", {})).apps, [
      { bundleId: APP, name: "Demo", type: "user" },
    ]);
    assert.deepEqual(await mac.leftovers(), []);
    // The runner's bundle id is no app AgentPier may install.
    const runner = await mac.blob(await appZip({ bundleId: RUNNER }));
    await assert.rejects(
      mac.ask("ios.install", { blob: runner }),
      codeOf("DEVICE_APP_INVALID"),
    );
  },
);

test(
  "launch then terminate finds the pid by bundle and terminates it",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { apps: [{ bundleId: APP, name: "Demo" }] });
    const { pid } = await mac.ask("ios.launch", { bundleId: APP });
    assert.ok(Number.isSafeInteger(pid), String(pid));
    assert.equal(mac.fake.phone(IPHONE_UDID).running[APP], pid);
    assert.deepEqual(await mac.ask("ios.terminate", { bundleId: APP }), {
      stopped: true,
    });
    assert.equal(mac.fake.phone(IPHONE_UDID).running[APP], undefined);
    const terminated = mac.fake.devicectlCalls().find((argv) => argv[2] === "terminate");
    assert.deepEqual(terminated.slice(3), ["-d", IPHONE_UDID, "--pid", String(pid)]);
    // Nothing runs any more.
    assert.deepEqual(await mac.ask("ios.terminate", { bundleId: APP }), {
      stopped: false,
    });
    await assert.rejects(
      mac.ask("ios.launch", { bundleId: "com.example.gone" }),
      codeOf("DEVICE_APP_NOT_INSTALLED"),
    );
    await assert.rejects(
      mac.ask("ios.terminate", { bundleId: "com.example.gone" }),
      codeOf("DEVICE_APP_NOT_INSTALLED"),
    );
  },
);

test(
  "a locked iPhone launches nothing and answers DEVICE_LOCKED",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      phone: { locked: true },
      apps: [{ bundleId: APP, name: "Demo" }],
    });
    await assert.rejects(
      mac.ask("ios.launch", { bundleId: APP }),
      codeOf("DEVICE_LOCKED"),
    );
    await assert.rejects(
      mac.ask("ios.openurl", { url: "https://example.com/" }),
      codeOf("DEVICE_LOCKED"),
    );
    assert.ok(
      !mac.commands().some((words) => words.join(" ") === "device process launch"),
    );
  },
);

test(
  "the runner bundle id is refused for launch, terminate and the files",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { apps: [{ bundleId: RUNNER, name: "Runner" }] });
    for (const bundleId of [RUNNER, RUNNER.toUpperCase(), "dev.agentpier.wda.other"]) {
      await assert.rejects(
        mac.ask("ios.launch", { bundleId }),
        codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
      );
      await assert.rejects(
        mac.ask("ios.terminate", { bundleId }),
        codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
      );
    }
    await assert.rejects(
      mac.channel({ op: "pull", bundleId: RUNNER, path: "a", maxBytes: 10 }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
    assert.deepEqual(
      mac.commands().filter((words) => words[0] === "device" && words[1] !== "info"),
      [],
    );
  },
);

test(
  "open_url https with the driver down launches Safari with the payload url",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    assert.deepEqual(
      await mac.ask("ios.openurl", { url: "https://example.com/a?b=1" }),
      {},
    );
    assert.deepEqual(mac.fake.phone(IPHONE_UDID).urls, ["https://example.com/a?b=1"]);
    const launch = mac.fake.devicectlCalls().find((argv) => argv[2] === "launch");
    assert.deepEqual(launch.slice(3), [
      "-d",
      IPHONE_UDID,
      "--payload-url",
      "https://example.com/a?b=1",
      "com.apple.mobilesafari",
    ]);
    // An app's own scheme needs the UI driver.
    await assert.rejects(
      mac.ask("ios.openurl", { url: "demo://open" }),
      codeOf("DEVICE_IPHONE_DRIVER_NOT_READY"),
    );
    await assert.rejects(
      mac.ask("ios.openurl", { url: "file:///etc/passwd" }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
  },
);

test(
  "push into Documents reaches the app's container; a path with .. or a leading - segment is refused before devicectl runs",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { apps: [{ bundleId: APP, name: "Demo" }] });
    const blob = await mac.blob(Buffer.from("seed data"));
    assert.deepEqual(
      await mac.ask("ios.push", { bundleId: APP, path: "/Documents/seed.json", blob }),
      { bytes: 9 },
    );
    assert.equal(
      fs.readFileSync(
        path.join(mac.fake.container(IPHONE_UDID, APP), "Documents", "seed.json"),
        "utf8",
      ),
      "seed data",
    );
    const copy = mac.fake.devicectlCalls().find((argv) => argv[1] === "copy");
    assert.deepEqual(copy.slice(2, 4), ["to", "-d"]);
    assert.deepEqual(copy.slice(5, 9), [
      "--domain-type",
      "appDataContainer",
      "--domain-identifier",
      APP,
    ]);
    assert.equal(copy.at(-1), "Documents/seed.json");
    const before = mac.fake.devicectlCalls().length;
    for (const bad of [
      "../x",
      "Documents/../../x",
      "-rf",
      "Documents/--source",
      "a\nb",
      "Documents/",
      "",
      "x".repeat(1025),
    ])
      await assert.rejects(
        mac.ask("ios.push", { bundleId: APP, path: bad, blob }),
        codeOf("DEVICE_CONTAINER_PATH_INVALID"),
        JSON.stringify(bad),
      );
    assert.equal(mac.fake.devicectlCalls().length, before);
  },
);

test(
  "an App Store app's container answers DEVICE_APP_CONTAINER_UNAVAILABLE, a missing app DEVICE_APP_NOT_INSTALLED",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      apps: [{ bundleId: "com.example.store", name: "Store", developer: false }],
    });
    const blob = await mac.blob(Buffer.from("x"));
    await assert.rejects(
      mac.ask("ios.push", { bundleId: "com.example.store", path: "Documents/a", blob }),
      codeOf("DEVICE_APP_CONTAINER_UNAVAILABLE"),
    );
    await assert.rejects(
      mac.channel({
        op: "pull",
        bundleId: "com.example.store",
        path: "Documents/a",
        maxBytes: 100,
      }),
      codeOf("DEVICE_APP_CONTAINER_UNAVAILABLE"),
    );
    await assert.rejects(
      mac.ask("ios.push", { bundleId: "com.example.gone", path: "a", blob }),
      codeOf("DEVICE_APP_NOT_INSTALLED"),
    );
    assert.deepEqual(await mac.leftovers(), []);
  },
);

test(
  "pull reads a file, refuses a link, closes DEVICE_FILE_TOO_LARGE over maxBytes and leaves nothing behind",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { apps: [{ bundleId: APP, name: "Demo" }] });
    const container = mac.fake.container(IPHONE_UDID, APP);
    fs.mkdirSync(path.join(container, "Documents"), { recursive: true });
    fs.writeFileSync(path.join(container, "Documents", "out.txt"), "hello phone");
    fs.symlinkSync("/etc/hosts", path.join(container, "Documents", "link.txt"));
    const pulled = await mac.channel({
      op: "pull",
      bundleId: APP,
      path: "Documents/out.txt",
      maxBytes: 100,
    });
    assert.equal(pulled.bytes.toString(), "hello phone");
    assert.equal(pulled.exit.code, 0);
    await assert.rejects(
      mac.channel({
        op: "pull",
        bundleId: APP,
        path: "Documents/link.txt",
        maxBytes: 100,
      }),
      codeOf("DEVICE_CONTAINER_PATH_INVALID"),
    );
    await assert.rejects(
      mac.channel({ op: "pull", bundleId: APP, path: "Documents/out.txt", maxBytes: 5 }),
      codeOf("DEVICE_FILE_TOO_LARGE"),
    );
    await assert.rejects(
      mac.channel({ op: "pull", bundleId: APP, path: "Documents/none.txt", maxBytes: 5 }),
      codeOf("DEVICE_FILE_NOT_FOUND"),
    );
    // A folder that is not there: devicectl's missing-file error.
    await assert.rejects(
      mac.channel({ op: "pull", bundleId: APP, path: "Nowhere/x.txt", maxBytes: 5 }),
      codeOf("DEVICE_FILE_NOT_FOUND"),
    );
    // The link, too large and missing were told before anything was copied.
    const copies = mac.fake.devicectlCalls().filter((argv) => argv[1] === "copy");
    assert.deepEqual(
      copies.map((argv) => argv[argv.indexOf("--source") + 1]),
      ["Documents/out.txt"],
    );
    // Any other failure of the copy stays devicectl's.
    mac.fake.behave({ devicectl: { fail: { "device copy from": { code: 1001 } } } });
    await assert.rejects(
      mac.channel({
        op: "pull",
        bundleId: APP,
        path: "Documents/out.txt",
        maxBytes: 100,
      }),
      codeOf("DEVICE_IPHONE_FAILED"),
    );
    assert.deepEqual(await mac.leftovers(), []);
  },
);

test(
  "crashes with bundleId returns only that app's reports, newest first, and leaves no copies",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const header = (bundleID, bugType = "309") =>
      JSON.stringify({ app_name: "Demo", bundleID, bug_type: bugType });
    const at = (ms) => new Date(Date.now() - ms).toISOString();
    const crashes = [
      {
        path: "Retired/Demo-old.ips",
        modified: at(2 * DAY),
        text: `${header(APP)}\n{"a":1}`,
      },
      { path: "Demo-new.ips", modified: at(60_000), text: `${header(APP)}\n{"b":2}` },
      {
        path: "Retired/Other-1.ips",
        modified: at(DAY),
        text: `${header("com.example.other")}\n{}`,
      },
      // Too old, a watch's report, a link, and no app crash.
      {
        path: "Retired/Demo-ancient.ips",
        modified: at(9 * DAY),
        text: `${header(APP)}\n{}`,
      },
      {
        path: "ProxiedDevice-11111111-2222-4333-8444-555555555555/Demo-watch.ips",
        modified: at(DAY),
        text: `${header(APP)}\n{}`,
      },
      { path: "Retired/Demo-link.ips", modified: at(DAY), text: "", link: true },
      {
        path: "JetsamEvent-1.ips",
        modified: at(DAY),
        bugType: "298",
        text: `${header(APP, "298")}\n{}`,
      },
    ];
    for (const crash of crashes) mac.fake.crash(IPHONE_UDID, crash);
    const { bytes, exit } = await mac.channel({
      op: "crashes",
      bundleId: APP,
      count: 5,
      maxBytes: 1 << 20,
    });
    assert.equal(exit.code, 0);
    const reports = bytes
      .toString()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      reports.map((report) => report.name),
      ["Demo-new.ips", "Demo-old.ips"],
    );
    assert.equal(reports[0].text, `${header(APP)}\n{"b":2}`);
    assert.equal(reports[0].modifiedAt, crashes[1].modified);
    assert.equal(reports[0].truncated, false);
    // Copied one at a time: never the watch's, the link, the old or the other kind.
    const copied = mac.fake
      .devicectlCalls()
      .filter((argv) => argv[1] === "copy")
      .map((argv) => argv[argv.indexOf("--source") + 1]);
    assert.deepEqual(copied, [
      "Demo-new.ips",
      "Retired/Other-1.ips",
      "Retired/Demo-old.ips",
    ]);
    assert.deepEqual(await mac.leftovers(), []);
    // Without a bundle id: every app's crash, at most count.
    const all = await mac.channel({ op: "crashes", count: 2, maxBytes: 1 << 20 });
    assert.equal(all.bytes.toString().trim().split("\n").length, 2);
  },
);

test(
  "a launched app's console lines are returned for its bundle id; an app not launched has none",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      apps: [
        { bundleId: APP, name: "Demo", console: "booting\nready to serve\n" },
        { bundleId: "com.example.quiet", name: "Quiet" },
      ],
    });
    assert.deepEqual(
      (await mac.channel({ op: "logs", bundleId: APP, maxBytes: 4096 })).bytes.length,
      0,
    );
    await mac.ask("ios.launch", { bundleId: APP });
    // The launch ran with the console attached and the activity mode for os_log.
    const launch = mac.fake.devicectlCalls().find((argv) => argv[2] === "launch");
    assert.ok(launch.includes("--console"), launch.join(" "));
    assert.ok(launch.includes("--terminate-existing"), launch.join(" "));
    assert.equal(
      launch[launch.indexOf("--environment-variables") + 1],
      JSON.stringify({ OS_ACTIVITY_DT_MODE: "enable" }),
    );
    let text = "";
    for (const end = Date.now() + 10_000; !text.includes("ready to serve");) {
      assert.ok(Date.now() < end, "the console lines did not arrive");
      await new Promise((resolve) => setTimeout(resolve, 50));
      text = (
        await mac.channel({ op: "logs", bundleId: APP, maxBytes: 4096 })
      ).bytes.toString();
    }
    assert.equal(text, `${APP}: booting\n${APP}: ready to serve\n`);
    // All apps without a bundle id; another app's is empty.
    const all = await mac.channel({ op: "logs", maxBytes: 4096 });
    assert.equal(all.bytes.toString(), text);
    const quiet = await mac.channel({
      op: "logs",
      bundleId: "com.example.quiet",
      maxBytes: 4096,
    });
    assert.equal(quiet.bytes.length, 0);
    // Only the last maxBytes.
    const tail = await mac.channel({ op: "logs", bundleId: APP, maxBytes: 20 });
    assert.ok(tail.bytes.length <= 20);
    // The app ends: its console child ends with it, the lines stay.
    await mac.ask("ios.terminate", { bundleId: APP });
    const after = await mac.channel({ op: "logs", bundleId: APP, maxBytes: 4096 });
    assert.equal(after.bytes.toString(), text);
  },
);

test(
  "an unplugged phone answers DEVICE_IPHONE_DISCONNECTED and one with Developer Mode off its own code",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, { apps: [{ bundleId: APP, name: "Demo" }] });
    mac.fake.unplug(IPHONE_UDID);
    await assert.rejects(mac.ask("ios.apps", {}), codeOf("DEVICE_IPHONE_DISCONNECTED"));
    await assert.rejects(
      mac.channel({ op: "crashes", count: 5, maxBytes: 1000 }),
      codeOf("DEVICE_IPHONE_DISCONNECTED"),
    );
    mac.fake.iphone({ udid: IPHONE_UDID, transport: "wired", developerMode: false });
    await assert.rejects(
      mac.ask("ios.launch", { bundleId: APP }),
      codeOf("DEVICE_IPHONE_DEVELOPER_MODE_OFF"),
    );
    // Lifecycle stays refused for an iPhone, and an unknown request too.
    await assert.rejects(mac.ask("ios.erase", {}), codeOf("DEVICE_NOT_SUPPORTED"));
  },
);

test(
  "ios.forget drops the console lines of the apps AgentPier launched on that phone",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      apps: [{ bundleId: APP, name: "Demo", console: "booting\n" }],
    });
    await mac.ask("ios.launch", { bundleId: APP });
    for (const end = Date.now() + 10_000; ;) {
      const text = (await mac.channel({ op: "logs", maxBytes: 4096 })).bytes.toString();
      if (text.includes("booting")) break;
      assert.ok(Date.now() < end, "the console lines did not arrive");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.deepEqual(await mac.ask("ios.forget"), { removed: true });
    assert.equal((await mac.channel({ op: "logs", maxBytes: 4096 })).bytes.length, 0);
  },
);
