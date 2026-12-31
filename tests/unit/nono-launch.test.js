import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  INSTALLATION_FILE_GRANTS,
  INSTALLATION_GRANTS,
  INSTALLATION_ROOT,
  NonoSandbox,
  grantArguments,
  releasesDirectory,
  wrapWithNono,
} from "../../server/features/nono/nono-launch.js";
import { messageIdentity } from "../../server/lib/i18n/message-identity.js";
import { ENVIRONMENT_PROGRAM } from "../../server/features/nono/nono-environment.js";

// nono rejects a file behind a directory flag, so the composer classifies every
// grant path. The classifier is injected here: the tests pin the flag choice,
// not the state of this machine's filesystem.
const classify = (...directories) => ({
  isDirectory: (target) => directories.includes(target),
});
const nono = "/opt/homebrew/bin/nono";
const pairs = (args) =>
  args.reduce(
    (list, value, index) => (index % 2 ? [...list, [args[index - 1], value]] : list),
    [],
  );

test("grantArguments maps directory grants to the recursive nono flags", () => {
  assert.deepEqual(
    grantArguments(
      [
        { access: "allow", path: "/data" },
        { access: "read", path: "/install" },
        { access: "write", path: "/out" },
      ],
      classify("/data", "/install", "/out"),
    ),
    ["--allow", "/data", "--read", "/install", "--write", "/out"],
  );
});

test("grantArguments maps a single file to the file flags", () => {
  assert.deepEqual(
    grantArguments(
      [
        { access: "read", path: "/usr/bin/node" },
        { access: "allow", path: "/data/launch.json" },
        { access: "write", path: "/data/log.txt" },
      ],
      classify(),
    ),
    [
      "--allow-file",
      "/data/launch.json",
      "--write-file",
      "/data/log.txt",
      "--read-file",
      "/usr/bin/node",
    ],
  );
});

test("grantArguments expresses a socket grant as its own capability", () => {
  assert.deepEqual(
    grantArguments([{ access: "socket", path: "/run/bridge.sock" }], classify()),
    ["--allow-unix-socket", "/run/bridge.sock"],
  );
});

test("grantArguments expresses a socket-dir-bind grant without consulting the classifier", () => {
  // A fresh boot has not created the directory yet: if this fell through to the
  // directory/file classifier, a missing path would flip the flag on later
  // launches once something else created it, making the launch unstable.
  const explodes = {
    isDirectory() {
      throw new Error("socket-dir-bind must bypass directory classification");
    },
  };
  assert.deepEqual(
    grantArguments([{ access: "socket-dir-bind", path: "/run/bus" }], explodes),
    ["--allow-unix-socket-dir-bind", "/run/bus"],
  );
});

test("grantArguments refuses an access kind it cannot express", () => {
  assert.throws(
    () => grantArguments([{ access: "execute", path: "/bin/sh" }], classify()),
    /execute/,
  );
});

test("grantArguments is deterministic and merges repeated paths", () => {
  const directories = classify("/a", "/b");
  const first = grantArguments(
    [
      { access: "read", path: "/b" },
      { access: "allow", path: "/a" },
      { access: "socket", path: "/a" },
      { access: "allow", path: "/b" },
    ],
    directories,
  );
  const second = grantArguments(
    [
      { access: "allow", path: "/b" },
      { access: "socket", path: "/a" },
      { access: "allow", path: "/a" },
      { access: "read", path: "/b" },
    ],
    directories,
  );
  assert.deepEqual(first, second);
  assert.deepEqual(first, [
    "--allow",
    "/a",
    "--allow-unix-socket",
    "/a",
    "--allow",
    "/b",
  ]);
});

