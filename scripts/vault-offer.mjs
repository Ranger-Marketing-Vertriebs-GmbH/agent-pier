// The installer's offer to set up the SSH key vault (scripts/vault.mjs install) once, at
// the end of a first installation run in a terminal. It talks only to the terminal
// (/dev/tty), never to stdout, which callers may read as the installer's JSON result;
// whatever happens here, the installation's result and exit status stay as they are.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tty from "node:tty";
import { readEnrollment } from "../server/features/ssh/vault-enrollment.js";

export const vaultOfferOptOut = "AGENTPIER_NO_VAULT_PROMPT";

const question =
  "Set up the SSH key vault now? It keeps SSH private keys and SFTP passwords with a separate system user, so sessions and agents can use them but not read them.\n" +
  "It needs administrator rights (sudo) once; you can also do it later in the SSH settings (Set up vault). [y/N] ";
const later =
  "The SSH key vault can be set up later in the SSH settings (Set up vault).\n";
const failed =
  "AgentPier is installed; the SSH key vault was not set up. You can set it up later in the SSH settings (Set up vault).\n";

/**
 * Whether a run on these paths installs AgentPier for the first time on this data
 * directory: no release is selected yet, and the data directory is missing, empty or
 * holds only what an interrupted installer run staged (`operations`). Read before the
 * run; anything unexpected counts as an existing installation.
 */
export function firstInstallation({ installRoot, dataDir }, fsImpl = fs) {
  try {
    if (!path.isAbsolute(installRoot) || !path.isAbsolute(dataDir)) return false;
    try {
      fsImpl.lstatSync(path.join(installRoot, "current"));
      return false;
    } catch (error) {
      if (error.code !== "ENOENT") return false;
    }
    let entries;
    try {
      entries = fsImpl.readdirSync(dataDir);
    } catch (error) {
      return error.code === "ENOENT";
    }
    return entries.every((name) => name === "operations");
  } catch {
    return false;
  }
}

function findCommand(name, { env, fs: fsImpl }) {
  for (const folder of String(env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    try {
      fsImpl.accessSync(path.join(folder, name), fs.constants.X_OK);
      return true;
    } catch {
      // Not here.
    }
  }
  return false;
}

/** The terminal of the run, or null when there is none to ask in. */
export function openTerminal() {
  if (!process.stdout.isTTY && !process.stderr.isTTY) return null;
  let fd;
  try {
    fd = fs.openSync("/dev/tty", "r+");
  } catch {
    return null;
  }
  return {
    fd,
    write: (text) => fs.writeSync(fd, text),
    // One line, or null once `signal` aborts. A separate descriptor for reading:
    // destroying the stream closes it.
    readLine: (signal) =>
      new Promise((resolve) => {
        const input = new tty.ReadStream(fs.openSync("/dev/tty", "r"));
        let text = "";
        const finish = (answer) => {
          signal.removeEventListener("abort", aborted);
          input.destroy();
          resolve(answer);
        };
        const aborted = () => finish(null);
        signal.addEventListener("abort", aborted);
        input.setEncoding("utf8");
        input.on("data", (chunk) => {
          text += chunk;
          if (text.includes("\n")) finish(text.slice(0, text.indexOf("\n")));
        });
        input.on("end", () => finish(text));
        input.on("error", () => finish(""));
      }),
    close: () => fs.closeSync(fd),
  };
}

// The vault command's own output and sudo's prompt go to the terminal as well.
function runOnTerminal(command, args, terminal) {
  return spawnSync(command, args, { stdio: [terminal.fd, terminal.fd, terminal.fd] });
}

// Ctrl+C at the question or at sudo's password prompt cancels the vault setup only: the
// signal reaches this process too, which keeps running and ends the installation.
async function shielded(action, onInterrupt = () => {}) {
  process.on("SIGINT", onInterrupt);
  try {
    return await action();
  } finally {
    process.off("SIGINT", onInterrupt);
  }
}

/**
 * Asks once whether to set up the key vault and runs the command the SSH settings show
 * (`sudo <node> <release>/scripts/vault.mjs install --user <user> --data-dir <data>`)
 * on yes. Asked only for a `fresh` installation, with a terminal, `sudo`, a supported
 * service manager, no opt-out and no enrollment for this data directory yet; no answer
 * within `answerTimeoutMs` (120 s) counts as no. Resolves with what happened ("skipped", "declined", "failed", "installed"); never throws.
 */
export async function offerVaultSetup(
  { installRoot, dataDir, fresh },
  {
    env = process.env,
    platform = process.platform,
    fs: fsImpl = fs,
    tty: terminalOf = openTerminal,
    run = runOnTerminal,
    user = () => os.userInfo().username,
    enrolled = (real) => readEnrollment({ dataDir: real }) !== null,
    stderr = (text) => process.stderr.write(text),
    answerTimeoutMs = 120_000,
  } = {},
) {
  let terminal = null;
  try {
    if (!fresh || env[vaultOfferOptOut]) return "skipped";
    if (platform === "linux") {
      if (!fsImpl.existsSync("/run/systemd/system")) return "skipped";
    } else if (platform !== "darwin") return "skipped";
    if (!findCommand("sudo", { env, fs: fsImpl })) return "skipped";
    const release = fsImpl.realpathSync(path.join(installRoot, "current"));
    const node = path.join(release, "bin", "node");
    const script = path.join(release, "scripts", "vault.mjs");
    if (!fsImpl.existsSync(node) || !fsImpl.existsSync(script)) return "skipped";
    const data = fsImpl.realpathSync(dataDir);
    if (enrolled(data)) return "skipped";
    terminal = terminalOf();
    if (!terminal) {
      stderr(later);
      return "skipped";
    }
    terminal.write(`\n${question}`);
    // Ctrl+C or no answer in time is a no: an unattended installer does not wait.
    const interrupt = new AbortController();
    const timer = setTimeout(() => interrupt.abort(), answerTimeoutMs);
    timer.unref();
    let answer;
    try {
      answer = await shielded(
        () => terminal.readLine(interrupt.signal),
        () => interrupt.abort(),
      );
    } finally {
      clearTimeout(timer);
    }
    if (answer === null || !/^\s*y(es)?\s*$/i.test(answer)) {
      terminal.write(`${answer === null ? "\n" : ""}${later}`);
      return "declined";
    }
    const args = [node, script, "install", "--user", user(), "--data-dir", data];
    const result = await shielded(() => run("sudo", args, terminal));
    if (result?.error || result?.status !== 0) {
      terminal.write(failed);
      return "failed";
    }
    return "installed";
  } catch {
    try {
      if (terminal) terminal.write(failed);
      else stderr(failed);
    } catch {
      // Nothing more to say.
    }
    return "failed";
  } finally {
    try {
      terminal?.close();
    } catch {
      // Already closed.
    }
  }
}
