import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";
import {
  buildProblem,
  processLock,
  wdaDeviceBuild,
} from "../../server/features/device-bridges/client/ios/wda-device-build.js";
import {
  IPHONE_UDID,
  XCODE,
  archiveFetch,
  fakeWdaSource,
  fakeXcode,
} from "../helpers/fake-xcode.js";

// WebDriverAgent for real iPhones (client/ios/wda-device-build.js): fetched from
// the pinned source, built with xcodebuild for the owner's team and kept per
// (version, Xcode build, team). The fake Xcode answers build-for-testing
// (tests/fixtures/fake-xcodebuild-device.mjs); nothing reaches a real Xcode, a
// keychain or the network.
const timeout = 60_000;
const OTHER = "00008150-001234560A38801C";

async function buildMac(t, { team = "ABCDE12345", served, hangMs, lockPollMs } = {}) {
  const fake = fakeXcode(t, { iphones: [{ udid: IPHONE_UDID }] });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wda-build-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  const source = await fakeWdaSource();
  const host = archiveFetch(served ?? new Map([[source.source.url, source.bytes]]));
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    AGENTPIER_TEST_SECRET: "never passed on",
    ...fake.env,
  };
  let current = team;
  const changes = [];
  const build = wdaDeviceBuild({
    home,
    xcode: () => ({ xcode: { ...XCODE, developerDir: fake.env.DEVELOPER_DIR }, env }),
    team: () => current,
    manifest: source.manifest,
    fetch: host.fetch,
    onChange: () => changes.push(build.capability()),
    ...(hangMs && { hangMs }),
    ...(lockPollMs && { lockPollMs }),
  });
  return {
    fake,
    home,
    build,
    host,
    changes,
    setTeam: (id) => (current = id),
    builds: () => fake.xcodebuildCalls("build-for-testing"),
    folder: (key) => path.join(home.cache, "wda-device", key),
  };
}

test(
  "a checksum mismatch gives WDA_DOWNLOAD_FAILED and leaves no folder",
  { timeout },
  async (t) => {
    const wrong = await fakeWdaSource({
      extra: [{ name: "WebDriverAgent-16.15.3/extra", content: "x", mode: 0o644 }],
    });
    const source = await fakeWdaSource();
    const mac = await buildMac(t, {
      served: new Map([[source.source.url, wrong.bytes]]),
    });
    const answer = await mac.build.ensure({ udid: IPHONE_UDID });
    assert.deepEqual(answer, { problem: "WDA_DOWNLOAD_FAILED" });
    assert.deepEqual(mac.build.capability(), {
      version: "16.15.3",
      state: "failed",
      problem: "WDA_DOWNLOAD_FAILED",
    });
    assert.equal(mac.builds().length, 0);
    const sources = path.join(mac.home.cache, "wda-source");
    assert.deepEqual(fs.readdirSync(sources), []);
    // From github.com to codeload.github.com only.
    assert.ok(
      mac.host.requests.every((url) =>
        ["github.com", "codeload.github.com"].includes(new URL(url).hostname),
      ),
    );
  },
);

test(
  "the build names the team, automatic signing, device registration and the agentpier bundle id",
  { timeout },
  async (t) => {
    const mac = await buildMac(t);
    assert.equal(mac.build.capability().state, "absent");
    const answer = await mac.build.ensure({ udid: IPHONE_UDID });
    const key = "16.15.3-17F113-ABCDE12345";
    const folder = mac.folder(key);
    assert.deepEqual(answer, {
      app: path.join(
        folder,
        "dd/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app",
      ),
      xctestrun: path.join(
        folder,
        "dd/Build/Products/WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun",
      ),
      runnerId: "dev.agentpier.wda.abcde12345.xctrunner",
      devices: [IPHONE_UDID],
    });
    const [call] = mac.builds();
    const project = path.join(
      mac.home.cache,
      "wda-source/16.15.3/WebDriverAgent.xcodeproj",
    );
    assert.deepEqual(call.argv, [
      "build-for-testing",
      "-project",
      project,
      "-scheme",
      "WebDriverAgentRunner",
      "-destination",
      `id=${IPHONE_UDID}`,
      "-derivedDataPath",
      path.join(folder, "dd"),
      "-allowProvisioningUpdates",
      "-allowProvisioningDeviceRegistration",
      "DEVELOPMENT_TEAM=ABCDE12345",
      "CODE_SIGN_STYLE=Automatic",
      "PRODUCT_BUNDLE_IDENTIFIER=dev.agentpier.wda.abcde12345",
    ]);
    // On the chosen Xcode, in the source folder, with a clean environment.
    assert.equal(call.developerDir, mac.fake.env.DEVELOPER_DIR);
    assert.equal(call.cwd, path.dirname(project));
    assert.deepEqual(
      // macOS adds __CF_USER_TEXT_ENCODING to every process.
      call.env.filter((name) => !/^(?:USER|LOGNAME|TMPDIR|__CF_\w+)$/.test(name)),
      ["DEVELOPER_DIR", "HOME", "LANG", "PATH"],
    );
    assert.deepEqual(mac.fake.registered(), { ABCDE12345: [IPHONE_UDID] });
    const built = JSON.parse(fs.readFileSync(path.join(folder, "build.json"), "utf8"));
    assert.equal(built.state, "ready");
    assert.deepEqual(built.devices, [IPHONE_UDID]);
    assert.match(fs.readFileSync(path.join(folder, "build.log"), "utf8"), /SUCCEEDED/);
    assert.deepEqual(mac.build.capability(), {
      version: "16.15.3",
      state: "ready",
      problem: null,
    });
    assert.deepEqual(
      [...new Set(mac.changes.map((change) => change.state))],
      ["downloading", "building", "ready"],
    );
  },
);

