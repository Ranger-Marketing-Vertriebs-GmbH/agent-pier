// test-runner-timeout-ms: 300000
// Provider keys through the key vault end to end, the way a session gets them: the real
// vault daemon (unprivileged, temporary folders), the server start's token step
// (wireVaultTokens with `originFor`, so every record binds to a loopback fake provider),
// the real GitHub broker with the model door, the real stores, provider access and
// session lifecycle (the session manager and the integrations are stubs), and the real
// installed CLIs on the launches it prepares.
//
// The real CLIs run only with AGENTPIER_CLI_MODEL_DOOR_CONTRACT=1 (like the other
// real-CLI contracts) and each skips when it is not installed or below its minVersion.
// They run in the session's own environment (HOME and profile folders below a temporary
// data directory, nothing of the owner's), with fake keys, a dead proxy for every
// other host and no other provider than the fake one.
//
// The tests share one world and run in order: restarts and an outage happen in the
// middle, and the last test sweeps everything for the keys.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createSessionLifecycle } from "../../server/application/session-lifecycle.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { AssistantModels } from "../../server/features/assistants/assistant-models.js";
import { AssistantProviderSynchronization } from "../../server/features/assistants/assistant-provider-synchronization.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { cliDefinition } from "../../server/features/clis/catalog.js";
import {
  INSTALLATION_ROOT,
  NonoSandbox,
} from "../../server/features/nono/nono-launch.js";
import { validateEndpoint } from "../../server/features/providers/endpoint-config.js";
import { sessionHolder } from "../../server/features/providers/model-access.js";
import { ProviderAccess } from "../../server/features/providers/provider-access.js";
import { ProviderCatalog } from "../../server/features/providers/provider-catalog.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { writePrivate } from "../../server/lib/storage.js";
import { atLeast, parseCliVersion } from "../../server/features/tools/cli-version.js";
import { installedClis } from "../helpers/cli-contract.js";
import { CODEX_NO_PLUGIN_SYNC } from "../helpers/codex-cli.js";
import {
  ANSWER,
  protocolOf,
  startFakeModelProvider,
} from "../helpers/fake-model-provider.js";
import { guardProcess } from "../helpers/process-guard.js";
import { collector } from "../helpers/token-store-seed.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const CLIS = ["claude", "codex", "opencode"];
const KINDS = [
  "openrouter",
  "zai",
  "endpoint-own-header",
  "adapter-route",
  "catalog-account",
];
// One fake key per credential; each is at least 8 characters and unique.
const KEYS = {
  openrouter: `sk-or-e2e-${randomUUID()}`,
  zai: `zai-e2e-${randomUUID()}`,
  "endpoint-own-header": `ep-hdr-e2e-${randomUUID()}`,
  "adapter-route": `ep-adp-e2e-${randomUUID()}`,
  "catalog-account": `zcp-e2e-${randomUUID()}`,
};
const ALL_KEYS = Object.values(KEYS);
const PROMPT = "Answer with one word.";
const DEAD_PROXY = "http://127.0.0.1:9";
const RUN_MS = 100_000;
const launcher = fileURLToPath(
  new URL("../../server/terminal-launcher.js", import.meta.url),
);

// --- The installed CLIs (only with the contract switch) -----------------------------
const enabled = process.env.AGENTPIER_CLI_MODEL_DOOR_CONTRACT === "1";
const bins = enabled ? installedClis() : {};
function versionOf(bin) {
  if (!bin) return null;
  const result = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 20_000 });
  return result.status === 0 ? parseCliVersion(result.stdout) : null;
}
const versions = Object.fromEntries(CLIS.map((cli) => [cli, versionOf(bins[cli])]));
function cliSkip(cli) {
  if (!enabled)
    return "set AGENTPIER_CLI_MODEL_DOOR_CONTRACT=1 to run the installed CLIs through the door";
  if (!bins[cli]) return `${cli} is not installed`;
  const { minVersion } = cliDefinition(cli);
  if (!versions[cli]) return `${cli} --version could not be read`;
  if (!atLeast(versions[cli], minVersion))
    return `${cli} ${versions[cli]} is below its minVersion ${minVersion}`;
  return false;
}
if (enabled)
  console.log(
    `# CLI versions: ${CLIS.map((cli) => `${cli} ${versions[cli] ?? "missing"}`).join(", ")}`,
  );

