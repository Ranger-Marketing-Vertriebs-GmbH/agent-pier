import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { fakeNodeDist } from "../helpers/fake-node-dist.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import {
  bridgeComputer,
  pairingCommand,
  run,
} from "../helpers/device-bridge-computer.js";
import { subscribe, until } from "../helpers/live-hub-subscriber.js";
import {
  BRIDGE_BUNDLE,
  BRIDGE_PLACEHOLDER,
} from "../../server/features/device-bridges/bridge-files.js";
import {
  readConfig,
  readJson,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { main } from "../../server/features/device-bridges/client/main.js";
import { CLOSE } from "../../server/features/device-bridges/protocol/constants.js";

// Self-update end to end with the built client as real processes: the pairing
// command, the wrapper, the launcher and the bundle, against a whole application on
// a random port that serves bundle A and then B from its own copy of the build. An
// AgentPier update is a server restart, which ends every link with 1001; the test
// does the same with the hub. The computer has its own home (no autostart) and a
// probation of 2 s instead of 60 s. Its Node is its own, from a local stand-in for
// nodejs.org (fake-node-dist.js) whose pin the test changes as AgentPier would.
const PROBATION_MS = 2000;
const LONG = 40_000;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const NODE_A = "26.12.1";
const NODE_B = "26.13.0";

async function servedBuild(t) {
  const built = await buildDeviceBridge();
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-update-dist-"));
  t.after(() => fs.rmSync(distDir, { recursive: true, force: true }));
  fs.cpSync(built, distDir, { recursive: true });
  const file = path.join(distDir, BRIDGE_BUNDLE);
  const original = fs.readFileSync(file, "utf8");
  let generation = 0;
  return {
    distDir,
    original,
    /** Serves `text` as the bundle from now on (a newer mtime each time). */
    serve(text) {
      fs.writeFileSync(file, text);
      const at = new Date(Date.now() + ++generation * 1000);
      fs.utimesSync(file, at, at);
    },
  };
}

// Pairs a computer with a fresh application, optionally turns auto-update off, and
// starts the bridge. `network` pairs over a plain-HTTP network host instead.
async function bringUp(t, { autoUpdate = true, network = null } = {}) {
  const build = await servedBuild(t);
  const dist = await fakeNodeDist(t);
  let nodePin = dist.add(NODE_A);
  // What the hub decides, from its log: each update it asks for.
  const hubLog = [];
  const f = await applicationFixture(t, {
    deviceBridges: {
      distDir: build.distDir,
      node: () => nodePin,
      hub: { log: (line) => hubLog.push(line) },
    },
    ...(network && { network: { enabled: true, bind: "0.0.0.0", hosts: [network] } }),
  });
  const place = bridgeComputer(t, {
    AGENTPIER_DEVICE_BRIDGE_PROBATION_MS: String(PROBATION_MS),
  });
  const pairing = await pairingCommand(f);
  const offered = network
    ? pairing.addresses.find((entry) => entry.via === "network")
    : pairing;
  const install = await run(t, "/bin/sh", ["-c", offered.command], place.env).done;
  assert.equal(install.code, 0, install.stdout + install.stderr);
  const config = readConfig(place.home);
  if (!autoUpdate) {
    const off = await run(t, place.home.bin, ["autoupdate", "off"], place.env).done;
    assert.equal(off.code, 0, off.stderr);
  }
  const deviceBridges = f.application.deviceBridges;
  const hub = deviceBridges.hub;
  const id = config.bridgeId;
  const live = subscribe(f.application.live, "devices.bridges");
  t.after(() => live.stop());
  const bridge = run(t, place.home.bin, ["start"], place.env);
  t.after(() => assert.ok(!bridge.output().includes(config.token), "no token logged"));
  await until(() => hub.online(id), LONG);
  const view = () => hub.view().find((entry) => entry.id === id);
  const bundle = path.join(place.home.install, BRIDGE_BUNDLE);
  const served = (text) => text.replaceAll(BRIDGE_PLACEHOLDER, config.url);
  return {
    f,
    build,
    place,
    config,
    hub,
    deviceBridges,
    id,
    live,
    bridge,
    view,
    bundle,
    served,
    dist,
    /** Pins `version` of the stand-in's Node from now on (fakeNodeArchives options). */
    pinNode: (version, options) => (nodePin = dist.add(version, options)),
    /** The Node version the bridge's own Node says it is. */
    nodeVersion: () =>
      execFileSync(place.home.node, ["-p", "process.versions.node"], {
        encoding: "utf8",
      }).trim(),
    /** The updates the hub asked this bridge for, so far. */
    offers: () => hubLog.filter((line) => line.includes(`${id}: asked to update`)),
    /** What the bridge logged that it updated to, so far. */
    updates: () => bridge.output().match(/Updated to [0-9a-f]{12}/g) ?? [],
    /** An AgentPier restart, as far as the link sees it. */
    restart: () => hub.disconnect(id, CLOSE.stopping),
    /** Waits for the bridge's next hello after a restart. */
    async reconnected(predicate = () => true) {
      await until(() => !hub.online(id), LONG);
      await until(() => hub.online(id) && predicate(hub.connection(id).hello), LONG);
      // The hub decides about an update right after the welcome (bridge-hub.js).
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

async function updatesToB(t, options) {
  const b = await bringUp(t, options);
  const A = b.served(b.build.original);
  assert.equal(b.view().update.state, "current");
  assert.equal(b.view().update.hash, sha(A));
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);

  const textB = `${b.build.original}\n// Build B\n`;
  b.build.serve(textB);
  const B = b.served(textB);
  b.restart();
  // The new hello carries B's hash: fetched, verified, swapped, exited 75, restarted.
  await b.reconnected((hello) => hello.hash === sha(B));
  assert.equal(fs.readFileSync(b.bundle, "utf8"), B);
  assert.equal(fs.readFileSync(`${b.bundle}.old`, "utf8"), A);
  assert.equal(fs.existsSync(`${b.bundle}.new`), false);
  assert.deepEqual(b.updates(), [`Updated to ${sha(B).slice(0, 12)}`]);
  assert.equal(b.view().update.state, "current");
  assert.equal(b.view().update.probation, true);
  // The topic said so on the way: updating, then current on B.
  const updateOf = (frame) =>
    frame.data.bridges.find((entry) => entry.id === b.id)?.update ?? {};
  await b.live.next((frame) => updateOf(frame).state === "updating", LONG);
  await b.live.next(
    (frame) => updateOf(frame).state === "current" && updateOf(frame).hash === sha(B),
    LONG,
  );

  // A minute (here 2 s) connected passes the probation; the next hello says ok.
  await until(() => readJson(b.place.home.update)?.state === "ok", LONG);
  assert.deepEqual(readJson(b.place.home.update), { state: "ok", hash: sha(B) });
  b.restart();
  await b.reconnected((hello) => hello.update.state === "ok");
  assert.equal(b.hub.connection(b.id).hello.hash, sha(B));
  assert.equal(b.view().update.probation, false);
  assert.equal(b.updates().length, 1);
}

test("an announced update is fetched, swapped and the child restarts on the new hash, which passes its probation", async (t) => {
  await updatesToB(t);
});

test("over a plain-HTTP network host the bridge updates the same way", async (t) => {
  const host = "bridge-lab.localhost";
  try {
    await dns.lookup(host);
  } catch {
    t.skip(`${host} does not resolve here`);
    return;
  }
  await updatesToB(t, { network: host });
});

test("a new bundle that crashes during its probation is rolled back, and the old hash reconnects as failed and is never offered again", async (t) => {
  const b = await bringUp(t);
  const A = b.served(b.build.original);
  const crashing = `process.exit(3);\n${b.build.original}`;
  b.build.serve(crashing);
  const crash = sha(b.served(crashing));
  b.restart();
  await b.reconnected((hello) => hello.update.failedHash === crash);
  assert.equal(b.hub.connection(b.id).hello.hash, sha(A));
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  assert.deepEqual(readJson(b.place.home.update), { state: "failed", failed: crash });
  assert.equal(b.view().update.state, "failed");
  assert.equal(b.view().update.target, crash);
  assert.match(b.bridge.output(), /failed \(exit 3\); back to the previous version/);
  // Neither on this link nor on the next one.
  assert.equal(b.offers().length, 1);
  b.hub.offerUpdates();
  b.restart();
  await b.reconnected();
  assert.equal(b.offers().length, 1);
  assert.equal(b.updates().length, 1);
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  assert.equal(b.view().update.state, "failed");
});

test("a download that does not match the announced hash is refused and nothing is swapped", async (t) => {
  const b = await bringUp(t);
  const A = b.served(b.build.original);
  // What the bridge downloads is not what the hub announced (a corrupted proxy).
  const files = b.deviceBridges.files;
  const bundle = files.bundle.bind(files);
  files.bundle = (origin) => {
    const real = bundle(origin);
    return real && { ...real, text: `${real.text}\n// tampered\n` };
  };
  b.build.serve(`${b.build.original}\n// Build B\n`);
  b.restart();
  await b.reconnected();
  await until(() => b.view().update.problem !== null, LONG);
  assert.equal(b.view().update.problem, "DEVICE_BRIDGE_UPDATE_HASH_MISMATCH");
  assert.equal(b.view().update.state, "outdated");
  assert.equal(b.bridge.child.exitCode, null, "the bridge keeps running");
  assert.equal(b.hub.online(b.id), true);
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  assert.equal(fs.existsSync(`${b.bundle}.new`), false);
  assert.equal(fs.existsSync(`${b.bundle}.old`), false);
  assert.equal(readJson(b.place.home.update), null);
});

test("autoupdate off: nothing is fetched, nothing is swapped, and the view shows an update is available", async (t) => {
  const b = await bringUp(t, { autoUpdate: false });
  const A = b.served(b.build.original);
  assert.equal(b.hub.connection(b.id).hello.autoUpdate, false);
  const textB = `${b.build.original}\n// Build B\n`;
  b.build.serve(textB);
  b.restart();
  await b.reconnected();
  assert.deepEqual(b.offers(), []);
  assert.deepEqual(
    (({ state, hash, target }) => ({ state, hash, target }))(b.view().update),
    { state: "manual", hash: sha(A), target: sha(b.served(textB)) },
  );
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  assert.equal(fs.existsSync(`${b.bundle}.old`), false);
  assert.equal(b.updates().length, 0);
});

// Serves build B to a bridge that runs A with auto-update off, and waits until it
// came back after the restart, still on A.
async function manualBridgeWithB(t) {
  const b = await bringUp(t, { autoUpdate: false });
  const A = b.served(b.build.original);
  const textB = `${b.build.original}\n// Build B\n`;
  b.build.serve(textB);
  b.restart();
  await b.reconnected();
  assert.deepEqual(b.offers(), []);
  assert.equal(b.view().update.state, "manual");
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  return { ...b, A, B: b.served(textB) };
}

test("with auto-update off the owner's POST update swaps the bridge to the new hash", async (t) => {
  const b = await manualBridgeWithB(t);
  const response = await b.f.request(`/api/devices/bridges/${b.id}/update`, {
    method: "POST",
  });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).update.state, "updating");
  await b.reconnected((hello) => hello.hash === sha(b.B));
  assert.equal(fs.readFileSync(b.bundle, "utf8"), b.B);
  assert.equal(fs.readFileSync(`${b.bundle}.old`, "utf8"), b.A);
  assert.equal(b.view().update.state, "current");
  await until(() => readJson(b.place.home.update)?.state === "ok", LONG);
  // Asked again, it is up to date.
  const again = await b.f.request(`/api/devices/bridges/${b.id}/update`, {
    method: "POST",
  });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, "DEVICE_BRIDGE_UP_TO_DATE");
});