test("wrapWithNono puts the CLI and its arguments after the separator", () => {
  const wrapped = wrapWithNono({
    launch: {
      command: "/bin/claude",
      args: ["--session-id", "abc"],
      env: { TERM: "xterm-256color" },
      sandboxGrants: [{ access: "allow", path: "/project" }],
    },
    executable: nono,
    profile: "claude-default",
    ...classify("/project", ...INSTALLATION_GRANTS),
  });
  assert.equal(wrapped.command, nono);
  const separator = wrapped.args.indexOf("--");
  assert.deepEqual(wrapped.args.slice(0, 4), [
    "wrap",
    "-p",
    "claude-default",
    "--allow-cwd",
  ]);
  assert.deepEqual(wrapped.args.slice(separator + 1), [
    "/bin/claude",
    "--session-id",
    "abc",
  ]);
  const granted = pairs(wrapped.args.slice(4, separator));
  assert.deepEqual(
    granted,
    [
      ["--allow", "/project"],
      ...INSTALLATION_GRANTS.map((path) => ["--read", path]),
      ...INSTALLATION_FILE_GRANTS.map((path) => ["--read-file", path]),
      // The wrapped CLI itself: without this, nono denies exec of any target
      // that turns out to be a shebang script rather than a compiled binary.
      ["--read-file", "/bin/claude"],
    ].sort((a, b) => (a[1] < b[1] ? -1 : 1)),
  );
  assert.deepEqual(wrapped.env, { TERM: "xterm-256color" });
  assert.equal(wrapped.sandboxGrants, undefined);
});

test("wrapWithNono grants the installation subtrees our helper scripts import from, never the installation root itself", () => {
  const wrapped = wrapWithNono({
    launch: { command: "/bin/claude", args: [], sandboxGrants: [] },
    executable: nono,
    profile: "claude-default",
    ...classify(...INSTALLATION_GRANTS),
  });
  const separator = wrapped.args.indexOf("--");
  const granted = pairs(wrapped.args.slice(4, separator));
  for (const subtree of INSTALLATION_GRANTS)
    assert.ok(
      granted.some(([flag, path]) => flag === "--read" && path === subtree),
      `expected a --read grant for ${subtree}`,
    );
  // Node walks up from a helper script to the nearest package.json, and a denied
  // read of the root one aborts the script with ERR_INVALID_PACKAGE_CONFIG, so
  // that single file is granted on its own.
  for (const file of INSTALLATION_FILE_GRANTS)
    assert.ok(
      granted.some(([flag, path]) => flag === "--read-file" && path === file),
      `expected a --read-file grant for ${file}`,
    );
  // A checkout's default data directory sits beside these subtrees, directly
  // under the installation root: granting the root itself would expose it.
  assert.equal(
    granted.some(([, path]) => path === INSTALLATION_ROOT),
    false,
  );
});

test("wrapWithNono returns the launch unchanged when no sandbox profile is given", () => {
  const wrapped = wrapWithNono({
    launch: {
      command: "/bin/claude",
      args: ["--resume", "abc"],
      env: { TERM: "xterm-256color" },
      sandboxGrants: [{ access: "allow", path: "/project" }],
    },
    executable: nono,
    profile: null,
  });
  assert.equal(wrapped.command, "/bin/claude");
  assert.deepEqual(wrapped.args, ["--resume", "abc"]);
  assert.deepEqual(wrapped.env, { TERM: "xterm-256color" });
  assert.equal(wrapped.sandboxGrants, undefined);
});

test("appending resume flags still reaches the CLI", () => {
  const wrapped = wrapWithNono({
    launch: { command: "/bin/claude", args: [], sandboxGrants: [] },
    executable: nono,
    profile: "claude-default",
    ...classify(...INSTALLATION_GRANTS),
  });
  wrapped.args.push("--resume", "abc");
  assert.deepEqual(wrapped.args.slice(-3), ["/bin/claude", "--resume", "abc"]);
});

const installed = [
  { id: "nono", name: "nono", utility: true, installed: true, path: nono },
];
const missing = [
  { id: "nono", name: "nono", utility: true, installed: false, path: null },
];