const nonoBin = spawnSync("nono", ["--version"]).status === 0 ? "nono" : null;
/** Why the test under nono cannot run on this machine, or false. */
function nonoReason() {
  if (!nonoBin) return "nono is not installed";
  if (spawnSync("curl", ["--version"]).status !== 0) return "curl is not installed";
  if (process.platform !== "linux") return false;
  // Landlock limits the network from its fourth version on (Linux 6.7). Without it nono
  // blocks more than the profile says, or refuses it. nono names what it found itself.
  const { stdout } = spawnSync(nonoBin, ["setup", "--check-only"], { encoding: "utf8" });
  return /TCP network rule support verified/.test(stdout ?? "")
    ? false
    : "this kernel's Landlock has no network rules (Linux 6.7 or newer has them)";
}
const nonoSkip = nonoReason();

const vault = createVaultDaemonFixture();
const cleanups = [];
const world = { after: (fn) => cleanups.push(fn) };
after(async () => {
  for (const fn of cleanups.reverse()) await fn();
  vault.cleanup();
});

// The world every test uses (filled by `before`).
const w = { stored: [], launches: [], accessTokens: new Set(), connections: {} };

const MODEL = {
  openrouter: "anthropic/claude-sonnet-4.6",
  zai: "glm-5.3",
  "catalog-account": "glm-5.3",
  "endpoint-own-header": "qwen3",
  "adapter-route": "qwen3",
};

// An endpoint on an https origin of its own (records bind it to the fake provider).
function endpoint(host, extra) {
  return validateEndpoint({
    preset: "custom",
    openaiBaseUrl: `https://${host}/v1`,
    anthropicBaseUrl: `https://${host}`,
    protocols: { messages: true, responses: true, chatCompletions: true },
    authHeader: null,
    models: [
      {
        modelId: "qwen3",
        label: "Qwen",
        contextTokens: 65536,
        outputTokens: 8192,
        source: "manual",
        contextEdited: true,
      },
    ],
    lastTest: null,
    ...extra,
  });
}

