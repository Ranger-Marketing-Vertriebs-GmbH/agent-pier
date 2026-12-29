// test-runner-timeout-ms: 120000
// MCP header values in the key vault end to end, in one process world: the real MCP
// server store holds plaintext headers until the start's move (mcp-vault-wiring.js)
// puts them into an in-process vault forwarder through McpHeaderVault, the real CLI
// reconciler writes proxy entries into temporary homes of Claude Code, Codex and
// OpenCode, and the real OpenClaw and Hermes compilers compile the same servers
// through the host's runtime proxy (runtime-proxy-wiring.js). Every request each of
// them would send goes to the proxy, through the forwarder, to a loopback fake MCP
// server, which must see every header value. The last test sweeps the data directory,
// the home, every compiled CLI and agent file and every log line for the values.
//
// Every socket is a temporary Unix socket or a loopback port; nothing touches the real
// home, an installed vault or a real upstream. The tests share the world and run in
// order: the stopped forwarder and the removed record come last, the sweep after them.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after, before } from "node:test";
import { parse as parseToml } from "smol-toml";
import { parse as parseJsonc } from "jsonc-parser";
import { mcpEntries } from "../../server/features/extensions/mcp-section.js";
import { wireMcpVault } from "../../server/application/mcp-vault-wiring.js";
import { hostRuntimeProxy } from "../../server/application/runtime-proxy-wiring.js";
import {
  desiredAgent,
  desiredState,
} from "../../server/features/assistants/agent-desired-state.js";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import { compilerFor } from "../../server/features/assistants/runtimes/runtime-for.js";
import {
  documents,
  profileLocation,
} from "../../server/features/cli-profiles/configuration.js";
import { CliMcpBindings } from "../../server/features/mcp-servers/cli-bindings.js";
import { clis } from "../../server/features/mcp-servers/cli-native.js";
import { HEADER_MARKER_PREFIX } from "../../server/features/mcp-servers/mcp-header-markers.js";
import { McpHeaderVault } from "../../server/features/mcp-servers/mcp-header-vault.js";
import { readMcpInputs } from "../../server/features/mcp-servers/mcp-inputs.js";
import {
  forgetVaultAccess,
  vaultAccessFor,
} from "../../server/features/ssh/vault-access.js";
import { VaultTokenClient } from "../../server/features/ssh/vault-token-client.js";
import { tokenBinding, validSecret } from "../../server/features/ssh/vault-token-wire.js";
import { cliMcpFixture } from "../helpers/cli-mcp.js";
import { startFakeMcpUpstream } from "../helpers/fake-mcp-upstream.js";
import { goldenPaths, goldenScenarios } from "../helpers/openclaw-golden-scenarios.js";
import { filesBelow } from "../helpers/token-store-seed.js";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";

// --- The header values: word strings, never key-shaped ---------------------------------
const firstValue = ["plain", "words", "for", "alpha"].join("-");
const secondValue = ["plain", "words", "for", "beta"].join("-");
const thirdValue = ["plain", "words", "for", "gamma"].join("-");
const VALUES = [firstValue, secondValue, thirdValue];
// The Streamable HTTP server's three headers; the SSE server has two of its own.
const docsHeaders = {
  "X-Alpha": firstValue,
  "X-Beta": secondValue,
  Authorization: thirdValue,
};
const eventsHeaders = { "X-Alpha": firstValue, "X-Gamma": thirdValue };

// The Gateway's agent (OpenClaw) and a Hermes agent, both bound to both servers.
const openclawProfile = {
  id: "a1",
  name: "Agent a1",
  runtimeAgentId: "ap-a1",
  revision: 1,
};
const hermesProfile = {
  id: "h1",
  name: "Hermes helper",
  runtime: "hermes",
  runtimeAgentId: "ap-h1",
  revision: 1,
  shell: "off",
};

// --- The world -------------------------------------------------------------------------
const cleanups = [];
const world = { after: (fn) => cleanups.push(fn) };
after(async () => {
  for (const fn of cleanups.reverse()) await fn();
});
// Filled by `before`.
const w = { logs: [] };

/**
 * The vault's forwarder socket as AgentPier sees it: a Unix socket that passes every
 * connection on to the in-process forwarder. `stop()` is the vault gone (no socket),
 * `start()` the vault back.
 */
