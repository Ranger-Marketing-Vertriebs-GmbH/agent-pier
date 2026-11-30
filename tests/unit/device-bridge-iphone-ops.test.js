import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  appCrash,
  crashCandidates,
  readCrashFile,
} from "../../server/features/device-bridges/client/ios/crash-reports.js";
import {
  devicectlFailure,
  missingPath,
  signingFailure,
} from "../../server/features/device-bridges/client/ios/devicectl.js";
import {
  CONSOLE_APPS,
  appConsole,
} from "../../server/features/device-bridges/client/ios/iphone-logs.js";
import { iphoneOps } from "../../server/features/device-bridges/client/ios/iphone-ops.js";

// The pieces of an iPhone's apps, crash reports and logs on a bridge's Mac
// (client/ios/iphone-ops.js, iphone-logs.js) that need no devicectl, on the
// captured answers of a real iPhone (tests/fixtures/ios/, scrubbed).
const fixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/ios/${name}`, import.meta.url)));

test("the captured crash listing yields the app crash in Retired/, and only within 7 days", () => {
  const { files } = fixture("devicectl-crash-files.json").result;
  // The listing was taken on 2026-11-30; the app crash is from 2026-11-23 20:29.
  const now = Date.parse("2026-11-30T12:00:00Z");
  assert.deepEqual(crashCandidates(files, { now }), [
    {
      path: "Retired/ExampleApp-2026-11-23-212950.ips",
      name: "ExampleApp-2026-11-23-212950.ips",
      at: Date.parse("2026-11-23T20:29:50.000Z"),
      size: 53535,
    },
  ]);
  assert.deepEqual(
    crashCandidates(files, { now: Date.parse("2026-12-02T12:00:00Z") }),
    [],
  );
});

test("the captured iPhone app crash is read for its own bundle id only", () => {
  const file = new URL("../fixtures/ios/crash-iphone-app.ips", import.meta.url).pathname;
  const report = readCrashFile(file, { bundleId: "com.example.app1", accept: appCrash });
  assert.equal(report.truncated, false);
  assert.match(report.text, /^\{"app_name": "ExampleApp"/);
  assert.equal(
    readCrashFile(file, { bundleId: "com.example.app2", accept: appCrash }),
    null,
  );
  // Not an app crash: a report whose header names another bug type.
  assert.equal(readCrashFile(file, { accept: (head) => !appCrash(head) }), null);
});

test("crash candidates skip the watch, links, folders, other kinds and odd paths", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const entry = (relativePath, { bug = "309", link = false, dir = false } = {}) => ({
    relativePath,
    name: relativePath,
    metadata: {
      extendedAttributes: bug ? { bug_type: bug } : {},
      lastModDate: "2026-11-30T10:00:00.000Z",
      size: 10,
    },
    resources: { isDirectory: dir, isSymbolicLink: link },
  });
  const files = [
    entry("ProxiedDevice-11111111-2222-4333-8444-555555555555/App-1.ips"),
    entry("Retired/App-link.ips", { link: true }),
    entry("Retired", { dir: true, bug: null }),
    entry("Jetsam-1.ips", { bug: "298" }),
    entry("Retired/-rf.ips"),
    entry("Retired/../x.ips"),
    entry("App\n.ips"),
    entry("App-1.ips.ca.synced"),
    entry("Retired/App-2.ips"),
    // No bug_type attribute: read, and judged by its header.
    entry("App-3.ips", { bug: null }),
  ];
  assert.deepEqual(
    crashCandidates(files, { now }).map((candidate) => candidate.path),
    ["Retired/App-2.ips", "App-3.ips"],
  );
});

test("a devicectl install refusal over a profile or signature is a signing failure", () => {
  const failure = (underlying) =>
    devicectlFailure({
      code: 3002,
      domain: "com.apple.dt.CoreDeviceError",
      userInfo: {
        NSLocalizedDescription: { string: "Failed to install the app on the device." },
        ...(underlying && { NSUnderlyingError: { error: underlying } }),
      },
    });
  const signing = failure({
    code: 13,
    domain: "MIInstallerErrorDomain",
    userInfo: {
      NSLocalizedDescription: {
        string:
          "Failed to verify code signature of /private/var/x.app : 0xe8008015 (A valid provisioning profile for this executable was not found.)",
      },
    },
  });
  assert.equal(signingFailure(signing), true);
  // Only the top domain and code are the detail; the words stay on the Mac.
  assert.equal(signing.detail, "com.apple.dt.CoreDeviceError 3002");
  assert.doesNotMatch(JSON.stringify(signing), /provisioning|private/);
  assert.equal(signingFailure(failure(null)), false);
  assert.equal(
    signingFailure(failure({ code: 4, domain: "NSPOSIXErrorDomain", userInfo: {} })),
    false,
  );
});

test("an app's console keeps whole lines, its last bytes only, and is read per app", () => {
  const consoles = appConsole({ maxBytes: 32, maxApps: 2 });
  const demo = consoles.feed("U1", "com.example.demo");
  demo.write(Buffer.from("first line\nsecond "));
  demo.write(Buffer.from("line\n"));
  assert.equal(
    consoles.read("U1", "com.example.demo"),
    "com.example.demo: first line\ncom.example.demo: second line\n",
  );
  demo.write(Buffer.from("a much longer third line here\n"));
  // Only the last 32 bytes of lines are kept, whole lines only.
  assert.equal(
    consoles.read("U1", "com.example.demo"),
    "com.example.demo: a much longer third line here\n",
  );
  // A line without its end is shown once the app ends.
  demo.write(Buffer.from("no end"));
  demo.end();
  assert.match(consoles.read("U1", "com.example.demo"), /: no end\n$/);
  // Nothing for an app that was not launched, or another phone.
  assert.equal(consoles.read("U1", "com.example.other"), "");
  assert.equal(consoles.read("U2"), "");
  // At most maxApps apps are kept: the oldest goes.
  consoles.feed("U1", "com.example.b").write(Buffer.from("b\n"));
  consoles.feed("U1", "com.example.c").write(Buffer.from("c\n"));
  assert.equal(consoles.read("U1", "com.example.demo"), "");
  assert.equal(consoles.read("U1"), "com.example.b: b\ncom.example.c: c\n");
  // An over-long line is cut, not kept whole.
  consoles.feed("U1", "com.example.c").write(Buffer.from(`${"x".repeat(100)}\n`));
  assert.ok(consoles.read("U1", "com.example.c").length <= 32 + 40);
});

// devicectl in memory for iphoneOps: `answers[<first three words>](args)` answers
// a call; `calls` lists each call's words before the options.
function memoryDevicectl(answers) {
  const calls = [];
  return {
    calls,
    async json(args) {
      calls.push(args);
      const answer = answers[args.slice(0, 3).join(" ")];
      if (!answer)
        throw Object.assign(new Error("unexpected"), { code: "TEST_UNEXPECTED" });
      return answer(args);
    },
    async checkUnlocked() {},
    child: (args) => ({
      command: "/fake/xcrun",
      argv: ["devicectl", ...args],
      env: {},
      answer: () => ({}),
    }),
  };
}

// A console child as spawn would give it, ended by kill().
function memorySpawn(onSpawn = () => {}) {
  const children = [];
  const spawn = (command, argv) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.argv = argv;
    child.signals = [];
    child.kill = (signal) => {
      child.signals.push(signal);
      setImmediate(() => child.emit("close", null));
      return true;
    };
    children.push(child);
    onSpawn(child, argv);
    return child;
  };
  return { spawn, children };
}

// An `ios` channel as iphone-ops.js writes to it.
function memoryChannel() {
  const out = new PassThrough();
  const chunks = [];
  out.on("data", (chunk) => chunks.push(chunk));
  let close;
  const channel = {
    done: false,
    closed: new Promise((resolve) => (close = resolve)),
    stream: () => out,
    close(code) {
      channel.done = true;
      channel.code = code;
      close();
    },
    async exitWith(exit) {
      channel.done = true;
      channel.exit = exit;
      close();
    },
    bytes: () => Buffer.concat(chunks),
  };
  return channel;
}

test("at most 16 app consoles live: a launch beyond ends the oldest console", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iphone-consoles-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const running = [];
  const url = (id) => `file:///private/var/containers/Bundle/Application/${id}/A.app/`;
  const devicectl = memoryDevicectl({
    "device info apps": (args) => {
      const id = args[args.indexOf("--bundle-id") + 1];
      return {
        apps: [{ bundleIdentifier: id.toLowerCase(), url: url(id.toLowerCase()) }],
      };
    },
    "device info processes": () => ({ runningProcesses: running }),
  });
  const { spawn, children } = memorySpawn((child, argv) => {
    const id = argv.at(-1).toLowerCase();
    running.push({ executable: `${url(id)}A`, processIdentifier: running.length + 100 });
  });
  const ops = iphoneOps({ devicectl, runDir: dir, spawn });
  for (let i = 1; i <= 17; i++) {
    const { pid } = await ops.launch({ udid: "U1", bundleId: `com.example.App${i}` });
    assert.ok(pid >= 100);
  }
  assert.equal(children.length, 17);
  assert.equal(ops.children.size, CONSOLE_APPS);
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
  assert.ok(children.slice(1).every((child) => child.signals.length === 0));
  // A launch again of a kept app (any case of its id) ends its own console only.
  await ops.launch({ udid: "U1", bundleId: "COM.EXAMPLE.APP2" });
  assert.deepEqual(children[1].signals, ["SIGTERM"]);
  assert.ok(children.slice(2, 17).every((child) => child.signals.length === 0));
  assert.equal(ops.children.size, CONSOLE_APPS);
  // Forgetting the phone ends its consoles and drops their lines.
  children[5].stdout.write("hello\n");
  await new Promise((resolve) => setImmediate(resolve));
  const before = memoryChannel();
  ops.logs(before, { udid: "U1", bundleId: "com.example.app6", maxBytes: 1000 });
  await before.closed;
  assert.equal(before.bytes().toString(), "com.example.App6: hello\n");
  ops.forget("U1");
  assert.equal(ops.children.size, 0);
  assert.ok(children.slice(2, 17).every((child) => child.signals.includes("SIGTERM")));
  const after = memoryChannel();
  ops.logs(after, { udid: "U1", maxBytes: 1000 });
  await after.closed;
  assert.equal(after.bytes().length, 0);
});

