// test-runner-timeout-ms: 300000
// Starts real sandboxes and child processes: its own timeout class under load
// (scripts/test-runner.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { stripVTControlCharacters } from "node:util";
import {
  NonoSandbox,
  INSTALLATION_ROOT,
} from "../../server/features/nono/nono-launch.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { cliVersions } from "../../server/features/tools/cli-version.js";
import { applicationFixture } from "../helpers/application.js";
import { fixtureCliVersion } from "../helpers/cli-version-fixture.js";
import { realOpenCode } from "../helpers/opencode-real.js";

/**
 * What a managed OpenCode account needs inside a sandbox, through a real nono and
 * the launch AgentPier really composes: the account store's launch (the four XDG
 * folders inside the account folder, the grant on that folder) handed to the nono
 * adapter. The CLI is a shell script that does what OpenCode does; the last test
 * runs a whole session of the OpenCode 2 named by AGENTPIER_TEST_OPENCODE. Skipped
 * without nono, like nono-cli-needs.test.js.
 *
 * The home folder lies in the workspace, which no grant and no group of the profile
 * reads: nono's built-in `default` profile reads `/private` on macOS, so a home below
 * the temporary folder would hide a missing grant.
 */
function onPath(name) {
  for (const directory of (process.env.PATH || "").split(path.delimiter).filter(Boolean))
    try {
      const candidate = path.join(directory, name);
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  return null;
}
const executable = onPath("nono");
const reason = !executable
  ? "nono is not installed"
  : !["darwin", "linux"].includes(process.platform)
    ? `nono does not support ${process.platform}`
    : null;
const options = reason ? { skip: reason } : {};

// Grants nothing of its own beyond what lets a binary start (nono-cli-needs.test.js). The
// groups that make the shared temporary folder writable go on both systems: the session
// test's data directory lies in it, so a write there would hide a missing denial.
const restrictive = {
  meta: { name: "agentpier-opencode-needs" },
  groups: {
    include: ["system_read_macos", "system_read_linux_core"],
    exclude: [
      process.platform === "darwin" ? "system_write_macos" : "system_write_linux",
    ],
  },
  workdir: { access: "readwrite" },
  filesystem: { allow: [], read: [], write: [], deny: [], allow_file: ["/dev/null"] },
  network: { block: false },
};

/** A managed OpenCode account in a workspace outside every grant AgentPier composes. */
function managedAccount(t) {
  const scratch = path.join(INSTALLATION_ROOT, ".cache");
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(scratch, "nono-opencode-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const cwd = path.join(root, "work");
  for (const directory of [home, cwd]) fs.mkdirSync(directory);
  const profile = path.join(root, "profile.json");
  fs.writeFileSync(profile, JSON.stringify(restrictive));
  const accounts = new AccountStore({ dataDir: path.join(root, "data"), home });
  const account = accounts.create({ name: "one", tool: "opencode" });
  /** The account's launch of `command`, as the account store composes it. */
  const launch = async (command, args, env = {}) => {
    const composed = await accounts.command(
      account.id,
      { opencode: command },
      false,
      "default",
      { cliVersion: fixtureCliVersion("opencode") },
    );
    return { ...composed, args, env: { ...composed.env, ...env } };
  };
  return { root, home, cwd, profile, folder: accounts.profile(account.id), launch };
}

/** Runs a launch through the nono adapter, with the environment a session gets. */
async function run({ launch, profile, cwd, prepareCli }) {
  const sandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: executable }],
    readProfiles: async () => [profile],
    ...(prepareCli ? { prepareCli } : {}),
  });
  const wrapped = await sandbox.prepare({ launch, profile, tool: "opencode", cwd });
  // Asynchronously: a CLI may call the scripted provider, which this process serves.
  const child = spawn(wrapped.command, ["wrap", "-s", ...wrapped.args.slice(1)], {
    cwd,
    timeout: 120000,
    stdio: ["ignore", "pipe", "pipe"],
    // Exactly the launch's environment, as the terminal launcher starts it.
    env: { NONO_THEME: "minimal", ...wrapped.env },
  });
  const output = [[], []];
  child.stdout.on("data", (chunk) => output[0].push(chunk));
  child.stderr.on("data", (chunk) => output[1].push(chunk));
  const [status] = await once(child, "close");
  return `STATUS:${status} ${output.map((part) => part.join("")).join("")}`;
}
const shell = (lines) => ["-c", lines.join("\n")];

