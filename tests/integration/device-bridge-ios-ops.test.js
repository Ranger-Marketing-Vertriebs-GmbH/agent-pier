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
  readConfig,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";
import { zip } from "../helpers/fake-android-sdk.js";
import { fakePng, fakeXcode, IOS_RUNTIME, IPHONE_17 } from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";

// The simulators of a bridge on a Mac (client/ios/), driven by AgentPier's side of
// a mux pair, with the fake Xcode behind it (tests/fixtures/fake-xcrun.mjs): its
// own simulator set in a temp folder, never the owner's.
const timeout = 60_000;
const APP = "com.example.Demo";

async function bridgeMac(
  t,
  { simulators = [], booted = true, apps = true, freeBytes, xcode, recheckMs } = {},
) {
  const fake = fakeXcode(t, xcode ? { xcode } : {});
  const found = fake.simulator({
    name: "Owner's iPhone",
    state: booted ? "Booted" : "Shutdown",
  });
  for (const entry of simulators) fake.simulator(entry);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-bridge-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: dir, ...fake.env };
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  // Whether the owner allows simulator apps on the Mac (on unless turned off).
  writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", simulatorApps: apps });
  const logs = [];
  const ios = await startIos({
    home,
    env,
    platform: "darwin",
    pollMs: 60_000,
    ...(freeBytes && { freeBytes }),
    ...(recheckMs && { recheckMs }),
    log: (line) => logs.push(line),
  });
  const lists = [];
  const told = [];
  const { server, client } = muxPair({
    onOpen: (channel, message) => ios.open(channel, message),
  });
  for (const [type, handler] of Object.entries(ios.messages))
    client.onMessage(type, handler);
  server.onMessage("simulators", (message) => lists.push(message.list));
  server.onMessage("capabilities", (message) =>
    told.push(message.capabilities["ios-simulator"]),
  );
  let end;
  const ended = new Promise((resolve) => (end = resolve));
  await ios.welcomed({ mux: client, ended });
  t.after(async () => {
    end();
    await ios.stop();
    server.close();
    client.close();
  });
  const cache = new BlobCache({ dir: path.join(home.cache, "blobs") });
  const blob = async (bytes) => {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await cache.write(sha256, bytes.length, Readable.from([bytes]));
    return sha256;
  };
  const ask = (t, fields, timeoutMs = 30_000) =>
    server.request({ t, ...fields }, { timeoutMs });
  const channel = async (fields) => {
    const opened = await server.open("ios", fields);
    const [bytes, exit] = await Promise.all([collect(opened.stream(0)), opened.exit]);
    // Done with it, as AgentPier is: the bridge counts its open channels.
    if (!opened.done) opened.close();
    await opened.closed;
    return { bytes, exit };
  };
  const createdFile = path.join(path.dirname(home.config), "ios", "created.json");
  const created = () => {
    try {
      return JSON.parse(fs.readFileSync(createdFile, "utf8")).udids;
    } catch {
      return [];
    }
  };
  const consent = (value) =>
    writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac", simulatorApps: value });
  return {
    fake,
    ios,
    found,
    server,
    lists,
    told,
    ask,
    channel,
    blob,
    created,
    home,
    logs,
    consent,
  };
}

const codeOf = (code) => (error) => error?.code === code;
const appZip = (platforms, { name = "Demo.app", extra = [] } = {}) =>
  zip([
    {
      name: `${name}/Info.plist`,
      content: JSON.stringify({
        CFBundleIdentifier: APP,
        CFBundleName: "Demo",
        CFBundleExecutable: "Demo",
        CFBundleSupportedPlatforms: platforms,
      }),
      mode: 0o644,
    },
    { name: `${name}/Demo`, content: "binary", mode: 0o755 },
    ...extra,
  ]);

