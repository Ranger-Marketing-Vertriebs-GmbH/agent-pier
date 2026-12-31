// What a Claude Code launch needs before it runs inside a nono sandbox (docs/sandbox.md).
import fs from "node:fs";
import path from "node:path";
import { linkedFolderTargets } from "../linked-folders.js";
import { ownedDirectory } from "../owned-directory.js";
import { sessionTemporaryFolder } from "../session-temporary.js";
import { privateFolder } from "../../../lib/storage.js";

// sockaddr_un holds 104 bytes on macOS; Claude Code keeps its socket paths below that.
const SOCKET_PATH_LIMIT = 103;
// The longest process id a host hands out (Linux's pid_max ceiling has seven digits).
const LONGEST_PID = "4194304";

/**
 * The folders Claude Code may bind its cross-session socket in, resolved the way the
 * CLI does it from the environment the session gets: `<XDG_RUNTIME_DIR or
 * CLAUDE_CODE_TMPDIR or /tmp>/cc-socks/<pid>.sock`, and `/tmp/cc-socks-<uid>/` when
 * that path is too long for a socket address. The process id is unknown before the
 * launch, so a path near the limit names both folders.
 */
export function socketDirectories(env = {}, uid = 0) {
  const primary = path.join(
    env.XDG_RUNTIME_DIR || env.CLAUDE_CODE_TMPDIR || "/tmp",
    "cc-socks",
  );
  const longest = Buffer.byteLength(path.join(primary, `${LONGEST_PID}.sock`));
  return longest <= SOCKET_PATH_LIMIT
    ? [primary]
    : [primary, path.join("/tmp", `cc-socks-${uid}`)];
}

/** The JSON file `file`, which a session may have replaced by anything, or {}. */
function readObject(file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) return {};
    return JSON.parse(fs.readFileSync(fd, "utf8")) ?? {};
  } catch {
    return {};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The names of the AgentPier plugins a launch passes with `--plugin-dir`. */
function ownPlugins(args) {
  const names = [];
  for (const [index, arg] of args.entries()) {
    if (arg !== "--plugin-dir" || !args[index + 1]) continue;
    const { name } = readObject(
      path.join(args[index + 1], ".claude-plugin", "plugin.json"),
    );
    if (/^agentpier-[a-z]+$/.test(name)) names.push(name);
  }
  return names;
}

const PLUGIN_FOLDERS = 200;
/** The plugins the account's settings enable, as Claude Code identifies them. */
function enabledPlugins(config) {
  const listed = readObject(path.join(config, "settings.json")).enabledPlugins;
  if (!listed || typeof listed !== "object" || Array.isArray(listed)) return [];
  const enabled = Object.keys(listed).filter((id) => listed[id] && id.length <= 200);
  // The session can write the list; each entry costs every launch a folder.
  return enabled.slice(0, PLUGIN_FOLDERS);
}

/**
 * Makes the data folder of every plugin of the launch in the shared `plugins` folder:
 * where it exists, Claude Code runs the plugin's hooks without writing there. Returns the
 * grants for AgentPier's own (Claude Code names a `--plugin-dir` plugin `<name>@inline`).
 */
function pluginDataGrants(plugins, args, env) {
  const data = path.join(plugins, "data");
  const make = (id) => privateFolder(path.join(data, id.replace(/[^a-zA-Z0-9_-]/g, "-")));
  const grants = [];
  try {
    fs.mkdirSync(data, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(data).isDirectory()) return grants;
  } catch {
    return grants;
  }
  const own = ownPlugins(args).map((name) => `${name}@inline`);
  for (const id of [...own, ...enabledPlugins(env.CLAUDE_CONFIG_DIR)])
    try {
      const folder = make(id);
      if (own.includes(id)) grants.push({ access: "allow", path: folder });
    } catch {
      // Left to the CLI, which reports the hook it could not run.
    }
  return grants;
}

/**
 * A managed account's `skills`, `agents`, `commands` and `plugins` are links into
 * the CLI's own profile (`~/.claude`), which the account folder's grant does not
 * cover. Without them a sandboxed session loads none of the shared extensions, and
 * none of its hooks run: Claude Code creates `plugins/data/<plugin>` before it runs
 * a plugin's hook, AgentPier's own `--plugin-dir` plugins included ("hook error:
 * EPERM mkdir …/plugins/data").
 *
 * Granted are the four folders read-only, never the profile itself (settings, history,
 * login): an unsandboxed session, of any account and the user's own CLI, runs what is in
 * them, the data folders included. Only the data folders of the launch's own AgentPier
 * plugins are writable; those plugins keep nothing there. Only a link that points where
 * AgentPier points it counts (linkedFolderTargets).
 */
export function sharedFolderGrants({ args = [], env = {} } = {}) {
  if (!env.CLAUDE_CONFIG_DIR || !env.HOME) return [];
  const grants = [];
  for (const target of linkedFolderTargets({
    account: env.CLAUDE_CONFIG_DIR,
    native: path.join(env.HOME, ".claude"),
  })) {
    grants.push({ access: "read", path: target.path });
    if (target.name !== "plugins") continue;
    grants.push(...pluginDataGrants(target.path, args, env));
  }
  return grants;
}

/**
 * AgentBus wakes a Claude Code session through the socket the CLI binds at start
 * (agentbus-runtime.js). A sandbox profile that does not make the shared temporary
 * folder writable denies that bind, and the session can no longer be woken. The
 * folder is created here, because the CLI could not create it inside the sandbox
 * either, and granted for binding and connecting sockets directly inside it. A folder
 * another user owns is left alone: Claude Code refuses it as well.
 *
 * Claude Code carries native libraries (voice, computer use) that Bun unpacks when a
 * feature first loads one; a session of its own folder keeps them from other sessions
 * (sessionTemporaryFolder).
 *
 * Its other temporary files stay in `/tmp/claude-<uid>` where the profile lets a program
 * read and write there (`writes`). nono's own profiles on Linux let it write to /tmp but
 * not read there, and Claude Code ends at start when it cannot read that folder; the
 * session's own one takes its place then. A `CLAUDE_CODE_TMPDIR` already in the launch
 * would stay, but nothing in AgentPier sets one, and a session does not inherit the
 * service's own (clean-environment.js).
 */
export async function sandboxLaunch(
  launch,
  {
    uid = process.getuid?.() ?? 0,
    ensure = ownedDirectory,
    writes = async () => true,
  } = {},
) {
  const own = await sessionTemporaryFolder(launch.env, uid);
  const moves =
    own && !launch.env.CLAUDE_CODE_TMPDIR && !(await writes(`/tmp/claude-${uid}`));
  const env = {
    ...launch.env,
    ...(own && { BUN_TMPDIR: own }),
    ...(moves && { CLAUDE_CODE_TMPDIR: own }),
  };
  const grants = [
    // Where the CLI binds in the environment it gets, a moved folder included.
    ...socketDirectories(env, uid)
      .map((directory) => ensure(directory, uid))
      .filter(Boolean)
      .map((directory) => ({ access: "socket-dir-bind", path: directory })),
    ...sharedFolderGrants(launch),
  ];
  if (!grants.length && !own) return launch;
  return {
    ...launch,
    ...(own ? { env } : {}),
    ...(grants.length
      ? { sandboxGrants: [...(launch.sandboxGrants || []), ...grants] }
      : {}),
  };
}
