import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import yauzl from "yauzl";
import yazl from "yazl";
import { manualTimers } from "../helpers/manual-timers.js";
import { memoryDeviceSource } from "../helpers/memory-device-source.js";
import { memoryIosSource } from "../helpers/memory-ios-source.js";
import { memoryIphoneSource } from "../helpers/memory-iphone-source.js";
import {
  ACTION_LIMITS,
  DeviceActions,
} from "../../server/features/devices/device-actions.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import { deviceError } from "../../server/features/devices/device-source.js";
import { deviceToolMessage } from "../../server/features/devices/device-tool-messages.js";
import { areaOf, copyTreeIn } from "../../server/features/devices/host-area.js";
import { iosTypingMax } from "../../server/features/devices/ios/ios-actions.js";
import { pngHeader } from "../helpers/device-actions-fixture.js";

// The device actions on an iOS Simulator (ios/ios-actions.js, ios-app-actions.js),
// on a simulator source in memory whose bridge answers are scripted: what reaches
// the bridge, and the answers the caller gets in Android's shapes.
const image = "android-36-google_apis-r7";
const caller = { kind: "session", id: "s1", name: "web checkout" };
const owner = { kind: "owner" };
const UDID = "5A1E0000-0000-4000-8000-0000000000C1";
const screen = { width: 1206, height: 2622, scale: 3 };
const settings = fs.readFileSync(
  new URL("../fixtures/ios/wda-source-settings.json", import.meta.url),
);
const stream = (bytes) => Readable.from([Buffer.from(bytes)]);
const failing = (error) =>
  new Readable({
    read() {
      this.destroy(error);
    },
  });

function fixture(t, { limits } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ios-actions-"));
  const area = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-area-")));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(area, { recursive: true, force: true });
  });
  const clock = manualTimers();
  const sdk = { available: () => null, manifest: { image: { id: image } } };
  const simulators = memoryIosSource({
    answers: {
      "ui.screen": screen,
      source: () => stream(settings),
      screenshot: () => stream(Buffer.concat([pngHeader(1206, 2622), Buffer.alloc(64)])),
    },
  });
  const service = new DeviceService({
    dataDir,
    sdk,
    sources: { emulator: memoryDeviceSource({ image, sdk }), simulator: simulators },
    now: clock.now,
    timers: clock.timers,
  });
  service.registerGrants("session", () => [{ deviceId: iphone.id, manage: false }]);
  const actions = new DeviceActions({
    devices: service,
    dataDir,
    limits: { ...ACTION_LIMITS, ...limits },
  });
  const iphone = service.store.addSimulator({
    name: "iPhone",
    creator: owner,
    bridgeId: "b-000000000001",
    udid: UDID,
    owned: false,
  });
  simulators.present(iphone.id, { online: true, state: "running" });
  const pinned = areaOf(area);
  const run = (action, input = {}, extra = {}) =>
    actions.run(
      action,
      { device: iphone.id, ...input },
      { caller, area: () => pinned, ...extra },
    );
  const ops = () =>
    simulators.log.filter(([call]) => ["ios", "iosStream", "exec"].includes(call));
  return { service, simulators, actions, iphone, area, run, ops };
}