test(
  "the capability names the fake Xcode and the found simulators reach AgentPier",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const capability = mac.ios.capabilities()["ios-simulator"];
    assert.deepEqual(capability.xcode, { version: "26.6", build: "17F113" });
    assert.equal(capability.problem, null);
    assert.deepEqual(capability.wda, {
      version: "16.15.3",
      state: "absent",
      problem: null,
    });
    assert.equal(capability.runtimes[0].id, IOS_RUNTIME);
    await until(() => mac.lists.length > 0, 10_000);
    assert.deepEqual(
      mac.lists
        .at(-1)
        .map((entry) => [entry.udid, entry.name, entry.state, entry.created]),
      [[mac.found, "Owner's iPhone", "booted", false]],
    );
    // Every simctl call went to the fake's own set.
    assert.ok(mac.fake.calls().filter((call) => call.argv[0] === "simctl").length > 0);
    assert.ok(
      mac.fake
        .calls()
        .filter((call) => call.argv[0] === "simctl")
        .every((call) => call.argv[1] === "--set" && call.argv[2] === mac.fake.set),
    );
  },
);

test(
  "erase and delete of a simulator the bridge did not create are refused DEVICE_SIMULATOR_NOT_OWNED and the fake records no erase or delete",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    for (const op of ["ios.erase", "ios.delete"])
      await assert.rejects(
        mac.ask(op, { udid: mac.found }),
        codeOf("DEVICE_SIMULATOR_NOT_OWNED"),
      );
    assert.ok(
      !mac.fake
        .simctlCalls()
        .some((args) => ["erase", "delete", "shutdown"].includes(args[0])),
    );
    assert.ok(mac.fake.device(mac.found));
    // It may be shut down and booted, as the owner's own.
    await mac.ask("ios.shutdown", { udid: mac.found });
    assert.equal(mac.fake.device(mac.found).state, "Shutdown");
    await mac.ask("ios.boot", { udid: mac.found });
    assert.equal(mac.fake.device(mac.found).state, "Booted");
    await until(() => mac.lists.at(-1)?.[0]?.state === "booted", 10_000);
  },
);

test(
  "create then delete keeps created.json in step, and the udid is written before the answer",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    // The refresh after the create is slow: the udid is on disk before the answer.
    mac.fake.behave({ delayMs: { list: 1500 } });
    let answered = false;
    const asked = mac
      .ask("ios.create", {
        name: "AgentPier 1",
        deviceType: IPHONE_17,
        runtime: IOS_RUNTIME,
      })
      .then((answer) => ((answered = true), answer));
    await until(() => mac.created().length === 1, 10_000);
    assert.equal(answered, false);
    const { udid } = await asked;
    mac.fake.behave({});
    assert.deepEqual(mac.created(), [udid]);
    assert.equal(mac.fake.device(udid).name, "AgentPier 1");
    await until(
      () => mac.lists.at(-1)?.some((entry) => entry.udid === udid && entry.created),
      10_000,
    );
    // Its own: it boots, erases (shut down first, left shut down) and deletes.
    await mac.ask("ios.boot", { udid });
    await mac.ask("ios.erase", { udid });
    assert.equal(mac.fake.device(udid).state, "Shutdown");
    await mac.ask("ios.delete", { udid });
    assert.equal(mac.fake.device(udid), null);
    assert.deepEqual(mac.created(), []);
    // Then it is gone for every operation.
    await assert.rejects(
      mac.ask("ios.boot", { udid }),
      codeOf("DEVICE_SIMULATOR_MISSING"),
    );
  },
);

test("screenshot streams a PNG on stream 0", { timeout }, async (t) => {
  const mac = await bridgeMac(t);
  const { bytes, exit } = await mac.channel({
    op: "screenshot",
    udid: mac.found,
    type: "png",
  });
  assert.deepEqual(bytes, fakePng(mac.found));
  assert.equal(exit.code, 0);
  // The picture went through a file of the bridge's run folder (Xcode 26's simctl
  // writes `-` as a file of that name), which is gone again.
  const shot = mac.fake.simctlCalls().find((call) => call[0] === "io");
  assert.ok(shot.at(-1).startsWith(path.join(mac.home.cache, "ios-run", "shot-")));
  assert.deepEqual(fs.readdirSync(path.join(mac.home.cache, "ios-run")), []);
  // A simulator shut down since the last poll: the channel closes with the reason.
  mac.fake.setState(mac.found, "Shutdown");
  await assert.rejects(
    mac.channel({ op: "screenshot", udid: mac.found }),
    codeOf("DEVICE_NOT_RUNNING"),
  );
  // Once the bridge knows, the open itself is refused.
  await assert.rejects(
    mac.server.open("ios", { op: "screenshot", udid: mac.found }),
    codeOf("DEVICE_NOT_RUNNING"),
  );
});

