import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bridgeHome,
  checkUrl,
  readConfig,
  readState,
  clearState,
  rotateLog,
  runningCopy,
  writeConfig,
  writeState,
} from "../../server/features/device-bridges/client/bridge-home.js";

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-client-home-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "home") });
}
const mode = (file) => fs.statSync(file).mode & 0o777;

test("the default paths follow the platform and the override puts all below one folder", () => {
  const mac = bridgeHome({ HOME: "/Users/ann" }, { platform: "darwin" });
  assert.equal(mac.config, "/Users/ann/.config/agentpier-device-bridge/config.json");
  assert.equal(mac.update, "/Users/ann/.config/agentpier-device-bridge/update.json");
  assert.equal(mac.state, "/Users/ann/.config/agentpier-device-bridge/state.json");
  assert.equal(mac.cache, "/Users/ann/.cache/agentpier-device-bridge");
  assert.equal(mac.install, "/Users/ann/.local/share/agentpier-device-bridge");
  assert.equal(mac.bin, "/Users/ann/.local/bin/agentpier-device-bridge");
  assert.equal(mac.log, "/Users/ann/Library/Logs/agentpier-device-bridge.log");
  assert.equal(
    mac.launchAgent,
    "/Users/ann/Library/LaunchAgents/dev.agentpier.device-bridge.plist",
  );
  const linux = bridgeHome({ HOME: "/home/ann" }, { platform: "linux" });
  assert.equal(linux.log, null, "journald keeps the log on Linux");
  assert.equal(
    linux.systemdUnit,
    "/home/ann/.config/systemd/user/agentpier-device-bridge.service",
  );
  const own = bridgeHome(
    { HOME: "/home/ann", AGENTPIER_DEVICE_BRIDGE_HOME: "/tmp/b" },
    { platform: "linux" },
  );
  for (const [key, value] of Object.entries(own))
    if (typeof value === "string")
      assert.ok(value.startsWith("/tmp/b"), `${key} is below the override`);
  assert.equal(own.config, "/tmp/b/config.json");
  assert.equal(own.overridden, true);
});

test("config is written 0600 and atomically", (t) => {
  const home = tempHome(t);
  writeConfig(home, { url: "https://a.example", token: "t".repeat(43), name: "Mac" });
  assert.equal(mode(home.config), 0o600);
  assert.equal(mode(path.dirname(home.config)), 0o700);
  assert.deepEqual(readConfig(home), {
    url: "https://a.example",
    token: "t".repeat(43),
    name: "Mac",
  });
  // A throw before the rename leaves the old file and no temp file behind.
  assert.throws(
    () =>
      writeConfig(
        home,
        { url: "https://b.example", token: "u".repeat(43), name: "Mac" },
        {
          rename: () => {
            throw Object.assign(new Error("EIO"), { code: "EIO" });
          },
        },
      ),
    /EIO/,
  );
  assert.equal(readConfig(home).url, "https://a.example");
  assert.deepEqual(fs.readdirSync(path.dirname(home.config)), ["config.json"]);
  // A file another program left wider is narrowed again by the next write.
  fs.chmodSync(home.config, 0o644);
  writeConfig(home, { url: "https://a.example", token: "t".repeat(43), name: "Mac" });
  assert.equal(mode(home.config), 0o600);
});

test("a missing or damaged config reads as none", (t) => {
  const home = tempHome(t);
  assert.equal(readConfig(home), null);
  fs.mkdirSync(path.dirname(home.config), { recursive: true });
  fs.writeFileSync(home.config, "{ not json");
  assert.equal(readConfig(home), null);
  fs.writeFileSync(home.config, "[1]");
  assert.equal(readConfig(home), null);
});

test("the state file says online only while the process that wrote it lives", (t) => {
  const home = tempHome(t);
  assert.deepEqual(readState(home), { online: false });
  writeState(home, { online: true, since: 5, bridgeId: "b-000000000001" });
  assert.deepEqual(readState(home), {
    online: true,
    since: 5,
    bridgeId: "b-000000000001",
    pid: process.pid,
  });
  assert.equal(mode(home.state), 0o600);
  // A process that died without writing "offline" is not online.
  fs.writeFileSync(home.state, JSON.stringify({ online: true, pid: 2 ** 22 + 17 }));
  assert.equal(readState(home).online, false);
});

test("checkUrl accepts https, loopback http, and other http only with consent", () => {
  assert.equal(
    checkUrl("https://agentpier.tail1234.ts.net/").origin,
    "https://agentpier.tail1234.ts.net",
  );
  for (const url of [
    "http://127.0.0.1:4380",
    "http://localhost:4380",
    "http://127.1.2.3:1",
    "http://[::1]:4380",
  ])
    assert.equal(checkUrl(url).protocol, "http:", url);
  for (const url of [
    "http://192.168.1.20:4380",
    "http://studio.lan:4380",
    "http://x.localhost",
  ])
    assert.throws(() => checkUrl(url), { code: "URL_NOT_SECURE" }, url);
  assert.equal(
    checkUrl("http://192.168.1.20:4380", { acceptPlainHttp: true }).origin,
    "http://192.168.1.20:4380",
  );
  for (const url of [
    "ftp://a.example",
    "https://user:pw@a.example",
    "https://a.example/agentpier",
    "https://a.example/?x=1",
    "not a url",
    "",
  ])
    assert.throws(() => checkUrl(url), { code: "URL_INVALID" }, url);
});

test("a state naming another live process is a running copy; a cleared one is none", (t) => {
  const home = tempHome(t);
  assert.equal(runningCopy(home), null);
  writeState(home, { online: false });
  assert.equal(runningCopy(home), null, "this process is not another copy");
  fs.writeFileSync(home.state, JSON.stringify({ online: true, pid: process.ppid }));
  assert.equal(runningCopy(home), process.ppid);
  clearState(home);
  assert.equal(runningCopy(home), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(home.state, "utf8")), { online: false });
});

test("a log over the limit becomes .1 at a start", (t) => {
  const home = tempHome(t);
  fs.mkdirSync(path.dirname(home.log), { recursive: true });
  fs.writeFileSync(home.log, "x".repeat(20));
  rotateLog(home, 50);
  assert.equal(fs.readFileSync(home.log, "utf8").length, 20, "small logs stay");
  fs.appendFileSync(home.log, "y".repeat(40));
  rotateLog(home, 50);
  assert.equal(fs.existsSync(home.log), false);
  assert.equal(fs.readFileSync(`${home.log}.1`, "utf8").length, 60);
  rotateLog(home, 50);
  rotateLog({ ...home, log: null });
});