// The entries of the zip at `file`: name -> { mode, text }.
function unzip(file) {
  return new Promise((resolve, reject) => {
    const found = {};
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      zip.on("end", () => resolve(found));
      zip.on("entry", (entry) => {
        const mode = (entry.externalFileAttributes >>> 16) & 0o777;
        if (entry.fileName.endsWith("/")) {
          found[entry.fileName] = { mode };
          return zip.readEntry();
        }
        zip.openReadStream(entry, (failed, read) => {
          if (failed) return reject(failed);
          const chunks = [];
          read.on("data", (chunk) => chunks.push(chunk));
          read.on("end", () => {
            found[entry.fileName] = { mode, text: Buffer.concat(chunks).toString() };
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

// A zip of `files` ({ name, content, mode?, link? }) written to `file`.
function writeZip(file, files) {
  const zip = new yazl.ZipFile();
  for (const entry of files)
    zip.addBuffer(Buffer.from(entry.content ?? ""), entry.name, {
      mode: entry.link ? 0o120777 : (entry.mode ?? 0o100644),
    });
  zip.end();
  return new Promise((resolve) =>
    zip.outputStream.pipe(fs.createWriteStream(file)).on("close", resolve),
  );
}

// An install whose answer reads the zip the bridge would get.
function installs(f) {
  const seen = [];
  f.simulators.answers.install = async (args) => {
    seen.push({
      keys: Object.keys(args).sort(),
      entries: await unzip(args.file),
      file: args.file,
    });
    return { bundleId: "com.example.shop" };
  };
  return seen;
}

function shopApp(root, name = "Shop.app") {
  const app = path.join(root, name);
  fs.mkdirSync(path.join(app, "Frameworks"), { recursive: true });
  fs.writeFileSync(path.join(app, "Info.plist"), "plist");
  fs.writeFileSync(path.join(app, "Shop"), "binary", { mode: 0o755 });
  fs.writeFileSync(path.join(app, "Frameworks", "lib.dylib"), "lib");
  return app;
}

test("a tap by element number taps the centre in pixels", async (t) => {
  const f = fixture(t);
  const overview = await f.run("ui", { wait: "none" });
  assert.equal(overview.package, "Settings");
  assert.equal(overview.elements.length, 7);
  assert.deepEqual(await f.run("tap", { element: 4 }), { tapped: { x: 603, y: 678 } });
  assert.deepEqual(await f.run("tap", { x: 10, y: 20, longPress: true }), {
    longPressed: { x: 10, y: 20 },
  });
  assert.deepEqual(f.simulators.ops(), [
    ["ui.screen", {}],
    ["ui.tap", { x: 603, y: 678, long: false }],
    ["ui.tap", { x: 10, y: 20, long: true }],
  ]);
  assert.deepEqual(f.simulators.ops("iosStream"), [["source", {}]]);
  // A number nobody listed is stale; nothing is tapped.
  await assert.rejects(f.run("tap", { element: 99 }), { code: "DEVICE_ELEMENT_STALE" });
});

test("a swipe and a scroll are pixels, a scroll by the screen's size", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.run("swipe", { scroll: "down" }), {
    swiped: { from: { x: 603, y: 1967 }, to: { x: 603, y: 655 } },
  });
  await f.run("swipe", { x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 500 });
  assert.deepEqual(f.simulators.ops(), [
    ["ui.screen", {}],
    ["ui.swipe", { from: { x: 603, y: 1967 }, to: { x: 603, y: 655 }, ms: 300 }],
    ["ui.swipe", { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, ms: 500 }],
  ]);
});

test("back refuses DEVICE_KEY_NOT_SUPPORTED and says to swipe from the left edge", async (t) => {
  const f = fixture(t);
  for (const key of ["back", "app_switch", "volume_up", "dpad_up", "menu"]) {
    const error = await f.run("key", { key }).catch((caught) => caught);
    assert.equal(error.code, "DEVICE_KEY_NOT_SUPPORTED", key);
    assert.equal(error.key, key);
    assert.equal(error.platform, "ios");
  }
  const back = await f.run("key", { key: "back" }).catch((caught) => caught);
  assert.match(deviceToolMessage(back), /swipe from the left edge/);
  assert.doesNotMatch(
    deviceToolMessage({ code: "DEVICE_KEY_NOT_SUPPORTED", key: "menu" }),
    /left edge/,
  );
  assert.deepEqual(f.ops(), []);
  // home and power are WebDriverAgent's buttons, enter, tab and delete typed.
  assert.deepEqual(await f.run("key", { key: "home", count: 2 }), {
    pressed: "home",
    count: 2,
  });
  await f.run("key", { key: "power" });
  await f.run("key", { key: "enter" });
  await f.run("key", { key: "delete", count: 3 });
  assert.deepEqual(f.simulators.ops(), [
    ["ui.key", { key: "homescreen" }],
    ["ui.key", { key: "homescreen" }],
    ["ui.key", { key: "lock" }],
    ["ui.type", { text: "\n" }],
    ["ui.type", { text: "\b\b\b" }],
  ]);
});

test("a UI call while WebDriverAgent is fetched answers DEVICE_SIMULATOR_DRIVER_NOT_READY, and screenshot still works", async (t) => {
  const f = fixture(t);
  const notReady = () => {
    throw deviceError("DEVICE_SIMULATOR_DRIVER_NOT_READY", { detail: "downloading" });
  };
  for (const op of ["ui.screen", "ui.tap", "ui.swipe", "ui.type", "ui.key"])
    f.simulators.answers[op] = notReady;
  for (const [action, input] of [
    ["ui", {}],
    ["tap", { x: 1, y: 1 }],
    ["swipe", { scroll: "up" }],
    ["type", { text: "hi" }],
    ["key", { key: "home" }],
  ])
    await assert.rejects(f.run(action, input), {
      code: "DEVICE_SIMULATOR_DRIVER_NOT_READY",
      detail: "downloading",
    });
  const shot = await f.run("screenshot");
  assert.equal(shot.mimeType, "image/png");
  assert.deepEqual([shot.width, shot.height], [1206, 2622]);
  assert.deepEqual(f.simulators.ops("iosStream").at(-1), ["screenshot", { type: "png" }]);
});

test("a screenshot too large as a PNG is the same screen as a JPEG", async (t) => {
  const f = fixture(t, { limits: { screenshotBytes: 200 } });
  f.simulators.answers.screenshot = ({ type }) =>
    type === "png"
      ? stream(Buffer.concat([pngHeader(2064, 2752), Buffer.alloc(500)]))
      : stream(
          Buffer.from([
            0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x0a, 0xc0, 0x08,
            0x10, 3, 1, 0x22, 0,
          ]),
        );
  const shot = await f.run("screenshot");
  assert.equal(shot.mimeType, "image/jpeg");
  assert.deepEqual([shot.width, shot.height], [2064, 2752]);
  f.simulators.answers.screenshot = () => stream("nothing");
  await assert.rejects(f.run("screenshot"), { code: "DEVICE_SCREEN_UNAVAILABLE" });
});

test("typing sends the text as it is, in parts of 400, never inside a character", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.run("type", { text: "Grüße 👋\r\nok" }), {
    typed: 11,
    via: "keys",
  });
  const long = `${"a".repeat(399)}👋${"b".repeat(500)}`;
  await f.run("type", { text: long });
  const parts = f.simulators
    .ops()
    .slice(1)
    .map(([, args]) => args.text);
  assert.deepEqual(
    parts.map((part) => part.length),
    [399, 400, 102],
  );
  assert.equal(parts.join(""), long);
  const unsupported = await f.run("type", { text: "a\u0007b" }).catch((error) => error);
  assert.equal(unsupported.code, "DEVICE_TEXT_UNSUPPORTED");
  // A simulator has no escape key to suggest.
  assert.doesNotMatch(deviceToolMessage(unsupported), /escape|device_key/);
});

test("a text that cannot be typed within the call is refused whole with the maximum", async (t) => {
  const f = fixture(t);
  const max = iosTypingMax(110000);
  const error = await f
    .run("type", { text: "x".repeat(max + 1) }, { callTimeoutMs: 110000 })
    .catch((caught) => caught);
  assert.equal(error.code, "DEVICE_TEXT_TOO_LONG");
  assert.equal(error.maxCharacters, max);
  assert.match(
    deviceToolMessage(error),
    new RegExp(`At most ${max} characters per call`),
  );
  assert.doesNotMatch(deviceToolMessage(error), /Android/);
  assert.deepEqual(f.ops(), []);
  await f.run("type", { text: "x".repeat(max) }, { callTimeoutMs: 110000 });
});

test("a part that may have typed something makes the text uncertain, the first included; one refused before it ran does not", async (t) => {
  const f = fixture(t);
  for (const error of [
    deviceError("DEVICE_BRIDGE_TIMEOUT"),
    deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OFFLINE" }),
    deviceError("DEVICE_SIMULATOR_DRIVER_FAILED"),
  ]) {
    f.simulators.answers["ui.type"] = () => {
      throw error;
    };
    await assert.rejects(f.run("type", { text: "hello" }), {
      code: "DEVICE_TEXT_UNCERTAIN",
      detail: "The first 0 of 5 characters were typed for certain.",
    });
  }
  f.simulators.answers["ui.type"] = () => {
    throw deviceError("DEVICE_SIMULATOR_DRIVER_NOT_READY", { detail: "downloading" });
  };
  await assert.rejects(f.run("type", { text: "hello" }), {
    code: "DEVICE_SIMULATOR_DRIVER_NOT_READY",
  });
  let calls = 0;
  f.simulators.answers["ui.type"] = () => {
    if (++calls > 1) throw deviceError("DEVICE_SIMULATOR_DRIVER_NOT_READY");
    return {};
  };
  await assert.rejects(f.run("type", { text: "x".repeat(900) }), {
    code: "DEVICE_TEXT_UNCERTAIN",
    detail: "The first 400 of 900 characters were typed for certain.",
  });
});

test("a call that ends between parts types no further part", async (t) => {
  const f = fixture(t);
  const ended = new AbortController();
  let calls = 0;
  f.simulators.answers["ui.type"] = () => {
    if (++calls === 1) ended.abort();
    return {};
  };
  await assert.rejects(
    f.run("type", { text: "x".repeat(1000) }, { signal: ended.signal }),
    (error) => ["DEVICE_TEXT_UNCERTAIN", "DEVICE_ADB_CANCELLED"].includes(error.code),
  );
  assert.equal(calls, 1);
});

test("an .app folder of the area installs as one zip of <Name>.app and answers its bundle id", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  shopApp(path.join(f.area, "build"));
  assert.deepEqual(await f.run("install", { path: "build/Shop.app" }), {
    installed: "build/Shop.app",
    bundleId: "com.example.shop",
    bytes: 14,
  });
  assert.deepEqual(seen[0].keys, ["file"]);
  assert.deepEqual(Object.keys(seen[0].entries).sort(), [
    "Shop.app/",
    "Shop.app/Frameworks/",
    "Shop.app/Frameworks/lib.dylib",
    "Shop.app/Info.plist",
    "Shop.app/Shop",
  ]);
  assert.equal(seen[0].entries["Shop.app/Shop"].mode, 0o755);
  assert.equal(seen[0].entries["Shop.app/Info.plist"].mode, 0o644);
  // The bridge got a private copy, gone after the call; never a path of the area.
  assert.ok(!seen[0].file.startsWith(f.area));
  assert.equal(fs.existsSync(seen[0].file), false);
});

test("a .zip without exactly one .app is refused DEVICE_APP_INVALID and nothing is sent", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  const cases = {
    "two.zip": [
      { name: "A.app/Info.plist", content: "a" },
      { name: "B.app/Info.plist", content: "b" },
    ],
    "loose.zip": [{ name: "Info.plist", content: "x" }],
    "folder.zip": [{ name: "Shop/Info.plist", content: "x" }],
    "link.zip": [
      { name: "Shop.app/Info.plist", content: "x" },
      { name: "Shop.app/out", content: "/etc/passwd", link: true },
    ],
    "notzip.zip": null,
    "Shop.app.txt": [{ name: "Shop.app/Info.plist", content: "x" }],
  };
  for (const [name, files] of Object.entries(cases)) {
    if (files) await writeZip(path.join(f.area, name), files);
    else fs.writeFileSync(path.join(f.area, name), "no zip at all");
    await assert.rejects(f.run("install", { path: name }), (error) => {
      assert.equal(error.code, "DEVICE_APP_INVALID", name);
      return true;
    });
  }
  assert.deepEqual(seen, []);
  // A Finder zip's __MACOSX beside the app is left out.
  await writeZip(path.join(f.area, "finder.zip"), [
    { name: "Shop.app/Info.plist", content: "x" },
    { name: "Shop.app/Shop", content: "bin", mode: 0o100755 },
    { name: "__MACOSX/Shop.app/._Info.plist", content: "junk" },
  ]);
  await f.run("install", { path: "finder.zip" });
  assert.deepEqual(Object.keys(seen[0].entries).sort(), [
    "Shop.app/Info.plist",
    "Shop.app/Shop",
  ]);
  assert.equal(seen[0].entries["Shop.app/Shop"].mode, 0o755);
});

test("an .ipa installs its Payload/<Name>.app", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  await writeZip(path.join(f.area, "Shop.ipa"), [
    { name: "Payload/Shop.app/Info.plist", content: "x" },
    { name: "Payload/Shop.app/Shop", content: "bin", mode: 0o100755 },
    { name: "SwiftSupport/libswiftCore.dylib", content: "y" },
    { name: "iTunesMetadata.plist", content: "z" },
  ]);
  const answer = await f.run("install", { path: "Shop.ipa" });
  assert.equal(answer.bundleId, "com.example.shop");
  assert.deepEqual(Object.keys(seen[0].entries).sort(), [
    "Shop.app/Info.plist",
    "Shop.app/Shop",
  ]);
  await writeZip(path.join(f.area, "Empty.ipa"), [
    { name: "Payload/readme", content: "x" },
  ]);
  await assert.rejects(f.run("install", { path: "Empty.ipa" }), {
    code: "DEVICE_APP_INVALID",
  });
});

test("an iphoneos build is refused by the Mac with the build hint", async (t) => {
  const f = fixture(t);
  shopApp(f.area);
  f.simulators.answers.install = () => {
    throw deviceError("DEVICE_APP_WRONG_PLATFORM", { detail: "iPhoneOS" });
  };
  const error = await f.run("install", { path: "Shop.app" }).catch((caught) => caught);
  assert.equal(error.code, "DEVICE_APP_WRONG_PLATFORM");
  assert.match(deviceToolMessage(error), /-sdk iphonesimulator/);
});

test("install reads only the area: a path outside, a link out of an .app and a hard link are refused before anything is sent", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-else-")));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  shopApp(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "secret"), "secret");
  await assert.rejects(f.run("install", { path: path.join(elsewhere, "Shop.app") }), {
    code: "DEVICE_PATH_OUTSIDE",
  });
  await assert.rejects(f.run("install", { path: "../x/Shop.app" }), (error) =>
    ["DEVICE_PATH_OUTSIDE", "DEVICE_FILE_NOT_FOUND"].includes(error.code),
  );
  // A link inside the app that leads out of the area.
  const app = shopApp(f.area);
  fs.symlinkSync(path.join(elsewhere, "secret"), path.join(app, "Frameworks", "secret"));
  await assert.rejects(f.run("install", { path: "Shop.app" }), {
    code: "DEVICE_PATH_OUTSIDE",
    detail: /Shop\.app\/Frameworks\/secret is a link/,
  });
  fs.rmSync(path.join(app, "Frameworks", "secret"));
  // Even one that stays inside: an app is sent without links.
  fs.symlinkSync("../Info.plist", path.join(app, "Frameworks", "again"));
  await assert.rejects(f.run("install", { path: "Shop.app" }), {
    code: "DEVICE_PATH_OUTSIDE",
  });
  fs.rmSync(path.join(app, "Frameworks", "again"));
  fs.linkSync(path.join(elsewhere, "secret"), path.join(app, "hard"));
  await assert.rejects(f.run("install", { path: "Shop.app" }), {
    code: "DEVICE_PATH_OUTSIDE",
  });
  // A whole .app that is a link out of the area.
  fs.symlinkSync(path.join(elsewhere, "Shop.app"), path.join(f.area, "Linked.app"));
  await assert.rejects(f.run("install", { path: "Linked.app" }), {
    code: "DEVICE_PATH_OUTSIDE",
  });
  assert.deepEqual(seen, []);
  assert.deepEqual(f.ops(), []);
});

test("push without package is refused; push and pull work in an app's container", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.area, "seed.json"), '{"a":1}');
  await assert.rejects(f.run("push", { path: "seed.json", devicePath: "Documents/a" }), {
    code: "DEVICE_INPUT_INVALID",
    detail: "package",
  });
  for (const devicePath of ["../x", "Documents/../../x", "Documents/", "a\nb"])
    await assert.rejects(
      f.run("push", { path: "seed.json", devicePath, package: "com.example.shop" }),
      { code: "DEVICE_INPUT_INVALID", detail: "devicePath" },
    );
  await assert.rejects(
    f.run("push", { path: "seed.json", devicePath: "a", package: "bad id!" }),
    { code: "DEVICE_INPUT_INVALID", detail: "package" },
  );
  assert.deepEqual(f.ops(), []);
  const pushed = [];
  f.simulators.answers.push = (args) => {
    pushed.push({ ...args, content: fs.readFileSync(args.file, "utf8") });
    return { bytes: 7 };
  };
  assert.deepEqual(
    await f.run("push", {
      path: "seed.json",
      devicePath: "/Documents/seed.json",
      package: "com.example.shop",
      // Nothing of a caller's input but the checked fields reaches the bridge.
      udid: "0000",
      t: "ios.delete",
    }),
    { pushed: "Documents/seed.json", bytes: 7 },
  );
  assert.deepEqual(Object.keys(pushed[0]).sort(), [
    "bundleId",
    "content",
    "file",
    "path",
  ]);
  assert.equal(pushed[0].bundleId, "com.example.shop");
  assert.equal(pushed[0].path, "Documents/seed.json");
  assert.equal(pushed[0].content, '{"a":1}');

  f.simulators.answers.pull = () => stream("from the app");
  assert.deepEqual(
    await f.run("pull", {
      devicePath: "Documents/out.txt",
      path: "out.txt",
      package: "com.example.shop",
    }),
    { pulled: "out.txt", bytes: 12 },
  );
  assert.equal(fs.readFileSync(path.join(f.area, "out.txt"), "utf8"), "from the app");
  assert.deepEqual(f.simulators.ops("iosStream").at(-1), [
    "pull",
    {
      bundleId: "com.example.shop",
      path: "Documents/out.txt",
      maxBytes: ACTION_LIMITS.pullBytes,
    },
  ]);
  // The bridge's refusal is the caller's.
  f.simulators.answers.pull = () => failing(deviceError("DEVICE_FILE_TOO_LARGE"));
  await assert.rejects(
    f.run("pull", { devicePath: "big", path: "big", package: "com.example.shop" }),
    { code: "DEVICE_FILE_TOO_LARGE" },
  );
  assert.equal(fs.existsSync(path.join(f.area, "big")), false);
  // A path outside the area is refused before the Mac is asked.
  const before = f.ops().length;
  await assert.rejects(
    f.run("pull", {
      devicePath: "a",
      path: "../outside.txt",
      package: "com.example.shop",
    }),
    { code: "DEVICE_PATH_OUTSIDE" },
  );
  await assert.rejects(
    f.run("push", { path: "/etc/hosts", devicePath: "a", package: "com.example.shop" }),
    { code: "DEVICE_PATH_OUTSIDE" },
  );
  assert.equal(f.ops().length, before);
});

