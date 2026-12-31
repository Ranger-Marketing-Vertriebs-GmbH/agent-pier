import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cliDriver } from "../../server/features/clis/drivers.js";
import {
  SYSTEM_CA_BUNDLE,
  sandboxLaunch as codexSandboxLaunch,
} from "../../server/features/clis/codex/sandbox.js";
import {
  sandboxLaunch as claudeSandboxLaunch,
  socketDirectories,
} from "../../server/features/clis/claude/sandbox.js";
import { sandboxLaunch as opencodeLaunch } from "../../server/features/clis/opencode/sandbox.js";
import { ownedDirectory } from "../../server/features/clis/owned-directory.js";
import { NonoSandbox } from "../../server/features/nono/nono-launch.js";
import { createCliVersionProbe } from "../../server/features/tools/cli-version.js";
import { useUnpackFolder } from "../../server/lib/unpack-folder.js";
import { profileWrites } from "../../server/features/nono/nono-profiles.js";
import { OUTER_SANDBOX_VARIABLE } from "../../server/lib/sandbox.js";
import { SESSION_TOOLS_CA_VARIABLE } from "../../server/lib/clean-environment.js";
import {
  AccountStore,
  cleanEnvironment,
} from "../../server/features/accounts/account-store.js";
import { fixtureCliVersion } from "../helpers/cli-version-fixture.js";

const mac = { platform: "darwin", exists: () => true };
// Without the grant only Linux needs, which has tests of its own.
const opencodeSandboxLaunch = (launch, options) =>
  opencodeLaunch(launch, { platform: "darwin", ...options });
const flagValues = (args, flag) =>
  args.flatMap((value, index) => (args[index - 1] === flag ? [value] : []));

test("a sandboxed Codex on macOS reads its CA roots from the system bundle file", async () => {
  const launch = { command: "/bin/codex", args: [], env: { PATH: "/bin" } };
  const prepared = await codexSandboxLaunch(launch, mac);
  assert.equal(prepared.env.SSL_CERT_FILE, SYSTEM_CA_BUNDLE);
  assert.equal(SYSTEM_CA_BUNDLE, "/etc/ssl/cert.pem");
  assert.deepEqual(prepared.sandboxGrants, [{ access: "read", path: SYSTEM_CA_BUNDLE }]);
  // The launch handed in is not changed.
  assert.equal(launch.env.SSL_CERT_FILE, undefined);
});

test("on Linux Codex's SQLite gets a temporary folder it may write and read", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const own = path.join(root, "native-sessions", "one");
  fs.mkdirSync(own, { recursive: true });
  const env = {
    CODEX_HOME: "/data/profiles/one/codex",
    HOME: "/home/user",
    TMPDIR: "/tmp",
    AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "one.launch.json"),
  };
  const launch = { command: "/bin/codex", args: [], env };
  const variable = async (platform, changes = {}) => {
    const changed = { ...launch, env: { ...env, ...changes } };
    return (await codexSandboxLaunch(changed, { platform })).env.SQLITE_TMPDIR;
  };
  // A session's own folder, new and private, which its sandbox grants already.
  const folder = await variable("linux");
  assert.equal(path.dirname(folder), own);
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  // A login or a headless run has none: Codex's folder, which holds the databases. A
  // local account names it nowhere.
  const alone = { AGENTPIER_NATIVE_BINDING_FILE: undefined };
  assert.equal(await variable("linux", alone), env.CODEX_HOME);
  assert.equal(
    await variable("linux", { ...alone, CODEX_HOME: undefined }),
    "/home/user/.codex",
  );
  assert.equal(await variable("linux", { SQLITE_TMPDIR: "/named" }), "/named");
  assert.equal(await variable("darwin"), undefined);
  assert.equal(launch.env.SQLITE_TMPDIR, undefined);
});

test("the operator's own CA settings stay as they are, and their file is readable", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundle = path.join(root, "corp-ca.pem");
  fs.writeFileSync(bundle, "-----BEGIN CERTIFICATE-----\n");
  for (const platform of ["darwin", "linux"])
    for (const name of ["SSL_CERT_FILE", "CODEX_CA_CERTIFICATE"]) {
      const launch = { command: "/bin/codex", env: { [name]: bundle } };
      const prepared = await codexSandboxLaunch(launch, { platform });
      // No CA setting of AgentPier's own is set beside the operator's choice.
      assert.deepEqual(
        prepared.env,
        { ...launch.env, [OUTER_SANDBOX_VARIABLE]: "nono" },
        name,
      );
      assert.deepEqual(prepared.sandboxGrants, [{ access: "read", path: bundle }], name);
    }
  // Both set: both files, each once.
  const other = path.join(root, "other.pem");
  fs.writeFileSync(other, "");
  assert.deepEqual(
    (
      await codexSandboxLaunch(
        {
          command: "/bin/codex",
          env: { SSL_CERT_FILE: other, CODEX_CA_CERTIFICATE: bundle },
        },
        mac,
      )
    ).sandboxGrants,
    [
      { access: "read", path: other },
      { access: "read", path: bundle },
    ],
  );
  // A value that names no file of its own is left to Codex: nothing is granted.
  for (const value of ["/corp/missing.pem", "relative.pem", root, "/dev/null"]) {
    const launch = { command: "/bin/codex", env: { CODEX_CA_CERTIFICATE: value } };
    const prepared = await codexSandboxLaunch(launch, mac);
    assert.equal(prepared.sandboxGrants, undefined, value);
    assert.equal(prepared.env.SSL_CERT_FILE, undefined, value);
  }
});

