// Options for scripts/vault.mjs in tests: every system path points into a temporary
// folder (short, under /tmp, because Unix socket paths are limited to 104 bytes on
// macOS), the command runner records each call and answers like a host would, and the
// service "restart" starts the real vault daemon unprivileged (--no-drop).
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

const failure = (message = "command failed") =>
  Object.assign(new Error(message), { status: 1 });

/**
 * `platform`: "linux" | "darwin". `existing`: { user, group } already present.
 * `sudo`: whether `sudo -n -u <user> sudo -n true` succeeds. `otool`/`ldd`: output of
 * the library listing. `daemon`: whether the service manager starts the real daemon.
 */
export function vaultCommandFixture(
  t,
  { platform = "linux", existing = {}, sudo = false, libraries = "", daemon = true } = {},
) {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apv-"));
  const children = new Set();
  const registered = new Set();
  t.after(() => {
    for (const child of children) child.kill("SIGKILL");
    for (const socket of registered) forgetVaultAccess(socket);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const uid = process.getuid();
  const gid = process.getgid();
  const service =
    platform === "darwin" ? "dev.agentpier.vault.plist" : "dev.agentpier.vault.service";
  const paths = {
    codeDir: path.join(root, "code", "dev.agentpier.vault"),
    stateDir: path.join(root, "state"),
    runDir: path.join(root, "run"),
    enrollmentDir: path.join(root, "etc"),
    enrollmentFile: path.join(root, "etc", "enrolled.json"),
    serviceFile: path.join(root, "services", service),
    logFile: path.join(root, "vault.log"),
    systemdDir: platform === "darwin" ? null : path.join(root, "run-systemd"),
  };
  if (paths.systemdDir) fs.mkdirSync(paths.systemdDir);
  const node = path.join(root, "node-binary");
  fs.writeFileSync(node, "#!/bin/sh\n", { mode: 0o755 });
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const calls = [];
  const lines = [];
  const umasks = [];
  let current = null;
  // Commands (joined by spaces) the host refuses, and fixed answers to others.
  const failing = new Set();
  const answers = new Map();

  function stopCurrent() {
    if (current) current.kill("SIGKILL");
    current = null;
  }

  // The enrollment the daemon reads: install's file, where every entry without a digest
  // gets the one of its data folder's access key (made when missing), and the server's
  // VaultAccess of its socket is registered with that folder. An entry whose folder
  // cannot hold a key stays as install wrote it.
  function keyedEnrollment() {
    const file = path.join(root, "enrolled-keyed.json");
    let data;
    try {
      data = JSON.parse(fs.readFileSync(paths.enrollmentFile, "utf8"));
    } catch {
      return paths.enrollmentFile;
    }
    for (const entry of Array.isArray(data?.instances) ? data.instances : []) {
      if (typeof entry?.dataDir !== "string" || typeof entry.socket !== "string")
        continue;
      try {
        const key = ensureAccessKey(entry.dataDir);
        entry.accessDigest ??= accessDigest(key);
        vaultAccessFor(entry.socket, { dataDir: entry.dataDir });
        registered.add(entry.socket);
      } catch {
        // No key for this entry.
      }
    }
    fs.writeFileSync(file, JSON.stringify(data));
    return file;
  }

  function startDaemon() {
    if (current) current.kill("SIGKILL");
    const child = spawn(
      process.execPath,
      [
        main,
        "--no-drop",
        "--enrollment",
        keyedEnrollment(),
        "--state",
        paths.stateDir,
        "--run-dir",
        paths.runDir,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    child.stderr.resume();
    children.add(child);
    current = child;
    child.exited = new Promise((resolve) => child.on("exit", resolve));
  }

  const accounts = {
    alice: uid,
    rooty: 0,
  };
  const systemName = platform === "darwin" ? "_agentpier-vault" : "agentpier-vault";

  function run(command, args) {
    calls.push([command, ...args]);
    const joined = [command, ...args].join(" ");
    if (command === "id") {
      const [flag, name] = args;
      if (flag === "-u" && name in accounts) return `${accounts[name]}\n`;
      if (flag === "-u" && name === systemName && existing.user) return "250\n";
      if (flag === "-g" && (name === String(uid) || name === "alice")) return `${gid}\n`;
      throw failure(`id: ${name}: no such user`);
    }
    if (command === "getent") {
      if (existing.group) return `${systemName}:x:250:\n`;
      throw failure();
    }
    if (command === "dscl") {
      if (joined === `dscl . -read /Users/${systemName} RecordName`) {
        if (existing.user) return `RecordName: ${systemName}\n`;
        throw failure();
      }
      if (joined === `dscl . -read /Groups/${systemName} RecordName`) {
        if (existing.group) return `RecordName: ${systemName}\n`;
        throw failure();
      }
      if (joined === `dscl . -read /Groups/${systemName} PrimaryGroupID`)
        return "PrimaryGroupID: 395\n";
      if (joined === "dscl . -list /Users UniqueID")
        return "root                    0\n_www                    70\n_other   400\n";
      if (joined === "dscl . -list /Groups PrimaryGroupID")
        return "wheel   0\n_taken   399\n";
      return "";
    }
    if (command === "otool" || command === "ldd") return libraries;
    if (command === "sudo") {
      if (sudo) return "";
      throw failure("sudo: a password is required");
    }
    if (failing.has(joined)) throw failure(`${joined} failed`);
    if (answers.has(joined)) return answers.get(joined);
    if (joined === "systemctl is-active dev.agentpier.vault.service") {
      if (current) return "active\n";
      // As systemctl does: the state on stdout, exit status 3.
      throw Object.assign(failure("inactive"), { status: 3, stdout: "inactive\n" });
    }
    if (joined === "launchctl print system/dev.agentpier.vault") {
      if (current) return "system/dev.agentpier.vault = {\n\tstate = running\n}\n";
      throw Object.assign(failure("Could not find service"), { status: 113 });
    }
    if (
      joined === "systemctl stop dev.agentpier.vault.service" ||
      joined === "launchctl bootout system/dev.agentpier.vault"
    )
      stopCurrent();
    if (joined === "launchctl bootout system/dev.agentpier.vault")
      throw failure("Boot-out failed: 3: No such process");
    if (
      daemon &&
      (joined === "systemctl restart dev.agentpier.vault.service" ||
        joined === "systemctl start dev.agentpier.vault.service" ||
        joined.startsWith("launchctl bootstrap system "))
    )
      startDaemon();
    return "";
  }

  // Ownership changes need root; the tests run unprivileged.
  const fsImpl = {
    ...fs,
    chownSync() {},
    fchownSync() {},
    lchownSync() {},
  };

  const options = {
    platform,
    run,
    fs: fsImpl,
    paths,
    getuid: () => 0,
    env: {},
    log: (text) => lines.push(String(text)),
    projectDir: path.resolve("."),
    node,
    script: "/opt/agentpier/scripts/vault.mjs",
    waitMs: 10000,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    asUser: (owner, action) => action(),
    umask: (mask) => umasks.push(mask),
  };

  return {
    root,
    paths,
    dataDir,
    uid,
    gid,
    calls,
    lines,
    umasks,
    failing,
    answers,
    output: () => lines.join("\n"),
    options,
    stopDaemon: async () => {
      if (!current) return;
      const child = current;
      current = null;
      child.kill("SIGTERM");
      await child.exited;
    },
    readEnrollment: () => JSON.parse(fs.readFileSync(paths.enrollmentFile, "utf8")),
  };
}