test(
  "a sandboxed managed OpenCode account starts, and nono keeps its state outside the account",
  options,
  async (t) => {
    const { home, cwd, profile, folder, launch } = managedAccount(t);
    // nono's own state, where a launch without an account folder has it.
    const state = path.join(home, ".local/state/nono");
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, "ledger"), "NONO-STATE");
    const composed = await launch(
      "/bin/sh",
      shell([
        'echo "STATE:$XDG_STATE_HOME"',
        'echo "KV:$(mkdir -p "$XDG_STATE_HOME/opencode" && echo x > "$XDG_STATE_HOME/opencode/kv.json" && echo written)"',
        'echo "LOGIN:$( (echo x > "$XDG_DATA_HOME/auth.json") 2>&1 && echo written)"',
        'echo "CONFIG:$( (echo x > "$XDG_CONFIG_HOME/opencode.json") 2>&1 && echo written)"',
        'echo "NONO:$(cat "$HOME/.local/state/nono/ledger" 2>&1)"',
      ]),
    );
    assert.equal(composed.env.XDG_STATE_HOME, path.join(folder, "state"));
    const output = await run({ launch: composed, profile, cwd });
    assert.match(output, /^STATUS:0 /);
    assert.ok(output.includes(`STATE:${path.join(folder, "state")}\n`), output);
    assert.match(output, /KV:written/);
    assert.match(output, /LOGIN:written/);
    assert.match(output, /CONFIG:written/);
    // The session reaches nothing of nono's state.
    assert.match(output, /NONO:.*(not permitted|denied)/i);
    assert.doesNotMatch(output, /NONO-STATE/);
    assert.equal(fs.existsSync(path.join(folder, "state/nono")), false);
    // The control: nono started with the account's folders, as the launch names them,
    // places its state inside the granted account folder and refuses the launch.
    const refused = spawnSync(
      executable,
      ["wrap", "-s", "-p", profile, "--allow", folder, "--", "/bin/sh", "-c", "echo RAN"],
      { cwd, encoding: "utf8", timeout: 60000, env: composed.env },
    );
    assert.notEqual(refused.status, 0);
    assert.match(
      `${refused.stdout}${refused.stderr}`,
      /overlaps protected nono state root/,
    );
  },
);

test(
  "a managed OpenCode account runs under the sandbox profile the operator chose by name",
  options,
  async (t) => {
    const { home, cwd, launch } = managedAccount(t);
    // nono looks for a named profile under the configuration folder of its own
    // environment, where `nono profile list` found it for the launch dialog.
    const profiles = path.join(home, ".config/nono/profiles");
    fs.mkdirSync(profiles, { recursive: true });
    fs.writeFileSync(
      path.join(profiles, `${restrictive.meta.name}.json`),
      JSON.stringify(restrictive),
    );
    const composed = await launch("/bin/sh", shell(['echo "RAN:$XDG_CONFIG_HOME"']));
    const output = await run({ launch: composed, profile: restrictive.meta.name, cwd });
    assert.match(output, /^STATUS:0 /);
    assert.ok(output.includes(`RAN:${composed.env.XDG_CONFIG_HOME}\n`), output);
  },
);

test(
  "a sandboxed managed OpenCode account installs plugins through its own npm cache",
  options,
  async (t) => {
    const { home, cwd, profile, folder, launch } = managedAccount(t);
    // What OpenCode's built-in npm does before it fetches a plugin's package.
    const composed = await launch(
      "/bin/sh",
      shell([
        'echo "CACHE:$(mkdir -p "${npm_config_cache:-$HOME/.npm}/_cacache" 2>&1 && echo made)"',
        'echo "SHARED:$(mkdir "$HOME/.npm" 2>&1 && echo made)"',
      ]),
    );
    const output = await run({ launch: composed, profile, cwd });
    assert.match(output, /CACHE:made/);
    assert.equal(fs.existsSync(path.join(folder, "cache/npm/_cacache")), true);
    // The user's own npm cache stays out of reach.
    assert.match(output, /SHARED:.*(not permitted|denied)/i);
    assert.equal(fs.existsSync(path.join(home, ".npm")), false);
    // The control: without what the driver adds, npm's cache is the denied `~/.npm`.
    const plain = await run({
      launch: composed,
      profile,
      cwd,
      prepareCli: (tool, value) => value,
    });
    assert.match(plain, /CACHE:.*(not permitted|denied)/i);
  },
);