test("the session tools door's certificate keeps the system bundle beside it", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const door = path.join(root, "cert.pem");
  fs.writeFileSync(door, "-----BEGIN CERTIFICATE-----\n");
  // Admitted by the door: its certificate, named again in the marker.
  const env = { CODEX_CA_CERTIFICATE: door, [SESSION_TOOLS_CA_VARIABLE]: door };
  const prepared = await codexSandboxLaunch({ command: "/bin/codex", env }, mac);
  assert.equal(prepared.env.CODEX_CA_CERTIFICATE, door);
  assert.equal(prepared.env.SSL_CERT_FILE, SYSTEM_CA_BUNDLE);
  assert.deepEqual(prepared.sandboxGrants, [
    { access: "read", path: door },
    { access: "read", path: SYSTEM_CA_BUNDLE },
  ]);
  // Not on Linux, and not for an operator's own file beside a stale marker.
  const linux = await codexSandboxLaunch(
    { command: "/bin/codex", env },
    { platform: "linux" },
  );
  assert.equal(linux.env.SSL_CERT_FILE, undefined);
  const own = await codexSandboxLaunch(
    { command: "/bin/codex", env: { ...env, [SESSION_TOOLS_CA_VARIABLE]: "/other.pem" } },
    mac,
  );
  assert.equal(own.env.SSL_CERT_FILE, undefined);
});

test("the server's CODEX_CA_CERTIFICATE reaches the sessions like its SSL_CERT_FILE", () => {
  const env = cleanEnvironment({
    PATH: "/bin",
    HOME: "/home/example",
    SSL_CERT_FILE: "/corp/roots.pem",
    CODEX_CA_CERTIFICATE: "/corp/codex.pem",
    CODEX_HOME: "/elsewhere",
  });
  assert.equal(env.SSL_CERT_FILE, "/corp/roots.pem");
  assert.equal(env.CODEX_CA_CERTIFICATE, "/corp/codex.pem");
  assert.equal(env.CODEX_HOME, undefined);
});

test("Codex gets no CA file where the bundle is missing or the host is not macOS", async () => {
  const launch = { command: "/bin/codex", env: {} };
  for (const options of [
    { ...mac, exists: () => false },
    { ...mac, platform: "linux" },
  ]) {
    const prepared = await codexSandboxLaunch(launch, options);
    assert.equal(prepared.env.SSL_CERT_FILE, undefined);
    assert.equal(prepared.sandboxGrants, undefined);
  }
});

test("a sandboxed Codex learns that nono is its boundary", async () => {
  const launch = { command: "/bin/codex", env: { PATH: "/bin" } };
  const prepared = await codexSandboxLaunch(launch, { ...mac, platform: "linux" });
  assert.equal(prepared.env[OUTER_SANDBOX_VARIABLE], "nono");
  assert.equal(launch.env[OUTER_SANDBOX_VARIABLE], undefined);
});

test("Claude Code's socket folder is resolved the way the CLI resolves it", () => {
  assert.deepEqual(socketDirectories({}, 501), ["/tmp/cc-socks"]);
  assert.deepEqual(socketDirectories({ CLAUDE_CODE_TMPDIR: "/x/t" }, 501), [
    "/x/t/cc-socks",
  ]);
  assert.deepEqual(
    socketDirectories(
      { XDG_RUNTIME_DIR: "/run/user/501", CLAUDE_CODE_TMPDIR: "/x" },
      501,
    ),
    ["/run/user/501/cc-socks"],
  );
  // Too long for a socket address: the CLI falls back to a per-user folder in /tmp.
  const long = `/${"d".repeat(90)}`;
  assert.deepEqual(socketDirectories({ CLAUDE_CODE_TMPDIR: long }, 501), [
    `${long}/cc-socks`,
    "/tmp/cc-socks-501",
  ]);
});