async function vaultSocket(target, folder) {
  const socket = path.join(folder, "v.http.sock");
  const open = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(target);
    open.add(client);
    open.add(upstream);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => {
      upstream.destroy();
      open.delete(client);
    });
    upstream.on("close", () => {
      client.end();
      open.delete(upstream);
    });
    client.pipe(upstream);
    upstream.pipe(client);
  });
  const start = () => new Promise((resolve) => server.listen(socket, resolve));
  const stop = () =>
    new Promise((resolve) => {
      for (const side of open) side.destroy();
      server.close(() => resolve());
    });
  await start();
  world.after(() => (server.listening ? stop() : undefined));
  return { socket, start, stop };
}

/**
 * The token backend over the vault's socket, as token-backend-vault.js offers it in
 * vault mode with a protocol 7 vault: records go to the forwarder's management path
 * after the same binding and value checks, the held refs are its last list.
 */
function vaultBackend(socket) {
  const client = new VaultTokenClient({ socket });
  let held = null;
  const backend = {
    mode: "vault",
    fileReason: null,
    onChange: null,
    onReachability: null,
    fileReasonFor: () => null,
    async probe() {
      await backend.list();
      return { version: 7, forwarder: socket, tokens: held.size };
    },
    async put({ kind, origin, placement }, secret) {
      const binding = tokenBinding({ origin, placement });
      if (!binding || !validSecret(binding.placement, secret, kind)) return null;
      const ref = randomUUID();
      await client.put({ ref, kind, ...binding, secret });
      (held ??= new Map()).set(ref, { ref, kind, ...binding });
      return ref;
    },
    async remove(ref) {
      await client.remove(ref);
      held?.delete(ref);
    },
    async list() {
      const entries = await client.list();
      held = new Map(entries.map((entry) => [entry.ref, entry]));
      return entries;
    },
    holds: (ref) => (held === null ? null : held.has(ref)),
    record: (ref) => held?.get(ref) ?? null,
  };
  return backend;
}

// Every console line of the world (the host proxy and the stores log there too).
function captureConsole() {
  const saved = { warn: console.warn, log: console.log, error: console.error };
  for (const name of Object.keys(saved))
    console[name] = (...args) => w.logs.push(args.map(String).join(" "));
  world.after(() => Object.assign(console, saved));
}
const log = {
  warn: (line) => w.logs.push(String(line)),
  info: (line) => w.logs.push(String(line)),
  error: (line) => w.logs.push(String(line)),
};

// The agents feature as proxy-access.js reads it: both agents active, no workflows.
const assistants = {
  store: { listAssistants: () => [openclawProfile, hermesProfile] },
  userActive: () => true,
};

/** What login-wiring.js compiles for one agent consumer of the host proxy. */
const proxyFor = (consumer) => ({
  url: w.proxy.url || null,
  credentialFor: (serverId) => w.proxy.credential(["mcp", serverId, consumer]),
  held: () => false,
  vaulted: (serverId) => w.services.mcpHeaderVault?.vaulted(serverId) === true,
  serves: () => w.services.mcpHeaderVault?.serves !== false,
});

/**
 * Compiles both agent runtimes as their starts do, from the store through the proxy:
 * the Gateway's openclaw.json and the Hermes agent's home, written below the data
 * directory.
 */
function compileAgents() {
  const scenario = goldenScenarios["no-tools"]();
  const teams = {
    ...scenario.teams,
    profiles: [openclawProfile],
    mcp: readMcpInputs(w.f.servers, { proxy: proxyFor("openclaw") }),
  };
  const config = compilerFor(null).compile({
    desired: desiredState(teams),
    existing: scenario.existing,
    paths: goldenPaths,
    port: scenario.port,
    token: scenario.token,
    overrides: scenario.overrides,
    runtime: { maintenance: false },
    shell: scenario.shell,
    skillShadows: scenario.skillShadows,
  });
  fs.mkdirSync(path.dirname(w.openclawFile), { recursive: true });
  fs.writeFileSync(w.openclawFile, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });

  const inputs = readMcpInputs(w.f.servers, { proxy: proxyFor("ap-h1") });
  const ids = inputs.bindings[hermesProfile.id] || [];
  const home = compileHome(desiredAgent(hermesProfile, { mcp: ids }), {
    workspace: path.join(w.f.dataDir, "assistants", "workspaces", "ap-h1"),
    mcp: inputs,
  });
  for (const [name, text] of Object.entries(home.files)) {
    const file = path.join(w.hermesHome, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o600 });
  }
  return { config, home };
}

