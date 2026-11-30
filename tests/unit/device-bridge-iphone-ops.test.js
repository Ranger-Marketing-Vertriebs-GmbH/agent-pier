import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  appCrash,
  crashCandidates,
  readCrashFile,
} from "../../server/features/device-bridges/client/ios/crash-reports.js";
import {
  devicectlFailure,
  signingFailure,
} from "../../server/features/device-bridges/client/ios/devicectl.js";
import { appConsole } from "../../server/features/device-bridges/client/ios/iphone-logs.js";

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