test("a sandboxed Claude Code gets its socket folder created and granted", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const launch = { command: "/bin/claude", env: { CLAUDE_CODE_TMPDIR: root } };
  const prepared = await claudeSandboxLaunch(launch);
  const directory = path.join(root, "cc-socks");
  assert.deepEqual(prepared.sandboxGrants, [
    { access: "socket-dir-bind", path: directory },
  ]);
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  assert.equal(launch.sandboxGrants, undefined);
});

test("a socket folder that is not the server user's is not granted", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const launch = { command: "/bin/claude", env: { CLAUDE_CODE_TMPDIR: root } };
  assert.equal(await claudeSandboxLaunch(launch, { uid: process.getuid() + 1 }), launch);
  // A file in the way cannot become the folder either.
  const blocked = path.join(root, "blocked");
  fs.writeFileSync(blocked, "");
  const other = { command: "/bin/claude", env: { CLAUDE_CODE_TMPDIR: blocked } };
  assert.equal(await claudeSandboxLaunch(other), other);
});

test("the drivers expose what each CLI needs in a sandbox", () => {
  assert.equal(typeof cliDriver("codex").sandboxLaunch, "function");
  assert.equal(typeof cliDriver("claude").sandboxLaunch, "function");
  assert.equal(typeof cliDriver("opencode").sandboxLaunch, "function");
});

test("the nono adapter applies the CLI's needs to a sandboxed launch only", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: "/bin/nono" }],
    readProfiles: async () => ["dev"],
  });
  const launch = {
    command: "/bin/claude",
    args: ["--resume"],
    env: { CLAUDE_CODE_TMPDIR: root },
  };
  const wrapped = await sandbox.prepare({ launch, profile: "dev", tool: "claude" });
  assert.deepEqual(flagValues(wrapped.args, "--allow-unix-socket-dir-bind"), [
    path.join(root, "cc-socks"),
  ]);
  assert.deepEqual(wrapped.args.slice(-2), ["/bin/claude", "--resume"]);
  // The shell and a launch without a tool keep the launch they came with.
  for (const tool of ["shell", undefined]) {
    const other = await sandbox.prepare({ launch, profile: "dev", tool });
    assert.deepEqual(flagValues(other.args, "--allow-unix-socket-dir-bind"), []);
  }
  // Without a sandbox nothing is created or added.
  const plain = { command: "/bin/claude", args: [], env: { CLAUDE_CODE_TMPDIR: "/x" } };
  const untouched = await sandbox.prepare({
    launch: plain,
    profile: null,
    tool: "claude",
  });
  assert.deepEqual(untouched, plain);
  assert.equal(fs.existsSync("/x/cc-socks"), false);
});

test("the nono adapter hands a sandboxed Codex launch the CA file", async () => {
  const seen = [];
  const sandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: "/bin/nono" }],
    readProfiles: async () => ["dev"],
    prepareCli: (tool, launch) => {
      seen.push(tool);
      return cliDriver(tool).sandboxLaunch(launch, mac);
    },
  });
  const launch = { command: "/bin/codex", args: [], env: { PATH: "/bin" } };
  const wrapped = await sandbox.prepare({ launch, profile: "dev", tool: "codex" });
  assert.deepEqual(seen, ["codex"]);
  assert.equal(wrapped.env.SSL_CERT_FILE, SYSTEM_CA_BUNDLE);
  assert.ok(flagValues(wrapped.args, "--read-file").includes(SYSTEM_CA_BUNDLE));
  assert.equal(wrapped.env[OUTER_SANDBOX_VARIABLE], "nono");
  const plain = await sandbox.prepare({ launch, profile: null, tool: "codex" });
  assert.equal(plain.env.SSL_CERT_FILE, undefined);
  assert.equal(plain.env[OUTER_SANDBOX_VARIABLE], undefined);
});

/** A managed Claude account folder whose asset folders link to the CLI's own profile. */
function sharedProfile(t) {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const config = path.join(root, "profiles/one/claude");
  fs.mkdirSync(config, { recursive: true });
  for (const name of ["agents", "commands", "plugins", "skills"]) {
    fs.mkdirSync(path.join(home, ".claude", name), { recursive: true });
    fs.symlinkSync(path.join(home, ".claude", name), path.join(config, name), "dir");
  }
  const env = { HOME: home, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_TMPDIR: root };
  const own = (launch) =>
    (launch.sandboxGrants || []).filter((grant) => grant.access !== "socket-dir-bind");
  return { root, home, config, env, own };
}