test(
  "apps, launch, terminate and openurl run on a booted simulator",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.fake.addApp(mac.found, {
      CFBundleIdentifier: APP,
      CFBundleDisplayName: "Demo",
      CFBundleExecutable: "Demo",
    });
    mac.fake.addApp(mac.found, {
      CFBundleIdentifier: "com.apple.mobilesafari",
      CFBundleDisplayName: "Safari",
      ApplicationType: "System",
    });
    assert.deepEqual((await mac.ask("ios.apps", { udid: mac.found })).apps, [
      { bundleId: APP, name: "Demo", type: "user", executable: "Demo" },
    ]);
    assert.equal(
      (await mac.ask("ios.apps", { udid: mac.found, all: true })).apps.length,
      2,
    );
    const { pid } = await mac.ask("ios.launch", { udid: mac.found, bundleId: APP });
    assert.ok(Number.isInteger(pid));
    assert.ok(
      mac.fake
        .simctlCalls()
        .some(
          (args) => args[0] === "launch" && args.includes("--terminate-running-process"),
        ),
    );
    assert.deepEqual(await mac.ask("ios.terminate", { udid: mac.found, bundleId: APP }), {
      stopped: true,
    });
    assert.deepEqual(await mac.ask("ios.terminate", { udid: mac.found, bundleId: APP }), {
      stopped: false,
    });
    await assert.rejects(
      mac.ask("ios.launch", { udid: mac.found, bundleId: "com.example.None" }),
      codeOf("DEVICE_APP_NOT_INSTALLED"),
    );
    await mac.ask("ios.openurl", { udid: mac.found, url: "https://example.com/a" });
    assert.deepEqual(mac.fake.urls(mac.found), ["https://example.com/a"]);
  },
);

test(
  "a simulator that shuts down outside AgentPier answers DEVICE_NOT_RUNNING",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.fake.addApp(mac.found, { CFBundleIdentifier: APP, CFBundleExecutable: "Demo" });
    // The tracker still says booted; simctl fails, and the fresh state tells why.
    mac.fake.setState(mac.found, "Shutdown");
    await assert.rejects(
      mac.ask("ios.launch", { udid: mac.found, bundleId: APP }),
      codeOf("DEVICE_NOT_RUNNING"),
    );
  },
);

test(
  "install unpacks a simulator app and names its bundle id; an iPhone build or a zip without one .app installs nothing",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const good = await mac.blob(await appZip(["iPhoneSimulator"]));
    assert.deepEqual(await mac.ask("ios.install", { udid: mac.found, blob: good }), {
      bundleId: APP,
    });
    assert.equal(mac.fake.apps(mac.found)[APP].installedFrom, "Demo.app");

    const device = await mac.blob(await appZip(["iPhoneOS"], { name: "Phone.app" }));
    await assert.rejects(
      mac.ask("ios.install", { udid: mac.found, blob: device }),
      (error) =>
        error.code === "DEVICE_APP_WRONG_PLATFORM" && error.detail === "iPhoneOS",
    );
    const two = await mac.blob(
      await zip([
        { name: "One.app/Info.plist", content: "{}", mode: 0o644 },
        { name: "Two.app/Info.plist", content: "{}", mode: 0o644 },
      ]),
    );
    await assert.rejects(
      mac.ask("ios.install", { udid: mac.found, blob: two }),
      codeOf("DEVICE_APP_INVALID"),
    );
    const notApp = await mac.blob(
      await zip([{ name: "Folder/Info.plist", content: "{}", mode: 0o644 }]),
    );
    await assert.rejects(
      mac.ask("ios.install", { udid: mac.found, blob: notApp }),
      codeOf("DEVICE_APP_INVALID"),
    );
    await assert.rejects(
      mac.ask("ios.install", { udid: mac.found, blob: "0".repeat(64) }),
      codeOf("DEVICE_BRIDGE_BLOB_MISSING"),
    );
    // Only the simulator build was installed, and no unpacked app is left.
    assert.deepEqual(
      mac.fake.simctlCalls().filter((args) => args[0] === "install").length,
      1,
    );
    assert.deepEqual(fs.readdirSync(path.join(mac.home.cache, "ios-run")), []);
  },
);