test("a caller whose area may be read-only for it pulls nothing from a simulator", async (t) => {
  const f = fixture(t);
  f.simulators.answers.pull = () => stream("x");
  await assert.rejects(
    f.run(
      "pull",
      { devicePath: "Documents/a", path: "a", package: "com.example.shop" },
      { areaWritable: () => false },
    ),
    { code: "DEVICE_PULL_SANDBOXED", status: 403 },
  );
  assert.deepEqual(f.ops(), []);
});

test("apps, launch, stop and open_url keep Android's shapes", async (t) => {
  const f = fixture(t);
  f.simulators.answers.apps = ({ all }) => ({
    apps: [
      { bundleId: "com.example.shop", name: "Shop", type: "user" },
      ...(all
        ? [{ bundleId: "com.apple.Preferences", name: "Settings", type: "system" }]
        : []),
    ],
  });
  assert.deepEqual(await f.run("apps"), {
    packages: ["com.example.shop"],
    total: 1,
    truncated: false,
  });
  assert.equal((await f.run("apps", { all: true })).total, 2);
  assert.deepEqual(await f.run("app_launch", { package: "com.example.shop" }), {
    launched: "com.example.shop",
  });
  await assert.rejects(
    f.run("app_launch", { package: "com.example.shop", activity: ".Main" }),
    { code: "DEVICE_INPUT_INVALID", detail: "activity" },
  );
  // WebDriverAgent's runner is the bridge's, never an app of the caller's.
  await assert.rejects(
    f.run("app_launch", { package: "com.facebook.WebDriverAgentRunner.xctrunner" }),
    { code: "DEVICE_INPUT_INVALID", detail: "package" },
  );
  assert.deepEqual(await f.run("app_stop", { package: "com.example.shop" }), {
    stopped: "com.example.shop",
  });
  assert.deepEqual(await f.run("open_url", { url: "https://example.com/a" }), {
    opened: "https://example.com/a",
  });
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x"])
    await assert.rejects(f.run("open_url", { url }), {
      code: "DEVICE_INPUT_INVALID",
      detail: "url",
    });
  assert.deepEqual(f.simulators.ops(), [
    ["apps", { all: false }],
    ["apps", { all: true }],
    ["launch", { bundleId: "com.example.shop" }],
    ["terminate", { bundleId: "com.example.shop" }],
    ["openurl", { url: "https://example.com/a" }],
  ]);
});

