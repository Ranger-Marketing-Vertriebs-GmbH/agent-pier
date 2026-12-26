import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { fakeNodeDist } from "../helpers/fake-node-dist.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import { until } from "../helpers/live-hub-subscriber.js";
import {
  bridgeComputer,
  pairingCommand,
  run,
} from "../helpers/device-bridge-computer.js";
import {
  readConfig,
  readState,
} from "../../server/features/device-bridges/client/bridge-home.js";

// The whole way a bridge computer goes, with the built client: the pairing command
// the owner copies (the served install.sh through real curl and sh), the wrapper,
// launcher and bundle as processes, the link, and the unpair from AgentPier. The
// computer's home is a temp folder (AGENTPIER_DEVICE_BRIDGE_HOME), which has no
// autostart, so nothing reaches launchd, systemd or the real ~/.config, and the
// pairing command runs exactly as the owner copies it. The computer has no Node on
// its PATH: install.sh brings the pinned one, from a local stand-in for nodejs.org.
const PINNED = "26.12.1";

// Pairs with `command`, starts the bridge and checks what AgentPier sees, then
// unpairs from AgentPier and expects the bridge to stop for good.
async function pairConnectUnpair(t, f, place, command, url) {
  const install = await run(t, "/bin/sh", ["-c", command], place.env).done;
  assert.equal(install.code, 0, install.stdout + install.stderr);
  assert.match(install.stdout, new RegExp(`Paired as "[^"]+" with ${url}\\.`));
  assert.match(install.stdout, /has no autostart/);
  const config = readConfig(place.home);
  assert.equal(config.url, url);
  assert.equal(fs.statSync(place.home.config).mode & 0o777, 0o600);

  const hub = f.application.deviceBridges.hub;
  const bridge = run(t, place.home.bin, ["start"], place.env);
  await until(() => hub.online(config.bridgeId), 20_000);
  const { hello, origin } = hub.connection(config.bridgeId);
  // The version the bridge reports is the hash AgentPier serves for its address.
  const served = f.application.deviceBridges.files.bundle(url).hash;
  assert.equal(origin, url);
  assert.equal(hello.url, url);
  assert.equal(hello.os, process.platform);
  // The bridge runs on the Node install.sh brought, and says so.
  assert.equal(hello.node, PINNED);
  assert.equal(hello.privateNode, true);
  // On the pinned Node and the served bundle, AgentPier has nothing to update.
  const view = f.application.deviceBridges.hub
    .view()
    .find((b) => b.id === config.bridgeId);
  assert.equal(view.update.state, "current");
  assert.equal(view.update.nodeTarget, PINNED);
  assert.equal(hello.autoUpdate, true);
  assert.equal(hello.hash, served);
  // A second start of the same home sees the running bridge (by its command line).
  // The bundle itself, not the launcher, which would retry the refusal.
  const bundle = path.join(place.home.install, "agentpier-device-bridge.mjs");
  const second = await run(t, place.home.node, [bundle, "start"], place.env).done;
  assert.equal(second.code, 76, second.stdout + second.stderr);
  assert.match(second.stderr, /The bridge already runs \(process \d+\)/);
  // AgentPier counts the bridge as online from its hello on; the bridge notes it in
  // its state file, which `status` reads, once the welcome reached it. The two are
  // apart by the bridge process's next turn, so the note is waited for.
  await until(() => readState(place.home).online === true, 20_000);
  const status = await run(t, place.home.bin, ["status", "--json"], place.env).done;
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
  const again = await run(t, place.home.bin, ["start"], place.env).done;
  assert.equal(again.code, 0);
  assert.match(again.stdout, /Not paired\. Run: agentpier-device-bridge pair <code>/);
  return config;
}

test("the pairing command installs, pairs and connects the built client, and an unpair in AgentPier stops it", async (t) => {
  const distDir = await buildDeviceBridge();
  const node = (await fakeNodeDist(t)).add(PINNED);
  const f = await applicationFixture(t, { deviceBridges: { distDir, node } });
  const place = bridgeComputer(t);
  const pairing = await pairingCommand(f);
  assert.equal(
    pairing.command,
    `curl -fsSL ${f.url}/bridge/install.sh | sh -s -- --pair ${pairing.code}`,
  );
  await pairConnectUnpair(t, f, place, pairing.command, f.url);
  const installed = fs.readdirSync(place.home.install).sort();
  assert.deepEqual(installed, ["agentpier-device-bridge.mjs", "launcher.mjs", "node"]);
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
  const node = (await fakeNodeDist(t)).add(PINNED);
  const f = await applicationFixture(t, {
    deviceBridges: { distDir, node },
    network: { enabled: true, bind: "0.0.0.0", hosts: [host] },
  });
  const url = `http://${host}:${new URL(f.url).port}`;
  const pairing = await pairingCommand(f);
  const offered = pairing.addresses.find((entry) => entry.via === "network");
  assert.equal(offered.url, url);
  assert.ok(offered.command.endsWith(" --accept-plain-http"));

  // Without the consent the client refuses plain http to another computer.
  const place = bridgeComputer(t);
  const bare = offered.command.replace(/ --accept-plain-http$/, "");
  const refused = await run(t, "/bin/sh", ["-c", bare], place.env).done;
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--accept-plain-http/);
  assert.equal(readConfig(place.home), null);

  // With it, it pairs over the network host, warns, and keeps the consent.
  const config = await pairConnectUnpair(t, f, place, offered.command, url);
  assert.equal(config.acceptPlainHttp, true);
});