test("a sandboxed managed Claude account reads the folders linked to the CLI's own profile", async (t) => {
  const { root, home, config, env, own } = sharedProfile(t);
  const shared = path.join(home, ".claude");
  const data = path.join(shared, "plugins/data");
  const plugin = (folder, name) => {
    const directory = path.join(root, folder, ".claude-plugin");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "plugin.json"), JSON.stringify({ name }));
    return ["--plugin-dir", path.join(root, folder)];
  };
  // A folder someone put a link at is not granted.
  fs.mkdirSync(data, { recursive: true });
  fs.symlinkSync(root, path.join(data, "agentpier-memory-inline"));
  fs.writeFileSync(
    path.join(config, "settings.json"),
    JSON.stringify({ enabledPlugins: { "tool.kit@market": true, "off@market": false } }),
  );
  const args = [
    ...plugin("a", "agentpier-reader"),
    ...plugin("b", "agentpier-memory"),
    ...plugin("c", "someone-else"),
    ...plugin("d", "agentpier-../../x"),
    "--plugin-dir",
  ];
  const prepared = await claudeSandboxLaunch({ command: "/bin/claude", args, env });
  assert.deepEqual(own(prepared), [
    { access: "read", path: path.join(shared, "agents") },
    { access: "read", path: path.join(shared, "commands") },
    { access: "read", path: path.join(shared, "plugins") },
    { access: "allow", path: path.join(data, "agentpier-reader-inline") },
    { access: "read", path: path.join(shared, "skills") },
  ]);
  // Claude Code makes the missing ones before it runs hooks: here the sandbox would not
  // let it.
  assert.deepEqual(fs.readdirSync(data).sort(), [
    "agentpier-memory-inline",
    "agentpier-reader-inline",
    "tool-kit-market",
  ]);
  assert.equal(
    fs.statSync(path.join(data, "agentpier-reader-inline")).mode & 0o777,
    0o700,
  );
  // Never the profile itself, with its settings, history and login.
  assert.equal(
    own(prepared).some((grant) => grant.path === shared),
    false,
  );
});

test("only a link to the CLI's own profile is granted, not wherever a link points", async (t) => {
  const { root, home, config, env, own } = sharedProfile(t);
  // A session may write its account folder: a link it re-pointed grants nothing.
  const secret = path.join(root, "secret");
  fs.mkdirSync(secret);
  fs.rmSync(path.join(config, "plugins"));
  fs.symlinkSync(secret, path.join(config, "plugins"), "dir");
  // A folder of the account's own needs no grant beyond the account folder.
  fs.rmSync(path.join(config, "skills"));
  fs.mkdirSync(path.join(config, "skills"));
  fs.rmSync(path.join(config, "agents"));
  assert.deepEqual(own(await claudeSandboxLaunch({ command: "/bin/claude", env })), [
    { access: "read", path: path.join(home, ".claude/commands") },
  ]);
  assert.equal(fs.existsSync(path.join(secret, "data")), false);
  // A local account has no account folder: its profile is the operator's to grant.
  const local = { HOME: home, CLAUDE_CODE_TMPDIR: root };
  assert.deepEqual(
    own(await claudeSandboxLaunch({ command: "/bin/claude", env: local })),
    [],
  );
});

test("only OpenCode on Linux may read the process folder, and only read it", async () => {
  const env = { HOME: "/home/me" };
  const grants = async (launch, tool, platform) => {
    const prepared = await launch(
      { command: `/bin/${tool}`, args: [], env },
      { platform, exists: () => true },
    );
    return (prepared.sandboxGrants ?? []).filter(({ path: granted }) =>
      /^\/proc(\/|$)/.test(granted),
    );
  };
  assert.deepEqual(await grants(opencodeLaunch, "opencode", "linux"), [
    { access: "read", path: "/proc" },
  ]);
  assert.deepEqual(await grants(opencodeLaunch, "opencode", "darwin"), []);
  for (const platform of ["linux", "darwin"]) {
    assert.deepEqual(await grants(claudeSandboxLaunch, "claude", platform), []);
    assert.deepEqual(await grants(codexSandboxLaunch, "codex", platform), []);
  }
  // As nono gets it: read, not write, and nothing beside it.
  const sandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: "/bin/nono" }],
    readProfiles: async () => ["dev"],
    readProxy: async () => ({ answer: "starts", settings: [] }),
    prepareCli: (tool, launch) => opencodeLaunch(launch, { platform: "linux" }),
  });
  const launch = { command: "/bin/opencode", args: [], env };
  const { args } = await sandbox.prepare({ launch, profile: "dev", tool: "opencode" });
  const at = args.indexOf("/proc");
  // The file's flag where the system has no such folder.
  assert.equal(args[at - 1], fs.existsSync("/proc") ? "--read" : "--read-file");
  assert.equal(args.lastIndexOf("/proc"), at);
});