test(
  "a sandboxed OpenCode can read the CA file the operator names",
  options,
  async (t) => {
    const { root, cwd, profile, launch } = managedAccount(t);
    const bundle = path.join(root, "corp-ca.pem");
    fs.writeFileSync(bundle, "-----BEGIN CERTIFICATE-----\nCORP\n");
    const composed = await launch(
      "/bin/sh",
      shell(['echo "CA:$(grep -c CORP "$NODE_EXTRA_CA_CERTS" 2>&1)"']),
      { NODE_EXTRA_CA_CERTS: bundle },
    );
    assert.match(await run({ launch: composed, profile, cwd }), /CA:1/);
    // The control: the file lies outside everything else the sandbox may read.
    const plain = await run({
      launch: composed,
      profile,
      cwd,
      prepareCli: (tool, value) => value,
    });
    assert.match(plain, /CA:.*(not permitted|denied)/i);
  },
);

// Registered on Linux only, so that no other system counts it as skipped.
if (process.platform === "linux")
  test(
    "OpenCode still needs the grant to read the process folder",
    options,
    async (t) => {
      const opencode = await realOpenCode(t);
      if (!opencode) return;
      const { home, cwd, profile, launch } = managedAccount(t);
      const bin = fs.realpathSync(opencode.bin);
      const { filesystem } = restrictive;
      const readable = { ...filesystem, read: [path.dirname(bin)] };
      fs.writeFileSync(profile, JSON.stringify({ ...restrictive, filesystem: readable }));
      // As a child of what nono starts, which is how a session runs its server and UI.
      const composed = await launch(
        "/bin/sh",
        ["-c", '"$0" --version; echo "CHILD:$?"', bin],
        { PATH: opencode.env.PATH, HOME: home, TMPDIR: cwd },
      );
      const child = (prepareCli) => run({ launch: composed, profile, cwd, prepareCli });
      assert.match(await child(), /CHILD:0\b/);
      const denied = await child(async (tool, value, context) => {
        const prepared = await cliDriver(tool).sandboxLaunch(value, context);
        const others = prepared.sandboxGrants.filter((grant) => grant.path !== "/proc");
        assert.equal(others.length, prepared.sandboxGrants.length - 1);
        return { ...prepared, sandboxGrants: others };
      });
      // 128 + SIGABRT.
      assert.match(
        denied,
        /CHILD:134\b/,
        "This OpenCode starts without reading /proc (Bun 1.5): raise its minVersion to " +
          `it and remove the grant in clis/opencode/sandbox.js. It said:\n${denied}`,
      );
    },
  );

