// MCP header values at the server start's token step (server/application/
// vault-token-wiring.js with mcp-vault-wiring.js): the first start in vault mode moves
// them into the vault and writes the CLIs and agents again, records no marker names go,
// a vault too old keeps them as files, file mode takes exported values back in, a
// marker without its record reads as missing, a moved or absent runtime proxy rewrites
// the CLIs, and a switched-off agent feature does not hold the move back. McpHeaderVault
// exists in every mode: markers in file mode or without a token backend skip the server
// in the CLIs and the agents, and marker-shaped input is refused through the real
// services. Against the real vault daemon (unprivileged, temporary folders), a real
// McpServerStore, the real CLI bindings on a temporary HOME and a real runtime proxy.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { MutationBarrier } from "../../server/application/mutation-barrier.js";
import { openMcpServers } from "../../server/application/mcp-vault-wiring.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { CliMcpBindings } from "../../server/features/mcp-servers/cli-bindings.js";
import { clis } from "../../server/features/mcp-servers/cli-native.js";
import { McpHeaderVault } from "../../server/features/mcp-servers/mcp-header-vault.js";
import {
  McpHeaderRows,
  headerMarker,
} from "../../server/features/mcp-servers/mcp-header-markers.js";
import { headerBinding } from "../../server/features/mcp-servers/mcp-header-rules.js";
import { readMcpInputs } from "../../server/features/mcp-servers/mcp-inputs.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { createVaultBackend } from "../../server/features/ssh/key-backend-vault.js";
import { createVaultTokenBackend } from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { applicationFixture } from "../helpers/application.js";
import { cliMcpFixture } from "../helpers/cli-mcp.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";
import { collector } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const upstream = "http://127.0.0.1:9511/mcp";
const firstValue = "plain-words-for-alpha";
const secondValue = "plain-words-for-beta";
const VALUES = [firstValue, secondValue];
const keys = () => ({ raw: () => [] });
const settled = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The services a start has when wireVaultTokens runs, on a cliMcpFixture's data folder
 * and HOME: the ssh vault status, an empty ticket store, provider connections, an empty
 * repository store, the MCP server store with one header server bound to every CLI and
 * an agent (`agent: false` leaves the agent out), the
 * real CLI bindings, a listening runtime proxy, and an agent feature stub whose deferred
 * Gateway restart records each request (`feature: false` leaves it out).
 */