test(
  "push into Documents lands in the data container; a path with .. or through a link is refused DEVICE_CONTAINER_PATH_INVALID",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.fake.addApp(mac.found, { CFBundleIdentifier: APP, CFBundleExecutable: "Demo" });
    const sha = await mac.blob(Buffer.from("the notes"));
    assert.deepEqual(
      await mac.ask("ios.push", {
        udid: mac.found,
        bundleId: APP,
        path: "Documents/notes.txt",
        blob: sha,
      }),
      { bytes: 9 },
    );
    const answer = await mac.fake.calls();
    assert.ok(answer.length);
    const container = fs
      .readdirSync(
        path.join(
          mac.fake.device(mac.found).dataPath,
          "Containers",
          "Data",
          "Application",
        ),
      )
      .map((name) =>
        path.join(
          mac.fake.device(mac.found).dataPath,
          "Containers",
          "Data",
          "Application",
          name,
        ),
      )[0];
    assert.equal(
      fs.readFileSync(path.join(container, "Documents", "notes.txt"), "utf8"),
      "the notes",
    );

    const elsewhere = path.join(mac.fake.dir, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(container, "Linked"));
    for (const devicePath of ["../../x.txt", "Documents/../../../x.txt", "Linked/x.txt"])
      await assert.rejects(
        mac.ask("ios.push", {
          udid: mac.found,
          bundleId: APP,
          path: devicePath,
          blob: sha,
        }),
        codeOf("DEVICE_CONTAINER_PATH_INVALID"),
        devicePath,
      );
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    await assert.rejects(
      mac.ask("ios.push", {
        udid: mac.found,
        bundleId: "com.example.None",
        path: "Documents/x",
        blob: sha,
      }),
      codeOf("DEVICE_APP_NOT_INSTALLED"),
    );

    // Pull: the file back, and one over the limit is refused.
    const pulled = await mac.channel({
      op: "pull",
      udid: mac.found,
      bundleId: APP,
      path: "/Documents/notes.txt",
      maxBytes: 100,
    });
    assert.equal(pulled.bytes.toString(), "the notes");
    assert.equal(pulled.exit.code, 0);
  },
);

test(
  "pull of a file larger than maxBytes closes with DEVICE_FILE_TOO_LARGE",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.fake.addApp(mac.found, { CFBundleIdentifier: APP, CFBundleExecutable: "Demo" });
    await mac.ask("ios.push", {
      udid: mac.found,
      bundleId: APP,
      path: "Documents/big.bin",
      blob: await mac.blob(Buffer.alloc(5000, 7)),
    });
    await assert.rejects(
      mac.channel({
        op: "pull",
        udid: mac.found,
        bundleId: APP,
        path: "Documents/big.bin",
        maxBytes: 4999,
      }),
      codeOf("DEVICE_FILE_TOO_LARGE"),
    );
    await assert.rejects(
      mac.channel({
        op: "pull",
        udid: mac.found,
        bundleId: APP,
        path: "Documents/none",
        maxBytes: 10,
      }),
      codeOf("DEVICE_FILE_NOT_FOUND"),
    );
  },
);