test("with auto-update off the update command checks, then hands the update to the running bridge", async (t) => {
  const b = await manualBridgeWithB(t);
  const check = await run(t, b.place.home.bin, ["update", "--check"], b.place.env).done;
  assert.equal(check.code, 0, check.stderr);
  assert.match(
    check.stdout,
    new RegExp(
      `Update available: ${sha(b.B).slice(0, 12)} \\(this computer runs ${sha(b.A).slice(0, 12)}\\)`,
    ),
  );
  assert.equal(fs.readFileSync(b.bundle, "utf8"), b.A);
  const update = await run(t, b.place.home.bin, ["update"], b.place.env).done;
  assert.equal(update.code, 0, update.stdout + update.stderr);
  assert.match(update.stdout, /the bridge restarts on it/);
  await b.reconnected((hello) => hello.hash === sha(b.B));
  assert.equal(fs.readFileSync(b.bundle, "utf8"), b.B);
  // It came back on trial; by now the 2 s may have passed already.
  assert.equal(b.hub.connection(b.id).hello.update.state, "probation");
  assert.ok(["probation", "ok"].includes(readJson(b.place.home.update).state));
  const current = await run(t, b.place.home.bin, ["update", "--check"], b.place.env).done;
  assert.match(current.stdout, /Up to date/);
});

