import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";

// A bridge computer for end-to-end tests of the built client: a temp folder as its
// HOME with its own AGENTPIER_DEVICE_BRIDGE_HOME, which has no autostart, so nothing
// reaches launchd, systemd or the real ~/.config. Its PATH has no Node: the bridge
// brings its own (install.sh; serve one with fake-node-dist.js). `env` adds
// variables.
export function bridgeComputer(t, env = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-e2e-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const full = {
    HOME: dir,
    AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own"),
    // Never the default adb port, which a real bridge on this computer may hold.
    AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(20000 + Math.floor(Math.random() * 20000)),
    PATH: "/usr/bin:/bin",
    // Never this Mac's own simulators (client/ios/ios.js).
    AGENTPIER_DEVICE_BRIDGE_IOS: "off",
    ...env,
  };
  return { dir, env: full, home: bridgeHome(full) };
}

// Runs `file args` without blocking the event loop: the application answers from
// this process.
export function run(t, file, args, env) {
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

/** A pairing code of application fixture `f`, with its commands. */
export async function pairingCommand(f) {
  const made = await f.request("/api/devices/bridges/pairing", { method: "POST" });
  assert.equal(made.status, 201);
  return made.json();
}