test(
  "a second ensure for the same key and a listed device runs no xcodebuild",
  { timeout },
  async (t) => {
    const mac = await buildMac(t);
    // Two at once while nothing is built share one build.
    const [first, second] = await Promise.all([
      mac.build.ensure({ udid: IPHONE_UDID }),
      mac.build.ensure({ udid: IPHONE_UDID }),
    ]);
    assert.deepEqual(second, first);
    // Built already: another phone gets the same build (its install tells whether
    // the profile covers it).
    assert.deepEqual(await mac.build.ensure({ udid: OTHER }), first);
    assert.equal(mac.builds().length, 1);
    assert.equal(mac.host.requests.length, 2);
    // A bridge that starts again finds it in the cache.
    const restarted = wdaDeviceBuild({
      home: mac.home,
      xcode: () => ({ xcode: XCODE, env: {} }),
      team: () => "ABCDE12345",
      manifest: (await fakeWdaSource()).manifest,
    });
    assert.equal(restarted.capability().state, "ready");
    assert.deepEqual(await restarted.ensure({ udid: IPHONE_UDID }), first);
  },
);

test("a new team builds again into its own folder", { timeout }, async (t) => {
  const mac = await buildMac(t);
  await mac.build.ensure({ udid: IPHONE_UDID });
  mac.setTeam("ZYXWV98765");
  assert.equal(mac.build.capability().state, "absent");
  const answer = await mac.build.ensure({ udid: IPHONE_UDID });
  assert.equal(answer.runnerId, "dev.agentpier.wda.zyxwv98765.xctrunner");
  assert.ok(answer.app.startsWith(mac.folder("16.15.3-17F113-ZYXWV98765")));
  assert.equal(mac.builds().length, 2);
  // The source is fetched once; the other team's build is removed.
  assert.equal(mac.host.requests.length, 2);
  assert.deepEqual(fs.readdirSync(path.join(mac.home.cache, "wda-device")), [
    "16.15.3-17F113-ZYXWV98765",
  ]);
  // No team: nothing to build.
  mac.setTeam(null);
  assert.deepEqual(await mac.build.ensure({ udid: IPHONE_UDID }), {
    problem: "TEAM_NOT_SET",
  });
});

test(
  "errSecInternalComponent gives WDA_KEYCHAIN_LOCKED; No Accounts gives XCODE_NO_ACCOUNT; no certificate WDA_SIGNING_FAILED",
  { timeout },
  async (t) => {
    const mac = await buildMac(t);
    const cases = [
      [
        "Command CodeSign failed with a nonzero exit code\nerrSecInternalComponent",
        "WDA_KEYCHAIN_LOCKED",
      ],
      [
        "error: No profiles for 'dev.agentpier.wda.abcde12345.xctrunner' were found\nerror: User interaction is not allowed.",
        "WDA_KEYCHAIN_LOCKED",
      ],
      ["error: No Accounts: Add a new account in Accounts settings.", "XCODE_NO_ACCOUNT"],
      // No Apple Development certificate on this Mac: a certificate step, not the
      // account.
      [
        'error: No signing certificate "iOS Development" found: No "iOS Development" signing certificate matching team ID "ABCDE12345" with a private key was found.',
        "WDA_SIGNING_FAILED",
      ],
      [
        "error: Revoke certificate: Your account already has an Apple Development signing certificate for this machine, but its private key is not installed in your keychain.",
        "WDA_SIGNING_FAILED",
      ],
      [
        'error: Provisioning profile "iOS Team Provisioning Profile: *" doesn\'t include the currently selected device',
        "WDA_SIGNING_FAILED",
      ],
      ["error: Build input file cannot be found", "WDA_BUILD_FAILED"],
    ];
    for (const [text, problem] of cases) {
      assert.equal(buildProblem(text), problem, text);
      mac.fake.behaveBuild({ fail: text });
      assert.deepEqual(await mac.build.ensure({ udid: IPHONE_UDID, retry: true }), {
        problem,
      });
      assert.equal(mac.build.capability().problem, problem);
    }
  },
);

