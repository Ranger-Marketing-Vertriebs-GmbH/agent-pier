// What an OpenCode launch needs before it runs inside a nono sandbox (docs/sandbox.md).
import path from "node:path";
import { randomInt } from "node:crypto";
import { bundleGrants } from "../ca-files.js";
import { SHARED_FOLDERS, linkedFolderGrants } from "../linked-folders.js";
import { ownedDirectory } from "../owned-directory.js";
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

/**
 * OpenCode 2 creates `opencode` in the temporary folder at every start and does not
 * start without it ("EPERM: operation not permitted, mkdir …/opencode"). A sandbox
 * profile that does not make the temporary folder writable denies that. All OpenCode
 * processes of the user share the folder, sandboxed or not.
 */
export const temporaryDirectory = (env = {}) =>
  path.join(env.TMPDIR || "/tmp", "opencode");

/**
 * The terminal UI's native library is unpacked into Bun's temporary folder before it
 * is loaded; where that folder is not writable the session ends with "Failed to open
 * library". A managed account gets one inside its cache folder, which the account
 * folder's grant covers and no other account's session reads. Programs the session
 * starts inherit the variable. A launch that already names one keeps it.
 */
const unpackDirectory = (env, temporary) =>
  env.XDG_CACHE_HOME ? path.join(env.XDG_CACHE_HOME, "tmp") : temporary;

/**
 * A session's server listens on loopback and its terminal UI and launch wrapper
 * connect there. A profile that blocks the network denies both ("The OpenCode server
 * did not start"), so the port is named here and opened, and the wrapper serves on it
 * (requests/opencode-launch.js). Only for a session's wrapped launch.
 */
function serverPort(launch) {
  if (!launch.env?.AGENTPIER_REQUEST_FILE) return null;
  return randomInt(20000, 30000);
}

/** The launch with what OpenCode needs inside a nono sandbox. */
export function sandboxLaunch(
  launch,
  { uid = process.getuid?.() ?? 0, ensure = ownedDirectory } = {},
) {
  const temporary = ensure(temporaryDirectory(launch.env), uid);
  const grants = [
    ...(temporary ? [{ access: "allow", path: temporary }] : []),
    ...sharedFolderGrants(launch.env),
    ...trustStoreGrants(launch.env),
  ];
  const unpack =
    launch.env?.BUN_TMPDIR ||
    ensure(unpackDirectory(launch.env ?? {}, temporaryDirectory(launch.env)), uid);
  const port = serverPort(launch);
  const set = {
    ...(port ? { AGENTPIER_OPENCODE_PORT: String(port) } : {}),
    ...npmCacheEnvironment(launch.env),
    ...(unpack && unpack !== launch.env?.BUN_TMPDIR ? { BUN_TMPDIR: unpack } : {}),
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
