import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import { until } from "../helpers/live-hub-subscriber.js";
import {
  bridgeHome,
  readConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";

// The whole way a bridge computer goes, with the built client: the pairing command
// the owner copies (the served install.sh through real curl and sh), the wrapper,
// launcher and bundle as processes, the link, and the unpair from AgentPier. The
// computer's home is a temp folder (AGENTPIER_DEVICE_BRIDGE_HOME), which has no
// autostart, so nothing reaches launchd, systemd or the real ~/.config, and the
// pairing command runs exactly as the owner copies it.

function computer(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-e2e-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    HOME: dir,
    AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own"),
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  };
  return { dir, env, home: bridgeHome(env) };
}

// Runs `file args` without blocking the event loop: the application answers from
// this process.
function exec(t, file, args, env) {
  const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  // SIGTERM first: the launcher forwards it, so the bridge child never outlives a
  // failed test; SIGKILL only if it does not end.
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await ended;
    clearTimeout(timer);
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const done = new Promise((resolve) =>
    child.once("exit", (code) => resolve({ code, stdout, stderr })),
  );
  return { child, done, output: () => stdout + stderr };
}

async function pairingCommand(f) {
  const made = await f.request("/api/devices/bridges/pairing", { method: "POST" });
  assert.equal(made.status, 201);
  return made.json();
}

// Pairs with `command`, starts the bridge and checks what AgentPier sees, then
// unpairs from AgentPier and expects the bridge to stop for good.
async function pairConnectUnpair(t, f, place, command, url) {
  const install = await exec(t, "/bin/sh", ["-c", command], place.env).done;
  assert.equal(install.code, 0, install.stdout + install.stderr);
  assert.match(install.stdout, new RegExp(`Paired as "[^"]+" with ${url}\\.`));
  assert.match(install.stdout, /has no autostart/);
  const config = readConfig(place.home);
  assert.equal(config.url, url);
  assert.equal(fs.statSync(place.home.config).mode & 0o777, 0o600);

  const hub = f.application.deviceBridges.hub;
  const bridge = exec(t, place.home.bin, ["start"], place.env);
  await until(() => hub.online(config.bridgeId), 20_000);
  const { hello, origin } = hub.connection(config.bridgeId);
  // The version the bridge reports is the hash AgentPier serves for its address.
  const served = f.application.deviceBridges.files.bundle(url).hash;
  assert.equal(origin, url);
  assert.equal(hello.url, url);
  assert.equal(hello.os, process.platform);
  assert.equal(hello.node, process.versions.node);
  assert.equal(hello.autoUpdate, true);
  assert.equal(hello.hash, served);
  const status = await exec(t, place.home.bin, ["status", "--json"], place.env).done;
  assert.equal(status.code, 0, status.stderr);
  assert.deepEqual(
    (({ paired, url: at, online, autostart }) => ({ paired, at, online, autostart }))(
      JSON.parse(status.stdout),
    ),
    // A separate home has no autostart: it never drives the computer's real one.
    { paired: true, at: url, online: true, autostart: "unsupported" },
  );

  const removed = await f.request(`/api/devices/bridges/${config.bridgeId}`, {
    method: "DELETE",
  });
  assert.equal(removed.status, 204);
  const ended = await bridge.done;
  assert.equal(ended.code, 0, ended.stdout + ended.stderr);
  assert.match(ended.stderr, /unpaired this computer/);
  assert.ok(!bridge.output().includes(config.token), "the token is never logged");
  assert.equal(readConfig(place.home).unpaired, true);
  assert.equal(readConfig(place.home).token, undefined);
  // A later start knows it is unpaired and does not knock.
  const again = await exec(t, place.home.bin, ["start"], place.env).done;
  assert.equal(again.code, 0);
  assert.match(again.stdout, /Not paired\. Run: agentpier-device-bridge pair <code>/);
  return config;
}

test("the pairing command installs, pairs and connects the built client, and an unpair in AgentPier stops it", async (t) => {
  const distDir = await buildDeviceBridge();
  const f = await applicationFixture(t, { deviceBridges: { distDir } });
  const place = computer(t);
  const pairing = await pairingCommand(f);
  assert.equal(
    pairing.command,
    `curl -fsSL ${f.url}/bridge/install.sh | sh -s -- --pair ${pairing.code}`,
  );
  await pairConnectUnpair(t, f, place, pairing.command, f.url);
  const installed = fs.readdirSync(place.home.install).sort();
  assert.deepEqual(installed, ["agentpier-device-bridge.mjs", "launcher.mjs"]);
});

test("in plain-HTTP network mode the client pairs and connects over the LAN address with consent", async (t) => {
  const host = "bridge-lab.localhost";
  try {
    await dns.lookup(host);
  } catch {
    t.skip(`${host} does not resolve here`);
    return;
  }
  const distDir = await buildDeviceBridge();
  const f = await applicationFixture(t, {
    deviceBridges: { distDir },
    network: { enabled: true, bind: "0.0.0.0", hosts: [host] },
  });
  const url = `http://${host}:${new URL(f.url).port}`;
  const pairing = await pairingCommand(f);
  const offered = pairing.addresses.find((entry) => entry.via === "network");
  assert.equal(offered.url, url);
  assert.ok(offered.command.endsWith(" --accept-plain-http"));

  // Without the consent the client refuses plain http to another computer.
  const place = computer(t);
  const bare = offered.command.replace(/ --accept-plain-http$/, "");
  const refused = await exec(t, "/bin/sh", ["-c", bare], place.env).done;
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--accept-plain-http/);
  assert.equal(readConfig(place.home), null);

  // With it, it pairs over the network host, warns, and keeps the consent.
  const config = await pairConnectUnpair(t, f, place, offered.command, url);
  assert.equal(config.acceptPlainHttp, true);
});