test("a failed build is not retried without retry", { timeout }, async (t) => {
  const mac = await buildMac(t);
  mac.fake.behaveBuild({ fail: "error: something broke" });
  assert.deepEqual(await mac.build.ensure({ udid: IPHONE_UDID }), {
    problem: "WDA_BUILD_FAILED",
  });
  assert.deepEqual(await mac.build.ensure({ udid: IPHONE_UDID }), {
    problem: "WDA_BUILD_FAILED",
  });
  assert.equal(mac.builds().length, 1);
  // The owner's "Try again" builds again.
  mac.fake.behaveBuild({});
  const answer = await mac.build.ensure({ udid: IPHONE_UDID, retry: true });
  assert.equal(answer.runnerId, "dev.agentpier.wda.abcde12345.xctrunner");
  assert.equal(mac.builds().length, 2);
});

test(
  "a codesign that waits for the keychain is ended and gives WDA_KEYCHAIN_LOCKED",
  { timeout },
  async (t) => {
    const mac = await buildMac(t, { hangMs: 400 });
    mac.fake.behaveBuild({ hang: true });
    const started = Date.now();
    assert.deepEqual(await mac.build.ensure({ udid: IPHONE_UDID }), {
      problem: "WDA_KEYCHAIN_LOCKED",
    });
    assert.ok(Date.now() - started < 10_000);
    // Our xcodebuild is gone, and the lock with it.
    assert.ok(!fs.existsSync(path.join(mac.home.cache, "wda-device", ".lock")));
    // So is a codesign that left its process group: it named our derived data.
    const { pid } = JSON.parse(
      fs.readFileSync(path.join(mac.fake.state, "wda-codesign.json"), "utf8"),
    );
    const gone = () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    t.after(() => !gone() && process.kill(pid, "SIGKILL"));
    for (const end = Date.now() + 5000; !gone() && Date.now() < end;)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(gone(), "the stray codesign still runs");
  },
);

test(
  "a phone the profile lacks is registered by building again",
  { timeout },
  async (t) => {
    const mac = await buildMac(t);
    await mac.build.ensure({ udid: IPHONE_UDID });
    const answer = await mac.build.ensure({ udid: OTHER, register: true });
    assert.deepEqual(answer.devices, [IPHONE_UDID, OTHER]);
    assert.equal(mac.builds().length, 2);
    assert.deepEqual(mac.fake.registered(), { ABCDE12345: [IPHONE_UDID, OTHER] });
    const run = JSON.parse(fs.readFileSync(answer.xctestrun, "utf8"));
    assert.deepEqual(run.devices, [IPHONE_UDID, OTHER]);
  },
);

test(
  "a build lock left by a crashed or rebooted bridge does not block the build",
  { timeout },
  async (t) => {
    const mac = await buildMac(t);
    const lock = path.join(mac.home.cache, "wda-device", ".lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    // Our own pid (alive) with another start time: after a reboot the pid is
    // someone else's. An old lock of a bare pid, and a dead pid, are stale too.
    for (const stale of [
      JSON.stringify({ pid: process.pid, started: "Mon Jan  1 00:00:00 2024" }),
      String(process.pid),
      JSON.stringify({ pid: 2 ** 22 + 12345, started: "x" }),
    ]) {
      fs.writeFileSync(lock, stale);
      const answer = await mac.build.ensure({ udid: IPHONE_UDID, retry: true });
      assert.equal(answer.runnerId, "dev.agentpier.wda.abcde12345.xctrunner", stale);
      fs.rmSync(path.join(mac.home.cache, "wda-device", "16.15.3-17F113-ABCDE12345"), {
        recursive: true,
      });
    }
    assert.ok(!fs.existsSync(lock));
  },
);

test(
  "a build of another live bridge is waited for, not taken as a failure",
  { timeout },
  async (t) => {
    const mac = await buildMac(t, { lockPollMs: 50 });
    const lock = path.join(mac.home.cache, "wda-device", ".lock");
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    // A live holder: this very process as it started (another bridge process).
    fs.writeFileSync(lock, JSON.stringify(processLock(process.pid)));
    const answer = mac.build.ensure({ udid: IPHONE_UDID });
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(mac.builds().length, 0);
    assert.notEqual(mac.build.capability().state, "failed");
    fs.rmSync(lock);
    assert.equal((await answer).runnerId, "dev.agentpier.wda.abcde12345.xctrunner");
    assert.equal(mac.builds().length, 1);
  },
);