test("logs with tag and priority E send the predicate of the grammar, and keep the latest lines", async (t) => {
  const f = fixture(t);
  const lines = Array.from(
    { length: 30 },
    (_, i) => `2026-11-30 10:00:${i} E  Shop[1:2] line ${i}`,
  );
  f.simulators.answers.logs = () =>
    stream(`Timestamp               Ty Process[PID:TID]\n${lines.join("\n")}\n`);
  assert.deepEqual(
    await f.run("logs", { tag: "com.example.net", priority: "E", lines: 2 }),
    {
      lines: lines.slice(-2),
      truncated: false,
    },
  );
  assert.deepEqual(f.simulators.ops("iosStream").at(-1), [
    "logs",
    {
      predicate:
        '(subsystem == "com.example.net" OR category == "com.example.net") AND (messageType == error OR messageType == fault)',
      last: "15m",
      level: "default",
      maxBytes: 16 * 2 ** 20,
    },
  ]);
  // An app's lines by its executable; an app that is not there has none.
  f.simulators.answers.apps = () => ({
    apps: [
      { bundleId: "com.example.shop", name: "Shop", type: "user", executable: "Shop" },
    ],
  });
  await f.run("logs", { package: "com.example.shop", priority: "F" });
  assert.equal(
    f.simulators.ops("iosStream").at(-1)[1].predicate,
    'process == "Shop" AND messageType == fault',
  );
  assert.deepEqual(await f.run("logs", { package: "com.example.gone" }), {
    lines: [],
    truncated: false,
    note: "com.example.gone is not installed.",
  });
  // No filter: no predicate at all.
  await f.run("logs", { priority: "V" });
  assert.equal(f.simulators.ops("iosStream").at(-1)[1].predicate, undefined);
  // log show leaves out info and debug unless asked: V and D ask for both, I for info.
  assert.equal(f.simulators.ops("iosStream").at(-1)[1].level, "debug");
  await f.run("logs", { priority: "I" });
  assert.equal(f.simulators.ops("iosStream").at(-1)[1].level, "info");
  // The bridge sent the last bytes of a longer log: its first, partial line goes.
  f.simulators.answers.logs = ({ maxBytes }) => {
    const text = "partial line\nwhole one\nwhole two\n";
    return stream(
      Buffer.concat([Buffer.alloc(maxBytes - text.length, 0x61), Buffer.from(text)]),
    );
  };
  assert.deepEqual((await f.run("logs", { lines: 5 })).lines, ["whole one", "whole two"]);
  for (const input of [{ tag: 'x" OR 1' }, { priority: "X" }, { crashes: "yes" }])
    await assert.rejects(f.run("logs", input), { code: "DEVICE_INPUT_INVALID" });
});