test(
  "logs pass the checked predicate and level to log show and keep the last maxBytes; one outside the grammar is refused",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.fake.logs(mac.found, "line one\nline two\nline three\n");
    const predicate =
      'process == "Demo" AND (messageType == error OR messageType == fault)';
    const all = await mac.channel({
      op: "logs",
      udid: mac.found,
      predicate,
      last: "15m",
      maxBytes: 1000,
    });
    assert.equal(all.bytes.toString(), "line one\nline two\nline three\n");
    const spawned = mac.fake.simctlCalls().find((args) => args[0] === "spawn");
    assert.deepEqual(spawned, [
      "spawn",
      mac.found,
      "log",
      "show",
      "--style",
      "compact",
      "--last",
      "15m",
      "--predicate",
      predicate,
    ]);
    // The newest lines count: the last maxBytes are kept, not the first.
    const cut = await mac.channel({ op: "logs", udid: mac.found, maxBytes: 12 });
    assert.equal(cut.bytes.toString(), "\nline three\n");
    assert.equal(cut.exit.code, 0);
    // A level is one of three words, mapped to log show's own flags.
    await mac.channel({ op: "logs", udid: mac.found, level: "info", maxBytes: 100 });
    await mac.channel({ op: "logs", udid: mac.found, level: "debug", maxBytes: 100 });
    const flags = mac.fake
      .simctlCalls()
      .filter((args) => args[0] === "spawn")
      .slice(-2)
      .map((args) => args.slice(8));
    assert.deepEqual(flags, [["--info"], ["--info", "--debug"]]);
    await assert.rejects(
      mac.server.open("ios", {
        op: "logs",
        udid: mac.found,
        level: "--debug",
        maxBytes: 100,
      }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
    await assert.rejects(
      mac.server.open("ios", {
        op: "logs",
        udid: mac.found,
        predicate: 'eventMessage CONTAINS "token"',
        maxBytes: 100,
      }),
      codeOf("DEVICE_BRIDGE_VERB_REFUSED"),
    );
  },
);

test(
  "crashes returns only reports that name this simulator's udid",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const other = "11111111-2222-3333-4444-555555555555";
    const report = (bundleID, udid, name, ageMs = 0) => {
      const file = path.join(mac.fake.diagnostics, name);
      fs.writeFileSync(
        file,
        `${JSON.stringify({ app_name: "Demo", bundleID })}\n${JSON.stringify({
          procPath: udid
            ? `/Users/someone/Library/Developer/CoreSimulator/Devices/${udid}/data/Containers/Bundle/Application/X/Demo.app/Demo`
            : "/Applications/Mail.app/Contents/MacOS/Mail",
        })}\n`,
      );
      const at = new Date(Date.now() - ageMs);
      fs.utimesSync(file, at, at);
    };
    report(APP, mac.found, "Demo-2026-11-30-100000.ips", 2000);
    report(APP, mac.found, "Demo-2026-11-30-110000.ips", 1000);
    report("com.example.Other", mac.found, "Other-2026-11-30-110000.ips", 500);
    report(APP, other, "Demo-2026-11-30-120000.ips");
    report("com.apple.mail", null, "Mail-2026-11-30-120000.ips");
    report(APP, mac.found, "Demo-2026-11-01-120000.ips", 10 * 24 * 60 * 60_000);
    fs.writeFileSync(
      path.join(mac.fake.diagnostics, "Demo.crash"),
      `/Devices/${mac.found}/`,
    );
    // A Mac app's report that only mentions the simulator's folder somewhere.
    fs.writeFileSync(
      path.join(mac.fake.diagnostics, "Xcode-2026-11-30-120000.ips"),
      `${JSON.stringify({ app_name: "Xcode", bundleID: APP })}\n${JSON.stringify({
        procPath: "/Applications/Xcode.app/Contents/MacOS/Xcode",
        note: `/Users/someone/Library/Developer/CoreSimulator/Devices/${mac.found}/data`,
      })}\n`,
    );
    fs.symlinkSync(
      path.join(mac.fake.diagnostics, "Demo-2026-11-30-110000.ips"),
      path.join(mac.fake.diagnostics, "Link.ips"),
    );
    const lines = async (fields) => {
      const { bytes, exit } = await mac.channel({
        op: "crashes",
        udid: mac.found,
        maxBytes: 100_000,
        ...fields,
      });
      assert.equal(exit.code, 0);
      return bytes
        .toString()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    };
    assert.deepEqual(
      (await lines({})).map((entry) => entry.name),
      [
        "Other-2026-11-30-110000.ips",
        "Demo-2026-11-30-110000.ips",
        "Demo-2026-11-30-100000.ips",
      ],
    );
    const own = await lines({ bundleId: APP, count: 1 });
    assert.deepEqual(
      own.map((entry) => entry.name),
      ["Demo-2026-11-30-110000.ips"],
    );
    assert.match(own[0].text, new RegExp(`/Devices/${mac.found}/`));
  },
);