// The values of a Hermes .env.
function envOf(text = "") {
  const values = {};
  for (const line of text.split("\n")) {
    const match = /^([A-Z0-9_]+)='(.*)'$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

// A CLI's native entry of `name` as it reads it: `{ url, authorization }`.
function cliEntry(cli, name) {
  const text = fs.readFileSync(w.f.file(cli), "utf8");
  const data = cli === "codex" ? parseToml(text) : parseJsonc(text);
  const key = { claude: "mcpServers", codex: "mcp_servers", opencode: "mcp" }[cli];
  const entry = mcpEntries(cli, data, key)[name];
  if (!entry) return null;
  const headers = cli === "codex" ? entry.http_headers : entry.headers;
  return { url: entry.url, authorization: headers?.Authorization, entry };
}

// The Hermes agent's `{ url, authorization }` of a server, read from its .env.
function hermesEntry(home, serverId) {
  const env = Object.values(envOf(home.files[".env"]));
  const url = env.find((value) => value.endsWith(`/mcp/${serverId}`));
  const authorization = env.find((value) => {
    const scope = w.proxy.verify(value);
    return scope?.[1] === serverId && scope[2] === "ap-h1";
  });
  return url && authorization ? { url, authorization } : null;
}

// The Gateway's `{ url, authorization }` of a server name in openclaw.json.
function gatewayEntry(config, name) {
  const entry = config.mcp?.servers?.[name];
  return entry ? { url: entry.url, authorization: entry.headers?.Authorization } : null;
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };

/** A JSON-RPC POST as an MCP client sends it to `url`. */
function post({ url, authorization }, message = initialize, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: {
      authorization,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(message),
  });
}

// Every shared profile file of the managed accounts, with its text.
function managedFiles() {
  return w.managed
    .flatMap((account) => documents(profileLocation(w.f.accounts, account.id)))
    .map((doc) => doc.file)
    .filter((file) => fs.existsSync(file));
}
const managedProfileText = () =>
  managedFiles()
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");

// The proxy's error code of an answer.
const codeOf = async (res) => (await res.json()).error.code;

// The upstream's requests since `mark`, and the header values each carried.
const since = (mark) => w.up.requests.slice(mark);
const carried = (entry, names) => names.map((name) => entry.headers[name.toLowerCase()]);

before(async () => {
  captureConsole();
  w.f = cliMcpFixture(world);
  w.openclawFile = path.join(w.f.dataDir, "assistants", "state", "openclaw.json");
  w.hermesHome = path.join(w.f.dataDir, "assistants", "hermes", "ap-h1", "home");

  // The fakes, the forwarder and the vault's socket before it.
  w.up = await startFakeMcpUpstream(world);
  w.other = await startFakeMcpUpstream(world);
  // The server's VaultAccess of the vault behind the proxied socket: it has seen
  // protocol 10 and holds the key the forwarder knows.
  const vaultFolder = fs.mkdtempSync("/tmp/apm-");
  world.after(() => fs.rmSync(vaultFolder, { recursive: true, force: true }));
  const agentSocket = path.join(vaultFolder, "v.sock");
  forgetVaultAccess(agentSocket);
  world.after(() => forgetVaultAccess(agentSocket));
  const access = vaultAccessFor(agentSocket, { dataDir: vaultFolder });
  access.observe({ version: 10, digestKnown: true });
  w.accessKey = access.key();
  w.forwarder = await startForwarder(world, { accessKey: w.accessKey });
  w.vault = await vaultSocket(w.forwarder.socket, vaultFolder);
  w.tokens = vaultBackend(w.vault.socket);
  await w.tokens.list();

  // Two header servers with plaintext values, as a file-mode installation left them,
  // bound to every CLI that can take them and to both agents.
  const agents = [
    ["agent", openclawProfile.id],
    ["agent", hermesProfile.id],
  ];
  w.docs = w.f.servers.create(
    { name: "docs", transport: "http", url: `${w.up.origin}/mcp`, headers: docsHeaders },
    { bind: [...clis.map((id) => ["cli", id]), ...agents] },
  );
  w.events = w.f.servers.create(
    {
      name: "events",
      transport: "sse",
      url: `${w.up.origin}/sse`,
      headers: eventsHeaders,
    },
    // Codex has no SSE form.
    {
      bind: [["cli", "claude"], ["cli", "opencode"], ...agents],
    },
  );

  // The host services the start builds: the header vault over the forwarder, the CLI
  // bindings and the runtime proxy, which reads them per request.
  w.services = {
    mcpServers: w.f.servers,
    assistantMcpServers: w.f.servers,
    assistantMcpOAuth: null,
    assistants,
    sshVault: { tokenBackend: w.tokens },
    mcpHeaderVault: new McpHeaderVault({
      servers: w.f.servers,
      tokens: w.tokens,
      forwarderSocket: w.vault.socket,
      log,
    }),
  };
  w.services.runtimeProxy = w.proxy = hostRuntimeProxy(
    { dataDir: w.f.dataDir },
    () => w.services,
  );
  world.after(() => w.proxy.close());
  w.services.cliMcp = new CliMcpBindings({
    servers: w.f.servers,
    extensions: w.f.extensions,
    home: w.f.home,
    dataDir: w.f.dataDir,
    warn: log.warn,
    proxy: () => w.services.runtimeProxy,
    headers: () => w.services.mcpHeaderVault,
    profiles: w.f.sharedProfiles,
  });
  w.f.sharedProfiles.ownedMcp = (tool) => w.services.cliMcp.owned(tool);

  // A managed account of each CLI that last started in file mode: the projection
  // copied the plaintext entries into its profile, and it stays dormant.
  w.services.cliMcp.reconcileAll();
  w.managed = clis.map((tool) => w.f.accounts.create({ name: `Managed ${tool}`, tool }));
  for (const account of w.managed) w.f.sharedProfiles.prepare(account, null);
  w.managedBefore = managedProfileText();

  // The start's token step in vault mode: the proxy listens, the values move, the
  // CLIs are written again.
  const wiring = wireMcpVault(w.services, { log });
  w.start = await wiring.move();
  w.compiled = compileAgents();
});

test("the start moves both servers and writes no value anywhere", () => {
  assert.equal(w.start.moved, 2);
  assert.equal(w.start.refresh, true);
  const vault = w.services.mcpHeaderVault;
  for (const server of [w.docs, w.events]) {
    assert.equal(vault.vaulted(server.id), true, server.name);
    assert.equal(vault.storage(server).headerStorage, "vault", server.name);
  }
  // One record per header row, each of kind mcp-header bound to the upstream's origin.
  const records = w.forwarder.tokens.list();
  assert.equal(records.length, 5);
  for (const record of records) {
    assert.equal(record.kind, "mcp-header");
    assert.equal(record.origin, w.up.origin);
  }
});

test("the managed accounts' profiles follow the move at once", () => {
  // Before the move each dormant profile held the plaintext entries ...
  for (const value of VALUES) assert.ok(w.managedBefore.includes(value), "before");
  // ... after it, the proxy entry and no value, without a session start.
  const text = managedProfileText();
  for (const value of VALUES) assert.ok(!text.includes(value), "after");
  assert.ok(!text.includes(w.up.origin));
  assert.ok(text.includes(`/mcp/${w.docs.id}`));
});

test("CLI and agents reach a Streamable HTTP server with three headers", async () => {
  const names = Object.keys(docsHeaders);
  const callers = [
    ...clis.map((cli) => [cli, cliEntry(cli, "docs")]),
    ["openclaw", gatewayEntry(w.compiled.config, "docs")],
    ["hermes", hermesEntry(w.compiled.home, w.docs.id)],
  ];
  for (const [caller, entry] of callers) {
    assert.ok(entry, caller);
    assert.equal(entry.url, `${w.proxy.url}/mcp/${w.docs.id}`, caller);
    assert.match(entry.authorization, /^Bearer apx1\./, caller);
    const mark = w.up.requests.length;
    const res = await post(entry);
    assert.equal(res.status, 200, caller);
    assert.equal(res.headers.get("mcp-session-id"), "session-one", caller);
    assert.deepEqual(
      await res.json(),
      { jsonrpc: "2.0", id: 1, result: { echo: "initialize" } },
      caller,
    );
    // The session goes on: a tool list with the session id, then the session ends.
    const list = await post(
      entry,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { "mcp-session-id": "session-one" },
    );
    assert.equal(list.status, 200, caller);
    await list.json();
    const end = await fetch(entry.url, {
      method: "DELETE",
      headers: { authorization: entry.authorization, "mcp-session-id": "session-one" },
    });
    assert.equal(end.status, 200, caller);
    await end.arrayBuffer();
    const seen = since(mark);
    assert.deepEqual(
      seen.map((r) => r.method),
      ["POST", "POST", "DELETE"],
      caller,
    );
    for (const request of seen) {
      assert.equal(request.url, "/mcp", caller);
      // Every value from the vault; the proxy credential never reaches the server.
      assert.deepEqual(carried(request, names), Object.values(docsHeaders), caller);
      assert.equal(JSON.stringify(request.headers).includes("apx1."), false, caller);
    }
    assert.equal(seen[1].headers["mcp-session-id"], "session-one", caller);
  }
  // A credential of one CLI is no other's: the scope names the consumer.
  for (const cli of clis)
    assert.deepEqual(w.proxy.verify(cliEntry(cli, "docs").authorization), [
      "mcp",
      w.docs.id,
      `cli:${cli}`,
    ]);
});

test("a control header a caller sends is dropped: the server sees only the vault's values", async () => {
  const names = Object.keys(docsHeaders);
  const entry = cliEntry("claude", "docs");
  // Shaped like a keyed control value: a key, then a ref.
  const forged = `${randomBytes(32).toString("base64url")},${randomUUID()}`;
  const mark = w.up.requests.length;
  const res = await post(entry, initialize, { "AgentPier-Vault-Token": forged });
  assert.equal(res.status, 200);
  await res.json();
  const [request] = since(mark);
  assert.deepEqual(carried(request, names), Object.values(docsHeaders));
  assert.equal(request.headers["agentpier-vault-token"], undefined);
  const text = JSON.stringify(request);
  assert.equal(text.includes(forged.split(",")[0]), false);
  assert.equal(text.includes(w.accessKey), false);
});

test("a legacy SSE server works through the rewritten endpoint", async () => {
  const names = Object.keys(eventsHeaders);
  assert.equal(cliEntry("codex", "events"), null);
  assert.equal(cliEntry("opencode", "events"), null);
  const callers = [
    ["claude", cliEntry("claude", "events")],
    ["openclaw", gatewayEntry(w.compiled.config, "events")],
    ["hermes", hermesEntry(w.compiled.home, w.events.id)],
  ];
  assert.equal(cliEntry("claude", "events").entry.type, "sse");
  assert.equal(w.compiled.config.mcp.servers.events.transport, "sse");
  for (const [caller, entry] of callers) {
    assert.ok(entry, caller);
    const mark = w.up.requests.length;
    const abort = new AbortController();
    const stream = await fetch(entry.url, {
      headers: { authorization: entry.authorization, accept: "text/event-stream" },
      signal: abort.signal,
    });
    assert.equal(stream.status, 200, caller);
    // Read until the endpoint event: it names the proxy, never the server.
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!/event: endpoint\ndata: [^\n]+\n\n/.test(text)) {
      const { value, done } = await reader.read();
      assert.equal(done, false, caller);
      text += decoder.decode(value, { stream: true });
    }
    const announced = /event: endpoint\ndata: ([^\n]+)\n/.exec(text)[1];
    const endpoint = new URL(announced, w.proxy.url);
    assert.equal(endpoint.origin, w.proxy.url, caller);
    assert.equal(endpoint.pathname, `/mcp/${w.events.id}/message`, caller);
    assert.equal(announced.includes(w.up.origin), false, caller);
    const res = await post({ url: endpoint.href, authorization: entry.authorization });
    assert.equal(res.status, 202, caller);
    await res.arrayBuffer();
    abort.abort();
    await reader.cancel().catch(() => {});
    const seen = since(mark);
    assert.deepEqual(
      seen.map((r) => `${r.method} ${r.url}`),
      ["GET /sse", "POST /messages?session=one"],
      caller,
    );
    for (const request of seen)
      assert.deepEqual(carried(request, names), Object.values(eventsHeaders), caller);
  }
});