test("crashes read the newest crash reports with their bundle id", async (t) => {
  const f = fixture(t);
  const report = (name, bundleID) =>
    JSON.stringify({
      name,
      modifiedAt: "2026-11-30T10:00:00.000Z",
      bytes: 100,
      truncated: false,
      text: `${JSON.stringify({ bundleID, app_name: "Shop" })}\n{"exception":{"type":"EXC_CRASH"}}`,
    });
  f.simulators.answers.crashes = () =>
    stream(`${report("Shop-2026.ips", "com.example.shop")}\nnot json\n`);
  const answer = await f.run("logs", { crashes: true, package: "com.example.shop" });
  assert.deepEqual(answer, {
    reports: [
      {
        at: "2026-11-30T10:00:00.000Z",
        name: "Shop-2026.ips",
        bundleId: "com.example.shop",
        text: `${JSON.stringify({ bundleID: "com.example.shop", app_name: "Shop" })}\n{"exception":{"type":"EXC_CRASH"}}`,
        truncated: false,
      },
    ],
    truncated: false,
  });
  assert.deepEqual(f.simulators.ops("iosStream").at(-1), [
    "crashes",
    { bundleId: "com.example.shop", count: 5, maxBytes: 4 * 2 ** 20 },
  ]);
  f.simulators.answers.crashes = () => stream("");
  assert.equal(
    (await f.run("logs", { crashes: true })).note,
    "No crash report of this simulator in the last 7 days.",
  );
});

