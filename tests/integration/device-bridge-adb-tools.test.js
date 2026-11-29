import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  AdbServer,
  adbEnvironment,
  adbHome,
  adbTools,
  bundledFolder,
} from "../../server/features/device-bridges/client/adb-tools.js";
import { serverVersion } from "../../server/features/device-bridges/client/adb-wire.js";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";
import { launcher, zip } from "../helpers/fake-android-sdk.js";

// adb on a device bridge computer (client/adb-tools.js): which binary, and the
// bridge's own server on a private port with its own HOME. Every adb here is the
// fake (tests/fixtures/fake-adb.mjs), which refuses adb's default port 5037.
const pinned = androidManifest.platformTools.version;

function computer(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-adb-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, "fake-state");
  fs.mkdirSync(state);
  const home = bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") });
  const calls = () =>
    fs
      .readFileSync(path.join(state, "adb-calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  // A system adb of `version` in its own folder, as `<sdk>/platform-tools/adb`.
  const systemAdb = (version, name = `sdk-${version}`) => {
    const folder = path.join(dir, name, "platform-tools");
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, "adb");
    fs.writeFileSync(
      file,
      launcher("fake-adb.mjs", state, { FAKE_ANDROID_ADB: version }),
      {
        mode: 0o755,
      },
    );
    return { file, sdk: path.dirname(folder) };
  };
  return { dir, state, home, calls, systemAdb };
}

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// A manifest whose pinned platform-tools for `key` is a zip with a fake adb, and the
// fetch that serves it (with a redirect, as Google's CDN may answer).
async function pinnedArchive(c, key = "darwin-arm64") {
  const bytes = await zip([
    {
      name: "platform-tools/adb",
      content: launcher("fake-adb.mjs", c.state, { FAKE_ANDROID_ADB: pinned }),
      mode: 0o755,
    },
    {
      name: "platform-tools/source.properties",
      content: `Pkg.Revision=${pinned}\n`,
      mode: 0o644,
    },
  ]);
  const url = `https://dl.google.com/android/repository/platform-tools-fake-${key}.zip`;
  const manifest = structuredClone(androidManifest);
  manifest.platformTools.archives[key] = {
    url,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    top: "platform-tools",
    files: 2,
    expandedBytes: 1 << 20,
  };
  const requests = [];
  const fetch = async (target) => {
    requests.push(target);
    if (target === `${url}?redirected`) return new Response(bytes, { status: 200 });
    if (target === url)
      return new Response(null, {
        status: 302,
        headers: { location: `${url}?redirected` },
      });
    return new Response("no", { status: 404 });
  };
  return { manifest, fetch, requests, bytes };
}

test("a system adb of the pinned version is used as it is, and nothing is downloaded", async (t) => {
  const c = computer(t);
  const other = c.systemAdb("35.0.2");
  const good = c.systemAdb(pinned);
  const fetched = [];
  const found = await adbTools({
    home: c.home,
    env: { PATH: `${path.dirname(other.file)}:/usr/bin:/bin`, ANDROID_HOME: good.sdk },
    platform: "darwin",
    arch: "arm64",
    fetch: async (url) => fetched.push(url),
  });
  assert.deepEqual(found, {
    adb: good.file,
    version: pinned,
    origin: "system",
    problem: null,
  });
  assert.deepEqual(fetched, []);
  // `adb version` ran with the bridge's own HOME, never the computer's.
  for (const call of c.calls()) assert.equal(call.env.HOME, adbHome(c.home));
});

test("a system adb of another version is not used: the pinned archive is fetched, checked and used", async (t) => {
  const c = computer(t);
  const other = c.systemAdb("35.0.2");
  const served = await pinnedArchive(c);
  const found = await adbTools({
    home: c.home,
    env: { PATH: `${path.dirname(other.file)}:/usr/bin:/bin` },
    platform: "darwin",
    arch: "arm64",
    manifest: served.manifest,
    fetch: served.fetch,
    acceptTerms: true,
  });
  const bundled = path.join(bundledFolder(c.home, pinned), "platform-tools", "adb");
  assert.deepEqual(found, {
    adb: bundled,
    version: pinned,
    origin: "bundled",
    problem: null,
  });
  assert.ok(fs.statSync(bundled).mode & 0o100, "executable");
  assert.equal(served.requests.length, 2);
  // A second start finds it in the cache.
  const again = await adbTools({
    home: c.home,
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin",
    arch: "arm64",
    manifest: served.manifest,
    fetch: served.fetch,
    acceptTerms: true,
  });
  assert.equal(again.origin, "bundled");
  assert.equal(served.requests.length, 2);
});

test("an archive whose checksum does not match is not unpacked", async (t) => {
  const c = computer(t);
  const served = await pinnedArchive(c);
  served.manifest.platformTools.archives["darwin-arm64"].sha256 = "0".repeat(64);
  const found = await adbTools({
    home: c.home,
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin",
    arch: "arm64",
    manifest: served.manifest,
    fetch: served.fetch,
    acceptTerms: true,
  });
  assert.equal(found.problem, "ADB_DOWNLOAD_FAILED");
  assert.equal(fs.existsSync(bundledFolder(c.home, pinned)), false);
});