test("a same-origin redirect is followed, a foreign one refused", async (t) => {
  t.after(() => {
    w.up.redirects.clear();
    w.up.answers.clear();
  });
  const entry = cliEntry("claude", "docs");
  const names = Object.keys(docsHeaders);
  // Same origin: a 307 keeps the method and the body, and the values go along.
  w.up.redirects.set("/mcp", { status: 307, location: `${w.up.origin}/moved` });
  w.up.answers.set("/moved", (_req, res, request) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(request.body).id, result: {} }),
    );
  });
  let mark = w.up.requests.length;
  const followed = await post(entry);
  assert.equal(followed.status, 200);
  assert.equal(followed.headers.get("location"), null);
  assert.deepEqual(await followed.json(), { jsonrpc: "2.0", id: 1, result: {} });
  const hops = since(mark);
  assert.deepEqual(
    hops.map((r) => `${r.method} ${r.url}`),
    ["POST /mcp", "POST /moved"],
  );
  for (const request of hops)
    assert.deepEqual(carried(request, names), Object.values(docsHeaders));

  // Another origin: refused, and the other server is never asked.
  w.up.redirects.set("/mcp", { status: 307, location: `${w.other.origin}/mcp` });
  mark = w.up.requests.length;
  const refused = await post(entry);
  assert.equal(refused.status, 502);
  assert.equal(refused.headers.get("location"), null);
  assert.equal(await codeOf(refused), "upstream_redirect_refused");
  assert.equal(since(mark).length, 1);
  assert.equal(w.other.requests.length, 0);
});

