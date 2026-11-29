import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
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
import { CLOSE } from "../../server/features/device-bridges/protocol/constants.js";

// Self-update end to end with the built client as real processes: the pairing
// command, the wrapper, the launcher and the bundle, against a whole application on
// a random port that serves bundle A and then B from its own copy of the build. An
// AgentPier update is a server restart, which ends every link with 1001; the test
// does the same with the hub. The computer has its own home (no autostart) and a
// probation of 2 s instead of 60 s.
const PROBATION_MS = 2000;
const LONG = 40_000;
const sha = (text) => createHash("sha256").update(text).digest("hex");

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
  const f = await applicationFixture(t, {
    deviceBridges: { distDir: build.distDir },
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
    /** What the bridge logged that it updated to, so far. */
    updates: () => bridge.output().match(/Updated to [0-9a-f]{12}/g) ?? [],
    /** An AgentPier restart, as far as the link sees it. */
    restart: () => hub.disconnect(id, CLOSE.stopping),
    /** Waits for the bridge's next hello after a restart. */
    async reconnected(predicate = () => true) {
      await until(() => !hub.online(id), LONG);
      await until(() => hub.online(id) && predicate(hub.connection(id).hello), LONG);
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
  b.hub.offerUpdates();
  b.restart();
  await b.reconnected();
  await new Promise((resolve) => setTimeout(resolve, 500));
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
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(
    (({ state, hash, target }) => ({ state, hash, target }))(b.view().update),
    { state: "manual", hash: sha(A), target: sha(b.served(textB)) },
  );
  assert.equal(fs.readFileSync(b.bundle, "utf8"), A);
  assert.equal(fs.existsSync(`${b.bundle}.old`), false);
  assert.equal(b.updates().length, 0);
});
