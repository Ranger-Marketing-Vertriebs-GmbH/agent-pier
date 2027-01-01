// What the checks of a real coding CLI share (check.mjs, login-check.mjs): a clean
// environment, commands that end with their process group, and the installation of one
// exact release.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { detectTools } from "../../server/features/accounts/account-store.js";
import { parseCliVersion } from "../../server/features/tools/cli-version.js";
import { markedProcesses, sweepRun } from "../test-process-sweep.mjs";
import { CLIS } from "./targets.mjs";

export const MINUTE = 60_000;
export const nodeFolder = path.dirname(process.execPath);
const systemFolders = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
export const thisSystem = process.platform === "darwin" ? "macos" : "linux";

/** The check itself cannot go on; says nothing about the CLI. */
export class CheckError extends Error {}
/** The time for the whole check is up. */
export class TimeUp extends CheckError {
  constructor() {
    super("The time was up.");
  }
}
/** A program could not be started at all. */
export class NotStarted extends CheckError {}
/** The CLI is installed and gives no version, whatever keeps it from that. */
export class NoVersion extends CheckError {}

export function onPath(name, folders) {
  for (const folder of folders.filter(Boolean))
    try {
      const file = path.join(folder, name);
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  return null;
}

/**
 * Runs commands for the check of `target` in throwaway folders: homes and installations
 * in `work`, temporary folders in `temporary`, linked programs in `tools`. No variable
 * of the caller reaches a command, `callerPath` only finds npm. `placeholders` are
 * programs the check put in the place of other coding CLIs, `inherited` the variables
 * every command gets besides (the way to the network).
 */
export function createRunner({
  target: { cli, npmPackage },
  system = thisSystem,
  work,
  temporary,
  tools,
  callerPath = "",
  registry,
  placeholders = [],
  inherited = {},
  deadline,
  log = () => {},
  signal,
}) {
  const running = new Set();
  let runs = 0;

  /** A fresh home, and nothing of the caller's environment. */
  function environment(prefix) {
    const id = ++runs;
    const home = path.join(work, `home-${id}`);
    const tmp = path.join(temporary, String(id).padStart(3, "0"));
    for (const folder of [home, tmp]) fs.mkdirSync(folder, { mode: 0o700 });
    return {
      ...inherited,
      PATH: [prefix && path.join(prefix, "bin"), tools, nodeFolder, ...systemFolders]
        .filter(Boolean)
        .join(path.delimiter),
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local/share"),
      XDG_STATE_HOME: path.join(home, ".local/state"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      TMPDIR: tmp,
      USER: os.userInfo().username,
      SHELL: "/bin/sh",
      TERM: "xterm-256color",
      LANG: system === "macos" ? "en_US.UTF-8" : "C.UTF-8",
      // Finds what outlives the run (test-process-sweep.mjs).
      AGENTPIER_TEST_RUN: randomUUID(),
    };
  }

  const kill = (child, name) => {
    try {
      process.kill(-child.pid, name);
    } catch {
      /* Gone already. */
    }
  };

  /** Whether the group of `child` still has a process. */
  const alive = (child) => {
    try {
      return process.kill(-child.pid, 0);
    } catch {
      return false;
    }
  };

  /**
   * One command in a process group of its own, which ends with it or at `limit`.
   * Its output goes to a file, so a process that keeps it open delays nothing. The end
   * of the budget is a limit too (`cut`), except for the `last` command.
   */
  async function run(command, args, { env, cwd = env.HOME, limit, last = false }) {
    if (signal?.aborted) throw new CheckError("The check was stopped.");
    const left = last ? Infinity : deadline - Date.now();
    if (left <= 0) throw new TimeUp();
    const cut = left < limit;
    const file = path.join(work, `output-${runs}-${randomUUID()}`);
    const fd = fs.openSync(file, "w");
    const notStarted = (error) =>
      new NotStarted(`${command} could not be started: ${error.message}`);
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", fd, fd],
      });
    } catch (error) {
      throw notStarted(error);
    } finally {
      fs.closeSync(fd);
    }
    running.add(child);
    const begun = Date.now();
    let timedOut = false;
    let force;
    const timer = setTimeout(
      () => {
        timedOut = true;
        kill(child, "SIGTERM");
        force = setTimeout(() => kill(child, "SIGKILL"), 3000);
      },
      Math.min(limit, left),
    );
    let exitCode;
    try {
      [exitCode] = await once(child, "exit");
    } catch (error) {
      throw notStarted(error);
    } finally {
      clearTimeout(timer);
      clearTimeout(force);
      // The runner of node:test may leave before its test file, whose exit handler
      // stops the tmux servers it started.
      if (child.pid) {
        for (let waited = 0; !timedOut && waited < 5000 && alive(child); waited += 50)
          await delay(50);
        kill(child, "SIGKILL");
      }
      running.delete(child);
    }
    if (signal?.aborted) throw new CheckError("The check was stopped.");
    // A session whose terminal is gone ends its CLI first, which takes a second or two.
    const markers = [`AGENTPIER_TEST_RUN=${env.AGENTPIER_TEST_RUN}`, env.TMPDIR];
    for (let tries = 0; !timedOut && tries < 20; tries++) {
      if (!markedProcesses(markers).length) break;
      await delay(250);
    }
    const outlived = sweepRun(markers);
    const output = [
      fs.readFileSync(file, "utf8"),
      ...outlived.map((entry) => `STOPPED (outlived its run): ${entry.command}\n`),
      ...(timedOut
        ? [cut ? "ENDED: the time was up\n" : `ENDED at the limit of ${limit / 1000} s\n`]
        : []),
    ].join("");
    fs.rmSync(file, { force: true });
    return {
      exitCode: timedOut ? null : exitCode,
      cut: timedOut && cut,
      output,
      seconds: ((Date.now() - begun) / 1000).toFixed(1),
    };
  }

  /** The coding CLIs AgentPier finds with `env`, also outside PATH. */
  const foundClis = (env) =>
    detectTools(env).filter(
      (tool) =>
        CLIS.includes(tool.id) && tool.installed && !placeholders.includes(tool.path),
    );

  /**
   * Installs `wanted` where AgentPier installs a CLI itself, below a data directory of
   * its own, so a sandbox gets the grant such an installation gets. Resolves the prefix.
   */
  async function install(wanted) {
    const prefix = path.join(work, `data-${wanted}`, "clis", cli);
    const env = {
      ...environment(prefix),
      npm_config_cache: path.join(work, "npm-cache"),
      ...(registry ? { npm_config_registry: registry } : {}),
    };
    const npm = onPath("npm", [nodeFolder, ...callerPath.split(path.delimiter)]);
    if (!npm) throw new CheckError("npm is not installed.");
    const options = ["--global", "--prefix", prefix, "--no-audit", "--no-fund"];
    // npm runs no install script it was not told to; the CLIs fetch or link their
    // binary in theirs.
    options.push("--no-update-notifier", `--allow-scripts=${npmPackage}`);
    const installed = await run(npm, ["install", ...options, `${npmPackage}@${wanted}`], {
      env,
      limit: 10 * MINUTE,
    });
    log(`npm install ${npmPackage}@${wanted}:\n${installed.output}`);
    if (installed.exitCode !== 0) throw new CheckError("The installation failed.");
    const command = path.join(prefix, "bin", cli);
    const clis = foundClis(env).map((found) => found.path);
    if (clis.some((file) => file !== command))
      throw new CheckError(`The tests would run ${clis.join(", ")}.`);
    if (!clis.length)
      throw new NoVersion(`${cli} ${wanted} is installed without a program ${cli}.`);
    await confirmVersion(prefix, wanted, env);
    return prefix;
  }

  async function confirmVersion(prefix, wanted, env, { last } = {}) {
    const command = path.join(prefix, "bin", cli);
    const silent = `${cli} ${wanted} does not say its version.`;
    const answer = await run(command, ["--version"], { env, limit: MINUTE, last }).catch(
      (error) => {
        if (!(error instanceof NotStarted)) throw error;
        throw new NoVersion(`${silent} ${error.message}`);
      },
    );
    log(`${cli} --version: ${answer.output}`);
    if (answer.cut) throw new TimeUp();
    const found = answer.exitCode === 0 && parseCliVersion(answer.output);
    if (!found) throw new NoVersion(silent);
    if (found !== wanted)
      throw new CheckError(`The installed ${cli} is not version ${wanted}.`);
  }

  /** Ends whatever still runs. */
  const stop = () => {
    for (const child of running) kill(child, "SIGKILL");
  };

  return { environment, run, foundClis, install, confirmVersion, stop };
}