test("a sandboxed managed OpenCode account keeps its npm cache in its own cache folder", async () => {
  const launch = {
    command: "/bin/opencode",
    args: [],
    env: { HOME: "/home/me", XDG_CACHE_HOME: "/data/profiles/one/cache" },
  };
  const prepared = await opencodeSandboxLaunch(launch);
  // OpenCode's built-in npm would write `~/.npm`, which no grant covers.
  assert.equal(prepared.env.npm_config_cache, "/data/profiles/one/cache/npm");
  assert.equal(launch.env.npm_config_cache, undefined);
  // A cache the launch names already stays, in either spelling.
  for (const name of ["npm_config_cache", "NPM_CONFIG_CACHE"]) {
    const named = { ...launch, env: { ...launch.env, [name]: "/elsewhere" } };
    assert.equal(await opencodeSandboxLaunch(named), named);
  }
  // A local account has no folder of its own; its launch stays as it is.
  const local = { command: "/bin/opencode", args: [], env: { HOME: "/home/me" } };
  assert.equal(await opencodeSandboxLaunch(local), local);
});

/** A temporary folder of the test, with a folder no launch may reach. */
function temporaryRoot(t) {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const victim = path.join(root, "victim");
  fs.mkdirSync(victim);
  return { root, victim };
}

// OpenCode creates `opencode` in the temporary folder and unpacks its libraries
// there: a folder of the launch's own, never one every session can write.
test("a sandboxed OpenCode gets a temporary folder of its own", async (t) => {
  const { root, victim } = temporaryRoot(t);
  // What another session could plant in the shared temporary folder.
  fs.symlinkSync(victim, path.join(root, "opencode"));
  const own = path.join(root, "native-sessions", "s");
  fs.mkdirSync(own, { recursive: true });
  const launch = {
    command: "/bin/opencode",
    env: {
      TMPDIR: root,
      AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json"),
      XDG_CACHE_HOME: path.join(root, "account", "cache"),
    },
  };
  const first = await opencodeSandboxLaunch(launch);
  // Inside the folder the session is already granted: nothing further is.
  assert.equal(first.sandboxGrants, undefined);
  assert.equal(path.dirname(first.env.TMPDIR), own);
  // Bun unpacks into BUN_TMPDIR and reuses a library of the expected size unchecked.
  assert.equal(first.env.BUN_TMPDIR, first.env.TMPDIR);
  assert.equal(fs.lstatSync(first.env.TMPDIR).mode & 0o777, 0o700);
  assert.match(path.basename(first.env.TMPDIR), /^t-[A-Za-z0-9]{6}$/);
  assert.equal(launch.env.TMPDIR, root);
  // The next launch gets a new folder and removes the earlier one, also one the agent
  // made unreadable, never what a link names.
  const locked = path.join(first.env.TMPDIR, "locked");
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, "file"), "x");
  fs.symlinkSync(victim, path.join(first.env.TMPDIR, "link"));
  fs.chmodSync(locked, 0o000);
  fs.symlinkSync(victim, path.join(own, "t-linked"));
  fs.writeFileSync(path.join(victim, "kept"), "kept");
  const next = await opencodeSandboxLaunch(launch);
  assert.notEqual(next.env.TMPDIR, first.env.TMPDIR);
  assert.deepEqual(fs.readdirSync(own), [path.basename(next.env.TMPDIR)]);
  assert.deepEqual(fs.readdirSync(victim), ["kept"]);
});

