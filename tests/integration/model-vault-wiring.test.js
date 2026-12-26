// The provider keys at the server start's token step (server/application/
// model-vault-wiring.js, called by vault-token-wiring.js): the order of retain and
// moves, the broker holders a start keeps, leftover launch files, the live state
// topic, the take-in in file mode, the setters and the agents' refresh after a move.
// Against the real vault daemon (unprivileged, temporary folders), a loopback
// provider and the real stores.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import express from "express";
import { wireModelVault } from "../../server/application/model-vault-wiring.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { EndpointTester } from "../../server/features/providers/endpoint-tester.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import {
  ModelAccess,
  agentHolder,
} from "../../server/features/providers/model-access.js";
import { ModelKeyVault } from "../../server/features/providers/model-key-vault.js";
import { connectionSlots } from "../../server/features/providers/model-key-slots.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { MODEL_KEY_KIND } from "../../server/features/ssh/vault-token-wire.js";
import { providerConnectionRoutes } from "../../server/http/routes/provider-connections.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import { collector, dataFolder } from "../helpers/token-store-seed.js";
import { attachAgentHosts } from "../../server/features/assistants/runtimes/runtime-for.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = `sk-or-fixture-${randomUUID()}`;

/**
 * The services a start has when wireVaultTokens runs: provider connections (with an
 * OpenRouter key in file mode when `key`), the accounts, an empty repository store, a
 * gh folder directory, the sessions `sessions` names, a Plane adapter that records the
 * calls, and in vault mode the vault's agent socket (so the broker exists). `calls`
 * records the first call of each step.
 */