test("a refusal of a simulator's Mac names the simulator and the Mac, not a phone", async (t) => {
  const f = fixture(t);
  f.simulators.answers.apps = () => {
    throw deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OFFLINE" });
  };
  const error = await f.run("apps").catch((caught) => caught);
  assert.equal(error.deviceKind, "simulator");
  const text = deviceToolMessage(error);
  assert.match(text, /^This simulator is not reachable: the Mac it runs on/);
  assert.doesNotMatch(text, /phone/);
  assert.match(deviceToolMessage(error, "agent"), /agentpier_device \(action list\)/);
  // A phone keeps its words.
  assert.match(
    deviceToolMessage({ code: "DEVICE_UNAVAILABLE", reason: "DEVICE_BRIDGE_OFFLINE" }),
    /^This phone is not reachable/,
  );
});

test("the shell refuses on iOS and names what to use instead", async (t) => {
  const f = fixture(t);
  const error = await f.run("shell", { command: "ls" }).catch((caught) => caught);
  assert.equal(error.code, "DEVICE_NOT_SUPPORTED");
  assert.match(deviceToolMessage(error), /^iOS has no shell\. Use device_logs/);
  assert.deepEqual(f.ops(), []);
});

test("a corrupt .zip or .ipa is refused DEVICE_APP_INVALID at once, and its staged copy is gone", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  for (const name of ["Broken.zip", "Broken.ipa"]) {
    const prefix = name.endsWith(".ipa") ? "Payload/" : "";
    const file = path.join(f.area, name);
    await writeZip(file, [
      { name: `${prefix}A.app/Info.plist`, content: "x".repeat(1000) },
      { name: `${prefix}A.app/bin`, content: `${"y".repeat(100000)}${Math.random()}` },
    ]);
    // The deflated data of the second file is damaged.
    const bytes = fs.readFileSync(file);
    const at = bytes.indexOf(Buffer.from(`${prefix}A.app/bin`)) + prefix.length + 14;
    for (let i = 0; i < 20; i++) bytes[at + i] ^= 0xff;
    fs.writeFileSync(file, bytes);
    const started = Date.now();
    await assert.rejects(f.run("install", { path: name }), {
      code: "DEVICE_APP_INVALID",
    });
    assert.ok(Date.now() - started < 5000);
  }
  assert.deepEqual(seen, []);
  assert.deepEqual(
    fs.existsSync(f.actions.transfers) ? fs.readdirSync(f.actions.transfers) : [],
    [],
  );
});

test("an .app holding a protected folder is refused before any of it is copied", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  const app = shopApp(f.area);
  const secrets = path.join(app, "Frameworks", ".agentpier");
  fs.mkdirSync(secrets);
  fs.writeFileSync(path.join(secrets, "token.json"), "TOKEN");
  const context = { protectedRoots: () => [secrets] };
  await assert.rejects(f.run("install", { path: "Shop.app" }, context), {
    code: "DEVICE_PATH_OUTSIDE",
  });
  await assert.rejects(
    f.run("install", { path: "Shop.app/Frameworks/.agentpier" }, context),
    { code: "DEVICE_APP_INVALID" },
  );
  // And the walk itself refuses the folder, named directly.
  const target = path.join(f.area, "..", `copy-${path.basename(f.area)}`);
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  await assert.rejects(
    copyTreeIn({
      area: areaOf(f.area),
      requested: "Shop.app/Frameworks/.agentpier",
      target,
      maxBytes: 1e6,
      protectedRoots: [secrets],
    }),
    { code: "DEVICE_PATH_OUTSIDE" },
  );
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(seen, []);
});

test("a folder over the entry limit is its own refusal", async (t) => {
  const f = fixture(t);
  shopApp(f.area);
  const target = path.join(f.area, "..", `many-${path.basename(f.area)}`);
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const error = await copyTreeIn({
    area: areaOf(f.area),
    requested: "Shop.app",
    target,
    maxBytes: 1e6,
    maxEntries: 2,
    protectedRoots: [],
  }).catch((caught) => caught);
  assert.equal(error.code, "DEVICE_FOLDER_TOO_MANY_FILES");
  assert.match(deviceToolMessage(error), /At most 2 files\./);
  assert.equal(fs.existsSync(target), false);
});

