import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ensureAccessKey } from "../../server/features/ssh/vault-access-key.js";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import {
  forgetVaultAccess,
  vaultAccessFor,
} from "../../server/features/ssh/vault-access.js";

const main = path.resolve("vault/main.mjs");

// Starts the real vault daemon unprivileged against temporary folders. Paths stay short
// (/tmp/apv-...) because Unix socket paths are limited to 104 bytes on macOS.
// Call `cleanup()` from an `after` hook.
export function createVaultDaemonFixture() {
  const base = fs.mkdtempSync("/tmp/apv-");
  const children = new Set();
  const registered = new Set();
  let counter = 0;

  function cleanup() {
    for (const child of children) child.kill("SIGKILL");
    for (const socket of registered) forgetVaultAccess(socket);
    registered.clear();
    fs.rmSync(base, { recursive: true, force: true });
  }

  // Each layout has its own data folder and access key (unless `accessKey: false`):
  // every entry gets the key's digest unless it sets `accessDigest` itself (null leaves
  // it without), and the server's VaultAccess of each socket is registered with that
  // folder, so the clients the tests build send the matching key.
  function layout(instances, { raw, accessKey = true } = {}) {
    const dir = fs.mkdtempSync(path.join(base, `d${counter++}-`));
    const runDir = path.join(dir, "run");
    const state = path.join(dir, "state");
    const enrollment = path.join(dir, "enrolled.json");
    const dataDir = path.join(dir, "data");
    fs.mkdirSync(dataDir, { mode: 0o700 });
    const key = accessKey ? ensureAccessKey(dataDir) : null;
    const entries = instances.map((entry) => {
      const made = {
        uid: 501,
        dataDir,
        passwordlessSudo: false,
        enrolledAt: "2026-12-03T00:00:00.000Z",
        ...(key ? { accessDigest: accessDigest(key) } : {}),
        ...entry,
        socket: entry.socket ?? path.join(runDir, `501-${entry.instanceId}.sock`),
      };
      if (made.accessDigest === null) delete made.accessDigest;
      return made;
    });
    for (const { socket } of entries) {
      if (typeof socket !== "string") continue;
      // A socket path a test reuses belongs to its newest layout, keyed or not.
      forgetVaultAccess(socket);
      if (!key) continue;
      vaultAccessFor(socket, { dataDir });
      registered.add(socket);
    }
    fs.writeFileSync(
      enrollment,
      raw ?? JSON.stringify({ version: 1, instances: entries }),
    );
    return { dir, runDir, state, enrollment, entries, dataDir, accessKey: key };
  }

  function start(l, { waitFor = /serving/ } = {}) {
    const child = spawn(
      process.execPath,
      [
        main,
        "--no-drop",
        "--enrollment",
        l.enrollment,
        "--state",
        l.state,
        "--run-dir",
        l.runDir,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    children.add(child);
    let stderr = "";
    const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
    const ready = new Promise((resolve) => {
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
        if (waitFor.test(stderr)) resolve();
      });
      exited.then(resolve);
    });
    return { child, exited, ready, stderr: () => stderr };
  }

  return { base, layout, start, cleanup };
}