// nono's profiles on Linux let a program write to /tmp, not read there, and Claude Code
// ends at start when it cannot read `/tmp/claude-<uid>`.
test("a sandboxed Claude Code gets its own temporary folder where the profile shares none", async (t) => {
  const { root } = temporaryRoot(t);
  const own = path.join(root, "native-sessions", "s");
  fs.mkdirSync(own, { recursive: true });
  const env = { AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json") };
  const asked = [];
  const launch = (more, shared) =>
    claudeSandboxLaunch(
      { command: "/bin/claude", env: { ...env, ...more } },
      {
        uid: process.getuid(),
        ensure: (directory) => directory,
        writes: async (folder) => {
          asked.push(folder);
          return shared;
        },
      },
    );
  const sockets = ({ sandboxGrants }) => sandboxGrants.map((grant) => grant.path);

  const moved = await launch({}, false);
  assert.deepEqual(asked, [`/tmp/claude-${process.getuid()}`]);
  assert.equal(path.dirname(moved.env.CLAUDE_CODE_TMPDIR), own);
  assert.equal(moved.env.CLAUDE_CODE_TMPDIR, moved.env.BUN_TMPDIR);
  // The socket follows the folder, as the CLI works it out from the same environment.
  assert.deepEqual(sockets(moved), socketDirectories(moved.env, process.getuid()));
  assert.equal(sockets(moved)[0], path.join(moved.env.CLAUDE_CODE_TMPDIR, "cc-socks"));

  // A profile that shares the folder changes nothing.
  const shared = await launch({}, true);
  assert.equal("CLAUDE_CODE_TMPDIR" in shared.env, false);
  assert.deepEqual(sockets(shared), ["/tmp/cc-socks"]);

  // One the launch names itself stays, whatever the profile says about it.
  asked.length = 0;
  const named = await launch({ CLAUDE_CODE_TMPDIR: root }, false);
  assert.equal(named.env.CLAUDE_CODE_TMPDIR, root);
  assert.deepEqual(sockets(named), [path.join(root, "cc-socks")]);
  assert.deepEqual(asked, []);
});

// Claude Code unpacks a library when a feature needs one; that folder moves always.
test("a sandboxed Claude Code unpacks into a folder of its session's own", async (t) => {
  const { root, victim } = temporaryRoot(t);
  const own = path.join(root, "native-sessions", "s");
  fs.mkdirSync(own, { recursive: true });
  const launch = {
    command: "/bin/claude",
    env: {
      TMPDIR: root,
      CLAUDE_CODE_TMPDIR: root,
      BUN_TMPDIR: "/data/bun-unpack",
      AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json"),
    },
  };
  const first = await claudeSandboxLaunch(launch);
  assert.equal(path.dirname(first.env.BUN_TMPDIR), own);
  assert.equal(fs.lstatSync(first.env.BUN_TMPDIR).mode & 0o777, 0o700);
  assert.equal(first.env.TMPDIR, root);
  assert.deepEqual(first.sandboxGrants, [
    { access: "socket-dir-bind", path: path.join(root, "cc-socks") },
  ]);
  const next = await claudeSandboxLaunch(launch);
  assert.deepEqual(fs.readdirSync(own), [path.basename(next.env.BUN_TMPDIR)]);
  // Never behind a link in place of the session's folder.
  fs.rmSync(own, { recursive: true });
  fs.symlinkSync(victim, own);
  await assert.rejects(claudeSandboxLaunch(launch), { status: 409 });
  assert.deepEqual(fs.readdirSync(victim), []);
});

// A profile that grants the temporary folder shares it between its sessions: sockets
// stay short there, but nothing OpenCode loads may come from it.
test("under a profile with the temporary folder only the libraries are private", async (t) => {
  const { root, victim } = temporaryRoot(t);
  const own = path.join(root, "native-sessions", "s");
  fs.mkdirSync(own, { recursive: true });
  const env = {
    TMPDIR: root,
    // What the account's environment names for a run outside a sandbox.
    BUN_TMPDIR: "/data/opencode-unpack",
    AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json"),
  };
  const asked = [];
  const prepared = await opencodeSandboxLaunch(
    { command: "/bin/opencode", env },
    { writes: async (folder) => asked.push(folder) > 0 },
  );
  assert.deepEqual(asked, [root]);
  assert.equal(prepared.env.TMPDIR, root);
  assert.equal(path.dirname(prepared.env.BUN_TMPDIR), own);
  assert.equal(prepared.sandboxGrants, undefined);
  // A link another session planted where OpenCode's folder belongs: OpenCode would
  // not start behind it ("EEXIST"), so the session brings its own temporary folder.
  fs.symlinkSync(victim, path.join(root, "opencode"));
  const planted = await opencodeSandboxLaunch(
    { command: "/bin/opencode", env },
    { writes: async () => true },
  );
  assert.equal(planted.env.TMPDIR, planted.env.BUN_TMPDIR);
  assert.equal(planted.sandboxGrants, undefined);
});

test("the nono adapter asks nono whether a profile writes a folder", async () => {
  const calls = [];
  const answer = (status) => async (executable, args, options) => {
    calls.push({ executable, args, env: options.env });
    return `{ "status": "${status}" }`;
  };
  const input = { executable: "/bin/nono", profile: "dev", path: "/var/t", env: {} };
  assert.equal(await profileWrites({ ...input, run: answer("allowed") }), true);
  assert.equal(await profileWrites({ ...input, run: answer("denied") }), false);
  // Unknown counts as denied: the launch then brings a folder of its own.
  const fails = async () => {
    throw Error("no nono");
  };
  assert.equal(await profileWrites({ ...input, run: fails }), false);
  // prettier-ignore
  assert.deepEqual(calls[0].args, ["why", "-s", "--profile", "dev", "--path", "/var/t",
    "--op", "readwrite", "--json"]);
  let context;
  const sandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: "/bin/nono" }],
    readProfiles: async () => ["dev"],
    prepareCli: (tool, launch, given) => ((context = given), launch),
  });
  const launch = { command: "/bin/opencode", args: [], env: {} };
  await sandbox.prepare({ launch, profile: "dev", tool: "opencode" });
  assert.equal(typeof context.writes, "function");
});

// Outside a sandbox the shared temporary folder is every sandboxed session's to write,
// and Bun would load what one of them put there.
test("every Bun CLI of an account unpacks into a folder of AgentPier's own", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const accounts = new AccountStore({ dataDir, home: root });
  const folder = path.join(dataDir, "bun-unpack");
  for (const tool of ["opencode", "claude"])
    for (const id of [`local-${tool}`, accounts.create({ name: "one", tool }).id])
      assert.equal(accounts.environment(id).BUN_TMPDIR, folder, id);
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  assert.equal(accounts.environment("local-codex").BUN_TMPDIR, process.env.BUN_TMPDIR);
});