test("a stopped forwarder and a removed record answer 502", async () => {
  const entry = cliEntry("opencode", "docs");
  const agent = gatewayEntry(w.compiled.config, "docs");
  const mark = w.up.requests.length;

  // The vault stops: nothing falls back to a direct connection.
  await w.vault.stop();
  for (const caller of [entry, agent]) {
    const res = await post(caller);
    assert.equal(res.status, 502);
    assert.equal(await codeOf(res), "agentpier_vault_unreachable");
  }
  await w.vault.start();
  const back = await post(entry);
  assert.equal(back.status, 200);
  await back.json();

  // One of the server's records is gone from the vault (another vault, a hand
  // removal): the server answers 502 and is never asked with part of its headers.
  const ref = w.services.mcpHeaderVault.rows.refsOf(w.docs.id)["X-Beta"];
  assert.ok(w.forwarder.tokens.list().some((record) => record.ref === ref));
  w.forwarder.tokens.remove(ref);
  const before = w.up.requests.length;
  for (const caller of [entry, agent]) {
    const res = await post(caller);
    assert.equal(res.status, 502);
    assert.equal(await codeOf(res), "agentpier_header_missing");
  }
  assert.equal(w.up.requests.length, before);
  assert.equal(since(mark).length, 1);
  // One log line per server and code, with the server id and the code only.
  const lines = w.logs.filter((line) => line.startsWith("AgentPier's MCP proxy refused"));
  assert.deepEqual(lines.sort(), [
    `AgentPier's MCP proxy refused a request for server ${w.docs.id} (agentpier_header_missing).`,
    `AgentPier's MCP proxy refused a request for server ${w.docs.id} (agentpier_vault_unreachable).`,
    `AgentPier's MCP proxy refused a request for server ${w.docs.id} (upstream_redirect_refused).`,
  ]);
});