async function until(check, what, timeout = 60000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${await what()}`);
}

/** `pid` and every process below it. */
function processTree(pid) {
  const rows = execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (let at = 0; at < tree.length; at++)
    tree.push(
      ...rows.filter(([, parent]) => parent === tree[at]).map(([child]) => child),
    );
  return tree;
}
/** Whether `pid` runs. One that ended and that nobody has collected yet does not. */
const alive = (pid) => {
  try {
    const args = ["-o", "stat=", "-p", String(pid)];
    return !/^(Z|$)/.test(execFileSync("/bin/ps", args, { encoding: "utf8" }).trim());
  } catch (error) {
    // `ps` answers 1 when there is no such process. Anything else says nothing about it.
    if (error.status === 1) return false;
    throw error;
  }
};
const listening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => resolve(true) || socket.destroy());
    socket.once("error", () => resolve(false));
  });

// Whether a profile shares the temporary folder decides what a session gets as TMPDIR.
const KINDS = [
  { kind: "without the temporary folder", shared: false },
  { kind: "with the temporary folder", shared: true },
];
/** The profile, with `folder` granted where the kind shares the temporary folder. */
const profileOf = (shared, folder) => ({
  ...restrictive,
  filesystem: { ...restrictive.filesystem, allow: shared ? [folder] : [] },
});
/** The libraries Bun unpacked into `folder`. */
const unpacked = (folder) =>
  fs.readdirSync(folder).filter((name) => name.startsWith(".bun-"));

for (const { kind, shared } of KINDS)
  test(`a headless OpenCode 2 run works under a profile ${kind}`, options, async (t) => {
    const opencode = await realOpenCode(t);
    if (!opencode) return;
    const { root, home, cwd, profile, folder, launch } = managedAccount(t);
    const temporary = path.join(root, "t");
    fs.mkdirSync(temporary);
    fs.writeFileSync(profile, JSON.stringify(profileOf(shared, temporary)));
    const { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT } = opencode.env;
    const call = { command: 'echo "TMP:$TMPDIR" > made.txt', description: "w" };
    // The folder a session's binding would give it (native-session-binding.js).
    const own = path.join(folder, "session");
    fs.mkdirSync(own, { recursive: true });
    const composed = await launch(
      opencode.bin,
      ["run", "--standalone", "--auto", `TOOL:shell ${JSON.stringify(call)}`],
      {
        ...{ PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT, HOME: home },
        OPENCODE_DISABLE_AUTOUPDATE: "true",
        OPENCODE_DISABLE_MODELS_FETCH: "true",
        AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json"),
        TMPDIR: temporary,
      },
    );
    const output = await run({ launch: composed, profile, cwd });
    assert.match(output, /^STATUS:0 /, output);
    const made = fs.readFileSync(path.join(cwd, "made.txt"), "utf8");
    const expected = shared ? `TMP:${temporary}\n` : `TMP:${path.join(own, "t-")}`;
    assert.ok(made.startsWith(expected), made);
    assert.deepEqual(unpacked(temporary), []);
  });

// `planted`: another session put a link where OpenCode's folder belongs.
for (const { kind, shared, planted } of [
  { ...KINDS[0], planted: true },
  { ...KINDS[1], planted: false },
  { ...KINDS[1], planted: true, kind: "with it, where a link was planted" },
])
  test(`a sandboxed OpenCode 2 session under a profile ${kind}`, options, async (t) => {
    const opencode = await realOpenCode(t);
    if (!opencode) return;
    // Asked without a HOME, the real binary would read the developer's own folders.
    const { read, peek } = cliVersions;
    t.after(() => Object.assign(cliVersions, { read, peek }));
    cliVersions.read = async () => opencode.version;
    cliVersions.peek = async () => ({ settled: true, version: opencode.version });
    const f = await applicationFixture(t);
    const app = f.application;
    // The session's home and temporary folder lie where no group of the profile
    // reaches: what OpenCode writes there, a grant of its launch has to cover.
    const scratch = path.join(INSTALLATION_ROOT, ".cache");
    fs.mkdirSync(scratch, { recursive: true });
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(scratch, "nono-oc2-")));
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
    const home = path.join(outside, "h");
    const temporary = path.join(outside, "t");
    const victim = path.join(outside, "victim");
    for (const folder of [home, temporary, victim]) fs.mkdirSync(folder);
    // One home for the account and its launch, as in production: the account's links lead
    // into it, and AgentPier grants only links that lead into the launch's home.
    app.accounts.home = home;
    fs.writeFileSync(path.join(victim, "secret"), "VICTIM");
    // Chosen by name, as in the launch dialog; a session's own profile extends it.
    const chosen = "agentpier-needs";
    const profiles = path.join(home, ".config/nono/profiles");
    fs.mkdirSync(profiles, { recursive: true });
    const profile = path.join(profiles, `${chosen}.json`);
    fs.writeFileSync(profile, JSON.stringify(profileOf(shared, temporary)));
    app.nonoSandbox.readProfiles = async () => [chosen];
    // An earlier sandboxed session that may write the temporary folder plants a link
    // where OpenCode's temporary folder would be.
    if (planted) {
      const linked = spawnSync(
        executable,
        // prettier-ignore
        ["wrap", "-s", "-p", profile, "--allow-cwd", "--allow", temporary, "--",
          "/bin/ln", "-s", victim, path.join(temporary, "opencode")],
        { cwd: f.project, encoding: "utf8", timeout: 60000 },
      );
      assert.equal(linked.status, 0, linked.stderr);
    }
    let composed;
    const prepare = app.nonoSandbox.prepare.bind(app.nonoSandbox);
    app.nonoSandbox.prepare = async (input) => (composed = await prepare(input));
    const command = app.accounts.command.bind(app.accounts);
    app.accounts.command = async (id, _binaries, login, mode, accountOptions) => {
      const launch = await command(id, { opencode: opencode.bin }, login, mode, {
        ...accountOptions,
        cliVersion: opencode.version,
      });
      const { PATH, BROWSER } = opencode.env;
      Object.assign(launch.env, {
        PATH,
        BROWSER,
        HOME: home,
        TMPDIR: temporary,
        OPENCODE_DISABLE_AUTOUPDATE: "true",
        OPENCODE_DISABLE_MODELS_FETCH: "true",
      });
      keyVariable = launch.keyVariable;
      assert.ok(launch.env.XDG_DATA_HOME.startsWith(f.dataDir));
      return launch;
    };
    let keyVariable;
    const account = app.accounts.create({ name: "one", tool: "opencode" });
    // The provider key reaches OpenCode the way a connection's does.
    const connection = app.providerConnections.create({
      name: "Scripted",
      providerId: "endpoint",
      endpoint: {
        preset: "custom",
        openaiBaseUrl: opencode.provider.url,
        anthropicBaseUrl: null,
        protocols: { messages: false, responses: false, chatCompletions: true },
        authHeader: null,
        models: [
          {
            modelId: "spike-model",
            label: "Spike",
            contextTokens: 100000,
            outputTokens: 4000,
            source: "manual",
            contextEdited: false,
          },
        ],
      },
      apiKey: "connection-key",
    });
    const key = path.join(outside, "key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    const lab = await (
      await f.request("/api/ssh-accesses", {
        method: "POST",
        body: {
          name: "Lab",
          host: "192.0.2.1",
          username: "fixture",
          hostKey: fs.readFileSync(`${key}.pub`, "utf8").trim(),
          privateKey: fs.readFileSync(key, "utf8"),
        },
      })
    ).json();
    const secret = app.secrets.create(
      { name: "HA_TOKEN", value: "assigned-value" },
      { id: "owner", role: "owner" },
    );
    const session = await app.launch({
      accountId: account.id,
      providerConnectionId: connection.id,
      providerModelId: "spike-model",
      sshAccessIds: [lab.id],
      secretIds: [secret.id],
      cwd: f.project,
      nonoProfile: chosen,
      launchMode: "auto",
      agentpierTools: true,
    });
    const screen = async () =>
      stripVTControlCharacters(
        await app.sessions.tmux([
          "capture-pane",
          "-p",
          "-t",
          `${app.sessions.target(session.id)}:0.0`,
        ]),
      );
    const state = await until(
      () => app.requests.commands.serverState(session.id),
      async () => `the server; the pane shows:\n${await screen()}`,
    );
    // The terminal UI: its native library was unpacked and loaded.
    await until(
      async () => /ctrl\+p|commands/i.test(await screen()),
      async () => `the terminal UI; the pane shows:\n${await screen()}`,
    );
    const client = openCodeClient(state);
    const location = encodeURIComponent(fs.realpathSync(f.project));
    const servers = async () =>
      (await client.get(`/api/mcp?location%5Bdirectory%5D=${location}`)).data;
    await until(
      async () =>
        (await servers()).filter((s) => s.status.status === "connected").length === 4,
      async () => JSON.stringify(await servers()),
    );
    assert.deepEqual((await servers()).map((server) => server.name).sort(), [
      "agentpier_agentbus",
      "agentpier_memory",
      "agentpier_session",
      "agentpier_ssh",
    ]);
    await until(
      async () =>
        app.sshIntegration.status(await app.sessions.get(session.id))?.ready === true,
      async () => "the SSH tools",
    );
    // No grant reaches the shared temporary folder or what the planted link names.
    const granted = composed.args.slice(0, composed.args.indexOf("--"));
    assert.deepEqual(
      granted.filter((value) => value === victim || value.startsWith(temporary)),
      [],
    );

    // macOS: the session cannot replace the folders it is granted (grant-roots.js).
    if (process.platform === "darwin")
      assert.equal(
        granted[granted.indexOf("-p") + 1],
        path.join(f.dataDir, "sandbox-profiles", `${session.id}.json`),
      );

    const { id } = await app.bindings.resolve(session);
    // The session is the one AgentPier named at launch: no receipt is needed for it.
    assert.equal(id, cliDriver("opencode").binding.pinnedId(session.id));
    const shell = async (line) => {
      const asked = opencode.provider.requests.length;
      await client.post(`/api/session/${id}/prompt`, {
        text: `TOOL:shell ${JSON.stringify({ command: line, description: "probe" })}`,
      });
      const done = await until(
        () => opencode.provider.requests.slice(asked).find((r) => r.role === "tool"),
        async () => `${line}; the pane shows:\n${await screen()}`,
      );
      return done.text;
    };
    // The agent's shell wrapper runs under nono and hides what only OpenCode needs.
    assert.ok(keyVariable);
    const hidden = await shell(
      `echo "seen:"; for n in OPENCODE_SERVER_PASSWORD OPENCODE_CONFIG_CONTENT ` +
        `AGENTPIER_REQUEST_FILE AGENTPIER_REQUEST_TOKEN AGENTPIER_NATIVE_BINDING_FILE ` +
        `AGENTPIER_NATIVE_BINDING_TOKEN AGENTPIER_AGENTBUS_CAPABILITY_FILE ` +
        `${keyVariable}; do printenv $n; done; echo ":end"`,
    );
    assert.match(hidden, /seen:\s*:end/);
    // The secrets file is the session's to read: its assigned secrets, no one else's.
    const delivered = await shell('cat "$AGENTPIER_SECRETS_FILE"');
    assert.match(delivered, /^HA_TOKEN='assigned-value'$/m);
    assert.doesNotMatch(delivered, /connection-key/);
    // The temporary folder is the launch's own, and the planted link leads nowhere.
    const own = path.join(f.dataDir, "native-sessions", session.id);
    const temporaryUse = await shell(
      `echo "TMP:$TMPDIR"; echo "BUN:$BUN_TMPDIR"; (ls '${victim}'; echo x >'${victim}/x') 2>&1`,
    );
    const lines = temporaryUse.split("\n");
    const given = (name) =>
      lines.find((line) => line.startsWith(`${name}:`)).slice(name.length + 1);
    assert.ok(given("BUN").startsWith(path.join(own, "t-")), temporaryUse);
    const kept = shared && !planted;
    assert.equal(given("TMP"), kept ? temporary : given("BUN"));
    // The terminal UI's libraries are the session's own, never the shared folder's.
    assert.ok(unpacked(given("BUN")).length > 0);
    assert.deepEqual(unpacked(temporary), []);
    if (kept) {
      // By its name alone: the checkout's path may be too long for a socket address.
      const probe =
        'process.chdir(process.env.TMPDIR);require("net").createServer()' +
        ".listen('s.sock',function(){console.log('BOUND');this.close()})";
      assert.match(
        await shell(`'${process.execPath}' -e '${probe.replaceAll("'", '"')}'`),
        /BOUND/,
      );
    }
    assert.match(temporaryUse, /not permitted|denied/i);
    assert.doesNotMatch(temporaryUse, /^secret$/m);
    assert.equal(fs.existsSync(path.join(victim, "x")), false);
    // The launch's own folder is readable, never writable.
    const launchFile = path.join(
      f.dataDir,
      "requests",
      session.id,
      `${session.id}.launch.json`,
    );
    const access = await shell(
      `head -c1 '${launchFile}' >/dev/null && echo READ; (echo x >>'${launchFile}') 2>&1`,
    );
    assert.match(access, /READ[\s\S]*(not permitted|denied)/i);

    // A conversation the user opened in the terminal UI is followed, although the
    // sandbox denies `ps`: the server writes the receipt.
    const second = `ses_${"b".repeat(26)}`;
    await client.post("/api/session", { id: second });
    await client.post(`/api/session/${second}/prompt`, { text: "hello" });
    await until(
      async () =>
        (await app.bindings.resolve(await app.sessions.get(session.id))).id === second,
      () => "the second conversation's receipt",
    );

    const pane = Number(
      await app.sessions.tmux([
        "display-message",
        "-p",
        "-t",
        `${app.sessions.target(session.id)}:0.0`,
        "#{pane_pid}",
      ]),
    );
    const before = processTree(pane);
    assert.ok(before.includes(state.pid), "the server runs below the pane");
    await app.sessions.stop(session.id);
    await until(
      () => !before.some(alive),
      () => `the processes to end: ${before.filter(alive)}`,
      15000,
    );
    assert.equal(await listening(Number(new URL(state.url).port)), false);
  });