test("the adapter wraps a launch whose sandbox profile nono reports", async () => {
  const sandbox = new NonoSandbox({
    detect: () => installed,
    readProfiles: async () => ["claude-default"],
  });
  const wrapped = await sandbox.prepare({
    launch: { command: "/bin/claude", args: [], sandboxGrants: [] },
    profile: "claude-default",
  });
  assert.equal(wrapped.command, nono);
  assert.deepEqual(wrapped.args.slice(0, 4), [
    "wrap",
    "-p",
    "claude-default",
    "--allow-cwd",
  ]);
});

test("a sandboxed launch grants read access to the session's folder itself", async () => {
  // A profile without a `workdir` level grants nothing through `--allow-cwd`, and
  // nono then starts the CLI in `/`.
  const wrapped = wrapWithNono({
    launch: { command: "/bin/claude", args: [] },
    executable: nono,
    profile: "default",
    cwd: "/project",
    ...classify("/project"),
  });
  const granted = pairs(wrapped.args.slice(4, wrapped.args.indexOf("--")));
  assert.deepEqual(
    granted.filter(([, target]) => target === "/project"),
    [["--read", "/project"]],
  );
  // An adapter's own write grant on the folder is not narrowed by it.
  const writable = wrapWithNono({
    launch: {
      command: "/bin/claude",
      args: [],
      sandboxGrants: [{ access: "allow", path: "/project" }],
    },
    executable: nono,
    profile: "default",
    cwd: "/project",
    ...classify("/project"),
  });
  assert.deepEqual(
    pairs(writable.args.slice(4, writable.args.indexOf("--"))).filter(
      ([, target]) => target === "/project",
    ),
    [["--allow", "/project"]],
  );
  const sandbox = new NonoSandbox({
    detect: () => installed,
    readProfiles: async () => ["default"],
  });
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-nono-cwd-")));
  try {
    const prepared = await sandbox.prepare({
      launch: { command: "/bin/claude", args: [] },
      profile: "default",
      cwd: folder,
    });
    const at = prepared.args.indexOf(folder);
    assert.equal(prepared.args[at - 1], "--read");
    assert.ok(at < prepared.args.indexOf("--"));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("the adapter rejects a launch when nono is not installed", async () => {
  const sandbox = new NonoSandbox({
    detect: () => missing,
    readProfiles: async () => ["claude-default"],
  });
  await assert.rejects(
    sandbox.prepare({
      launch: { command: "/bin/claude", args: [] },
      profile: "claude-default",
    }),
    (error) => error.status === 400 && /nono/.test(error.message),
  );
});

test("the adapter rejects a sandbox profile nono does not report", async () => {
  const sandbox = new NonoSandbox({
    detect: () => installed,
    readProfiles: async () => ["claude-default"],
  });
  await assert.rejects(
    sandbox.prepare({
      launch: { command: "/bin/claude", args: [] },
      profile: "made-up",
    }),
    (error) => error.status === 400,
  );
});

test("a profile nono wrap cannot start is refused by name, before a launch and a reload", async () => {
  const asked = [];
  const sandbox = new NonoSandbox({
    detect: () => installed,
    readProfiles: async () => ["node-dev", "default"],
    readProxy: async ({ profile, env }) => {
      asked.push(env);
      return profile === "node-dev"
        ? { answer: "refused", settings: ["network_profile"] }
        : { answer: "starts", settings: [] };
    },
    prepareCli: () => assert.fail("the launch must stop before the CLI is prepared"),
  });
  const refused = (error) =>
    error.status === 409 &&
    error.code === "SANDBOX_REFUSED" &&
    error.message.includes("node-dev") &&
    error.message.includes("network_profile");
  const launch = { command: "/bin/claude", args: [], env: { HOME: "/h" } };
  await assert.rejects(sandbox.prepare({ launch, profile: "node-dev" }), refused);
  await assert.rejects(
    sandbox.check({ id: "s", profile: "node-dev", env: launch.env }),
    refused,
  );
  await sandbox.check({ id: "s", profile: "default", env: launch.env });
  // nono finds a profile by its environment: the launch's.
  assert.deepEqual(asked, [{ HOME: "/h" }, { HOME: "/h" }, { HOME: "/h" }]);
});

test("the message for a refused profile names the remedy that works for its settings", async () => {
  const message = async (...settings) => {
    const sandbox = new NonoSandbox({
      detect: () => installed,
      readProfiles: async () => ["mine"],
      readProxy: async () => ({ answer: "refused", settings }),
    });
    const launch = { command: "/bin/claude", args: [], env: {} };
    const error = await sandbox.prepare({ launch, profile: "mine" }).catch((e) => e);
    const { messageKey, messageArgs } = messageIdentity(error.message);
    return [messageKey, ...messageArgs];
  };
  // A profile that extends this one can turn these off.
  const extend = "sessions.sandboxProfileNeedsProxy";
  assert.deepEqual(await message("network_profile"), [
    extend,
    "mine",
    '"network_profile": null',
  ]);
  assert.deepEqual(await message("network_profile", "credentials"), [
    extend,
    "mine",
    '"network_profile": null, "credentials": []',
  ]);
  // An extending profile keeps these: they have to go where they are set.
  const remove = "sessions.sandboxProfileSetsProxy";
  assert.deepEqual(await message("upstream_proxy"), [remove, "mine", "upstream_proxy"]);
  assert.deepEqual(
    await message("network_profile", "allow_domain", "credentials", "upstream_proxy"),
    [remove, "mine", "allow_domain, upstream_proxy"],
  );
});

test("a nono that does not answer in time does not cost a running CLI", async () => {
  const sandbox = new NonoSandbox({
    detect: () => installed,
    readProfiles: async () => ["default"],
    readProxy: async () => ({ answer: "silent", settings: [] }),
  });
  const env = { HOME: "/h" };
  await assert.rejects(sandbox.check({ id: "s", profile: "default", env }), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.code, "SANDBOX_REFUSED");
    assert.match(error.message, /nicht rechtzeitig/);
    assert.match(error.message, /läuft weiter/);
    assert.match(error.message, /„default“/);
    return true;
  });
  // A launch stops nothing: nono itself then says whether it can start.
  const launch = { command: "/bin/claude", args: [], env };
  const prepared = await sandbox.prepare({ launch, profile: "default" });
  assert.equal(prepared.command, installed[0].path);
});

test("a late list of profiles stops neither a running CLI nor its new start", async () => {
  let profiles = null;
  const sandbox = new NonoSandbox({
    detect: () => installed,
    readProfiles: async () => profiles,
    readProxy: async () => ({ answer: "starts", settings: [] }),
  });
  const env = { HOME: "/h" };
  const launch = { command: "/bin/claude", args: [], env };
  const input = { id: "s", launch, profile: "default" };
  await assert.rejects(sandbox.check({ id: "s", profile: "default", env }), {
    status: 409,
    message: /läuft weiter.*nicht rechtzeitig/,
  });
  // A launch of a profile nobody confirmed is refused, but not as an unknown one.
  await assert.rejects(sandbox.prepare(input), { status: 409, message: /bestätigt/ });
  // In time before the CLI is stopped, late afterwards: the CLI must come back.
  profiles = ["default", "other"];
  await sandbox.check({ id: "s", profile: "default", env });
  profiles = null;
  await assert.rejects(sandbox.prepare({ ...input, profile: "other" }), /bestätigt/);
  await sandbox.check({ id: "s", profile: "default", env }).catch(() => {});
  await assert.rejects(sandbox.prepare(input), /bestätigt/);
  profiles = ["default"];
  await sandbox.check({ id: "s", profile: "default", env });
  profiles = null;
  assert.equal((await sandbox.prepare(input)).command, installed[0].path);
  // That holds for one start only, and not against an answer that says otherwise.
  await assert.rejects(sandbox.prepare(input), /bestätigt/);
  profiles = ["default"];
  await sandbox.check({ id: "s", profile: "default", env });
  profiles = [];
  await assert.rejects(sandbox.prepare(input), /nicht verfügbar/);
});

test("the adapter leaves an unsandboxed launch alone but strips the grants", async () => {
  const sandbox = new NonoSandbox({
    detect: () => {
      throw new Error("detection must not run for an unsandboxed launch");
    },
    readProfiles: async () => [],
  });
  const launch = await sandbox.prepare({
    launch: {
      command: "/bin/claude",
      args: ["--session-id", "abc"],
      env: { TERM: "xterm-256color" },
      sandboxGrants: [{ access: "allow", path: "/project" }],
    },
    profile: null,
  });
  assert.deepEqual(launch, {
    command: "/bin/claude",
    args: ["--session-id", "abc"],
    env: { TERM: "xterm-256color" },
  });
});

test("adapter launches open exactly the adapter port placeholder", () => {
  const base = { command: "/opt/claude", args: ["-p", "x"], env: {} };
  const plain = wrapWithNono({
    launch: base,
    executable: "/bin/nono",
    profile: "default",
  });
  assert.equal(plain.args.includes("--open-port"), false);
  const adapted = wrapWithNono({
    launch: { ...base, adapter: { token: "t" } },
    executable: "/bin/nono",
    profile: "default",
  });
  const at = adapted.args.indexOf("--open-port");
  assert.ok(at > 0 && at < adapted.args.indexOf("--"));
  assert.equal(adapted.args[at + 1], "__AGENTPIER_ADAPTER_PORT__");
  assert.equal(adapted.adapter.token, "t", "the adapter block stays on the launch");
});

test("a launch's open ports become --open-port flags in a sandbox and leave the record", () => {
  const base = { command: "/opt/claude", args: ["-p", "x"], env: {}, openPorts: [4567] };
  const sandboxed = wrapWithNono({
    launch: { ...base, adapter: { token: "t" } },
    executable: "/bin/nono",
    profile: "default",
  });
  const end = sandboxed.args.indexOf("--");
  const opened = sandboxed.args
    .slice(0, end)
    .flatMap((value, index, args) => (value === "--open-port" ? [args[index + 1]] : []));
  assert.deepEqual(opened, ["4567", "__AGENTPIER_ADAPTER_PORT__"]);
  assert.equal(sandboxed.openPorts, undefined);
  const plain = wrapWithNono({ launch: base, executable: null, profile: null });
  assert.equal(plain.args.includes("--open-port"), false);
  assert.equal(plain.openPorts, undefined);
});

test("an installed release names its releases folder; a checkout names none", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-releases-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const release = path.join(root, "app/releases/2.18.0");
  fs.mkdirSync(release, { recursive: true });
  fs.symlinkSync(release, path.join(root, "app/current"), "dir");
  const releases = path.join(root, "app/releases");
  const installRoot = path.join(root, "app");
  assert.equal(releasesDirectory({ installRoot, applicationRoot: release }), releases);
  // Reached through the link the launcher starts the server with.
  assert.equal(
    releasesDirectory({
      installRoot,
      applicationRoot: path.join(installRoot, "current"),
    }),
    releases,
  );
  // A source checkout, also one that names an install root it does not run from.
  assert.equal(releasesDirectory({ installRoot: undefined }), null);
  assert.equal(releasesDirectory({ installRoot, applicationRoot: root }), null);
  assert.equal(
    releasesDirectory({ installRoot: path.join(root, "gone"), applicationRoot: release }),
    null,
  );
});

