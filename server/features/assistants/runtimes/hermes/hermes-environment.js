import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { harnessMarker } from "./hermes-harness-sweep.js";
import { proxyEnvironment } from "../../../../lib/proxy-environment.js";

// Hermes treats these as launch policy or supervisor claims (its
// gateway_runtime_start.DAEMON_STRIPPED_ENV and hermes_cli.main): an AgentPier
// variable named like them would change what the agent's processes do.
const refused =
  /^(?:AGENTPIER_|HERMES_|XPC_|LAUNCHD_|INVOCATION_ID$|JOURNAL_STREAM$|NOTIFY_SOCKET$|WATCHDOG_)/;

/**
 * The runtime folder of an agent's browser engine (browser-harness, which Hermes's
 * browser_exec runs): `/tmp/aph-<12 hex>`, by the agent's HOME. The engine binds an
 * AF_UNIX socket named after the session (up to 64 characters) there, and on macOS
 * the folder may take at most 30 bytes once resolved (`/private/tmp/…`). Hermes would
 * claim a short folder of its own (tools/browser_harness_dirs.py `hbh-<12 hex>`);
 * AgentPier names the folder so that it can end the engine's daemons and remove the
 * folder when a process set is gone (hermes-harness-sweep.js).
 */
export const harnessRuntimeDir = (home) =>
  `/tmp/aph-${createHash("sha256")
    .update(`${process.getuid?.() ?? ""}\0${home}`)
    .digest("hex")
    .slice(0, 12)}`;

// The folder, created 0700, or an existing one only while it is a real directory of
// this user that no one else may enter (/tmp is shared); else null.
function claimed(dir) {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") return null;
  }
  try {
    const stat = fs.lstatSync(dir);
    return stat.isDirectory() &&
      stat.uid === process.getuid?.() &&
      (stat.mode & 0o077) === 0
      ? dir
      : null;
  } catch {
    return null;
  }
}

/**
 * The environment of one Hermes agent's processes, built from nothing: its own HOME,
 * HERMES_HOME, TMPDIR and XDG folders inside AgentPier's Hermes folder, a minimal
 * PATH (Hermes's environment, the folders AgentPier provides, the system's), UTF-8,
 * and the host's proxy settings and time zone, and `timezone` (the owner's Time zone
 * for all agents, hermes-config/advanced.js) as HERMES_TIMEZONE, which Hermes reads
 * before its config.yaml. Nothing else of AgentPier's own
 * environment reaches them (no AgentPier token, no owner credential); `extra` adds
 * variables a later configuration step supplies (model keys come through Hermes's
 * own secret source instead) and may not name AgentPier's or Hermes's own variables.
 * BH_RUNTIME_DIR names the browser engine's short runtime folder (harnessRuntimeDir),
 * shared by its sessions. The agent's shell inherits this from the messaging gateway.
 */
export function hermesEnvironment({
  agent,
  runtime,
  pathPrepend = [],
  extra = {},
  timezone = null,
  parent = process.env,
  platform = process.platform,
}) {
  for (const name of Object.keys(extra))
    if (refused.test(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      throw Object.assign(Error("Refused Hermes environment variable."), {
        code: "HERMES_ENVIRONMENT_REFUSED",
      });
  const folders = [
    path.dirname(runtime.pythonPath),
    ...pathPrepend.filter(
      (folder) => typeof folder === "string" && path.isAbsolute(folder),
    ),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  const harness = claimed(harnessRuntimeDir(agent.home));
  // Whose folder it is, for AgentPier's start sweep (hermes-harness-sweep.js).
  if (harness)
    try {
      fs.writeFileSync(
        path.join(harness, harnessMarker),
        `${JSON.stringify({ home: agent.home })}\n`,
        { mode: 0o600 },
      );
    } catch {
      /* The sweep treats a folder without its marker as stale. */
    }
  return {
    ...proxyEnvironment(parent),
    ...(parent.TZ ? { TZ: parent.TZ } : {}),
    ...extra,
    ...(typeof timezone === "string" && timezone ? { HERMES_TIMEZONE: timezone } : {}),
    HOME: agent.home,
    HERMES_HOME: agent.hermesHome,
    TMPDIR: agent.tmp,
    XDG_CONFIG_HOME: path.join(agent.home, ".config"),
    XDG_DATA_HOME: path.join(agent.home, ".local", "share"),
    XDG_CACHE_HOME: path.join(agent.home, ".cache"),
    XDG_STATE_HOME: path.join(agent.home, ".local", "state"),
    PATH: [...new Set(folders)].join(path.delimiter),
    LANG: platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
    LC_ALL: platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
    PYTHONIOENCODING: "utf-8",
    PYTHONNOUSERSITE: "1",
    TERM: "dumb",
    ...(harness && { BH_RUNTIME_DIR: harness, BH_RUNTIME_DIR_SHARED: "1" }),
  };
}