async function start(t, { mode = "vault", feature = true, agent = true } = {}) {
  const f = cliMcpFixture(t);
  const dataDir = f.dataDir;
  const v = mode === "vault" ? await startTokenVault(t, vault) : null;
  const keyBackend = v
    ? Object.assign(createVaultBackend({ socket: v.agentSocket }), {
        enrollment: { socket: v.agentSocket, passwordlessSudo: false },
      })
    : createFileKeyBackend({ dataDir });
  const requests = [];
  const log = collector();
  const connections = new ProviderConnections({ dataDir });
  const repositories = new RepositoryStore({ dataDir, home: dataDir });
  t.after(() => repositories.close());
  const ghDirectory = path.join(dataDir, "github-sessions");
  fs.mkdirSync(ghDirectory, { recursive: true });
  const services = {
    config: { dataDir },
    mutationBarrier: new MutationBarrier(),
    live: { invalidate: () => {} },
    sshManagement: { store: { keyBackend } },
    providerConnections: connections,
    repositories,
    github: { directory: ghDirectory, sync: async () => {} },
    sessions: { list: async () => [] },
    mcpServers: f.servers,
  };
  services.sshVault = await wireSshVault(
    { dataDir },
    { store: { keyBackend, keyStore: keys() } },
    () => services.live,
    { log, env: {} },
  );
  const tokens = services.sshVault.tokenBackend;
  services.ticketStore = new TicketStore({ dataDir, tokens });
  services.runtimeProxy = await listeningProxy(t, dataDir);
  services.cliMcp = new CliMcpBindings({
    servers: f.servers,
    extensions: f.extensions,
    warn: (line) => f.warnings.push(line),
    proxy: () => services.runtimeProxy,
    headers: () => services.mcpHeaderVault,
  });
  const server = f.servers.create(
    {
      name: "docs",
      transport: "http",
      url: upstream,
      headers: { "X-Alpha": firstValue, "X-Beta": secondValue },
    },
    // Bound to every CLI and (unless `agent` is false) to an agent.
    { bind: [...clis.map((id) => ["cli", id]), ...(agent ? [["agent", "a1"]] : [])] },
  );
  if (feature) {
    services.assistants = {
      runtime: { status: () => ({ availability: "ready" }) },
      store: { listAssistants: () => [] },
      config: { apply: async () => {} },
      admit: async (operation) => operation(),
    };
    services.assistantUpdates = { status: () => ({ recoveryRequired: false }) };
    services.assistantProviderSynchronization = {
      pending: { request: (reason) => requests.push(reason) },
    };
  }
  const brokerHome = fs.mkdtempSync("/tmp/apmvw-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  t.after(() => services.githubBroker?.close());
  const wire = () =>
    wireVaultTokens(services, {
      log,
      brokerSeams: {
        home: brokerHome,
        directRequest: () => {
          throw new Error("the GitHub broker sends no request in this test");
        },
      },
    });
  const rows = new McpHeaderRows({ servers: f.servers });
  return { f, v, services, tokens, server, requests, log, wire, rows };
}

async function listeningProxy(t, dataDir) {
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  await proxy.start();
  t.after(() => proxy.close());
  return proxy;
}

const tokenFields = (read) => ({
  tokensInVault: read.tokensInVault,
  tokensNeedingAttention: read.tokensNeedingAttention,
  tokensLeftAsFiles: read.tokensLeftAsFiles,
  tokensFileReason: read.tokensFileReason,
});

// The Claude entry of the server: through the proxy, plain, or none.
function claudeEntry(s) {
  return s.f.entries("claude").docs;
}

function assertProxyEntry(s) {
  for (const cli of clis) {
    const text = fs.existsSync(s.f.file(cli)) ? s.f.text(cli) : "";
    for (const value of VALUES) assert.equal(text.includes(value), false, cli);
  }
  const entry = claudeEntry(s);
  assert.equal(entry.url, `${s.services.runtimeProxy.url}/mcp/${s.server.id}`);
  assert.match(entry.headers.Authorization, /^Bearer apx1\./);
}

function noValueBelow(s) {
  for (const line of s.log.lines)
    for (const value of VALUES) assert.ok(!line.includes(value), line);
}

// The agents' compile of the store, with the proxy object the agent graph hands them
// (login-wiring.js mcpOAuthServices).
function agentInputs(services) {
  const proxy = services.runtimeProxy;
  return readMcpInputs(services.mcpServers, {
    proxy: {
      url: proxy?.url || null,
      credentialFor: (id) => proxy.credential(["mcp", id, "openclaw"]),
      held: () => false,
      vaulted: (id) => services.mcpHeaderVault?.vaulted(id) === true,
      serves: () => services.mcpHeaderVault?.serves !== false,
    },
  });
}

// Writes each plaintext header value to the export folder, as scripts/vault.mjs export
// leaves it (only those of `names` when given), and puts a marker in each row instead.
function exportHeaders(s, names = null) {
  const folder = path.join(s.f.dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const plain = s.rows.plaintextOf(s.server.id);
  const refs = {};
  for (const [name, secret] of Object.entries(plain)) {
    const ref = randomUUID();
    refs[name] = ref;
    if (names && !names.includes(name)) continue;
    const binding = headerBinding(new URL(upstream).origin, name);
    fs.writeFileSync(
      path.join(folder, `${ref}.json`),
      JSON.stringify({ ref, ...binding, secret }),
      { mode: 0o600 },
    );
  }
  assert.equal(s.rows.commit(s.server.id, refs, plain), true);
}

test("the first vault-mode start moves headers and rewrites CLIs and agents", async (t) => {
  const s = await start(t);
  // The owner's save wrote the plain entry before the vault was enrolled.
  s.services.cliMcp.reconcileAll();
  assert.equal(claudeEntry(s).headers["X-Alpha"], firstValue);
  await s.wire();
  await settled();
  assert.deepEqual(s.rows.plaintextOf(s.server.id), {});
  const refs = Object.values(s.rows.refsOf(s.server.id));
  assert.equal(refs.length, 2);
  for (const ref of refs) assert.equal(s.tokens.record(ref).kind, "mcp-header");
  assert.ok(s.services.mcpHeaderVault instanceof McpHeaderVault);
  assertProxyEntry(s);
  assert.deepEqual(s.requests, ["connection"]);
  // One token per server, however many headers it has.
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 1,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
  // The agents compile the server through the proxy.
  const inputs = agentInputs(s.services);
  assert.match(inputs.servers.find((one) => one.id === s.server.id).url, /\/mcp\//);
  noValueBelow(s);
  // The next start moves nothing: the agents compile again (a server is in the vault),
  // and the CLI files stay as they are.
  s.requests.length = 0;
  const before = clis.map((cli) => s.f.text(cli));
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, ["connection"]);
  assert.deepEqual(
    clis.map((cli) => s.f.text(cli)),
    before,
  );
});

test("the move removes the moved values from first-sharing copies (AGENTPIER-542)", async (t) => {
  for (const mode of ["vault", "file"]) {
    const s = await start(t, { mode });
    s.services.sharedProfiles = s.f.sharedProfiles;
    const account = s.f.accounts.create({ name: "Managed", tool: "claude" });
    const root = s.f.accounts.environment(account.id).CLAUDE_CONFIG_DIR;
    const copy = path.join(root, ".claude.json.before-sharing");
    fs.mkdirSync(root, { recursive: true });
    const text = `{"mcpServers":{"docs":{"headers":{"X-Alpha":"${firstValue}"}}},"theme":"dark"}`;
    fs.writeFileSync(copy, text, { mode: 0o600 });
    await s.wire();
    await settled();
    assert.equal(
      fs.readFileSync(copy, "utf8"),
      mode === "vault" ? text.replace(firstValue, "moved-to-key-vault") : text,
    );
    noValueBelow(s);
  }
});

test("a later start refreshes the agents only for a server bound to one", async (t) => {
  const s = await start(t, { agent: false });
  await s.wire();
  await settled();
  // The move itself refreshes once.
  assert.deepEqual(s.requests, ["connection"]);
  assertProxyEntry(s);
  // Bound only to CLIs: the next start writes the CLIs, no agent compiles again.
  s.requests.length = 0;
  fs.rmSync(s.f.file("claude"));
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, []);
  assertProxyEntry(s);
  // Inherited through a lead counts as bound.
  s.services.assistants.workflows = {
    shares: { mcpBindings: () => ({ m1: [s.server.id] }) },
  };
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, ["connection"]);
  // A direct binding too.
  delete s.services.assistants.workflows;
  s.f.servers.bind(s.server.id, "agent", "a1");
  s.requests.length = 0;
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, ["connection"]);
});