test("a sandboxed session of an installed release may read every release, so it survives an update", () => {
  const launch = { command: "/bin/claude", args: [], sandboxGrants: [] };
  const granted = (releases) => {
    const wrapped = wrapWithNono({
      launch,
      executable: nono,
      profile: "claude-default",
      releases,
      ...classify(...INSTALLATION_GRANTS, "/app/releases"),
    });
    return pairs(wrapped.args.slice(4, wrapped.args.indexOf("--")));
  };
  assert.ok(
    granted("/app/releases").some(
      ([flag, target]) => flag === "--read" && target === "/app/releases",
    ),
  );
  // Read-only, and nothing above it: the install root also holds the launcher.
  assert.deepEqual(
    granted("/app/releases").filter(([, target]) => target.startsWith("/app")),
    [["--read", "/app/releases"]],
  );
  assert.equal(
    granted(null).some(([, target]) => target.startsWith("/app")),
    false,
  );
});

// nono keeps its own folders under these two: its protected state under
// `$XDG_STATE_HOME/nono`, its profiles under `$XDG_CONFIG_HOME/nono`.
const account = "/data/profiles/one";
const accountFolders = {
  XDG_CACHE_HOME: `${account}/cache`,
  XDG_CONFIG_HOME: `${account}/config`,
  XDG_DATA_HOME: `${account}/data`,
  XDG_STATE_HOME: `${account}/state`,
};