test("no header value is anywhere but in the vault", () => {
  const compiledFiles = [
    w.f.file("claude"),
    w.f.file("codex"),
    w.f.file("opencode"),
    w.openclawFile,
    path.join(w.hermesHome, ".env"),
    path.join(w.hermesHome, "config.yaml"),
    ...managedFiles(),
  ];
  for (const file of compiledFiles) assert.ok(fs.existsSync(file), file);
  const dataFiles = filesBelow(w.f.dataDir);
  const homeFiles = filesBelow(w.f.home);
  // The store, the proxy's key file and both runtimes' files are among them.
  for (const part of ["servers.sqlite", "proxy.json", "openclaw.json", ".env"])
    assert.ok(
      dataFiles.some(({ file }) => path.basename(file) === part),
      part,
    );
  const logText = w.logs.join("\n");
  for (const value of VALUES) {
    for (const { file, bytes } of [...dataFiles, ...homeFiles])
      assert.ok(!bytes.includes(value), file);
    for (const file of compiledFiles)
      assert.ok(!fs.readFileSync(file, "utf8").includes(value), file);
    assert.ok(!logText.includes(value), "log");
  }
  // Neither a marker nor the server's own address reached a CLI or agent file.
  for (const file of compiledFiles) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(!text.includes(HEADER_MARKER_PREFIX.slice(1)), file);
    assert.ok(!text.includes(w.up.origin), file);
  }
});
