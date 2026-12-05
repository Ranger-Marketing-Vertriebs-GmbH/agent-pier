import fs from "node:fs";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

// Lingering keeps the systemd user manager of the installing user running from boot,
// so the AgentPier user service starts without anyone logging in. Enabling it is one of
// the three sudo uses of the installer (with apt packages and the opt-in key vault).

const execute = promisify(execFile);

// sudo may ask for a password on the terminal; its own output goes to stderr, because
// the installer's stdout carries only the JSON result.
function runCommand(command, args) {
  if (command !== "sudo") return execute(command, args, { encoding: "utf8" });
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["inherit", 2, 2] });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve({ stdout: "" }) : reject(Error(`${command} failed.`)),
    );
  });
}

const validUser = (user) =>
  typeof user === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.@-]*\$?$/.test(user);

// sudo asks on the terminal itself, so a terminal on stderr is enough: piped into sh
// (curl … | sh) stdin is the download, while the person still sits at the terminal.
const terminalAttached = () => Boolean(process.stdin.isTTY || process.stderr.isTTY);

export const lingerCommand = (user) => `sudo loginctl enable-linger ${user}`;

/**
 * Enables lingering for `user` unless it is on already. Never throws: a refused or
 * unavailable sudo is reported, and the installation goes on without it.
 */
export async function ensureLinger({
  user,
  interactive = terminalAttached(),
  run = runCommand,
  notify = (text) => console.error(text),
}) {
  const command = lingerCommand(user);
  if (!validUser(user)) return { status: "refused", command };
  const lingering = async () =>
    /^Linger=yes$/m.test(
      String((await run("loginctl", ["show-user", user, "-p", "Linger"])).stdout || ""),
    );
  try {
    if (await lingering()) return { status: "already", command };
  } catch (error) {
    if (error.code === "ENOENT") return { status: "unavailable", command };
    // A user without a session or lingering is not known to logind yet.
  }
  notify(
    `Enabling lingering so that AgentPier starts at boot without a login: ${command}`,
  );
  try {
    await run("sudo", [
      ...(interactive ? [] : ["-n"]),
      "loginctl",
      "enable-linger",
      user,
    ]);
    if (await lingering()) return { status: "enabled", command };
  } catch {
    // Refused password, no sudo rights, or no sudo at all.
  }
  return { status: "refused", command };
}

/**
 * Whether `systemctl --user` reaches the user's systemd manager now. An su or sudo -u
 * shell has no XDG_RUNTIME_DIR; the manager's runtime directory is used when it exists.
 */
export async function userManagerReachable({
  uid = process.getuid?.(),
  run = runCommand,
  env = process.env,
  exists = fs.existsSync,
} = {}) {
  const runtime = `/run/user/${uid}`;
  if (!env.XDG_RUNTIME_DIR && Number.isInteger(uid) && exists(runtime))
    env.XDG_RUNTIME_DIR = runtime;
  try {
    await run("systemctl", ["--user", "show", "--property=Version", "--value"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Prepares the Linux user service: lingering (it starts the user manager when none
 * runs yet), then waits until `systemctl --user` reaches that manager.
 */
export async function prepareLinuxService({
  user = os.userInfo().username,
  uid = process.getuid?.(),
  interactive = terminalAttached(),
  run = runCommand,
  env = process.env,
  exists = fs.existsSync,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 20,
  notify = (text) => console.error(text),
} = {}) {
  const linger = await ensureLinger({ user, interactive, run, notify });
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await userManagerReachable({ uid, run, env, exists })) return linger;
    // The user manager may still be starting right after lingering was enabled.
    if (attempt + 1 < attempts) await sleep(500);
  }
  throw Error(
    `The systemd user manager of ${user} is not reachable, so the AgentPier service cannot be installed. Allow lingering (${linger.command}) and rerun the installer, or log in directly as ${user} (SSH or console) and rerun it there.`,
  );
}

/** The human closing lines of a Linux installation with service, for stderr. */
export function linuxClosingNotes(result, env = process.env) {
  if (!result?.serviceInstalled || !result.linger) return [];
  const user = result.linger.command.split(" ").at(-1);
  const port = result.port ?? 4380;
  const url = `http://127.0.0.1:${port}`;
  const lines = [`AgentPier is running at ${url}.`];
  if (["already", "enabled"].includes(result.linger.status))
    lines.push("AgentPier starts at boot without a login.");
  else
    lines.push(
      `AgentPier runs only while ${user} is logged in. To start it at boot without a login, run: ${result.linger.command}`,
    );
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY)
    lines.push(
      `No graphical session found. Open ${url} through an SSH tunnel (ssh -L ${port}:127.0.0.1:${port} ${user}@<this server>), or set up remote access: Tailscale, or network mode, where creating the owner account asks for the setup code that journalctl --user -u dev.agentpier.server shows. See docs/remote-access.md and docs/login.md.`,
    );
  return lines;
}