test("wrapWithNono hands an account's XDG folders to the CLI only, never to nono", () => {
  const wrapped = wrapWithNono({
    launch: {
      command: "/bin/opencode",
      args: ["--auto"],
      env: { HOME: "/home/me", PATH: "/bin", ...accountFolders },
      sandboxGrants: [{ access: "allow", path: account }],
    },
    executable: nono,
    profile: "dev",
    ...classify(account, ...INSTALLATION_GRANTS),
  });
  // nono runs with the environment of a launch without an account folder: its state
  // root is `~/.local/state/nono`, outside the granted account folder, and it finds
  // the operator's sandbox profiles under `~/.config/nono`.
  assert.deepEqual(wrapped.env, { HOME: "/home/me", PATH: "/bin" });
  const separator = wrapped.args.indexOf("--");
  assert.deepEqual(wrapped.args.slice(separator + 1), [
    ENVIRONMENT_PROGRAM,
    ...Object.entries(accountFolders).map(([name, value]) => `${name}=${value}`),
    "/bin/opencode",
    "--auto",
  ]);
  const granted = pairs(wrapped.args.slice(4, separator));
  assert.ok(
    granted.some(
      ([flag, file]) => flag === "--read-file" && file === ENVIRONMENT_PROGRAM,
    ),
  );
  assert.ok(granted.some(([flag, file]) => flag === "--allow" && file === account));
});