test("records no marker names are removed at start", async (t) => {
  const s = await start(t);
  // A record of an interrupted move or save: put, and no marker written.
  const stray = await s.tokens.put(
    headerBinding(new URL(upstream).origin, "X-Stray"),
    ["stray", "record", "words"].join("-"),
  );
  await s.wire();
  const records = await s.v.backend.list();
  assert.equal(
    records.some((record) => record.ref === stray),
    false,
  );
  assert.deepEqual(
    records.map((record) => record.ref).sort(),
    Object.values(s.rows.refsOf(s.server.id)).sort(),
  );
});

test("an older vault keeps headers as files", async (t) => {
  const s = await start(t);
  s.services.cliMcp.reconcileAll();
  // The daemon speaks protocol 9; the reply is read as a protocol 6 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 6 };
  });
  keepAccessProtocol(t);
  await s.wire();
  await settled();
  assert.deepEqual(s.rows.plaintextOf(s.server.id), {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.deepEqual(await s.v.backend.list(), []);
  assert.deepEqual(s.services.mcpHeaderVault.storage(s.f.servers.get(s.server.id)), {
    headerStorage: "file",
    headerFileReason: "update-needed",
  });
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 2,
    tokensFileReason: "update-needed",
  });
  assert.equal(claudeEntry(s).url, upstream);
  assert.equal(claudeEntry(s).headers["X-Alpha"], firstValue);
  assert.deepEqual(s.requests, []);
});