test("stopping the bridge leaves every simulator as it is", { timeout }, async (t) => {
  const mac = await bridgeMac(t);
  const { udid } = await mac.ask("ios.create", {
    name: "AgentPier 2",
    deviceType: IPHONE_17,
    runtime: IOS_RUNTIME,
  });
  await mac.ask("ios.boot", { udid });
  const before = mac.fake.simctlCalls().length;
  await mac.ios.stop();
  const after = mac.fake.simctlCalls().slice(before);
  assert.ok(!after.some((args) => ["shutdown", "erase", "delete"].includes(args[0])));
  assert.equal(mac.fake.device(udid).state, "Booted");
  assert.deepEqual(mac.created(), [udid]);
});

test(
  "off a Mac, or switched off, there is no ios-simulator and requests answer DEVICE_BRIDGE_IOS_UNAVAILABLE",
  { timeout },
  async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-off-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: dir });
    const fake = fakeXcode(t);
    for (const options of [
      { platform: "linux", env: { ...fake.env } },
      { platform: "darwin", env: { ...fake.env, AGENTPIER_DEVICE_BRIDGE_IOS: "off" } },
    ]) {
      const ios = await startIos({ home, ...options });
      assert.deepEqual(ios.capabilities(), {});
      assert.throws(
        () => ios.messages["ios.boot"]({ udid: "273E72B3-F994-4214-8E57-55DDDF660859" }),
        codeOf("DEVICE_BRIDGE_IOS_UNAVAILABLE"),
      );
      assert.throws(
        () => ios.messages["ios.settings"]({ apps: false }),
        codeOf("DEVICE_BRIDGE_IOS_UNAVAILABLE"),
      );
      await ios.stop();
    }
    assert.deepEqual(fake.calls(), []);
    // A Mac without Xcode reports the problem, and serves nothing.
    fake.xcode(null);
    const ios = await startIos({
      home,
      platform: "darwin",
      env: { ...fake.env, DEVELOPER_DIR: "" },
    });
    assert.equal(ios.capabilities()["ios-simulator"].problem, "XCODE_MISSING");
    assert.throws(
      () => ios.messages["ios.apps"]({ udid: "273E72B3-F994-4214-8E57-55DDDF660859" }),
      (error) =>
        error.code === "DEVICE_BRIDGE_IOS_UNAVAILABLE" &&
        error.detail === "XCODE_MISSING",
    );
    // The simulator apps switch still works there.
    writeConfig(home, { url: "http://127.0.0.1:1", name: "Mac" });
    assert.deepEqual(ios.messages["ios.settings"]({ apps: false }), { apps: false });
    assert.equal(readConfig(home).simulatorApps, false);
    assert.equal(ios.capabilities()["ios-simulator"].apps, false);
    await ios.stop();
  },
);

test(
  "ios.settings writes simulatorApps to the config, answers it and tells the new capability",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    mac.consent(undefined);
    assert.deepEqual(await mac.ask("ios.settings", { apps: false }), { apps: false });
    const config = readConfig(mac.home);
    assert.equal(config.simulatorApps, false);
    // The rest of the config stays, and the file stays the owner's only.
    assert.equal(config.name, "Mac");
    assert.equal(fs.statSync(mac.home.config).mode & 0o777, 0o600);
    await until(() => mac.told.at(-1)?.apps === false, 5000);
    assert.equal(mac.ios.capabilities()["ios-simulator"].apps, false);
    // Install is refused at once.
    await assert.rejects(
      mac.ask("ios.install", {
        udid: mac.found,
        blob: await mac.blob(await appZip(["iPhoneSimulator"])),
      }),
      codeOf("DEVICE_BRIDGE_SIMULATOR_APPS_OFF"),
    );
    assert.deepEqual(await mac.ask("ios.settings", { apps: true }), { apps: true });
    assert.equal(readConfig(mac.home).simulatorApps, true);
    await until(() => mac.told.at(-1)?.apps === true, 5000);
    // Anything but a boolean is refused by the frame's own check.
    await assert.rejects(mac.ask("ios.settings", { apps: "off" }));
    assert.equal(readConfig(mac.home).simulatorApps, true);
  },
);