test("wrapWithNono leaves a launch without XDG folders as it is", () => {
  const launch = { command: "/bin/claude", args: ["-c"], env: { HOME: "/home/me" } };
  const wrapped = wrapWithNono({
    launch,
    executable: nono,
    profile: "dev",
    ...classify(),
  });
  assert.deepEqual(wrapped.env, { HOME: "/home/me" });
  assert.deepEqual(wrapped.args.slice(wrapped.args.indexOf("--") + 1), [
    "/bin/claude",
    "-c",
  ]);
  assert.equal(wrapped.args.includes(ENVIRONMENT_PROGRAM), false);
  // Without a sandbox the CLI is started directly and keeps its whole environment.
  const plain = wrapWithNono({
    launch: { ...launch, env: accountFolders },
    executable: null,
    profile: null,
  });
  assert.deepEqual(plain.env, accountFolders);
  assert.deepEqual(plain.args, ["-c"]);
});

test("wrapWithNono keeps a CLI path with an equals sign from being read as a variable", () => {
  const wrapped = wrapWithNono({
    launch: {
      command: "/opt/a=b/opencode",
      args: ["--auto"],
      env: { XDG_STATE_HOME: `${account}/state` },
    },
    executable: nono,
    profile: "dev",
    ...classify(),
  });
  assert.deepEqual(wrapped.args.slice(wrapped.args.indexOf("--") + 1), [
    ENVIRONMENT_PROGRAM,
    `XDG_STATE_HOME=${account}/state`,
    "/bin/sh",
    "-c",
    'exec "$0" "$@"',
    "/opt/a=b/opencode",
    "--auto",
  ]);
});