test("the update command swaps a stopped bridge itself, and its next start runs the new version", async (t) => {
  const b = await manualBridgeWithB(t);
  // Stop the bridge the way launchd or systemd would.
  b.bridge.child.kill("SIGTERM");
  assert.equal((await b.bridge.done).code, 0);
  const update = await run(t, b.place.home.bin, ["update"], b.place.env).done;
  assert.equal(update.code, 0, update.stdout + update.stderr);
  assert.match(update.stdout, /Start the bridge with: agentpier-device-bridge start/);
  assert.equal(fs.readFileSync(b.bundle, "utf8"), b.B);
  const again = run(t, b.place.home.bin, ["start"], b.place.env);
  await until(
    () => b.hub.online(b.id) && b.hub.connection(b.id).hello.hash === sha(b.B),
    LONG,
  );
  await until(() => readJson(b.place.home.update)?.state === "ok", LONG);
  again.child.kill("SIGTERM");
  await again.done;
});

test("a link that drops while the update downloads still restarts on the new version", async (t) => {
  const build = await servedBuild(t);
  const f = await applicationFixture(t, { deviceBridges: { distDir: build.distDir } });
  const place = bridgeComputer(t);
  const { code } = await pairingCommand(f);
  const quiet = { write: () => {} };
  assert.equal(
    await main(["pair", code, "--url", f.url, "--no-autostart"], {
      env: place.env,
      stdout: quiet,
      stderr: quiet,
    }),
    0,
  );
  const config = readConfig(place.home);
  // The running copy is an older file in its own install folder.
  fs.mkdirSync(place.home.install, { recursive: true });
  const self = path.join(place.home.install, BRIDGE_BUNDLE);
  fs.writeFileSync(self, 'console.log("A");\n');
  const hub = f.application.deviceBridges.hub;
  // The bundle download waits until the test dropped the link.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let asked = 0;
  const slowFetch = async (url, init) => {
    if (String(url).endsWith(`/bridge/${BRIDGE_BUNDLE}`) && init?.method !== "HEAD") {
      asked++;
      await gate;
    }
    return fetch(url, init);
  };
  let err = "";
  const stop = new AbortController();
  t.after(() => stop.abort());
  const started = main(["start"], {
    env: place.env,
    stdout: quiet,
    stderr: { write: (text) => (err += text) },
    self,
    bakedUrl: f.url,
    fetch: slowFetch,
    signal: stop.signal,
  });
  await until(() => asked === 1, LONG);
  hub.disconnect(config.bridgeId, CLOSE.stopping);
  await until(() => !hub.online(config.bridgeId), LONG);
  release();
  assert.equal(await started, 75, err);
  assert.equal(
    fs.readFileSync(self, "utf8"),
    build.original.replaceAll(BRIDGE_PLACEHOLDER, f.url),
  );
  assert.doesNotMatch(err, /BUSY/);
});

