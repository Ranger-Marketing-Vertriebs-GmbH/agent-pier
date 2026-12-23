import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

// What the shell contracts ask the operating system about a background command an
// agent started (docs/assistant-shell-qualification.md (h)).

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Whether the process is gone within `ms`. */
export async function gone(pid, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(100))
    if (!alive(pid)) return true;
  return !alive(pid);
}

const run = (command, args) => {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      timeout: 10000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
};
const parentOf = (pid) => Number(run("ps", ["-o", "ppid=", "-p", String(pid)]).trim());

/**
 * Whether OpenClaw started the command with pid `pid` as a durable process, read off
 * the process itself rather than guessed from the platform: on Linux its control
 * group is a systemd user unit `openclaw-proc-<sha256>.service`; on macOS it descends
 * from a launchd job labelled `ai.openclaw.durable-proc.<sha256>`. OpenClaw 2026.12.18
 * does that for every background command where the host can (systemd 250 or newer
 * with a user session; an Aqua login session), and nowhere else: a container without
 * systemd, a macOS session that `launchctl managername` does not call Aqua. Only
 * reads; the units and jobs are OpenClaw's, and a test ends them through the Gateway.
 */
export function durableCommand(pid) {
  if (process.platform === "linux") {
    try {
      return /\/openclaw-proc-[0-9a-f]{64}\.service$/m.test(
        fs.readFileSync(`/proc/${pid}/cgroup`, "utf8"),
      );
    } catch {
      return false;
    }
  }
  if (process.platform !== "darwin") return false;
  const jobs = new Set(
    run("launchctl", ["list"])
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([, , label]) => /^ai\.openclaw\.durable-proc\.[0-9a-f]{64}$/.test(label))
      .map(([job]) => Number(job)),
  );
  for (let at = pid, n = 0; at > 1 && n < 16; at = parentOf(at), n++)
    if (jobs.has(at)) return true;
  return false;
}

/**
 * Ends a command that is still alive through the Gateway, by deleting its session:
 * the only way that also removes a durable command's systemd unit or launchd job.
 * For a test's `finally`, or a `t.after` registered before the fixture's own (hooks
 * run in the order they were registered, and the fixture's stops the Gateway).
 */
export async function endWithSession(client, key, pid) {
  if (!alive(pid)) return;
  await client
    ?.call("sessions.delete", { key, deleteTranscript: true })
    .then(() => gone(pid))
    .catch(() => {});
}

/** The session's background commands as OpenClaw lists them (`[{ status, … }]`). */
export const backgroundCommands = async (client, key) =>
  (await client.call("sessions.processes.list", { key })).processes;