// The executable a launch names: the installed CLI, or a stand-in when it is missing
// (its launch is still prepared, and swept).
function executable(cli) {
  if (bins[cli]) return bins[cli];
  const file = path.join(w.root, `${cli}-missing`);
  if (!fs.existsSync(file))
    fs.writeFileSync(file, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return file;
}

/**
 * Builds the server's side over the world's data directory as a start does: new stores,
 * the provider access, then the token step (moves keys, starts the broker on its saved
 * port, sets the model door). A previous broker and store are closed first.
 */
async function boot() {
  await w.services?.githubBroker?.close();
  await w.services?.repositories?.close();
  const { dataDir } = w;
  const connections = new ProviderConnections({ dataDir });
  const catalog = new ProviderCatalog();
  const accounts = new AccountStore({
    dataDir,
    home: w.home,
    providerConnections: connections,
    providerCatalog: catalog,
    // The version read above; a stand-in counts as its CLI's minimum.
    versions: {
      read: async (command) => {
        const cli = CLIS.find(
          (id) => command === bins[id] || command === path.join(w.root, `${id}-missing`),
        );
        return (command === bins[cli] && versions[cli]) || cliDefinition(cli).minVersion;
      },
    },
  });
  const repositories = new RepositoryStore({ dataDir, home: w.home });
  const ghDirectory = path.join(dataDir, "github-sessions");
  fs.mkdirSync(ghDirectory, { recursive: true });
  const passThrough = () => ({
    prepare: async ({ launch }) => launch,
    discard: async () => {},
  });
  const preferences = { get: () => ({ defaultCwd: w.project, defaultAccountIds: {} }) };
  const services = {
    config: { dataDir, home: w.home },
    live: { invalidate() {} },
    sshVault: { tokenBackend: w.v.backend },
    sshManagement: { store: { keyBackend: { agentSocket: w.v.agentSocket } } },
    providerConnections: connections,
    providerCatalog: catalog,
    accounts,
    repositories,
    github: { directory: ghDirectory, sync: async () => {}, ...passThrough() },
    sessions: {
      list: async () => w.stored,
      create: async (record) => {
        // Stored as stopped: the sweep launches more sessions than may run at once.
        const session = { ...record, status: "stopped" };
        w.stored.push(session);
        return session;
      },
      stop: async () => {},
      remove: async () => {},
    },
    chat: { initialize() {} },
    providerAccess: new ProviderAccess({
      accounts,
      connections,
      providerCatalog: catalog,
      preferences,
    }),
    preferences,
    // No other HTTP tokens in this world.
    ticketStore: {
      tokenStore: () => ({
        kind: "plane",
        markers: () => [],
        plaintext: () => [],
        commit: () => false,
        settle: () => {},
        takeIn: () => false,
      }),
    },
    tools: () => CLIS.map((id) => ({ id, installed: true, path: executable(id) })),
    directory: async (folder) => folder,
    history: { readReloadContext: async () => ({}) },
    agentbus: passThrough(),
    memoryIntegration: passThrough(),
    bindings: passThrough(),
    requests: passThrough(),
    nonoSandbox: passThrough(),
  };
  await wireVaultTokens(services, {
    log: w.log,
    originFor: () => w.fake.origin,
    brokerSeams: {
      home: w.brokerHome,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
    },
  });
  w.services = services;
  w.broker = services.githubBroker;
  w.lifecycle = createSessionLifecycle(services);
}

before(async () => {
  w.root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-me2e-")));
  world.after(() => fs.rmSync(w.root, { recursive: true, force: true }));
  for (const name of ["data", "home", "project"]) fs.mkdirSync(path.join(w.root, name));
  w.dataDir = path.join(w.root, "data");
  w.home = path.join(w.root, "home");
  w.project = path.join(w.root, "project");
  w.brokerHome = fs.mkdtempSync("/tmp/apme-");
  world.after(() => fs.rmSync(w.brokerHome, { recursive: true, force: true }));
  w.fake = await startFakeModelProvider(world);
  w.v = await startTokenVault(world, vault);
  w.log = collector();
  // The connections, saved in file mode; the first start moves their keys.
  const store = new ProviderConnections({ dataDir: w.dataDir });
  const create = (kind, input) =>
    (w.connections[kind] = store.create({ apiKey: KEYS[kind], ...input }).id);
  create("openrouter", { providerId: "openrouter", name: "OR" });
  create("zai", { providerId: "zai", name: "Z", responsesAccess: true });
  create("endpoint-own-header", {
    providerId: "endpoint",
    name: "Own header",
    endpoint: endpoint("localhost:9443", { authHeader: "X-Api-Key" }),
  });
  create("adapter-route", {
    providerId: "endpoint",
    name: "Adapter",
    endpoint: endpoint("localhost:9444", {
      protocols: { messages: false, responses: false, chatCompletions: true },
      routing: {
        claude: "adapter:chatCompletions",
        codex: "adapter:chatCompletions",
        opencode: "chatCompletions",
      },
    }),
  });
  // An agent ran on the OpenRouter connection at an earlier start in file mode and has
  // since moved on: its provider, key included, is still in openclaw.json and in the
  // agent's models.json (stale-providers test).
  const paths = runtimePaths(w.dataDir);
  const stale = {
    providers: {
      [`ap-${w.connections.openrouter}-old`]: {
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: KEYS.openrouter,
      },
    },
  };
  writePrivate(paths.config, { agents: { entries: {} }, models: stale });
  writePrivate(
    path.join(paths.state, "agents", "ap-gone", "agent", "models.json"),
    stale,
  );
  world.after(async () => {
    await w.services?.githubBroker?.close();
    await w.services?.repositories?.close();
  });
  await boot();
  for (const [kind, id] of Object.entries(w.connections))
    assert.deepEqual(
      Object.keys(JSON.parse(fs.readFileSync(path.join(store.directory, `${id}.json`)))),
      ["vaultRefs"],
      `${kind}: ${w.log.lines.join("\n")}`,
    );
  // An account of each CLI with its own catalog key, saved straight into the vault.
  w.accounts = {};
  for (const cli of CLIS)
    w.accounts[cli] = (
      await w.services.modelKeys.createAccount({
        name: `ZCP ${cli}`,
        tool: cli,
        apiKey: KEYS["catalog-account"],
        provider: {
          id: "zai-coding-plan",
          modelId: MODEL["catalog-account"],
          ...(cli === "codex" ? { responsesAccess: true } : {}),
        },
      })
    ).id;
});

// The session body of `cli` with credential `kind`.
const bodyOf = (cli, kind) =>
  kind === "catalog-account"
    ? { accountId: w.accounts[cli] }
    : {
        accountId: `local-${cli}`,
        tool: cli,
        providerConnectionId: w.connections[kind],
        providerModelId: MODEL[kind],
      };

/** Launches a session of `cli` with `kind` through the lifecycle; the stored record. */
async function launch(cli, kind, extra = {}) {
  const session = await w.lifecycle.launch({ ...bodyOf(cli, kind), ...extra }, false, {});
  w.launches.push(session);
  const token = w.broker.token(sessionHolder(session.id));
  assert.equal(typeof token, "string");
  w.accessTokens.add(token);
  return { session, token };
}

// The CLI's environment: the launch's, without what it took over from this test
// process (the owner's session), plus a dead proxy for every host but loopback and
// the CLIs' own switches against update checks and side traffic.
function cliEnv(env) {
  const kept = new Set(["PATH", "LANG", "TERM", "USER", "LOGNAME", "SHELL", "TMPDIR"]);
  const own = Object.fromEntries(
    Object.entries(env).filter(
      ([name, value]) => kept.has(name) || process.env[name] !== value,
    ),
  );
  return {
    ...own,
    HTTPS_PROXY: DEAD_PROXY,
    HTTP_PROXY: DEAD_PROXY,
    https_proxy: DEAD_PROXY,
    http_proxy: DEAD_PROXY,
    ALL_PROXY: DEAD_PROXY,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    NO_COLOR: "1",
  };
}

// The non-interactive arguments of one turn, after the launch's own.
const turnArgs = {
  claude: (args) => [...args, "-p", PROMPT],
  codex: (args) => [
    ...args,
    ...CODEX_NO_PLUGIN_SYNC,
    "exec",
    "--skip-git-repo-check",
    PROMPT,
  ],
  // OpenCode 2 takes a launch's flags after the command only. Never without
  // `--standalone`: that would start its per-user background service.
  opencode: (args) => ["run", "--standalone", ...args, PROMPT],
};

function collect(child) {
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const timer = setTimeout(() => child.kill("SIGKILL"), RUN_MS);
  return new Promise((done) =>
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr });
    }),
  );
}

