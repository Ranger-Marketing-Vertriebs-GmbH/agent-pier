// What a Codex launch needs before it runs inside a nono sandbox (docs/sandbox.md).
import fs from "node:fs";
import path from "node:path";
import { bundleGrants } from "../ca-files.js";
import { SHARED_FOLDERS, linkedFolderGrants } from "../linked-folders.js";
import { sessionTemporaryFolder } from "../session-temporary.js";
import { configRoot } from "./profile.js";
import { assetDirectories } from "./profile-files.js";
import { OUTER_SANDBOX_VARIABLE } from "../../../lib/sandbox.js";
import { SESSION_TOOLS_CA_VARIABLE } from "../../../lib/clean-environment.js";

/** The CA bundle macOS ships as a file, the same roots as its system trust store. */
export const SYSTEM_CA_BUNDLE = "/etc/ssl/cert.pem";
// The variables Codex reads a CA bundle from (its own one first).
const CA_VARIABLES = ["SSL_CERT_FILE", "CODEX_CA_CERTIFICATE"];

/**
 * Codex verifies TLS certificates against the macOS trust store, which it reaches
 * through `com.apple.SecurityServer`. Every nono profile denies that lookup, so a
 * sandboxed Codex rejects every certificate ("invalid peer certificate:
 * UnknownIssuer") and never reaches its provider. With `SSL_CERT_FILE` it reads the
 * roots from a file instead.
 *
 * An operator's own `SSL_CERT_FILE` or `CODEX_CA_CERTIFICATE` (set for the server,
 * which passes both on to its sessions) stays as it is: it names the bundle they
 * want. The session tools door's certificate in `CODEX_CA_CERTIFICATE` (named again
 * in SESSION_TOOLS_CA_VARIABLE) is no such bundle: Codex adds it to the roots
 * `SSL_CERT_FILE` names (Codex 0.177.4), so the system bundle is set beside it. Each
 * named file may lie where the sandbox profile reads nothing, so it is granted
 * read-only, on every platform.
 */
function trustStoreLaunch(launch, { platform, exists }) {
  const env = launch.env || {};
  const grants = bundleGrants(env, CA_VARIABLES);
  const door =
    env.CODEX_CA_CERTIFICATE !== undefined &&
    env.CODEX_CA_CERTIFICATE === env[SESSION_TOOLS_CA_VARIABLE];
  const system =
    !env.SSL_CERT_FILE &&
    (!env.CODEX_CA_CERTIFICATE || door) &&
    platform === "darwin" &&
    exists(SYSTEM_CA_BUNDLE);
  if (!grants.length && !system) return launch;
  return {
    ...launch,
    ...(system ? { env: { ...env, SSL_CERT_FILE: SYSTEM_CA_BUNDLE } } : {}),
    // The built-in profiles already read /etc; a tighter one may not.
    sandboxGrants: [
      ...(launch.sandboxGrants || []),
      ...grants,
      ...(system ? [{ access: "read", path: SYSTEM_CA_BUNDLE }] : []),
    ],
  };
}

/**
 * Codex sets up its databases at the first start, and SQLite needs a temporary file for
 * it that it may write and read. nono's profiles on Linux let a program write to `/tmp`,
 * not read there, so Codex ends at once ("unable to open database file"). A session gets
 * a new folder inside its own one, which it is granted already (sessionTemporaryFolder).
 * A login or a headless run has no such folder and uses Codex's own, where the databases
 * lie: without access to that Codex cannot start anyway.
 */
async function databaseLaunch(launch, { platform, uid }) {
  const { env } = launch;
  if (platform !== "linux" || env.SQLITE_TMPDIR) return launch;
  const folder =
    (await sessionTemporaryFolder(env, uid)) ??
    (env.CODEX_HOME || env.HOME ? configRoot(env) : null);
  return folder ? { ...launch, env: { ...env, SQLITE_TMPDIR: folder } } : launch;
}