test("file mode takes exported headers back in", async (t) => {
  const s = await start(t, { mode: "file" });
  s.services.cliMcp.reconcileAll();
  exportHeaders(s);
  // The servers named to the reconcile, whose managed CLI profiles follow at once.
  const projected = [];
  const reconcileAll = s.services.cliMcp.reconcileAll.bind(s.services.cliMcp);
  s.services.cliMcp.reconcileAll = (moved) => {
    projected.push(moved);
    return reconcileAll(moved);
  };
  await s.wire();
  await settled();
  assert.deepEqual(projected, [[s.server.id]]);
  assert.equal(fs.existsSync(path.join(s.f.dataDir, "vault-export")), false);
  assert.deepEqual(s.rows.plaintextOf(s.server.id), {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.deepEqual(s.rows.markers(), []);
  const results = s.services.cliMcp.reconcileAll();
  for (const cli of clis)
    assert.equal(results[cli].statuses[s.server.id].status, "written", cli);
  assert.equal(claudeEntry(s).url, upstream);
  assert.equal(claudeEntry(s).headers["X-Alpha"], firstValue);
  assert.deepEqual(s.requests, ["connection"]);
});

test("file mode with markers left skips the server in the CLIs and the agents", async (t) => {
  const s = await start(t, { mode: "file" });
  s.services.cliMcp.reconcileAll();
  assert.equal(claudeEntry(s).url, upstream);
  // Markers without an export: a backup of vault mode restored into file mode.
  exportHeaders(s);
  fs.rmSync(path.join(s.f.dataDir, "vault-export"), { recursive: true, force: true });
  await s.wire();
  await settled();
  assert.ok(s.services.mcpHeaderVault instanceof McpHeaderVault);
  assert.equal(s.services.mcpHeaderVault.serves, false);
  // The start's write removed the entry.
  for (const cli of clis) assert.equal(s.f.entries(cli).docs, undefined, cli);
  const results = s.services.cliMcp.reconcileAll();
  for (const cli of clis)
    assert.deepEqual(results[cli].statuses[s.server.id], {
      status: "error",
      reason: "vault",
    });
  const [shown] = await s.services.cliMcp.decorate([s.f.servers.get(s.server.id)]);
  assert.equal(shown.cliStatus.claude.messageKey, "mcpServers.cliReasonVault");
  const inputs = agentInputs(s.services);
  assert.equal(inputs.secrets[s.server.id], null);
  assert.equal(inputs.servers.find((one) => one.id === s.server.id).url, upstream);
  // The agents compile again: a home built in vault mode skips the server now.
  assert.deepEqual(s.requests, ["connection"]);
  // The next start writes nothing to the unchanged CLI files.
  const before = clis.map((cli) => s.f.text(cli));
  await s.wire();
  await settled();
  assert.deepEqual(
    clis.map((cli) => s.f.text(cli)),
    before,
  );
});

test("a partial take-in keeps the server skipped and needing attention", async (t) => {
  const s = await start(t, { mode: "file" });
  s.services.cliMcp.reconcileAll();
  // Only X-Alpha's export is left; X-Beta's marker has none.
  exportHeaders(s, ["X-Alpha"]);
  await s.wire();
  await settled();
  assert.deepEqual(s.rows.plaintextOf(s.server.id), { "X-Alpha": firstValue });
  assert.equal(s.rows.markers().length, 1);
  assert.equal(s.services.mcpHeaderVault.vaulted(s.server.id), true);
  // Never half compiled: no CLI entry, the agents skip it.
  for (const cli of clis) assert.equal(s.f.entries(cli).docs, undefined, cli);
  assert.equal(
    s.services.cliMcp.reconcileAll().claude.statuses[s.server.id].reason,
    "vault",
  );
  assert.equal(agentInputs(s.services).secrets[s.server.id], null);
  assert.deepEqual(s.services.mcpHeaderVault.storage(s.f.servers.get(s.server.id)), {
    headerStorage: "missing",
    headerFileReason: null,
  });
  assert.deepEqual(s.requests, ["connection"]);
  // In vault mode too, the proxy would never send half of the headers.
  const vaultLike = new McpHeaderVault({
    servers: s.f.servers,
    tokens: { mode: "vault", holds: () => true, fileReasonFor: () => null },
    forwarderSocket: path.join(s.f.root, "forwarder.sock"),
  });
  assert.equal(await vaultLike.target(s.server.id), "missing");
  assert.equal(vaultLike.storage(s.f.servers.get(s.server.id)).headerStorage, "missing");
});

test("a start whose proxy failed earlier writes the proxy entries again", async (t) => {
  const s = await start(t);
  const listening = s.services.runtimeProxy;
  // An earlier start: the proxy could not listen, the vaulted server was skipped.
  s.services.runtimeProxy = {
    url: null,
    port: null,
    moved: false,
    start: async () => {
      throw Object.assign(new Error("no"), { code: "EACCES" });
    },
  };
  await s.wire();
  await settled();
  for (const cli of clis) assert.equal(s.f.entries(cli).docs, undefined, cli);
  // This start's proxy listens at the same port as before (already when the step runs).
  s.services.runtimeProxy = listening;
  s.requests.length = 0;
  await s.wire();
  await settled();
  assertProxyEntry(s);
  assert.deepEqual(s.requests, ["connection"]);
});

test("vault mode without a forwarder keeps headers as files", async (t) => {
  const s = await start(t);
  // The forwarder socket path cannot be derived (too long, wrong suffix).
  s.services.mcpHeaderVault = new McpHeaderVault({
    servers: s.f.servers,
    tokens: s.tokens,
    forwarderSocket: null,
  });
  s.services.cliMcp.reconcileAll();
  await s.wire();
  await settled();
  assert.deepEqual(s.rows.plaintextOf(s.server.id), {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.deepEqual(await s.v.backend.list(), []);
  assert.deepEqual(s.services.mcpHeaderVault.storage(s.f.servers.get(s.server.id)), {
    headerStorage: "file",
    headerFileReason: "no-forwarder",
  });
  assert.equal(claudeEntry(s).headers["X-Alpha"], firstValue);
  // A save keeps plaintext too: nothing is put that nothing could serve.
  const sealed = await s.services.mcpHeaderVault.seal(s.server.id, {
    revision: s.f.servers.get(s.server.id).revision,
    headers: { "X-Alpha": "plain-words-for-delta" },
  });
  assert.deepEqual(sealed.added, []);
  assert.equal(sealed.input.headers["X-Alpha"], "plain-words-for-delta");
  assert.deepEqual(await s.v.backend.list(), []);
  // A marker that exists is never silently turned into plaintext: re-enter all.
  assert.equal(
    s.rows.commit(
      s.server.id,
      { "X-Alpha": randomUUID(), "X-Beta": randomUUID() },
      { "X-Alpha": firstValue, "X-Beta": secondValue },
    ),
    true,
  );
  await assert.rejects(
    s.services.mcpHeaderVault.seal(s.server.id, {
      revision: s.f.servers.get(s.server.id).revision,
      headers: { "X-Beta": "plain-words-for-delta" },
    }),
    (error) => error.code === "MCP_HEADERS_REENTER",
  );
});

test("without a token backend the header vault still exists and skips marker servers", async (t) => {
  const f = cliMcpFixture(t);
  f.servers.close();
  const warnings = new Set();
  const { mcpServers, mcpHeaderVault } = openMcpServers({
    config: { dataDir: f.dataDir },
    sshVault: null,
    sshManagement: null,
    warnings,
  });
  t.after(() => mcpServers.close());
  assert.ok(mcpHeaderVault instanceof McpHeaderVault);
  assert.equal(mcpHeaderVault.vaultMode, false);
  const server = mcpServers.create(
    {
      name: "docs",
      transport: "http",
      url: upstream,
      headers: { "X-Alpha": firstValue },
    },
    { bind: [["cli", "claude"]] },
  );
  const proxy = await listeningProxy(t, f.dataDir);
  const services = { mcpServers, mcpHeaderVault, runtimeProxy: proxy };
  const cli = new CliMcpBindings({
    servers: mcpServers,
    extensions: f.extensions,
    warn: () => {},
    proxy: () => proxy,
    headers: () => services.mcpHeaderVault,
  });
  assert.equal(cli.reconcileAll().claude.statuses[server.id].status, "written");
  assert.equal(
    mcpHeaderVault.rows.commit(
      server.id,
      { "X-Alpha": randomUUID() },
      { "X-Alpha": firstValue },
    ),
    true,
  );
  assert.equal(mcpHeaderVault.vaulted(server.id), true);
  assert.deepEqual(cli.reconcileAll().claude.statuses[server.id], {
    status: "error",
    reason: "vault",
  });
  assert.equal(f.entries("claude").docs, undefined);
  assert.equal(agentInputs(services).secrets[server.id], null);
  // A start without a token backend leaves the header vault in place.
  await wireVaultTokens({ ...services, sshVault: null, config: { dataDir: f.dataDir } });
  assert.equal(services.mcpHeaderVault, mcpHeaderVault);
  // Marker-shaped input is refused here too.
  await assert.rejects(
    mcpHeaderVault.seal(server.id, {
      headers: { "X-Alpha": headerMarker(randomUUID()) },
    }),
    (error) => error.status === 400,
  );
});

test("a marker without its record reads as missing", async (t) => {
  const s = await start(t);
  await s.wire();
  // What a restore onto another vault finds: markers whose records this vault lacks.
  const other = createVaultTokenBackend({ socket: s.v.agentSocket, env: {} });
  for (const record of await other.list()) await other.remove(record.ref);
  await s.tokens.list();
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 1,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
  assert.equal(
    s.services.mcpHeaderVault.storage(s.f.servers.get(s.server.id)).headerStorage,
    "missing",
  );
});

test("a moved proxy port reconciles the CLIs", async (t) => {
  const s = await start(t);
  await s.wire();
  await settled();
  assertProxyEntry(s);
  const saved = s.services.runtimeProxy.port;
  await s.services.runtimeProxy.close();
  // Another process holds the saved port: the next start's proxy takes a new one.
  const holder = net.createServer();
  await new Promise((resolve) => holder.listen(saved, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => holder.close(resolve)));
  const next = new RuntimeProxy({ dataDir: s.f.dataDir, warn: () => {} });
  t.after(() => next.close());
  // Not listening yet: the start's step starts it before anything is written.
  next.start().catch(() => {});
  s.services.runtimeProxy = next;
  s.requests.length = 0;
  await s.wire();
  await settled();
  assert.equal(next.moved, true);
  assert.notEqual(next.port, saved);
  assertProxyEntry(s);
  assert.equal(new URL(claudeEntry(s).url).port, String(next.port));
  assert.deepEqual(s.requests, ["connection"]);
});

test("a proxy that cannot listen leaves vaulted servers skipped", async (t) => {
  const s = await start(t);
  await s.wire();
  await settled();
  assertProxyEntry(s);
  await s.services.runtimeProxy.close();
  let starts = 0;
  s.services.runtimeProxy = {
    url: null,
    port: null,
    moved: false,
    start: async () => {
      starts += 1;
      throw Object.assign(new Error("no"), { code: "EACCES" });
    },
  };
  s.requests.length = 0;
  await s.wire();
  await settled();
  assert.equal(starts, 1);
  for (const cli of clis) assert.equal(s.f.entries(cli).docs, undefined, cli);
  assert.equal(
    s.services.cliMcp.reconcileAll().claude.statuses[s.server.id].reason,
    "proxy",
  );
  assert.equal(agentInputs(s.services).secrets[s.server.id], null);
  // The agents compile again: they skip the server until the proxy listens.
  assert.deepEqual(s.requests, ["connection"]);
});

test("the agent feature off still moves", async (t) => {
  const s = await start(t, { feature: false });
  const events = new EventEmitter();
  s.services.assistantFeature = { events };
  await s.wire();
  assert.deepEqual(s.rows.plaintextOf(s.server.id), {});
  assert.equal(Object.values(s.rows.refsOf(s.server.id)).length, 2);
  assertProxyEntry(s);
  // The agents compile once the feature starts.
  const requests = [];
  s.services.assistants = {
    runtime: { status: () => ({ availability: "ready" }) },
    store: { listAssistants: () => [] },
    config: { apply: async () => {} },
  };
  s.services.assistantProviderSynchronization = {
    pending: { request: (reason) => requests.push(reason) },
  };
  events.emit("started");
  assert.deepEqual(requests, ["connection"]);
});

test("an agent update that needs recovery still moves the headers", async (t) => {
  const s = await start(t);
  s.services.assistantUpdates = { status: () => ({ recoveryRequired: true }) };
  await s.wire();
  await settled();
  assert.deepEqual(s.rows.plaintextOf(s.server.id), {});
  assertProxyEntry(s);
});

test("marker-shaped input is refused in file mode through the real services", async (t) => {
  const app = await applicationFixture(t);
  assert.ok(app.application.mcpHeaderVault instanceof McpHeaderVault);
  assert.equal(app.application.mcpHeaderVault.vaultMode, false);
  const response = await app.request("/api/mcp-servers", {
    method: "POST",
    body: {
      name: "docs",
      transport: "http",
      url: upstream,
      headers: { "X-Alpha": headerMarker(randomUUID()) },
    },
  });
  assert.equal(response.status, 400);
  assert.deepEqual(app.application.mcpServers.list(), []);
});
