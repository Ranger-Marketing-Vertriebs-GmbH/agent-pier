// Where a session's private OpenCode server answers. The launch wrapper
// (requests/opencode-launch.js) writes the state beside its launch file; the AgentPier
// server only reads it. The password in it never leaves the server side.
import fs from "node:fs";
import path from "node:path";
import { launchFile } from "../../sessions/session-own-folder.js";

const SUFFIX = ".opencode-server.json";

/** The state file beside the request launch file `<id>.launch.json`. */
export const serverStateFile = (file) =>
  path.join(path.dirname(file), path.basename(file, ".launch.json") + SUFFIX);

/** The state file of the session's current launch below AgentPier's `dataDir`. */
export const sessionServerFile = (dataDir, id) =>
  serverStateFile(launchFile(path.join(dataDir, "requests"), id));

/** Writes a new file of mode 600; what an earlier launch left is removed first. */
export function writeServerState(file, { url, password, pid }) {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, JSON.stringify({ url, password, pid }), {
    mode: 0o600,
    flag: "wx",
  });
}

/** Removes the state of the launch with `password`; a later launch's file stays. */
export function removeServerState(file, password) {
  try {
    if (JSON.parse(fs.readFileSync(file, "utf8")).password === password)
      fs.rmSync(file, { force: true });
  } catch {
    // None there, or not one this launch wrote.
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** `{ url, password, pid }` of the running server, or null when there is none. */
export function serverState(file) {
  try {
    const { url, password, pid } = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof url !== "string" || typeof password !== "string") return null;
    return Number.isSafeInteger(pid) && pid > 1 && alive(pid)
      ? { url, password, pid }
      : null;
  } catch {
    return null;
  }
}