test("a newly pinned Node is fetched, verified and swapped, the bridge restarts on it, and it passes its probation", async (t) => {
  const b = await bringUp(t);
  const A = b.served(b.build.original);
  assert.equal(b.hub.connection(b.id).hello.node, NODE_A);
  assert.equal(b.view().update.state, "current");
  b.pinNode(NODE_B);
  b.restart();
  await b.reconnected((hello) => hello.node === NODE_B);
  assert.equal(b.nodeVersion(), NODE_B);
  // The bundle stayed as it was; the probation names Node.
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  assert.equal(b.hub.connection(b.id).hello.hash, sha(A));
  assert.match(
    b.bridge.output(),
    new RegExp(`with Node ${NODE_B.replaceAll(".", "\\.")}; restarting`),
  );
  assert.equal(b.view().update.state, "current");
  // Passed: the state says ok and the old Node goes right after it (two steps, so
  // a loaded runner may see the first without the second).
  await until(
    () =>
      readJson(b.place.home.update)?.state === "ok" &&
      !fs.existsSync(`${b.place.home.node}.old`),
    LONG,
  );
  // No download or temp folder is left.
  assert.deepEqual(fs.readdirSync(path.dirname(b.place.home.node)), ["node"]);
  assert.deepEqual(fs.readdirSync(b.place.home.install).sort(), [
    "agentpier-device-bridge.mjs",
    "launcher.mjs",
    "node",
  ]);
  assert.equal(b.dist.requests.filter((route) => route.includes(`v${NODE_B}`)).length, 1);
  assert.equal(b.offers().length, 1);
});

