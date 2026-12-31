import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mergeGrants } from "./sandbox-grants.js";
import {
  CHECK_TIMEOUTS,
  profileProxy,
  profileSupport,
  profileWrites,
  sandboxProfilesInTime,
} from "./nono-profiles.js";
import { sandboxRefusal } from "./sandbox-refusal.js";
import {
  checkGrantRoots,
  discardPinnedProfile,
  pinnedPaths,
  pinnedProfile,
} from "./grant-roots.js";
import {
  ENVIRONMENT_PROGRAM,
  cliCommand,
  separateEnvironment,
} from "./nono-environment.js";
import { ADAPTER_PORT_PLACEHOLDER } from "../providers/adapter-launch.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";

/**
 * The AgentPier installation root, the directory holding `server/` and
 * `vendor/`. Derived from this module's own location, never from
 * configuration, so a relocated or reinstalled copy stays correct.
 */
export const INSTALLATION_ROOT = path.resolve(
  fileURLToPath(new URL("../../..", import.meta.url)),
);
/**
 * Several integrations start a script of ours inside the sandboxed CLI, and
 * those scripts import across `server/`, `vendor/` and their npm dependencies,
 * so a per-file grant on the entry script alone would die at the first
 * import. These three subtrees are the only ones granted: the installation
 * root itself is never granted, because a checkout's default data directory
 * (`<root>/.data`) sits right beside them, and nono has no flag to carve a
 * subtree back out of a broader grant.
 */
export const INSTALLATION_GRANTS = ["server", "vendor", "node_modules"].map((dir) =>
  path.join(INSTALLATION_ROOT, dir),
);
/**
 * Node resolves the module type of a script it runs by walking up from the
 * script to the nearest `package.json`. Nothing under `server/` carries one, so
 * that walk reaches the installation root, and a denied read there is fatal
 * rather than skipped: node reports `ERR_INVALID_PACKAGE_CONFIG` ("Cannot read
 * package config … permission denied", at `node:internal/modules/run_main`) and
 * the script never starts. `"type": "module"` lives in that file, so every hook
 * and MCP server we run inside a sandboxed CLI needs it readable. It is granted
 * as a single file, never as the root directory, so `<root>/.data` beside it
 * stays unreachable. `vendor/agentbus/` carries its own `package.json` inside an
 * already granted subtree and ends the walk before the root.
 */
export const INSTALLATION_FILE_GRANTS = [path.join(INSTALLATION_ROOT, "package.json")];
/**
 * `<install root>/releases` when this server runs from an installed release
 * (`releases/<version>`, started through the install root's `current` link), else
 * null: a source checkout is never replaced by an update.
 *
 * An update activates another release folder, and the server then runs from there.
 * A session that keeps running names code of the active release afterwards: Claude
 * Code's request hooks run through a dispatcher in the data directory that the
 * server points at its own Node and hook script at every start
 * (requests/claude-runtime.js), and a waiting hook hands over to that script. A
 * sandbox that could read only the release the session was started from would deny
 * both, and the session's questions and approvals would stop reaching AgentPier.
 * So a sandboxed launch may read every release. The folder holds release code and
 * runtimes only, never data.
 */
export function releasesDirectory({
  installRoot = process.env.AGENTPIER_INSTALL_ROOT,
  applicationRoot = INSTALLATION_ROOT,
} = {}) {
  if (!installRoot) return null;
  try {
    const releases = path.join(realpathSync(installRoot), "releases");
    return path.dirname(realpathSync(applicationRoot)) === releases ? releases : null;
  } catch {
    return null;
  }
}
/**
 * nono keeps directory grants and single-file grants apart: `--read <DIR>` is
 * recursive and refuses a file ("CLI path '…' is not a directory. Use
 * --allow-file for single files."), so every grant is classified before it
 * becomes a flag.
 */
const directoryFlags = { allow: "--allow", read: "--read", write: "--write" };
const fileFlags = {
  allow: "--allow-file",
  read: "--read-file",
  write: "--write-file",
};
/**
 * A path that does not exist is treated as a single file: nono accepts a
 * missing file grant and skips a missing directory grant with a warning. Every
 * adapter creates its paths before the nono adapter composes the launch, so
 * this only decides the degenerate case.
 */