// `opencode --version` already unpacks one, and AgentPier runs it outside any sandbox
// and outside any account.
test("a version probe unpacks into AgentPier's folder too", async (t) => {
  const { root } = temporaryRoot(t);
  const binary = path.join(root, "cli");
  const seen = path.join(root, "seen");
  fs.writeFileSync(binary, `#!/bin/sh\necho "$BUN_TMPDIR" >'${seen}'\necho 2.7.0\n`, {
    mode: 0o755,
  });
  t.after(() => useUnpackFolder(null));
  useUnpackFolder(path.join(root, "data"));
  fs.mkdirSync(path.join(root, "data"));
  assert.equal(await createCliVersionProbe().read(binary), "2.7.0");
  assert.equal(
    fs.readFileSync(seen, "utf8").trim(),
    path.join(root, "data", "bun-unpack"),
  );
});

test("a sandboxed OpenCode never cleans or fills a swapped session folder", async (t) => {
  const { root, victim } = temporaryRoot(t);
  fs.mkdirSync(path.join(victim, "t-abc123"));
  const own = path.join(root, "native-sessions", "s");
  fs.mkdirSync(path.dirname(own));
  fs.symlinkSync(victim, own);
  const env = { AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json") };
  const launch = { command: "/bin/opencode", env };
  // Refused with a reason rather than started with a folder it cannot write.
  const refused = { status: 409, message: /temporär/i };
  await assert.rejects(opencodeSandboxLaunch(launch), refused);
  assert.deepEqual(fs.readdirSync(victim), ["t-abc123"]);
  // Another user's folder, and one that cannot be written.
  fs.rmSync(own);
  fs.mkdirSync(own);
  await assert.rejects(
    opencodeSandboxLaunch(launch, { uid: process.getuid() + 1 }),
    refused,
  );
  fs.chmodSync(own, 0o500);
  await assert.rejects(opencodeSandboxLaunch(launch), refused);
  fs.chmodSync(own, 0o700);
});

test("a sandboxed OpenCode outside a session keeps its temporary folder", async (t) => {
  const { root } = temporaryRoot(t);
  const bare = { command: "/bin/opencode", env: { TMPDIR: root } };
  assert.equal(await opencodeSandboxLaunch(bare), bare);
  assert.deepEqual(fs.readdirSync(root), ["victim"]);
});

// Its server and terminal UI talk over loopback: a profile that blocks the network
// denies that unless the port is opened.
test("a sandboxed OpenCode session gets a free loopback port opened", async () => {
  const env = { AGENTPIER_REQUEST_FILE: "/data/requests/s/s.launch.json" };
  const launch = { command: "/bin/node", env, openPorts: [4000] };
  const asked = [];
  const prepared = await opencodeSandboxLaunch(launch, {
    free: async (port) => asked.push(port) > 2,
  });
  const port = Number(prepared.env.AGENTPIER_OPENCODE_PORT);
  assert.ok(port >= 20000 && port < 30000);
  assert.equal(port, asked[2]);
  assert.deepEqual(prepared.openPorts, [4000, port]);
  assert.equal(env.AGENTPIER_OPENCODE_PORT, undefined);
});

test("a granted folder outside a launch is a real folder of the user's own", (t) => {
  const { root, victim } = temporaryRoot(t);
  const uid = process.getuid();
  const made = path.join(root, "made", "leaf");
  assert.equal(ownedDirectory(made, uid), made);
  assert.equal(fs.lstatSync(made).mode & 0o777, 0o700);
  // macOS's own links (/tmp, /var) are the system's.
  assert.equal(
    ownedDirectory(path.join("/tmp", path.basename(root), "made"), uid) !== null,
    true,
  );
  // Another user's.
  assert.equal(ownedDirectory(made, uid + 1), null);
  // Writable by others.
  fs.chmodSync(made, 0o770);
  assert.equal(ownedDirectory(made, uid), null);
  // A planted link, as the folder itself or on the way to it: nothing behind it is made.
  fs.symlinkSync(victim, path.join(root, "leaf"));
  assert.equal(ownedDirectory(path.join(root, "leaf"), uid), null);
  assert.equal(ownedDirectory(path.join(root, "leaf", "below"), uid), null);
  assert.deepEqual(fs.readdirSync(victim), []);
});

test("a planted link in place of Claude Code's socket folder is not granted", async (t) => {
  const { root, victim } = temporaryRoot(t);
  fs.symlinkSync(victim, path.join(root, "cc-socks"));
  const launch = { command: "/bin/claude", env: { CLAUDE_CODE_TMPDIR: root } };
  assert.equal(await claudeSandboxLaunch(launch), launch);
});

// Owner and modes cannot tell the user's own link from one a sandboxed session made in
// a folder its profile lets it write (docs/sandbox.md): neither is followed.
test("Claude Code's socket folder is not granted behind a link of the user's", async (t) => {
  const { root, victim } = temporaryRoot(t);
  const private700 = path.join(root, "own");
  fs.mkdirSync(private700, { mode: 0o700 });
  fs.symlinkSync(victim, path.join(private700, "tmp"));
  const behind = (name) => ({
    command: "/bin/claude",
    env: { [name]: path.join(private700, "tmp") },
  });
  for (const name of ["CLAUDE_CODE_TMPDIR", "XDG_RUNTIME_DIR"]) {
    const launch = behind(name);
    assert.equal(await claudeSandboxLaunch(launch), launch, name);
  }
  assert.deepEqual(fs.readdirSync(victim), []);
});

test("a sandboxed OpenCode can read the CA file the operator names", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundle = path.join(root, "corp-ca.pem");
  fs.writeFileSync(bundle, "-----BEGIN CERTIFICATE-----\n");
  for (const name of ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]) {
    const prepared = await opencodeSandboxLaunch({
      command: "/bin/opencode",
      env: { HOME: "/home/me", [name]: bundle },
    });
    assert.deepEqual(prepared.sandboxGrants, [{ access: "read", path: bundle }]);
    // OpenCode carries its own roots: nothing is set for it.
    assert.deepEqual(prepared.env, { HOME: "/home/me", [name]: bundle });
  }
  // Only an absolute path to a regular file is granted.
  for (const value of [root, path.join(root, "missing.pem"), "corp-ca.pem"]) {
    const launch = { command: "/bin/opencode", env: { NODE_EXTRA_CA_CERTS: value } };
    assert.equal(await opencodeSandboxLaunch(launch), launch);
  }
});