test(
  "simulator apps are allowed by a config without the key; turned off on the Mac, no app or file is put on a simulator, and the capability says so",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    // A config without `simulatorApps` allows them.
    mac.consent(undefined);
    assert.equal(mac.ios.capabilities()["ios-simulator"].apps, true);
    // The owner turns them off (agentpier-device-bridge ios apps off).
    mac.consent(false);
    assert.equal(mac.ios.capabilities()["ios-simulator"].apps, false);
    mac.fake.addApp(mac.found, { CFBundleIdentifier: APP, CFBundleExecutable: "Demo" });
    const good = await mac.blob(await appZip(["iPhoneSimulator"]));
    const file = await mac.blob(Buffer.from("payload"));
    await assert.rejects(
      mac.ask("ios.install", { udid: mac.found, blob: good }),
      codeOf("DEVICE_BRIDGE_SIMULATOR_APPS_OFF"),
    );
    await assert.rejects(
      mac.ask("ios.push", {
        udid: mac.found,
        bundleId: APP,
        path: "Documents/lib.dylib",
        blob: file,
      }),
      codeOf("DEVICE_BRIDGE_SIMULATOR_APPS_OFF"),
    );
    assert.ok(!mac.fake.simctlCalls().some((args) => args[0] === "install"));
    // What is installed launches: that is no boundary, WebDriverAgent can too.
    await mac.ask("ios.launch", { udid: mac.found, bundleId: APP });
    // The owner turns it on again (agentpier-device-bridge ios apps on): at once.
    mac.consent(true);
    assert.deepEqual(await mac.ask("ios.install", { udid: mac.found, blob: good }), {
      bundleId: APP,
    });
    assert.deepEqual(
      await mac.ask("ios.push", {
        udid: mac.found,
        bundleId: APP,
        path: "Documents/notes.txt",
        blob: file,
      }),
      { bytes: 7 },
    );
    assert.equal(mac.ios.capabilities()["ios-simulator"].apps, true);
  },
);

const create = (mac, n) =>
  mac.ask("ios.create", {
    name: `AgentPier ${n}`,
    deviceType: IPHONE_17,
    runtime: IOS_RUNTIME,
  });

test(
  "the bridge creates at most 5 simulators and boots at most 3, whatever AgentPier asks",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const made = [];
    for (let n = 0; n < 5; n++) made.push((await create(mac, n)).udid);
    await assert.rejects(create(mac, 5), codeOf("DEVICE_LIMIT_TOTAL"));
    assert.equal(mac.created().length, 5);
    // The owner's own booted one does not count; three of the bridge's boot.
    for (const udid of made.slice(0, 3)) await mac.ask("ios.boot", { udid });
    await assert.rejects(
      mac.ask("ios.boot", { udid: made[3] }),
      codeOf("DEVICE_LIMIT_RUNNING"),
    );
    // One shut down outside AgentPier frees its place.
    mac.fake.setState(made[0], "Shutdown");
    await mac.ask("ios.boot", { udid: made[3] });
    // A deleted one frees a place to create.
    await mac.ask("ios.delete", { udid: made[4] });
    await create(mac, 6);
  },
);

test(
  "one install runs at a time, and none starts without room on the disk",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const app = await mac.blob(await appZip(["iPhoneSimulator"]));
    mac.fake.behave({ delayMs: { install: 1500 } });
    const first = mac.ask("ios.install", { udid: mac.found, blob: app });
    await until(
      () => mac.fake.simctlCalls().some((args) => args[0] === "install"),
      10_000,
    );
    await assert.rejects(
      mac.ask("ios.install", { udid: mac.found, blob: app }),
      codeOf("DEVICE_BRIDGE_BUSY"),
    );
    assert.deepEqual(await first, { bundleId: APP });

    const full = await bridgeMac(t, { freeBytes: () => 1000 });
    const blob = await full.blob(await appZip(["iPhoneSimulator"]));
    await assert.rejects(
      full.ask("ios.install", { udid: full.found, blob }),
      codeOf("DEVICE_BRIDGE_DISK_FULL"),
    );
    assert.deepEqual(fs.readdirSync(path.join(full.home.cache, "ios-run")), []);
  },
);