test("without accepted terms nothing is downloaded", async (t) => {
  const c = computer(t);
  const served = await pinnedArchive(c);
  const found = await adbTools({
    home: c.home,
    env: { PATH: "/usr/bin:/bin" },
    platform: "darwin",
    arch: "arm64",
    manifest: served.manifest,
    fetch: served.fetch,
  });
  assert.equal(found.problem, "ADB_TERMS_NOT_ACCEPTED");
  assert.deepEqual(served.requests, []);
});

test("on linux-arm64 without a system adb the result is ADB_PLATFORM_UNSUPPORTED, with one of another version ADB_VERSION_MISMATCH", async (t) => {
  const c = computer(t);
  const options = {
    home: c.home,
    platform: "linux",
    arch: "arm64",
    acceptTerms: true,
    fetch: async () => assert.fail("nothing is fetched"),
  };
  const bare = await adbTools({ ...options, env: { PATH: "/usr/bin:/bin" } });
  assert.equal(bare.problem, "ADB_PLATFORM_UNSUPPORTED");
  const other = c.systemAdb("35.0.2");
  const old = await adbTools({ ...options, env: { PATH: path.dirname(other.file) } });
  assert.equal(old.problem, "ADB_VERSION_MISMATCH");
  const good = c.systemAdb(pinned);
  const ok = await adbTools({ ...options, env: { PATH: path.dirname(good.file) } });
  assert.equal(ok.origin, "system");
});

test("the bridge's server runs on its private port with its own HOME, replaces one an earlier run left there, and never touches another server", async (t) => {
  const c = computer(t);
  const { file } = c.systemAdb(pinned);
  const port = await freePort();
  // The computer's own adb server (Android Studio's), on another port.
  const studioPort = await freePort();
  const studio = new AdbServer({
    adb: file,
    port: studioPort,
    env: adbEnvironment({
      base: { PATH: "/usr/bin:/bin" },
      home: path.join(c.dir, "studio"),
      port: studioPort,
    }),
  });
  await studio.start();
  t.after(() => studio.stop());
  const env = adbEnvironment({
    base: {
      PATH: "/usr/bin:/bin",
      ANDROID_ADB_SERVER_PORT: "5037",
      ADB_VENDOR_KEYS: "/x",
    },
    home: adbHome(c.home),
    port,
  });
  assert.equal(env.ANDROID_ADB_SERVER_PORT, String(port));
  assert.equal(env.ADB_VENDOR_KEYS, undefined);
  // A server an earlier bridge left on the private port.
  const left = new AdbServer({ adb: file, port, env });
  await left.start();
  const leftPid = left.child.pid;
  left.child = null;
  const server = new AdbServer({ adb: file, port, env });
  await server.start();
  t.after(() => server.stop());
  assert.notEqual(server.child.pid, leftPid);
  assert.equal(await serverVersion(port), 41);
  assert.equal(await serverVersion(studioPort), 41);
  const calls = c.calls();
  const killed = calls.filter((call) => call.argv.includes("kill-server"));
  assert.deepEqual(
    killed.map((call) => call.argv),
    [["-P", String(port), "kill-server"]],
  );
  for (const call of calls.filter((entry) => entry.env.HOME === adbHome(c.home)))
    assert.equal(call.env.ANDROID_ADB_SERVER_PORT, String(port));
  await server.stop();
  assert.equal(await serverVersion(port), null);
  assert.equal(await serverVersion(studioPort), 41);
});

test("a server of another bridge home on the port is left alone: ADB_PORT_IN_USE", async (t) => {
  const c = computer(t);
  const { file } = c.systemAdb(pinned);
  const port = await freePort();
  const envOf = (name) =>
    adbEnvironment({
      base: { PATH: "/usr/bin:/bin" },
      home: path.join(c.dir, name),
      port,
    });
  const first = new AdbServer({ adb: file, port, env: envOf("home-one") });
  await first.start();
  t.after(() => first.stop());
  const second = new AdbServer({ adb: file, port, env: envOf("home-two") });
  await assert.rejects(second.start(), { code: "ADB_PORT_IN_USE" });
  assert.equal(await serverVersion(port), 41);
  assert.equal(
    c.calls().some((call) => call.argv.includes("kill-server")),
    false,
  );
  // A note whose pid runs something else is no claim either.
  fs.writeFileSync(
    path.join(path.join(c.dir, "home-two"), "server.json"),
    JSON.stringify({ pid: process.pid, port }),
  );
  await assert.rejects(second.start(), { code: "ADB_PORT_IN_USE" });
  // The first home's own record lets it replace its leftover.
  first.child = null;
  const again = new AdbServer({ adb: file, port, env: envOf("home-one") });
  await again.start();
  t.after(() => again.stop());
  assert.equal(await serverVersion(port), 41);
});