const existingDirectory = (target) => {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
};
const compare = (a, b) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : a.access < b.access ? -1 : 1;
function grantFlag(grant, isDirectory) {
  // Connecting to or binding an AF_UNIX socket is a capability of its own in
  // nono: file access to the socket path, or its directory, confers neither.
  if (grant.access === "socket") return "--allow-unix-socket";
  if (grant.access === "socket-dir-bind") return "--allow-unix-socket-dir-bind";
  const flag = (isDirectory(grant.path) ? directoryFlags : fileFlags)[grant.access];
  // An unknown access kind means an adapter declared a capability this composer
  // cannot express. Dropping it would silently deny that integration at runtime.
  if (!flag) throw new Error(`Unknown sandbox grant access: ${grant.access}`);
  return flag;
}
/**
 * Grants are merged, then sorted by path and access, so a launch description is
 * stable across restarts and never depends on the order of the adapter chain.
 */
export function grantArguments(grants, { isDirectory = existingDirectory } = {}) {
  return mergeGrants(grants)
    .sort(compare)
    .flatMap((grant) => [grantFlag(grant, isDirectory), grant.path]);
}
/**
 * `nono wrap` applies the nono sandbox and execs into the CLI, so the process
 * group, the stop path and native observation keep seeing the CLI itself.
 * Everything after `--` belongs to the CLI, which is why reload can keep
 * appending resume flags to the end of the argument list. A launch that sets XDG
 * folders starts the CLI through `env` there (nono-environment.js). Without a sandbox
 * profile the launch is returned untouched, minus the grants and open ports the
 * session record must not carry. `openPorts` are loopback ports an integration's
 * process talks to (the GitHub broker's git door), each opened with `--open-port`.
 */
export function wrapWithNono({
  launch,
  executable,
  profile,
  cwd,
  isDirectory,
  releases = releasesDirectory(),
}) {
  const { sandboxGrants, openPorts = [], ...rest } = launch;
  if (!profile) return { ...rest, args: [...(rest.args || [])] };
  // nono gets none of an account's XDG folders (nono-environment.js).
  const { outer, assignments } = separateEnvironment(rest.env);
  return {
    ...rest,
    ...(rest.env ? { env: outer } : {}),
    command: executable,
    args: [
      "wrap",
      "-p",
      profile,
      // A coding CLI is useless without its project directory, so the working
      // directory is granted on every sandboxed launch. The access level is the
      // sandbox profile's to decide: `--allow-cwd` takes it from the profile's
      // `workdir` field without prompting.
      "--allow-cwd",
      ...grantArguments(
        [
          ...(sandboxGrants || []),
          // `workdir.access` defaults to `none` (`nono profile schema`; the
          // built-in `default` profile leaves it out), and `--allow-cwd` then
          // grants nothing: nono 0.79.0 and 0.81.0 start the process in `/`
          // instead, and the CLI works in the wrong folder. The explicit read
          // grant keeps the session in its folder at the level nono's own help
          // names as the fallback ("defaults to read-only"); nono adds the
          // profile's level on top, so a read-write profile stays read-write.
          ...(cwd ? [{ access: "read", path: cwd }] : []),
          ...INSTALLATION_GRANTS.map((path) => ({ access: "read", path })),
          ...INSTALLATION_FILE_GRANTS.map((path) => ({ access: "read", path })),
          ...(releases ? [{ access: "read", path: releases }] : []),
          // nono denies the interpreter's read of a shebang-script wrap
          // target ("/bin/sh: <path>: Operation not permitted"), so an
          // interpreted CLI never starts without this grant; a compiled
          // binary execs without it. The managed npm CLIs AgentPier installs
          // are not reliably one or the other.
          { access: "read", path: launch.command },
          ...(assignments.length ? [{ access: "read", path: ENVIRONMENT_PROGRAM }] : []),
        ],
        { isDirectory },
      ),
      // An adapter session's CLI talks to the adapter on 127.0.0.1. A profile with
      // `network.block` denies loopback too, and `--open-port <port>` restores exactly
      // that port (facts R1a/R1b). The server only knows the profile's name and cannot
      // resolve built-in or inherited profiles, so every adapter launch gets the flag;
      // with an open network it grants nothing new, since the adapter already holds the
      // port. The port exists only once the launcher bound the adapter, which then
      // substitutes the placeholder (`substituteAdapterUrl`).
      // The same holds for the GitHub broker's git door (`openPorts`).
      ...openPorts.flatMap((port) => ["--open-port", String(port)]),
      ...(launch.adapter ? ["--open-port", ADAPTER_PORT_PLACEHOLDER] : []),
      "--",
      ...cliCommand(launch, assignments),
    ],
  };
}
/**
 * What the CLI itself needs inside the sandbox, beyond AgentPier's integrations: a
 * trust store it can read, a folder it may bind its socket in (`<id>/sandbox.js`).
 */