async function start(t, { mode = "vault", key = true, sessions = [] } = {}) {
  const dataDir = dataFolder(t, "ap-mvw-");
  const calls = [];
  const record = (name) => {
    if (!calls.includes(name)) calls.push(name);
  };
  const destination = await startDestination(t);
  const v = mode === "vault" ? await startTokenVault(t, vault) : null;
  const connections = new ProviderConnections({ dataDir });
  const connectionId = key
    ? connections.create({ providerId: "openrouter", name: "OR", apiKey: KEY }).id
    : null;
  const write = connections.writeSecret.bind(connections);
  connections.writeSecret = (...args) => {
    record("model.move");
    return write(...args);
  };
  const accounts = new AccountStore({
    dataDir,
    home: dataDir,
    providerConnections: connections,
  });
  const repositories = new RepositoryStore({ dataDir, home: dataDir });
  t.after(() => repositories.close());
  const ghDirectory = path.join(dataDir, "github-sessions");
  fs.mkdirSync(ghDirectory, { recursive: true });
  const invalidated = [];
  const log = collector();
  const services = {
    config: { dataDir },
    live: { invalidate: (name) => invalidated.push(name) },
    sshVault: { tokenBackend: v ? v.backend : createFileTokenBackend() },
    ...(v
      ? { sshManagement: { store: { keyBackend: { agentSocket: v.agentSocket } } } }
      : {}),
    providerConnections: connections,
    accounts,
    endpointTester: new EndpointTester({ connections }),
    repositories,
    github: { directory: ghDirectory, sync: async () => record("github.move") },
    sessions: {
      list: async () => {
        record("model.retain");
        return sessions.map((id) => ({ id }));
      },
    },
    ticketStore: {
      tokenStore: () => ({
        kind: "plane",
        markers: () => {
          record("reconcile");
          return [];
        },
        plaintext: () => {
          record("generic.move");
          return [];
        },
        commit: () => false,
        settle: () => {},
        takeIn: () => false,
      }),
    },
  };
  const brokerHome = fs.mkdtempSync("/tmp/apmvw-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  t.after(() => services.githubBroker?.close());
  const wire = (options = {}) =>
    wireVaultTokens(services, {
      ...options,
      log,
      originFor: () => destination.origin,
      brokerSeams: {
        home: brokerHome,
        directRequest: () => {
          throw new Error("the GitHub broker sends no request in this test");
        },
      },
    });
  const accessFile = path.join(dataDir, "github-broker", "access.json");
  const holders = () =>
    Object.keys(JSON.parse(fs.readFileSync(accessFile, "utf8")).holders);
  const secret = (id) =>
    JSON.parse(fs.readFileSync(path.join(connections.directory, `${id}.json`), "utf8"));
  return {
    dataDir,
    v,
    calls,
    services,
    connections,
    connectionId,
    invalidated,
    log,
    wire,
    ghDirectory,
    accessFile,
    holders,
    secret,
  };
}

// An agent feature whose OpenClaw gateway has `availability`, with the deferred restart
// that records each request, the agents `agents` names and the applies of agents on a
// host of their own (Hermes switched on, admission open).
function agentFeature(availability = "ready", agents = []) {
  const requests = [];
  const applied = [];
  const runtime = { status: () => ({ availability }) };
  attachAgentHosts(runtime, "hermes", { available: () => true });
  return {
    requests,
    applied,
    assistants: {
      runtime,
      store: { listAssistants: () => agents },
      config: { apply: async (id) => applied.push(id) },
      admit: async (operation) => operation(),
    },
    synchronization: { pending: { request: (reason) => requests.push(reason) } },
  };
}

test("vault mode moves model keys after GitHub and before the reconciliation", async (t) => {
  const s = await start(t);
  await s.wire();
  assert.deepEqual(s.calls, [
    "model.retain",
    "generic.move",
    "github.move",
    "model.move",
    "reconcile",
  ]);
  assert.deepEqual(Object.keys(s.secret(s.connectionId)), ["vaultRefs"]);
  assert.ok(s.log.lines.every((line) => !line.includes(KEY)));
});

test("the start retain keeps live holders and drops the others of both kinds", async (t) => {
  const s = await start(t, { sessions: ["s1"] });
  fs.mkdirSync(path.join(s.ghDirectory, "s1"));
  const seeded = [
    "session:s1",
    "session:gone",
    "model:session:s1",
    "model:session:gone",
    "model:craft:k",
    "model:gateway",
    "model:agent:h1",
    "model:agent:gone",
    "mcp:c:read",
  ];
  fs.mkdirSync(path.dirname(s.accessFile), { recursive: true });
  fs.writeFileSync(
    s.accessFile,
    JSON.stringify({
      version: 1,
      holders: Object.fromEntries(
        seeded.map((holder) => [holder, { token: randomUUID(), grants: {} }]),
      ),
    }),
    { mode: 0o600 },
  );
  const agents = agentFeature("ready", [
    { id: "h1", runtime: "hermes" },
    { id: "o1", runtime: "openclaw" },
  ]);
  s.services.assistants = agents.assistants;
  await s.wire();
  assert.deepEqual(s.holders().sort(), [
    "mcp:c:read",
    "model:agent:h1",
    "model:gateway",
    "model:session:s1",
    "session:s1",
  ]);
});

test("an agent store that cannot be read keeps every agent holder", async (t) => {
  const s = await start(t, { key: false });
  fs.mkdirSync(path.dirname(s.accessFile), { recursive: true });
  fs.writeFileSync(
    s.accessFile,
    JSON.stringify({
      version: 1,
      holders: {
        "model:agent:h1": { token: randomUUID(), grants: {} },
        "model:session:gone": { token: randomUUID(), grants: {} },
      },
    }),
    { mode: 0o600 },
  );
  s.services.assistants = {
    store: {
      listAssistants: () => {
        throw new Error("unreadable");
      },
    },
  };
  await s.wire();
  assert.deepEqual(s.holders(), ["model:agent:h1"]);
});

test("leftover launch.json files are deleted in vault mode only", async (t) => {
  for (const mode of ["vault", "file"]) {
    const s = await start(t, { mode });
    const sessions = path.join(s.dataDir, "sessions");
    fs.mkdirSync(path.join(sessions, "s2"), { recursive: true });
    const launch = path.join(sessions, "s1.launch.json");
    fs.writeFileSync(launch, JSON.stringify({ env: { OPENROUTER_API_KEY: KEY } }));
    const own = path.join(sessions, "s2", "s2.launch.json");
    fs.writeFileSync(own, "{}");
    const other = path.join(sessions, "s1.json");
    fs.writeFileSync(other, "{}");
    await s.wire();
    assert.equal(fs.existsSync(launch), mode === "file", mode);
    assert.equal(fs.existsSync(own), true, mode);
    assert.equal(fs.existsSync(other), true, mode);
  }
});

test("a vault change signals the state topic", async (t) => {
  const s = await start(t);
  await s.wire();
  s.invalidated.length = 0;
  await s.services.sshVault.tokenBackend.onChange();
  assert.ok(s.invalidated.includes("state"));
  assert.ok(s.invalidated.includes("ssh.vault"));
});

test("file mode takes exported model keys back in", async (t) => {
  const s = await start(t, { mode: "file" });
  const ref = randomUUID();
  const [slot] = connectionSlots(s.connections.record(s.connectionId));
  fs.writeFileSync(
    path.join(s.connections.directory, `${s.connectionId}.json`),
    JSON.stringify({ vaultRefs: { main: ref } }),
    { mode: 0o600 },
  );
  const folder = path.join(s.dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(folder, `${ref}.json`),
    JSON.stringify({
      version: 1,
      ref,
      kind: MODEL_KEY_KIND,
      origin: slot.origin,
      placement: slot.placement,
      secret: KEY,
    }),
    { mode: 0o600 },
  );
  await s.wire();
  assert.deepEqual(s.secret(s.connectionId), { apiKey: KEY });
  assert.equal(fs.existsSync(path.join(s.dataDir, "vault-export")), false);
  // File mode retains nothing (the take-in wrote the key, recorded as a write).
  assert.ok(!s.calls.includes("model.retain"));
});

test("wiring sets modelKeys, modelAccess, providerConnections.modelAccess and both view hooks", async (t) => {
  const s = await start(t);
  await s.wire();
  const { services } = s;
  assert.ok(services.modelKeys instanceof ModelKeyVault);
  assert.ok(services.modelAccess instanceof ModelAccess);
  assert.equal(services.providerConnections.modelAccess, services.modelAccess);
  assert.equal(services.endpointTester.modelKeys, services.modelKeys);
  assert.equal(services.providerConnections.modelKeys, services.modelKeys);
  assert.equal(services.modelAccess.available, true);
  const connection = s.connections.get(s.connectionId);
  assert.equal(connection.keyStorage, "vault");
  assert.equal(connection.keyFileReason, null);
  assert.equal(s.connections.list()[0].keyStorage, "vault");
  const local = services.accounts.get("local-claude");
  assert.equal(local.keyStorage, null);
  assert.equal(local.keyFileReason, null);
  assert.ok(services.accounts.list().every((account) => account.keyStorage === null));
});

test("file mode sets modelKeys and the view hooks, and no model access", async (t) => {
  const s = await start(t, { mode: "file" });
  await s.wire();
  assert.ok(s.services.modelKeys instanceof ModelKeyVault);
  assert.equal(s.services.providerConnections.modelKeys.vaultMode, false);
  assert.equal(s.services.modelAccess, undefined);
  assert.equal(s.connections.modelAccess, null);
  assert.equal(s.connections.get(s.connectionId).keyStorage, null);
  assert.deepEqual(s.secret(s.connectionId), { apiKey: KEY });
});

test("a save shows the saved record through the view once", async (t) => {
  const s = await start(t);
  await s.wire();
  let views = 0;
  const view = s.connections.view;
  s.connections.view = (record) => {
    views += 1;
    return view(record);
  };
  const saved = await s.services.modelKeys.createConnection({
    providerId: "openrouter",
    name: "Two",
    apiKey: `${KEY}-2`,
  });
  assert.equal(saved.keyStorage, "vault");
  assert.equal(views, 1);
});

// One agent on a host of its own and one on the shared host.
const AGENTS = [
  { id: "h1", runtime: "hermes" },
  { id: "o1", runtime: "openclaw" },
];

test("a move with moved > 0 requests one deferred gateway restart and applies own-process agents; moved 0 does neither", async (t) => {
  const moved = await start(t);
  const feature = agentFeature("ready", AGENTS);
  moved.services.assistants = feature.assistants;
  moved.services.assistantProviderSynchronization = feature.synchronization;
  await moved.wire();
  assert.deepEqual(feature.requests, ["connection"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(feature.applied, ["h1"]);

  const none = await start(t, { key: false });
  const idle = agentFeature("ready", AGENTS);
  none.services.assistants = idle.assistants;
  none.services.assistantProviderSynchronization = idle.synchronization;
  await none.wire();
  assert.deepEqual(idle.requests, []);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(idle.applied, []);

  // A gateway that is switched off compiles at its next start.
  const disabled = await start(t);
  const off = agentFeature("disabled");
  disabled.services.assistants = off.assistants;
  disabled.services.assistantProviderSynchronization = off.synchronization;
  await disabled.wire();
  assert.deepEqual(off.requests, []);

  // With the agent feature not started yet, the refresh waits for its start.
  const later = await start(t);
  const events = new EventEmitter();
  later.services.assistantFeature = { events };
  await later.wire();
  const started = agentFeature("ready");
  later.services.assistants = started.assistants;
  later.services.assistantProviderSynchronization = started.synchronization;
  assert.deepEqual(started.requests, []);
  events.emit("started");
  assert.deepEqual(started.requests, ["connection"]);
});

test("a broker that listens only on a later try refreshes the agents once and opens the door", async (t) => {
  const s = await start(t);
  // An earlier start moved the key; this start finds it in the vault already.
  await s.wire();
  await s.services.githubBroker.close();
  const feature = agentFeature("ready", AGENTS);
  s.services.assistants = feature.assistants;
  s.services.assistantProviderSynchronization = feature.synchronization;
  const original = GithubBroker.prototype.start;
  let tries = 0;
  // The later try listens only once the state without a broker was looked at: its
  // 5 ms wait may be over before wire() returns on a busy host.
  let listen;
  const looked = new Promise((resolve) => (listen = resolve));
  t.mock.method(GithubBroker.prototype, "start", function () {
    tries += 1;
    if (tries === 1)
      return Promise.reject(Object.assign(new Error("no"), { code: "EADDRINUSE" }));
    return looked.then(() => original.call(this));
  });
  await s.wire({ startRetryMs: [5] });
  const holder = agentHolder("h1");
  assert.equal(s.services.githubBroker.port, null);
  assert.throws(() => s.services.modelAccess.agentProvider(s.connectionId, holder), {
    status: 503,
  });
  assert.deepEqual(feature.requests, []);
  listen();
  const deadline = Date.now() + 5000;
  while (!feature.requests.length && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tries, 2);
  assert.deepEqual(feature.requests, ["connection"]);
  assert.deepEqual(feature.applied, ["h1"]);
  const door = s.services.modelAccess.agentProvider(s.connectionId, holder);
  assert.equal(
    new URL(door.url("main", "/api/v1")).port,
    String(s.services.githubBroker.port),
  );
  assert.equal(typeof door.token, "string");
});

test("a save with the vault down answers the vault's 503 at the route", async (t) => {
  const s = await start(t, { key: false });
  await s.wire();
  const app = express();
  app.use(express.json(), providerConnectionRoutes(s.services));
  app.use((error, _request, response, _next) =>
    response.status(error.status || 500).json({ code: error.code }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (route, method, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const id = s.connections.create({ providerId: "openrouter", name: "Kept" }).id;
  await s.v.stop();
  const created = await request("/provider-connections", "POST", {
    providerId: "openrouter",
    name: "New",
    apiKey: KEY,
  });
  assert.equal(created.status, 503);
  assert.deepEqual(await created.json(), { code: "SSH_VAULT_UNREACHABLE" });
  const patched = await request(`/provider-connections/${id}`, "PATCH", {
    apiKey: KEY,
  });
  assert.equal(patched.status, 503);
  assert.deepEqual(
    s.connections.list().map((connection) => connection.name),
    ["Kept"],
  );
  assert.equal(s.connections.secret(id), null);
});

test("a move that fails still leaves no launch file behind", async (t) => {
  const s = await start(t);
  const sessions = path.join(s.dataDir, "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const launch = path.join(sessions, "s1.launch.json");
  const model = await wireModelVault(s.services, { log: s.log });
  s.services.modelKeys.moveAll = async () => {
    throw Object.assign(new Error("broken store"), { code: "BROKEN" });
  };
  fs.writeFileSync(launch, JSON.stringify({ env: { OPENROUTER_API_KEY: KEY } }));
  assert.deepEqual(await model.move(), { moved: 0, left: 0 });
  assert.equal(fs.existsSync(launch), false);
  assert.ok(s.log.lines.some((line) => line.includes("BROKEN")));
});

test("a GitHub move that throws still deletes the launch files and moves the keys", async (t) => {
  const s = await start(t);
  const sessions = path.join(s.dataDir, "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  const launch = path.join(sessions, "s1.launch.json");
  fs.writeFileSync(launch, JSON.stringify({ env: { OPENROUTER_API_KEY: KEY } }));
  // The GitHub move reads the credentials first; the wiring before it does not.
  let broken = false;
  const list = s.services.sessions.list;
  s.services.sessions.list = async () => {
    broken = true;
    return list();
  };
  let credentials = s.services.repositories.credentials;
  Object.defineProperty(s.services.repositories, "credentials", {
    get() {
      if (broken) throw Object.assign(new Error("broken"), { code: "BROKEN" });
      return credentials;
    },
    set(value) {
      credentials = value;
    },
  });
  await s.wire();
  assert.equal(fs.existsSync(launch), false);
  assert.deepEqual(Object.keys(s.secret(s.connectionId)), ["vaultRefs"]);
});