test("a launch whose process read fails keeps trying and answers pid null at worst", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iphone-pid-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let reads = 0;
  let clock = 0;
  const devicectl = memoryDevicectl({
    "device info apps": () => ({
      apps: [{ bundleIdentifier: "com.example.a", url: "file:///x/A.app/" }],
    }),
    "device info processes": () => {
      reads++;
      // The first read (before the launch) works; the ones after fail.
      if (reads > 1)
        throw Object.assign(new Error("x"), { code: "DEVICE_IPHONE_FAILED" });
      return { runningProcesses: [] };
    },
  });
  const { spawn } = memorySpawn();
  const ops = iphoneOps({
    devicectl,
    runDir: dir,
    spawn,
    now: () => (clock += 1000),
  });
  assert.deepEqual(await ops.launch({ udid: "U1", bundleId: "com.example.a" }), {
    pid: null,
  });
  assert.ok(reads > 2, String(reads));
});

test("pull refuses a folder, a link and a file over maxBytes before copying, and a full disk", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iphone-pull-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const entry = (relativePath, { size = 10, folder = false, link = false } = {}) => ({
    relativePath,
    name: relativePath,
    metadata: { size },
    resources: { isDirectory: folder, isSymbolicLink: link },
  });
  const devicectl = memoryDevicectl({
    "device info files": () => ({
      files: [
        entry("Documents/big.bin", { size: 5000 }),
        entry("Documents/sub", { folder: true }),
        entry("Documents/link", { link: true }),
        entry("Documents/a.txt"),
      ],
    }),
  });
  let free = 10 << 30;
  const ops = iphoneOps({ devicectl, runDir: dir, freeBytes: () => free });
  const pull = async (devicePath, maxBytes = 1000) => {
    const channel = memoryChannel();
    ops.pull(channel, {
      udid: "U1",
      bundleId: "com.example.a",
      path: devicePath,
      maxBytes,
    });
    await channel.closed;
    return channel.code;
  };
  assert.equal(await pull("Documents/big.bin"), "DEVICE_FILE_TOO_LARGE");
  assert.equal(await pull("Documents/sub"), "DEVICE_FILE_NOT_FOUND");
  assert.equal(await pull("Documents/link"), "DEVICE_CONTAINER_PATH_INVALID");
  assert.equal(await pull("Documents/none.txt"), "DEVICE_FILE_NOT_FOUND");
  free = 0;
  assert.equal(await pull("Documents/a.txt"), "DEVICE_BRIDGE_DISK_FULL");
  // Each was looked up in its folder, and nothing was copied.
  assert.ok(devicectl.calls.every((args) => args[1] === "info"));
  assert.deepEqual(devicectl.calls[0].slice(3), [
    "-d",
    "U1",
    "--domain-type",
    "appDataContainer",
    "--domain-identifier",
    "com.example.a",
    "--subdirectory",
    "Documents",
  ]);
});