test("a new Node that crashes during its probation is rolled back, and is never offered again", async (t) => {
  const b = await bringUp(t);
  b.pinNode(NODE_B, { crash: true });
  b.restart();
  await b.reconnected((hello) => hello.update.failedNode === NODE_B);
  const hello = b.hub.connection(b.id).hello;
  assert.equal(hello.node, NODE_A);
  assert.equal(b.nodeVersion(), NODE_A);
  assert.equal(fs.existsSync(`${b.place.home.node}.old`), false);
  assert.deepEqual(readJson(b.place.home.update), {
    state: "failed",
    failedNode: NODE_B,
  });
  assert.match(
    b.bridge.output(),
    /Update Node 26\.13\.0 failed \(exit 3\); back to the previous version/,
  );
  assert.equal(b.view().update.state, "failed");
  assert.equal(b.view().update.failedNode, NODE_B);
  b.hub.offerUpdates();
  b.restart();
  await b.reconnected();
  assert.equal(b.offers().length, 1);
  assert.equal(b.nodeVersion(), NODE_A);
  // An unrelated new bundle is still taken, alone, and passes its probation; the
  // Node that failed stays noted and is never offered again.
  const textB = `${b.build.original}\n// Build B\n`;
  b.build.serve(textB);
  const B = b.served(textB);
  b.restart();
  await b.reconnected((hello) => hello.hash === sha(B));
  assert.equal(b.nodeVersion(), NODE_A);
  await until(() => readJson(b.place.home.update)?.state === "ok", LONG);
  assert.equal(readJson(b.place.home.update).failedNode, NODE_B);
  b.restart();
  await b.reconnected((hello) => hello.update.state === "ok");
  assert.equal(b.hub.connection(b.id).hello.update.failedNode, NODE_B);
  assert.equal(b.offers().length, 2);
  assert.equal(b.offers().filter((line) => line.includes("with Node")).length, 1);
  assert.equal(b.view().update.state, "failed");
  assert.equal(b.nodeVersion(), NODE_A);
});

test("a Node archive that does not match the pin is refused and nothing is swapped", async (t) => {
  const b = await bringUp(t);
  const pin = b.pinNode(NODE_B);
  for (const platform of Object.keys(pin.checksums))
    pin.checksums[platform] = "e".repeat(64);
  b.restart();
  await b.reconnected();
  await until(() => b.view().update.problem !== null, LONG);
  assert.equal(b.view().update.problem, "DEVICE_BRIDGE_UPDATE_NODE_HASH_MISMATCH");
  assert.equal(b.view().update.state, "outdated");
  assert.equal(b.bridge.child.exitCode, null, "the bridge keeps running");
  assert.equal(b.nodeVersion(), NODE_A);
  // Noted, so it is not fetched again until the pin changes.
  assert.deepEqual(readJson(b.place.home.update), {
    nodeRefused: { version: NODE_B, code: "DEVICE_BRIDGE_UPDATE_NODE_HASH_MISMATCH" },
  });
  b.restart();
  await b.reconnected();
  assert.equal(b.view().update.state, "failed");
  assert.equal(b.view().update.nodeRefused.version, NODE_B);
  assert.equal(b.offers().length, 1);
  assert.equal(b.dist.requests.filter((route) => route.includes(`v${NODE_B}`)).length, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(b.place.home.node)), ["node"]);
  assert.deepEqual(fs.readdirSync(b.place.home.install).sort(), [
    "agentpier-device-bridge.mjs",
    "launcher.mjs",
    "node",
  ]);
});

test("with auto-update off the update command brings the pinned Node", async (t) => {
  const b = await bringUp(t, { autoUpdate: false });
  b.pinNode(NODE_B);
  b.restart();
  await b.reconnected();
  assert.equal(b.view().update.state, "manual");
  const check = await run(t, b.place.home.bin, ["update", "--check"], b.place.env).done;
  assert.equal(check.code, 0, check.stderr);
  assert.match(
    check.stdout,
    /Node\.js 26\.13\.0 available \(this computer runs 26\.12\.1\)/,
  );
  assert.doesNotMatch(check.stdout, /Update available/);
  const update = await run(t, b.place.home.bin, ["update"], b.place.env).done;
  assert.equal(update.code, 0, update.stdout + update.stderr);
  assert.match(update.stdout, /with Node\.js 26\.13\.0; the bridge restarts on it/);
  await b.reconnected((hello) => hello.node === NODE_B);
  assert.equal(b.nodeVersion(), NODE_B);
  const current = await run(t, b.place.home.bin, ["update", "--check"], b.place.env).done;
  assert.match(current.stdout, /Up to date/);
});