const cliSandboxLaunch = async (tool, launch, context) =>
  (isCodingCli(tool) && (await cliDriver(tool).sandboxLaunch?.(launch, context))) ||
  launch;
// How a profile that extends another turns off what nono needs its proxy for. The other
// settings (`allow_domain`, `upstream_proxy`) it keeps whatever it says; they have to go
// where they are set. Measured with nono 0.79.0 and 0.84.0.
const turnedOff = {
  network_profile: '"network_profile": null',
  credentials: '"credentials": []',
};
/** Why nono refuses `profile`, with the remedy for the `settings` it is refused for. */
function proxyMessage(profile, settings) {
  const kept = settings.filter((name) => !turnedOff[name]);
  const { sandboxProfileNeedsProxy, sandboxProfileSetsProxy } = serverMessages.sessions;
  return kept.length
    ? sandboxProfileSetsProxy(profile, kept.join(", "))
    : sandboxProfileNeedsProxy(
        profile,
        settings.map((name) => turnedOff[name]).join(", "),
      );
}
/**
 * The last adapter of the launch chain. It rejects a sandboxed launch it cannot
 * honour instead of starting the CLI unconfined: an operator who asked for a
 * nono sandbox never gets an unsandboxed session back.
 */
export class NonoSandbox {
  constructor({
    // The server's own; without it a launch's folders are neither checked nor pinned.
    dataDir = null,
    platform = process.platform,
    detect,
    readProfiles = sandboxProfilesInTime,
    readProxy = profileProxy,
    prepareCli = cliSandboxLaunch,
    onSandboxed = () => {},
    timeouts = CHECK_TIMEOUTS,
  }) {
    this.dataDir = dataDir;
    this.platform = platform;
    // Called per launch, so installing nono needs no restart.
    this.detect = detect;
    // Told about every sandboxed launch: where it works and under which profile.
    this.onSandboxed = onSandboxed;
    this.readProfiles = readProfiles;
    this.readProxy = readProxy;
    this.prepareCli = prepareCli;
    this.timeouts = timeouts;
    // The profile nono accepted for a session right before its CLI was stopped.
    this.checked = new Map();
  }
  executable() {
    return (
      this.detect().find((tool) => tool.id === "nono" && tool.installed)?.path || null
    );
  }
  /**
   * The nono to start `profile` with; refuses when either is missing, or when nono would
   * refuse the profile. `env` is the launch's. With `stopsCli` a running CLI ends for the
   * launch: then no answer in time refuses as well. With `checked` it has ended, after
   * nono knew the profile: a late list does not keep it from coming back.
   */
  async available(profile, env, { stopsCli = false, checked = false } = {}) {
    const executable = this.executable();
    if (!executable) throw sandboxRefusal(serverMessages.sessions.sandboxUnavailable);
    // Read per launch rather than per process: a sandbox profile added while
    // AgentPier runs is usable, and a removed one stops being accepted.
    const { timeouts } = this;
    const { sessions } = serverMessages;
    const noAnswer = () => sandboxRefusal(sessions.sandboxProfileNoAnswer(profile), 409);
    const profiles = await this.readProfiles({ executable, timeouts });
    if (!profiles && stopsCli) throw noAnswer();
    if (!profiles && !checked)
      throw sandboxRefusal(sessions.sandboxProfileUnverified, 409);
    if (profiles && !profiles.includes(profile))
      throw sandboxRefusal(sessions.sandboxProfileUnknown);
    const outer = env && separateEnvironment(env).outer;
    const { answer, settings } = await this.readProxy({
      executable,
      profile,
      env: outer,
      timeouts,
    });
    if (answer === "refused") throw sandboxRefusal(proxyMessage(profile, settings), 409);
    if (answer === "silent" && stopsCli) throw noAnswer();
    return executable;
  }
  /**
   * Refuses, before a running CLI is stopped for a new launch, what `prepare` would
   * refuse once it is gone. `env` is the launch's, `grants` those known by then; the
   * rules for the others have the same form.
   */
  async check({ id, profile, cwd, env, grants = [] }) {
    this.checked.delete(id);
    const executable = await this.available(profile, env, { stopsCli: true });
    if (this.dataDir) await this.checkRoots({ executable, profile, cwd, env, grants });
    this.checked.set(id, profile);
  }
  async checkRoots({ executable, profile, cwd, env, grants }) {
    const known = checkGrantRoots(grants, { dataDir: this.dataDir, cwd });
    if (this.platform !== "darwin") return;
    const probe = `check-${randomUUID()}`;
    const pinned = pinnedPaths(known, { cwd, env });
    try {
      await this.support({ executable, id: probe, profile, pinned, env });
    } finally {
      discardPinnedProfile(this.dataDir, probe);
    }
  }
  /**
   * Writes the session's profile and asks nono about it: whether it can start with it.
   * Without a clear answer the launch is refused, except for one just `checked`: that
   * nono knows the profile and the rules, and would itself refuse what it cannot apply.
   */
  async support({ executable, id, profile, pinned, env, checked = false }) {
    const file = pinnedProfile({ dataDir: this.dataDir, id, profile, pinned });
    const { answer, output } = await profileSupport({
      executable,
      file,
      // The environment nono starts in: that is where it finds the chosen profile.
      env: env && separateEnvironment(env).outer,
      timeouts: this.timeouts,
    });
    if (answer === "accepted" || (answer === "silent" && checked)) return file;
    if (answer === "unsupported") return null;
    console.error(
      `nono did not confirm the sandbox profile ${JSON.stringify(profile)}:`,
      output?.slice(-2000) ?? "no answer in time",
    );
    throw sandboxRefusal(serverMessages.sessions.sandboxProfileUnverified, 409);
  }
  async prepare({ id, launch, profile, tool, cwd }) {
    if (!profile) return wrapWithNono({ launch, executable: null, profile: null });
    const checked = this.checked.get(id) === profile;
    this.checked.delete(id);
    const executable = await this.available(profile, launch.env, { checked });
    if (cwd) this.onSandboxed({ cwd, profile });
    // `writes(folder)`: whether the profile itself shares that folder.
    const prepared = await this.prepareCli(tool, launch, {
      writes: (path) =>
        profileWrites({
          executable,
          profile,
          path,
          env: separateEnvironment(launch.env).outer,
        }),
    });
    const { pinned, ...secured } = await this.secureRoots({
      id,
      launch: prepared,
      executable,
      profile,
      cwd,
      checked,
    });
    const wrapped = wrapWithNono({ ...secured, executable, cwd });
    // Kept on the session's record, where the diagnostics report it.
    return pinned === false ? { ...wrapped, sandboxPinned: false } : wrapped;
  }
  /**
   * The launch with its grants checked and, on macOS, the profile that keeps the
   * session from replacing the folders it is granted (grant-roots.js). The last step
   * before nono: a check that fails leaves no window for the next one.
   */
  async secureRoots({ id, launch, executable, profile, cwd, checked = false }) {
    if (!this.dataDir) return { launch, profile };
    const check = () => ({
      ...launch,
      sandboxGrants: checkGrantRoots(launch.sandboxGrants, {
        dataDir: this.dataDir,
        cwd,
      }),
    });
    const secured = check();
    if (this.platform !== "darwin" || !id) return { launch: secured, profile };
    const pinned = pinnedPaths(secured.sandboxGrants, { cwd, env: launch.env });
    let file = null;
    try {
      file = await this.support({
        executable,
        id,
        profile,
        pinned,
        env: launch.env,
        checked,
      });
    } finally {
      if (!file) discardPinnedProfile(this.dataDir, id);
    }
    if (file) return { launch: check(), profile: file };
    // Only a nono that says it lacks such rules starts without them: it still confines
    // the session as the profile says.
    console.warn("This nono version cannot keep a session's folders in place.");
    return { launch: check(), profile, pinned: false };
  }
  /** Removes what `prepare` kept for a session that is gone. */
  discard(id) {
    this.checked.delete(id);
    if (this.dataDir) discardPinnedProfile(this.dataDir, id);
  }
}
