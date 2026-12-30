// What an OpenCode launch needs before it runs inside a nono sandbox (docs/sandbox.md).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomInt } from "node:crypto";
import { closeConnection } from "../../../lib/socket-errors.js";
import { bundleGrants } from "../ca-files.js";
import { SHARED_FOLDERS, linkedFolderGrants } from "../linked-folders.js";
import { assetDirectories } from "./profile-files.js";

/**
 * A managed account's `skills`, `agents`, `commands`, `plugins` and `plugin` are
 * links into the CLI's own profile (`~/.config/opencode`), which the account folder's
 * grant does not cover. OpenCode starts without them and loads none of the shared
 * skills, agents, commands and plugins.
 *
 * Granted are the link targets, read-only, never the profile itself (its config
 * files) and nothing of OpenCode's data folder (login, sessions).
 */
export function sharedFolderGrants(env = {}) {
  if (!env.XDG_CONFIG_HOME || !env.HOME) return [];
  return linkedFolderGrants({
    account: path.join(env.XDG_CONFIG_HOME, "opencode"),
    native: path.join(env.HOME, ".config", "opencode"),
    names: [...SHARED_FOLDERS, ...assetDirectories],
  });
}

// The variables npm reads its cache folder from, in either spelling.
const NPM_CACHE_VARIABLES = ["npm_config_cache", "NPM_CONFIG_CACHE"];

/**
 * OpenCode installs the npm plugins of its configuration into its cache with a
 * built-in npm, whose own cache is `~/.npm`. No sandbox profile but a Node one makes
 * that folder writable, and the plugin then fails to load ("NpmInstallFailedError").
 *
 * `~/.npm` is not granted: every npm of the user trusts what it finds there. A
 * managed account gets a cache of its own inside its cache folder instead, which the
 * account folder's grant covers. Programs the session starts inherit the variable. A
 * launch that already names a cache keeps it, and a local account has no folder of
 * its own: its cache is the sandbox profile's to grant.
 */
export function npmCacheEnvironment(env = {}) {
  if (!env.XDG_CACHE_HOME || NPM_CACHE_VARIABLES.some((name) => env[name])) return null;
  return { npm_config_cache: path.join(env.XDG_CACHE_HOME, "npm") };
}

// The variables OpenCode's runtime (Bun) reads further CA certificates from.
const CA_VARIABLES = ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];

/**
 * OpenCode verifies TLS certificates against the roots its runtime carries, not the
 * macOS trust store, so it needs no CA file to reach a public host from a sandbox. A
 * CA of the operator's own reaches it through `NODE_EXTRA_CA_CERTS` or
 * `SSL_CERT_FILE`, which the server passes on to its sessions. That file may lie
 * where the sandbox profile reads nothing ("Ignoring extra certs from …, load failed:
 * Operation not permitted", and every certificate of that CA is refused), so it is
 * granted read-only.
 */
export function trustStoreGrants(env = {}) {
  return bundleGrants(env, CA_VARIABLES);
}

// What a launch's temporary folder is named; a later launch removes the earlier ones.
const TEMPORARY = "tmp-";

/**
 * OpenCode 2 does not start without a temporary folder it may write ("EPERM:
 * operation not permitted, mkdir …/opencode"), and its terminal UI unpacks its native
 * library there ("Failed to open library"). A sandboxed launch gets a new, private
 * one inside a folder it is granted already: the session's own binding folder, which
 * no other session may write, else the account's cache. The shared temporary folder is
 * never granted: whoever can write it could plant a link there, and the grant would
 * follow it. Programs the session starts inherit the variable.
 */
function temporaryEnvironment(env = {}) {
  const record = env.AGENTPIER_NATIVE_BINDING_FILE;
  const parent = record ? path.dirname(record) : env.XDG_CACHE_HOME;
  if (!parent) return null;
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (record)
      for (const name of fs.readdirSync(parent))
        if (name.startsWith(TEMPORARY))
          fs.rmSync(path.join(parent, name), { recursive: true, force: true });
    const folder = fs.mkdtempSync(path.join(parent, TEMPORARY));
    return { TMPDIR: folder };
  } catch {
    return null;
  }
}

/** Whether nothing listens on the loopback port. */
const portFree = (port) =>
  new Promise((resolve) => {
    const server = net.createServer(closeConnection);
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

/**
 * A session's server listens on loopback and its terminal UI and launch wrapper
 * connect there. A profile that blocks the network denies both ("The OpenCode server
 * did not start"), so one port, free now, is named here and opened, and the wrapper
 * serves on it (requests/opencode-launch.js). Only for a session's wrapped launch.
 */
async function serverPort(launch, free) {
  if (!launch.env?.AGENTPIER_REQUEST_FILE) return null;
  for (let left = 20; left > 0; left--) {
    const port = randomInt(20000, 30000);
    if (await free(port)) return port;
  }
  return null;
}

/** The launch with what OpenCode needs inside a nono sandbox. */
export async function sandboxLaunch(launch, { free = portFree } = {}) {
  const grants = [...sharedFolderGrants(launch.env), ...trustStoreGrants(launch.env)];
  const port = await serverPort(launch, free);
  const set = {
    ...(port ? { AGENTPIER_OPENCODE_PORT: String(port) } : {}),
    ...npmCacheEnvironment(launch.env),
    ...temporaryEnvironment(launch.env),
  };
  const changed = Object.keys(set).length > 0;
  if (!grants.length && !changed) return launch;
  return {
    ...launch,
    ...(changed ? { env: { ...launch.env, ...set } } : {}),
    ...(port ? { openPorts: [...(launch.openPorts || []), port] } : {}),
    ...(grants.length
      ? { sandboxGrants: [...(launch.sandboxGrants || []), ...grants] }
      : {}),
  };
}