test("at most 4 ios channels are open at once", { timeout }, async (t) => {
  const mac = await bridgeMac(t);
  mac.fake.behave({ delayMs: { io: 3000 } });
  const open = [];
  for (let n = 0; n < 4; n++)
    open.push(await mac.server.open("ios", { op: "screenshot", udid: mac.found }));
  await assert.rejects(
    mac.server.open("ios", { op: "screenshot", udid: mac.found }),
    codeOf("DEVICE_BRIDGE_BUSY"),
  );
  // A closed one frees its place.
  open[0].close();
  let again = null;
  for (let n = 0; n < 100 && !again; n++)
    again = await mac.server
      .open("ios", { op: "screenshot", udid: mac.found })
      .catch(() => new Promise((resolve) => setTimeout(() => resolve(null), 50)));
  assert.ok(again, "a place came free");
  again.close();
  for (const channel of open) channel.close();
});

test(
  "a problem is looked at again on a slow timer, and the simulators follow once it is gone",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t, {
      xcode: { version: "26.6", build: "17F113", license: false, firstLaunch: true },
      recheckMs: 100,
    });
    assert.equal(mac.ios.capabilities()["ios-simulator"].problem, "XCODE_LICENSE");
    await assert.rejects(
      mac.ask("ios.boot", { udid: mac.found }),
      codeOf("DEVICE_BRIDGE_IOS_UNAVAILABLE"),
    );
    // The owner accepts the licence on the Mac.
    mac.fake.xcode({
      version: "26.6",
      build: "17F113",
      license: true,
      firstLaunch: true,
    });
    await until(() => mac.told.at(-1)?.problem === null, 10_000);
    await until(() => mac.lists.length > 0, 10_000);
    await mac.ask("ios.shutdown", { udid: mac.found });
  },
);

test(
  "while healthy, a new runtime or a changed consent is told as capabilities",
  { timeout },
  async (t) => {
    const mac = await bridgeMac(t);
    const runtimes = JSON.parse(
      fs.readFileSync(path.join(mac.fake.state, "runtimes.json"), "utf8"),
    );
    const added = structuredClone(runtimes.runtimes[0]);
    Object.assign(added, {
      identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-0",
      version: "27.0",
      name: "iOS 27.0",
    });
    runtimes.runtimes.push(added);
    fs.writeFileSync(
      path.join(mac.fake.state, "runtimes.json"),
      JSON.stringify(runtimes),
    );
    // Any operation reads the list again.
    await mac.ask("ios.shutdown", { udid: mac.found });
    await until(() => mac.told.at(-1)?.runtimes?.length === 2, 10_000);
    assert.equal(mac.told.at(-1).runtimes[0].version, "27.0");
    mac.consent(false);
    await mac.ask("ios.boot", { udid: mac.found });
    await until(() => mac.told.at(-1)?.apps === false, 10_000);
  },
);

test(
  "a fake Xcode or simulator set named by a relative path fails closed",
  { timeout },
  async (t) => {
    const fake = fakeXcode(t);
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-relative-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: dir });
    for (const env of [
      { ...fake.env, AGENTPIER_DEVICE_BRIDGE_XCRUN: "bin/xcrun" },
      { ...fake.env, AGENTPIER_DEVICE_BRIDGE_SIM_SET: "set" },
    ]) {
      const ios = await startIos({ home, env, platform: "darwin" });
      assert.equal(ios.capabilities()["ios-simulator"].problem, "IOS_SETUP_FAILED");
      assert.throws(
        () => ios.messages["ios.boot"]({ udid: "273E72B3-F994-4214-8E57-55DDDF660859" }),
        codeOf("DEVICE_BRIDGE_IOS_UNAVAILABLE"),
      );
      await ios.stop();
    }
    assert.deepEqual(fake.calls(), []);
  },
);