test("only devicectl's missing-file error is DEVICE_FILE_NOT_FOUND", () => {
  const failure = (underlying) =>
    devicectlFailure({
      code: 3,
      domain: "CoreDevice.ActionError",
      userInfo: underlying ? { NSUnderlyingError: { error: underlying } } : {},
    });
  assert.equal(
    missingPath(failure({ domain: "NSCocoaErrorDomain", code: 4, userInfo: {} })),
    true,
  );
  assert.equal(
    missingPath(failure({ domain: "NSPOSIXErrorDomain", code: 2, userInfo: {} })),
    true,
  );
  assert.equal(missingPath(failure(null)), false);
  assert.equal(
    missingPath(
      failure({ domain: "com.apple.dt.CoreDeviceError", code: 1001, userInfo: {} }),
    ),
    false,
  );
});

test("a watch's reports are skipped at any depth", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  const entry = (relativePath) => ({
    relativePath,
    metadata: {
      extendedAttributes: { bug_type: "309" },
      lastModDate: "2026-11-30T10:00:00.000Z",
      size: 1,
    },
    resources: { isDirectory: false, isSymbolicLink: false },
  });
  assert.deepEqual(
    crashCandidates(
      [entry("Retired/ProxiedDevice-1111/App-1.ips"), entry("Retired/App-2.ips")],
      { now },
    ).map((candidate) => candidate.path),
    ["Retired/App-2.ips"],
  );
});

test("reading a console walks back from its end and keeps the order", () => {
  const consoles = appConsole({ maxBytes: 1000 });
  const a = consoles.feed("U1", "com.example.A");
  for (let i = 0; i < 50; i++) a.write(Buffer.from(`line ${i}\n`));
  consoles.feed("U1", "com.example.b").write(Buffer.from("other\n"));
  // The newest whole lines within maxBytes, the other app's last.
  assert.equal(
    consoles.read("U1", null, 45),
    "com.example.A: line 49\ncom.example.b: other\n",
  );
  // Bundle ids in any case name the same app.
  assert.equal(consoles.read("U1", "COM.EXAMPLE.B"), "com.example.b: other\n");
});