/**
 * A managed account's `skills`, `agents`, `commands`, `plugins` and
 * `.tmp/marketplaces` are links into the CLI's own profile (`~/.codex`), which the
 * account folder's grant does not cover. Codex reads `agents` when it starts and
 * ends on the denial ("Operation not permitted (os error 1)", the session shows "The
 * native Codex request backend stopped unexpectedly"); without the others it starts
 * and loads none of the shared skills and plugins.
 *
 * Granted are the link targets, read-only, never the profile itself: its login
 * (`auth.json`), history, sessions and databases stay out of reach. Nothing is
 * writable, so the skills Codex installs itself at start (`skills/.system`) are
 * those an unsandboxed session left there.
 */
export function sharedFolderGrants(env = {}) {
  if (!env.CODEX_HOME || !env.HOME) return [];
  return linkedFolderGrants({
    account: env.CODEX_HOME,
    native: path.join(env.HOME, ".codex"),
    names: [...SHARED_FOLDERS, ...assetDirectories],
  });
}

// What Codex's installers write beside the executable (`layoutVersion`, `entrypoint`).
const PACKAGE_FILE = "codex-package.json";
// `<release>/bin/codex` today; a few levels more for a layout that nests deeper.
const PACKAGE_DEPTH = 4;
// What marks a folder as a Codex profile: its login, its history, its sessions.
const PROFILE_ENTRIES = ["auth.json", "history.jsonl", "sessions"];

const realPath = (target) => {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
};

/** Whether `root` is, or lies above, a Codex profile, or looks like one. */
function holdsProfile(root, env) {
  const profiles = [env.HOME && path.join(env.HOME, ".codex"), env.CODEX_HOME]
    .filter(Boolean)
    .map(realPath)
    .filter(Boolean);
  return (
    profiles.some((profile) => profile === root || profile.startsWith(root + path.sep)) ||
    PROFILE_ENTRIES.some((entry) => fs.existsSync(path.join(root, entry)))
  );
}

/**
 * Codex's standalone installer puts each release into a package folder inside the
 * CLI's own profile (`~/.codex/packages/standalone/releases/<version>-<target>`,
 * reached through `~/.local/bin/codex`). Beside the executable lie the files Codex
 * reads at run time: `codex-package.json`, the code-mode host (`bin/`), its own
 * `rg` (`codex-path/`) and its resources. The launch's grant on the executable is a
 * single file's, so a sandbox denies all of them.
 *
 * Granted, read-only, is the package folder the launch's executable really belongs
 * to: the nearest folder above its real path that holds a `codex-package.json`
 * naming it as the entry point. Never a folder that is a Codex profile, lies above
 * one, or holds a login, a history or sessions. An executable outside such a package
 * (Homebrew, npm) grants nothing.
 */
export function executablePackageGrants(command, env = {}) {
  if (typeof command !== "string" || !path.isAbsolute(command)) return [];
  try {
    const executable = fs.realpathSync(command);
    let root = path.dirname(executable);
    for (let depth = 0; depth < PACKAGE_DEPTH; depth++, root = path.dirname(root)) {
      const file = path.join(root, PACKAGE_FILE);
      if (!fs.existsSync(file)) continue;
      const { entrypoint } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (
        typeof entrypoint !== "string" ||
        realPath(path.join(root, entrypoint)) !== executable ||
        holdsProfile(root, env)
      )
        return [];
      return [{ access: "read", path: root }];
    }
  } catch {
    // An unreadable package file is left to the CLI.
  }
  return [];
}

/**
 * The launch with what Codex needs inside a nono sandbox. Its own sandbox cannot be
 * applied inside nono's, so the launch says that nono is the boundary:
 * codex-launch-args.js then starts Codex without one (server/lib/sandbox.js).
 */
export async function sandboxLaunch(
  launch,
  { platform = process.platform, exists = fs.existsSync, uid } = {},
) {
  const prepared = await databaseLaunch(
    trustStoreLaunch(
      { ...launch, env: { ...launch.env, [OUTER_SANDBOX_VARIABLE]: "nono" } },
      { platform, exists },
    ),
    { platform, uid },
  );
  // A session's command is the wrapper's interpreter by now; its Codex executable
  // is declared in requests.js. A login or a headless run names Codex itself.
  const grants = [
    ...executablePackageGrants(launch.command, launch.env),
    ...sharedFolderGrants(launch.env),
  ];
  if (!grants.length) return prepared;
  return {
    ...prepared,
    sandboxGrants: [...(prepared.sandboxGrants || []), ...grants],
  };
}
