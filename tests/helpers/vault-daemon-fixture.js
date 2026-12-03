import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const main = path.resolve("vault/main.mjs");

// Starts the real vault daemon unprivileged against temporary folders. Paths stay short
// (/tmp/apv-...) because Unix socket paths are limited to 104 bytes on macOS.
// Call `cleanup()` from an `after` hook.
export function createVaultDaemonFixture() {
  const base = fs.mkdtempSync("/tmp/apv-");
  const children = new Set();
  let counter = 0;

  function cleanup() {
    for (const child of children) child.kill("SIGKILL");
    fs.rmSync(base, { recursive: true, force: true });
  }

  function layout(instances, { raw } = {}) {
    const dir = fs.mkdtempSync(path.join(base, `d${counter++}-`));
    const runDir = path.join(dir, "run");
    const state = path.join(dir, "state");
    const enrollment = path.join(dir, "enrolled.json");
    const entries = instances.map((entry) => ({
      uid: 501,
      dataDir: "/tmp",
      passwordlessSudo: false,
      enrolledAt: "2026-12-03T00:00:00.000Z",
      ...entry,
      socket: entry.socket ?? path.join(runDir, `501-${entry.instanceId}.sock`),
    }));
    fs.writeFileSync(
      enrollment,
      raw ?? JSON.stringify({ version: 1, instances: entries }),
    );
    return { dir, runDir, state, enrollment, entries };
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