/** Where nono started with `env` keeps the state it protects (`nono profile guide`). */
const stateRoot = (env) =>
  path.join(env.XDG_STATE_HOME || path.join(env.HOME, ".local/state"), "nono");
/** Whether one folder is the other or lies inside it. */
const overlaps = (a, b) =>
  a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

for (const tool of ["claude", "codex", "opencode"])
  test(`a sandboxed managed ${tool} launch grants nothing around nono's own state`, async (t) => {
    const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcs-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    const accounts = new AccountStore({ dataDir: path.join(root, "data"), home });
    const account = accounts.create({ name: "one", tool });
    const executable = path.join(root, tool);
    fs.writeFileSync(executable, "#!/bin/sh\n", { mode: 0o755 });
    const launch = await accounts.command(
      account.id,
      { [tool]: executable },
      false,
      "default",
      {
        cliVersion: fixtureCliVersion(tool),
      },
    );
    const sandbox = new NonoSandbox({
      detect: () => [{ id: "nono", installed: true, path: "/bin/nono" }],
      readProfiles: async () => ["dev"],
    });
    const wrapped = await sandbox.prepare({ launch, profile: "dev", tool });
    // nono refuses a grant on its state root, below it or on a folder that holds it,
    // and it derives that root from the environment it is started with.
    const state = stateRoot(wrapped.env);
    assert.equal(state, path.join(home, ".local/state/nono"));
    const granted = wrapped.args
      .slice(0, wrapped.args.indexOf("--"))
      .filter((value) => path.isAbsolute(value));
    assert.ok(granted.includes(accounts.profile(account.id)));
    assert.deepEqual(
      granted.filter((folder) => overlaps(folder, state)),
      [],
    );
    // The account's own folders still reach the CLI.
    const cli = wrapped.args.slice(wrapped.args.indexOf("--") + 1);
    for (const [name, value] of Object.entries(launch.env))
      if (/^XDG_.*_HOME$/.test(name)) {
        assert.equal(wrapped.env[name], undefined);
        assert.ok(cli.includes(`${name}=${value}`));
      }
    assert.ok(cli.includes(executable));
  });

test("a session cannot make a launch create data folders without end", async (t) => {
  const { home, config, env } = sharedProfile(t);
  const ids = Array.from({ length: 1000 }, (_, index) => [`p${index}@m`, true]);
  const settings = path.join(config, "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ enabledPlugins: Object.fromEntries(ids) }));
  const data = path.join(home, ".claude/plugins/data");
  await claudeSandboxLaunch({ command: "/bin/claude", args: [], env });
  assert.equal(fs.readdirSync(data).length, 200);
  for (const enabledPlugins of ["p@m", ["p@m"], null]) {
    fs.rmSync(data, { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ enabledPlugins }));
    await claudeSandboxLaunch({ command: "/bin/claude", args: [], env });
    assert.deepEqual(fs.readdirSync(data), []);
  }
});