test("install takes only an .app, .zip or .ipa, and install and push wait for the owner's consent on the Mac", async (t) => {
  const f = fixture(t);
  const seen = installs(f);
  fs.mkdirSync(path.join(f.area, "Shop"));
  fs.writeFileSync(path.join(f.area, "notes.txt"), "x");
  for (const name of ["Shop", "notes.txt"])
    await assert.rejects(f.run("install", { path: name }), {
      code: "DEVICE_APP_INVALID",
    });
  shopApp(f.area);
  fs.writeFileSync(path.join(f.area, "seed.json"), "{}");
  f.simulators.appsAllowed = () => false;
  await assert.rejects(f.run("install", { path: "Shop.app" }), {
    code: "DEVICE_BRIDGE_SIMULATOR_APPS_OFF",
  });
  await assert.rejects(
    f.run("push", { path: "seed.json", devicePath: "a", package: "com.example.shop" }),
    { code: "DEVICE_BRIDGE_SIMULATOR_APPS_OFF" },
  );
  assert.deepEqual(seen, []);
  assert.deepEqual(f.ops(), []);
  // Not known (an older bridge): the bridge itself decides.
  f.simulators.appsAllowed = () => null;
  assert.equal(
    (await f.run("install", { path: "Shop.app" })).bundleId,
    "com.example.shop",
  );
});

test("a sandboxed session's pull from a simulator is not told to use a shell", async (t) => {
  const f = fixture(t);
  const error = await f
    .run(
      "pull",
      { devicePath: "Documents/a", path: "a", package: "com.example.shop" },
      { areaWritable: () => false },
    )
    .catch((caught) => caught);
  assert.equal(error.code, "DEVICE_PULL_SANDBOXED");
  const text = deviceToolMessage(error);
  assert.doesNotMatch(text, /device_shell|cat\)/);
  assert.match(text, /no shell/);
  // A container path the Mac refuses has its own sentence, not the host's.
  assert.match(
    deviceToolMessage({ code: "DEVICE_CONTAINER_PATH_INVALID" }),
    /inside the app's data container/,
  );
});

// An iPhone of the same Mac beside the simulator (iphone-source.js in memory).
function iphoneFixture(t) {
  const f = fixture(t);
  const iphones = memoryIphoneSource();
  f.service.sources.iphone = iphones;
  const phone = f.service.store.addIphone({
    name: "Owner Phone",
    bridgeId: "b-000000000001",
    udid: "00008150-001234560A38801C",
  });
  f.service.registerGrants("session", () => [
    { deviceId: f.iphone.id, manage: false },
    { deviceId: phone.id, manage: false },
  ]);
  iphones.present(phone.id, { online: true, state: "running" });
  const run = (action, input = {}) => f.run(action, { device: phone.id, ...input });
  return { ...f, iphones, phone, run };
}

test("device_install and device_push on an iPhone do not consult the simulator apps switch", async (t) => {
  const f = iphoneFixture(t);
  f.simulators.appsAllowed = () => false;
  f.iphones.answers.install = () => ({ bundleId: "com.example.shop" });
  shopApp(f.area);
  fs.writeFileSync(path.join(f.area, "seed.json"), "{}");
  assert.equal(
    (await f.run("install", { path: "Shop.app" })).bundleId,
    "com.example.shop",
  );
  f.iphones.answers.push = () => ({ bytes: 2 });
  assert.deepEqual(
    await f.run("push", {
      path: "seed.json",
      devicePath: "Documents/seed.json",
      package: "com.example.shop",
    }),
    { pushed: "Documents/seed.json", bytes: 2 },
  );
  assert.deepEqual(
    f.iphones.ops().map(([op]) => op),
    ["install", "push"],
  );
});

test("logs on an iPhone read the consoles of the apps AgentPier launched, filtered by tag as text", async (t) => {
  const f = iphoneFixture(t);
  f.iphones.answers.logs = () =>
    stream(
      "com.example.shop: boot\ncom.example.shop: [net] GET /a\ncom.example.shop: [net] GET /b\n",
    );
  assert.deepEqual(await f.run("logs", { package: "com.example.shop", tag: "net" }), {
    lines: ["com.example.shop: [net] GET /a", "com.example.shop: [net] GET /b"],
    truncated: false,
  });
  assert.deepEqual(f.iphones.ops("iosStream").at(-1), [
    "logs",
    { bundleId: "com.example.shop", maxBytes: 16 * 2 ** 20 },
  ]);
  // A text with spaces and punctuation is found as it is.
  assert.deepEqual((await f.run("logs", { tag: "[net] GET /b" })).lines, [
    "com.example.shop: [net] GET /b",
  ]);
  // The priority is checked, and the console has none to filter by.
  assert.equal((await f.run("logs", { priority: "E", lines: 1 })).lines.length, 1);
  assert.deepEqual(f.iphones.ops("iosStream").at(-1), [
    "logs",
    { maxBytes: 16 * 2 ** 20 },
  ]);
  for (const input of [
    { priority: "X" },
    { tag: "a\nb" },
    { tag: "" },
    { tag: "x".repeat(65) },
    { tag: 1 },
    { package: "../x" },
  ])
    await assert.rejects(f.run("logs", input), { code: "DEVICE_INPUT_INVALID" });
  // Nothing launched by AgentPier: the answer says why.
  f.iphones.answers.logs = () => stream("");
  const empty = await f.run("logs", { package: "com.example.shop" });
  assert.deepEqual(empty.lines, []);
  assert.match(empty.note, /only apps AgentPier launched/i);
  // Crash reports name the iPhone.
  f.iphones.answers.crashes = () => stream("");
  assert.equal(
    (await f.run("logs", { crashes: true })).note,
    "No crash report of this iPhone in the last 7 days.",
  );
});

test("device_key power on an iPhone refuses with reason iphone-lock and presses nothing", async (t) => {
  const f = iphoneFixture(t);
  const error = await f.run("key", { key: "power" }).catch((caught) => caught);
  assert.equal(error.code, "DEVICE_KEY_NOT_SUPPORTED");
  assert.deepEqual(
    [error.key, error.platform, error.reason],
    ["power", "ios", "iphone-lock"],
  );
  assert.match(deviceToolMessage(error), /passcode/);
  assert.deepEqual(f.iphones.ops(), []);
});