/**
 * Runs one turn of the launch: directly, or for an adapter route through the real
 * terminal launcher, which starts the protocol adapter on the launch's own block.
 */
async function runTurn(t, cli, session) {
  const env = cliEnv(session.env);
  const args = turnArgs[cli](session.args);
  if (!session.adapter) {
    const child = spawn(session.command, args, {
      cwd: w.project,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    guardProcess(t, child, { group: true });
    return collect(child);
  }
  const dir = fs.mkdtempSync(path.join(w.root, "launch-"));
  const file = path.join(dir, "s.launch.json");
  const diagnosticsPath = path.join(dir, "s.adapter.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      command: session.command,
      args,
      cwd: w.project,
      env,
      adapter: {
        ...session.adapter,
        diagnosticsPath,
        generation: null,
        sessionKey: null,
      },
    }),
    { mode: 0o600 },
  );
  const child = spawn(process.execPath, [launcher, file], {
    cwd: w.project,
    env: { PATH: process.env.PATH, HOME: env.HOME },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  guardProcess(t, child, { group: true });
  const result = await collect(child);
  assert.equal(fs.existsSync(file), false, "the launch file is one-use");
  const diagnostics = fs.existsSync(diagnosticsPath)
    ? fs.readFileSync(diagnosticsPath, "utf8")
    : "";
  return { ...result, stderr: `${result.stderr}\nadapter diagnostics: ${diagnostics}` };
}

// How each credential's key reaches the provider.
const placed = (kind, headers) =>
  kind === "endpoint-own-header"
    ? headers["x-api-key"] === KEYS[kind] && headers.authorization === undefined
    : headers.authorization === `Bearer ${KEYS[kind]}`;

for (const cli of CLIS)
  for (const kind of KINDS)
    test(
      `${cli} ${kind} answers through the door`,
      {
        skip:
          cliSkip(cli) ||
          (cli === "opencode" && kind === "adapter-route"
            ? "OpenCode has no adapter route: it calls an endpoint on its own SDK route"
            : false),
        timeout: 150_000,
      },
      async (t) => {
        const { session, token } = await launch(cli, kind);
        // The launch holds the door and the token, never the key.
        assert.equal(JSON.stringify(session).includes(KEYS[kind]), false);
        // An adapter route's adapter holds the token; any other launch's environment.
        if (session.adapter) assert.ok(JSON.stringify(session.adapter).includes(token));
        else assert.ok(Object.values(session.env).includes(token));
        assert.ok(session.openPorts.includes(w.broker.port));
        const before = w.fake.requests.length;
        const result = await runTurn(t, cli, session);
        const detail = `exit ${result.code} ${result.signal ?? ""}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
        const turns = w.fake.requests
          .slice(before)
          .filter((r) =>
            ["messages", "responses", "chat"].includes(protocolOf(r.url.split("?")[0])),
          );
        t.diagnostic(
          `${cli} ${versions[cli]} ${kind}: ${turns.map((r) => `${r.method} ${r.url}`).join(", ")}`,
        );
        assert.equal(result.code, 0, detail);
        assert.match(result.stdout, new RegExp(ANSWER), detail);
        assert.ok(turns.length > 0, detail);
        for (const request of w.fake.requests.slice(before)) {
          assert.ok(placed(kind, request.headers), `${request.method} ${request.url}`);
          assert.equal(JSON.stringify(request.headers).includes(token), false);
        }
      },
    );

// A nono profile that grants nothing of its own (tests/matrix/nono-adapter-loopback.test.js).
const restrictive = {
  meta: { name: "agentpier-model-e2e" },
  groups: { include: ["system_read_macos", "system_read_linux_core"], exclude: [] },
  workdir: { access: "readwrite" },
  filesystem: { allow: [], read: [], write: [], deny: [] },
  network: { block: true },
};

/**
 * Runs `command args` as the sandboxed session `session` of `tool` runs: through the nono
 * adapter, with the session's grants and open ports and `restrictive`, and with a folder
 * of its own, where Claude Code keeps its temporary files if the profile shares none. nono keeps its state in HOME,
 * which must lie outside the folders its system group reads: HOME and the profile lie
 * under the repository's .cache (nono refuses a state root below /private or /tmp).
 */
async function inNono(t, session, { tool = "shell", command, args, grants = [] }) {
  const scratch = path.join(INSTALLATION_ROOT, ".cache");
  fs.mkdirSync(scratch, { recursive: true });
  const box = fs.mkdtempSync(path.join(scratch, "ap-me2e-nono-"));
  t.after(() => fs.rmSync(box, { recursive: true, force: true }));
  const profile = path.join(box, "profile.json");
  fs.writeFileSync(profile, JSON.stringify(restrictive));
  const home = path.join(box, "home");
  fs.mkdirSync(home);
  const own = path.join(box, "native-sessions/s");
  fs.mkdirSync(own, { recursive: true, mode: 0o700 });
  const sandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: nonoBin }],
    readProfiles: async () => [profile],
  });
  const wrapped = await sandbox.prepare({
    tool,
    launch: {
      ...session,
      command,
      args,
      env: {
        ...cliEnv(session.env),
        HOME: home,
        AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s.launch.json"),
      },
      sandboxGrants: [
        ...(session.sandboxGrants ?? []),
        { access: "allow", path: own },
        ...grants,
      ],
    },
    profile,
    cwd: w.project,
  });
  assert.ok(wrapped.args.includes("--open-port"));
  const child = spawn(wrapped.command, ["wrap", "-s", ...wrapped.args.slice(1)], {
    cwd: w.project,
    env: { ...wrapped.env, NONO_THEME: "minimal" },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  guardProcess(t, child, { group: true });
  const result = await collect(child);
  return { ...result, output: `${result.stdout}${result.stderr}` };
}

test(
  "the same under nono with a network-blocking profile",
  { skip: nonoSkip, timeout: 150_000 },
  async (t) => {
    const { session, token } = await launch("claude", "openrouter", {
      nonoProfile: "custom",
    });
    assert.ok(session.openPorts.includes(w.broker.port));
    // A call as the session's CLI makes it (curl, so it runs without a CLI install),
    // then the fake provider directly: the door is all a blocking profile lets through.
    const base = session.env.ANTHROPIC_BASE_URL;
    const script = [
      `curl -s -m 10 -H "authorization: Bearer $ANTHROPIC_AUTH_TOKEN" -H "content-type: application/json" -d '{"model":"m","stream":false}' "${base}/v1/messages"; echo; echo "DOOR:$?"`,
      `curl -s -m 5 -o /dev/null ${w.fake.origin}/api/v1/models; echo "DIRECT:$?"`,
    ].join("\n");
    const shell = await inNono(t, session, { command: "/bin/sh", args: ["-c", script] });
    assert.equal(shell.code, 0, shell.output);
    assert.match(shell.output, new RegExp(`"text":"${ANSWER}"`), shell.output);
    assert.match(shell.output, /^DOOR:0$/m, shell.output);
    assert.match(shell.output, /^DIRECT:[1-9]\d*$/m, shell.output);

    // The real Claude Code in the same sandbox, when the CLI contract runs.
    if (!cliSkip("claude")) {
      const before = w.fake.requests.length;
      const real = fs.realpathSync(bins.claude);
      const cli = await inNono(t, session, {
        tool: "claude",
        command: real,
        args: turnArgs.claude(session.args),
        grants: [{ access: "read", path: path.dirname(real) }],
      });
      assert.equal(cli.code, 0, cli.output);
      assert.match(cli.stdout, new RegExp(ANSWER), cli.output);
      const calls = w.fake.requests.slice(before).map((r) => `${r.method} ${r.url}`);
      t.diagnostic(`claude ${versions.claude} under nono: ${calls.join(", ")}`);
      assert.ok(calls.length > 0);
    }
    assert.equal(JSON.stringify(w.fake.requests).includes(token), false);
  },
);

/** One Messages call as the session's Claude Code makes it: `{ status, body }`. */
function call(session) {
  const url = new URL(`${session.env.ANTHROPIC_BASE_URL}/v1/messages`);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        method: "POST",
        path: url.pathname,
        agent: false,
        headers: {
          authorization: `Bearer ${session.env.ANTHROPIC_AUTH_TOKEN}`,
          "content-type": "application/json",
        },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ model: MODEL.openrouter, stream: false, messages: [] }));
  });
}

test("vault and server restarts between two calls keep the session working", async () => {
  const { session } = await launch("claude", "openrouter");
  const port = w.broker.port;
  const token = w.broker.token(sessionHolder(session.id));
  assert.equal((await call(session)).status, 200);
  const restarted = async (label) => {
    await boot();
    assert.equal(w.broker.port, port, label);
    assert.equal(w.broker.token(sessionHolder(session.id)), token, label);
    const answer = await call(session);
    assert.equal(answer.status, 200, label);
    assert.equal(answer.body.content[0].text, ANSWER, label);
  };
  // The vault daemon keeps running.
  await restarted("server");
  // The vault daemon restarts as well.
  await w.broker.close();
  await w.v.restart();
  await restarted("server-and-vault");
  // The vault daemon alone.
  await w.v.restart();
  assert.equal((await call(session)).status, 200);
});

test("a down vault gives the readable 502", async () => {
  const { session } = await launch("claude", "openrouter");
  await w.v.stop();
  try {
    const answer = await call(session);
    assert.equal(answer.status, 502);
    // The error body both SDKs read, with the message a CLI shows.
    assert.deepEqual(answer.body, {
      type: "error",
      error: { type: "api_error", message: "The key vault is not reachable." },
    });
  } finally {
    await w.v.restart();
  }
  assert.equal((await call(session)).status, 200);
});

// Every file and symlink below `dir`, links not followed.
function entriesBelow(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => {
      const stat = fs.lstatSync(file);
      return stat.isFile() || stat.isSymbolicLink();
    });
}

// The profile file to sweep and whether it names the upstream. Claude Code takes
// its base URL from the environment and may only create its file when it runs.
// On an adapter route the Codex configuration names the adapter, which holds the door.
const configOf = {
  claude: (env) => ({
    file: path.join(env.CLAUDE_CONFIG_DIR, ".claude.json"),
    door: false,
  }),
  codex: (env, session) => ({
    file: path.join(env.CODEX_HOME, "config.toml"),
    door: !session.adapter,
  }),
  opencode: (env) => ({
    file: path.join(env.XDG_CONFIG_HOME, "opencode", "opencode.json"),
    door: true,
  }),
};

test("an agent start drops the provider of a connection no agent uses any more", async (t) => {
  const store = new AssistantStore({ dataDir: w.dataDir });
  t.after(() => store.close());
  const assistants = {
    store,
    models: new AssistantModels({ connections: w.services.providerConnections }),
    runtime: { paths: runtimePaths(w.dataDir), client: { ready: false } },
    config: { reset() {} },
  };
  const sync = new AssistantProviderSynchronization({
    assistants,
    connections: w.services.providerConnections,
    maintenance: {},
  });
  await sync.prepare();
  const config = JSON.parse(fs.readFileSync(assistants.runtime.paths.config, "utf8"));
  assert.deepEqual(config.models.providers, {});
  // The sweep below finds the key in neither file.
});

test("sweeps the data directory, env and CLI configs for the key", async () => {
  // A launch of every CLI with every credential, whether or not the CLI ran.
  const swept = [];
  for (const cli of CLIS)
    for (const kind of KINDS)
      if (!(cli === "opencode" && kind === "adapter-route"))
        swept.push((await launch(cli, kind)).session);
  const inside = (file) => !path.relative(w.root, file).startsWith("..");
  // Each profile lies in the swept tree. The configuration names the door URL,
  // or the launch hands it over in the environment or adapter block.
  // URLs compared by their parsed parts: the broker's loopback port, a /model/ path.
  const urlsIn = (text) =>
    [...String(text).matchAll(/https?:\/\/[^\s"'\\]+/g)].flatMap(([raw]) =>
      URL.canParse(raw) ? [new URL(raw)] : [],
    );
  const isDoor = (url) =>
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    Number(url.port) === w.broker.port &&
    url.pathname.startsWith("/model/");
  const namesDoor = (text) => urlsIn(text).some(isDoor);
  for (const session of swept) {
    const { file, door: named } = configOf[session.tool](session.env, session);
    const label = `${session.tool} ${session.name}`;
    if (!named)
      assert.ok(namesDoor(JSON.stringify([session.env, session.adapter])), label);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (session.tool === "claude") {
      // The attachment grant lives in inline settings even on a fresh profile.
      const settings = session.args.indexOf("--settings");
      assert.ok(settings >= 0, label);
      assert.deepEqual(
        JSON.parse(session.args[settings + 1]),
        { permissions: { additionalDirectories: [session.attachments.directory] } },
        label,
      );
      if (!session.adapter) {
        assert.ok(isDoor(new URL(session.env.ANTHROPIC_BASE_URL)), label);
        assert.ok(w.accessTokens.has(session.env.ANTHROPIC_AUTH_TOKEN), label);
        assert.equal(session.env.ANTHROPIC_API_KEY ?? "", "", label);
        assert.equal(session.env.ANTHROPIC_CUSTOM_HEADERS, undefined, label);
      }
      assert.ok(inside(fs.realpathSync(session.env.CLAUDE_CONFIG_DIR)), label);
      if (!stat) continue;
    }
    assert.ok(stat?.isFile(), label);
    assert.ok(inside(fs.realpathSync(file)), label);
    const text = fs.readFileSync(file, "utf8");
    if (named) assert.ok(namesDoor(text), label);
    if (session.tool !== "claude") continue;
    const config = JSON.parse(text);
    for (const name of ["primaryApiKey", "apiKeyHelper", "env"])
      assert.equal(Object.hasOwn(config, name), false, `${label}: ${name}`);
    assert.deepEqual(
      urlsIn(text).filter((url) => !isDoor(url)),
      [],
      label,
    );
  }
  // No link leads out of the swept tree: a key behind one would be missed.
  const entries = entriesBelow(w.root);
  const links = entries.filter((file) => fs.lstatSync(file).isSymbolicLink());
  for (const link of links)
    assert.ok(inside(fs.realpathSync(link)), `${link} points outside the swept tree`);
  const filesContaining = (dir, secrets) =>
    entriesBelow(dir)
      .filter((file) => fs.lstatSync(file).isFile())
      .filter((file) => {
        const bytes = fs.readFileSync(file);
        return secrets.some((secret) => bytes.includes(secret));
      })
      .map((file) => path.relative(w.root, file));
  // The sweep finds a key where one is: a planted file deep in a profile.
  const planted = path.join(
    path.dirname(configOf.codex(swept.find((s) => s.tool === "codex").env, {}).file),
    "planted.txt",
  );
  fs.writeFileSync(planted, `x${KEYS.openrouter}x`);
  assert.deepEqual(filesContaining(w.root, ALL_KEYS), [path.relative(w.root, planted)]);
  fs.rmSync(planted);
  // Everything this world wrote: the data directory with every profile, CLI
  // configuration, session folder and the broker's state, HOME, the project, the
  // launch files' folders.
  assert.deepEqual(filesContaining(w.root, ALL_KEYS), []);
  // The launches' environments and arguments.
  for (const session of w.launches)
    for (const key of ALL_KEYS)
      assert.equal(JSON.stringify(session).includes(key), false);
  // The server's log and the vault daemon's.
  const lines = [...w.log.lines, ...w.v.log().split("\n")];
  for (const line of lines)
    for (const secret of [...ALL_KEYS, ...w.accessTokens])
      assert.equal(line.includes(secret), false, `a log line holds a secret: ${line}`);
  // The provider saw keys, never an access token.
  for (const token of w.accessTokens)
    assert.equal(JSON.stringify(w.fake.requests).includes(token), false);
});