test("device_key volume_up on an iPhone reaches ui.key volumeUp; on a simulator it still refuses", async (t) => {
  const f = iphoneFixture(t);
  assert.deepEqual(await f.run("key", { key: "volume_up", count: 2 }), {
    pressed: "volume_up",
    count: 2,
  });
  await f.run("key", { key: "volume_down" });
  await f.run("key", { key: "home" });
  await f.run("key", { key: "enter" });
  assert.deepEqual(f.iphones.ops(), [
    ["ui.key", { key: "volumeUp" }],
    ["ui.key", { key: "volumeUp" }],
    ["ui.key", { key: "volumeDown" }],
    ["ui.key", { key: "homescreen" }],
    ["ui.type", { text: "\n" }],
  ]);
  // A key neither has is refused in an iPhone's words.
  const back = await f.run("key", { key: "back" }).catch((caught) => caught);
  assert.equal(back.code, "DEVICE_KEY_NOT_SUPPORTED");
  assert.match(deviceToolMessage(back), /^An iPhone has no such key/);
  assert.match(deviceToolMessage(back), /volume_up/);
  // The simulator beside it has no volume buttons.
  const simulator = await f
    .run("key", { device: f.iphone.id, key: "volume_up" })
    .catch((caught) => caught);
  assert.equal(simulator.code, "DEVICE_KEY_NOT_SUPPORTED");
  assert.match(deviceToolMessage(simulator), /^An iOS Simulator has no such key/);
});

test("an iPhone's screenshot too large as a PNG is the Mac's JPEG of it, and one too large even so says so", async (t) => {
  const f = iphoneFixture(t);
  f.iphones.answers.screenshot = () =>
    stream(Buffer.concat([pngHeader(1320, 2868), Buffer.alloc(64)]));
  const shot = await f.run("screenshot");
  assert.deepEqual([shot.mimeType, shot.width, shot.height], ["image/png", 1320, 2868]);
  assert.deepEqual(f.iphones.ops("iosStream"), [["screenshot", { type: "png" }]]);
  const small = iphoneFixture(t);
  small.actions.limits = { ...small.actions.limits, screenshotBytes: 200 };
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x0b, 0x34, 0x05, 0x28, 3,
    1, 0x22, 0,
  ]);
  small.iphones.answers.screenshot = ({ type }) =>
    type === "png"
      ? stream(Buffer.concat([pngHeader(1320, 2868), Buffer.alloc(500)]))
      : stream(jpeg);
  const converted = await small.run("screenshot");
  assert.deepEqual(
    [converted.mimeType, converted.width, converted.height],
    ["image/jpeg", 1320, 2868],
  );
  assert.deepEqual(small.iphones.ops("iosStream"), [
    ["screenshot", { type: "png" }],
    ["screenshot", { type: "jpeg" }],
  ]);
  small.iphones.answers.screenshot = () => stream(Buffer.alloc(500, 1));
  const error = await small.run("screenshot").catch((caught) => caught);
  assert.equal(error.code, "DEVICE_SCREEN_UNAVAILABLE");
  assert.equal(error.tooLarge, true);
  const sentence = deviceToolMessage(error);
  assert.match(sentence, /^The screenshot is larger than the limit, even as a JPEG/);
  assert.doesNotMatch(sentence, /try again/i);
});

test("an iPhone's refusals of an app say how to build it for an iPhone, not for the simulator", () => {
  for (const code of ["DEVICE_APP_WRONG_PLATFORM", "DEVICE_APP_INVALID"]) {
    const sentence = deviceToolMessage({ code, deviceKind: "iphone", platform: "ios" });
    assert.match(sentence, /-sdk iphoneos/, code);
    assert.match(sentence, /sign/, code);
    assert.doesNotMatch(sentence, /iphonesimulator|for the simulator/, code);
  }
  // A simulator keeps its own advice.
  assert.match(
    deviceToolMessage({ code: "DEVICE_APP_WRONG_PLATFORM", deviceKind: "simulator" }),
    /-sdk iphonesimulator/,
  );
  // A locked iPhone refuses launches and links too: nothing was done.
  assert.match(
    deviceToolMessage({ code: "DEVICE_LOCKED", deviceKind: "iphone" }),
    /^Nothing was done: the iPhone is locked/,
  );
});

test("a locked iPhone's refusal tells the caller to ask the owner, and a first part refused types nothing", async (t) => {
  const f = iphoneFixture(t);
  f.iphones.answers["ui.type"] = () => {
    throw deviceError("DEVICE_LOCKED");
  };
  const error = await f.run("type", { text: "hello" }).catch((caught) => caught);
  assert.equal(error.code, "DEVICE_LOCKED");
  assert.equal(error.deviceKind, "iphone");
  assert.match(deviceToolMessage(error), /passcode/);
  assert.match(deviceToolMessage(error), /device_request_takeover/);
  for (const code of [
    "DEVICE_IPHONE_DRIVER_NOT_READY",
    "DEVICE_IPHONE_DRIVER_IN_USE",
    "DEVICE_IPHONE_SCREEN_NEEDS_USB",
  ]) {
    f.iphones.answers["ui.type"] = () => {
      throw deviceError(code);
    };
    await assert.rejects(f.run("type", { text: "hello" }), { code });
  }
});

test("the shell, create, reset and delete refuse on an iPhone", async (t) => {
  const f = iphoneFixture(t);
  await assert.rejects(f.run("shell", { command: "ls" }), {
    code: "DEVICE_NOT_SUPPORTED",
    action: "shell-ios",
  });
  // The iPhone's refusal, not the grant's: a real phone is never reset or deleted.
  for (const action of ["reset", "delete"])
    await assert.rejects(f.run(action), { code: "DEVICE_NOT_SUPPORTED" });
  assert.deepEqual(f.iphones.ops(), []);
});
