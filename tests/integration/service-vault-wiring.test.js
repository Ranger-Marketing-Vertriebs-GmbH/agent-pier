// The agents' service keys at the server start's token step (server/application/
// vault-token-wiring.js with service-vault-wiring.js): the move of the agents' bot
// tokens, the Deepgram key and the Brave key into the vault, the hold-back during an
// update recovery, a switched-off agent feature, a vault too old for them, the take-in
// in file mode, a marker without its record, the agents' refresh after a move or a later
// broker start, and the reconciliation of their records. Against the real vault daemon
// (unprivileged, temporary folders) and the real stores bound to loopback origins.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { MutationBarrier } from "../../server/application/mutation-barrier.js";
import {
  tokenAdapters,
  wireVaultTokens,
} from "../../server/application/vault-token-wiring.js";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { NativeTelegramStore } from "../../server/features/assistant-channels/native-telegram-store.js";
import { attachAgentHosts } from "../../server/features/assistants/runtimes/runtime-for.js";
import { ServiceAccess } from "../../server/features/assistants/service-access.js";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { createVaultBackend } from "../../server/features/ssh/key-backend-vault.js";
import { createVaultTokenBackend } from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";
import { collector, dataFolder, filesBelow } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const BOT_ID = 4242;
const AGENT = "agent-one";
const BOT_TOKEN = [BOT_ID, "word".repeat(8) + "abc"].join(":");
const DEEPGRAM_KEY = ["spoken", "words", "for", "a", "test"].join("-");
const BRAVE_KEY = ["searched", "words", "for", "a", "test"].join("-");
const KEYS = [BOT_TOKEN, DEEPGRAM_KEY, BRAVE_KEY];
const KINDS = ["agent-telegram", "deepgram", "brave"];
const ORIGINS = {
  apiRoot: "http://127.0.0.1:9311",
  deepgramOrigin: "http://127.0.0.1:9312",
  braveOrigin: "http://127.0.0.1:9313",
};

const keys = () => ({ raw: () => [] });

/**
 * The three stores on `dataDir` (loopback origins unless `production`), with the file
 * backend until `use(tokens)`; closed by `close()`.
 */
function openServiceStores(dataDir, { connections, production = false } = {}) {
  const origins = production ? {} : ORIGINS;
  const channels = new ChannelStore({ dataDir, apiRoot: origins.apiRoot });
  const bots = new NativeTelegramStore({
    db: channels.db,
    root: channels.root,
    tokens: () => channels.tokens,
    ...(origins.apiRoot ? { apiRoot: origins.apiRoot } : {}),
  });
  const speech = new SpeechConnections({
    dataDir,
    ...(origins.deepgramOrigin ? { deepgramOrigin: origins.deepgramOrigin } : {}),
  });
  const webSearch = new WebSearchSettings({
    dataDir,
    connections,
    ...(origins.braveOrigin ? { braveOrigin: origins.braveOrigin } : {}),
  });
  return {
    channels,
    bots,
    speech,
    webSearch,
    adapters: () => [bots.tokenStore(), speech.tokenStore(), webSearch.tokenStore()],
    use(tokens) {
      channels.tokens = speech.voice.tokens = webSearch.tokens = tokens;
    },
    close() {
      channels.close();
      speech.close();
      webSearch.close();
    },
  };
}

// The three keys written in file mode.
function seed(stores) {
  stores.bots.save(
    AGENT,
    {
      identity: { id: BOT_ID, username: "agent_one_bot", token: BOT_TOKEN },
      people: [],
    },
    null,
  );
  stores.speech.save({ revision: 0, apiKey: DEEPGRAM_KEY });
  stores.webSearch.save({ revision: 0, provider: "brave", braveKey: BRAVE_KEY });
}

/**
 * The services a start has when wireVaultTokens runs: the ssh vault status, an empty
 * ticket store, provider connections without keys, an empty repository store (so the
 * GitHub broker exists in vault mode), the sessions, and an agent feature stub whose
 * deferred Gateway restart records each request and whose agents `agents` names (the
 * applies of the Hermes ones recorded in `applied`, through its admission; `hermes`
 * switches Hermes on or off, `agentState.maintenance` refuses admission and
 * `agentState.recovery` names a pending update recovery). `feature: false` leaves the three
 * stores on disk only (the agent feature switched off); `seeded: false` writes no key.
 */
async function start(
  t,
  {
    mode = "vault",
    env = {},
    feature = true,
    seeded = true,
    production = false,
    agents = [],
  } = {},
) {
  const dataDir = dataFolder(t, "ap-svw-");
  const v = mode === "vault" ? await startTokenVault(t, vault, { env }) : null;
  const keyBackend = v
    ? Object.assign(createVaultBackend({ socket: v.agentSocket }), {
        enrollment: { socket: v.agentSocket, passwordlessSudo: false },
      })
    : createFileKeyBackend({ dataDir });
  const invalidated = [];
  const requests = [];
  const applied = [];
  const agentState = { hermes: true, maintenance: false, recovery: false };
  const log = collector();
  const connections = new ProviderConnections({ dataDir });
  const repositories = new RepositoryStore({ dataDir, home: dataDir });
  t.after(() => repositories.close());
  const ghDirectory = path.join(dataDir, "github-sessions");
  fs.mkdirSync(ghDirectory, { recursive: true });
  const services = {
    config: { dataDir },
    mutationBarrier: new MutationBarrier(),
    live: { invalidate: (name) => invalidated.push(name) },
    sshManagement: { store: { keyBackend } },
    providerConnections: connections,
    repositories,
    github: { directory: ghDirectory, sync: async () => {} },
    sessions: { list: async () => [] },
  };
  services.sshVault = await wireSshVault(
    { dataDir },
    { store: { keyBackend, keyStore: keys() } },
    () => services.live,
    { log, env },
  );
  const tokens = services.sshVault.tokenBackend;
  services.ticketStore = new TicketStore({ dataDir, tokens });
  const stores = openServiceStores(dataDir, { connections, production });
  if (seeded) seed(stores);
  if (feature) {
    stores.use(tokens);
    t.after(() => stores.close());
    services.assistantChannels = { store: stores.channels, nativeBots: stores.bots };
    services.assistantSpeech = stores.speech;
    services.assistantWebSearch = stores.webSearch;
    const runtime = { status: () => ({ availability: "ready" }) };
    attachAgentHosts(runtime, "hermes", { available: () => agentState.hermes });
    services.assistants = {
      runtime,
      store: { listAssistants: () => agents },
      config: { apply: async (id) => applied.push(id) },
      // As AssistantService.admit: refused while in maintenance.
      admit: async (operation) => {
        if (agentState.maintenance)
          throw Object.assign(Error("unavailable"), { status: 503 });
        return operation();
      },
    };
    services.assistantUpdates = {
      status: () => ({ recoveryRequired: agentState.recovery }),
    };
    services.assistantProviderSynchronization = {
      pending: { request: (reason) => requests.push(reason) },
    };
  } else stores.close();
  const brokerHome = fs.mkdtempSync("/tmp/apsvw-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  t.after(() => services.githubBroker?.close());
  const wire = (options = {}) =>
    wireVaultTokens(services, {
      ...options,
      log,
      brokerSeams: {
        home: brokerHome,
        directRequest: () => {
          throw new Error("the GitHub broker sends no request in this test");
        },
      },
    });
  // The three adapters as the start builds them (the stores on disk when switched off).
  const adapters = () =>
    tokenAdapters(services).filter((adapter) => KINDS.includes(adapter.kind));
  return {
    dataDir,
    v,
    services,
    tokens,
    stores: feature ? stores : null,
    invalidated,
    requests,
    applied,
    agentState,
    log,
    wire,
    adapters,
  };
}

const tokenFields = (read) => ({
  tokensInVault: read.tokensInVault,
  tokensNeedingAttention: read.tokensNeedingAttention,
  tokensLeftAsFiles: read.tokensLeftAsFiles,
  tokensFileReason: read.tokensFileReason,
});

async function plaintextCounts(adapters) {
  return Promise.all(adapters.map(async (adapter) => (await adapter.plaintext()).length));
}

async function markersOf(adapters) {
  return Promise.all(adapters.map((adapter) => adapter.markers()));
}

function noKeyBelow(dataDir, log, secrets = KEYS) {
  for (const { file, bytes } of filesBelow(dataDir))
    for (const secret of secrets) assert.ok(!bytes.includes(secret), file);
  for (const line of log.lines)
    for (const secret of KEYS) assert.ok(!line.includes(secret), line);
}

test("tokenAdapters answers six adapters in their order", async (t) => {
  const s = await start(t, { mode: "file" });
  assert.deepEqual(
    tokenAdapters(s.services).map((adapter) => adapter.kind),
    ["plane", "telegram-channel", "speech", "agent-telegram", "deepgram", "brave"],
  );
});

test("a start in vault mode moves the three keys and compiles the agents once", async (t) => {
  const s = await start(t);
  await s.wire();
  const adapters = s.adapters();
  assert.deepEqual(await plaintextCounts(adapters), [0, 0, 0]);
  const markers = await markersOf(adapters);
  assert.deepEqual(
    markers.map((refs) => refs.length),
    [1, 1, 1],
  );
  for (const [index, [ref]] of markers.entries())
    assert.equal(s.tokens.record(ref).kind, KINDS[index]);
  assert.equal(s.stores.bots.botMarker(BOT_ID), markers[0][0]);
  assert.deepEqual(s.requests, ["connection"]);
  // The service door is open on the broker, and the agent feature's readers find it.
  assert.ok(s.services.serviceAccess instanceof ServiceAccess);
  assert.equal(s.services.providerConnections.serviceAccess, s.services.serviceAccess);
  assert.equal(s.services.serviceAccess.available, true);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 3,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
  // Door values for Brave now, from the live store.
  const resolved = s.stores.webSearch.resolve();
  assert.equal(resolved.vault, true);
  assert.equal(new URL(resolved.baseUrl).port, String(s.services.githubBroker.port));
  noKeyBelow(s.dataDir, s.log);
  // The next start moves nothing; with the keys in the vault and the broker listening
  // it compiles once, as the broker's port may be new.
  s.requests.length = 0;
  await s.services.githubBroker.close();
  await s.wire();
  assert.deepEqual(s.requests, ["connection"]);
  assert.equal((await s.v.backend.list()).length, 3);
});

test("an agent update that needs recovery keeps bot tokens as files; Deepgram and Brave still move", async (t) => {
  const s = await start(t);
  s.services.assistantUpdates = { status: () => ({ recoveryRequired: true }) };
  await s.wire();
  const adapters = s.adapters();
  assert.deepEqual(await plaintextCounts(adapters), [1, 0, 0]);
  assert.equal(s.stores.bots.plaintextToken(AGENT), BOT_TOKEN);
  assert.deepEqual((await s.v.backend.list()).map((record) => record.kind).sort(), [
    "brave",
    "deepgram",
  ]);
  assert.deepEqual(s.requests, ["connection"]);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 2,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: "update-recovery",
  });
  assert.equal(s.log.lines.filter((line) => /recovery/.test(line)).length, 1);
  for (const line of s.log.lines)
    for (const secret of KEYS) assert.ok(!line.includes(secret), line);
});

test("a switched-off agent feature: the three databases on disk are moved all the same", async (t) => {
  const s = await start(t, { feature: false, production: true });
  const events = new EventEmitter();
  s.services.assistantFeature = { events };
  await s.wire();
  const adapters = s.adapters();
  assert.deepEqual(await plaintextCounts(adapters), [0, 0, 0]);
  const markers = await markersOf(adapters);
  for (const [index, [ref]] of markers.entries())
    assert.equal(s.tokens.record(ref).kind, KINDS[index]);
  noKeyBelow(s.dataDir, s.log);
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
  // Every call opened and closed its database.
  for (const file of [
    path.join(s.dataDir, "assistants", "channels.sqlite"),
    path.join(s.dataDir, "speech", "connections.sqlite"),
    path.join(s.dataDir, "assistants", "web-search.sqlite"),
  ])
    assert.equal(fs.existsSync(`${file}-wal`), false, `${file} has no open WAL`);
});

test("a protocol 5 vault leaves the three keys files with update-needed", async (t) => {
  const s = await start(t);
  // The daemon speaks protocol 9; the reply is read as a protocol 5 vault's.
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 5 };
  });
  keepAccessProtocol(t);
  await s.wire();
  const adapters = s.adapters();
  assert.deepEqual(await plaintextCounts(adapters), [1, 1, 1]);
  assert.deepEqual(await markersOf(adapters), [[], [], []]);
  assert.deepEqual(await s.v.backend.list(), []);
  assert.deepEqual(s.requests, []);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 3,
    tokensFileReason: "update-needed",
  });
  assert.equal(s.stores.speech.get().keyFileReason, "update-needed");
});

test("a start in file mode takes exported records back in as plaintext rows", async (t) => {
  const s = await start(t, { mode: "file" });
  const adapters = s.adapters();
  const folder = path.join(s.dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const adapter of adapters)
    for (const entry of await adapter.plaintext()) {
      const ref = randomUUID();
      assert.equal(await adapter.commit(entry.id, ref, entry.secret), true);
      const { id: _id, ...binding } = entry;
      fs.writeFileSync(
        path.join(folder, `${ref}.json`),
        JSON.stringify({ ref, kind: adapter.kind, ...binding }),
        { mode: 0o600 },
      );
    }
  assert.deepEqual(await plaintextCounts(adapters), [0, 0, 0]);
  await s.wire();
  assert.equal(fs.existsSync(path.join(s.dataDir, "vault-export")), false);
  assert.deepEqual(await markersOf(adapters), [[], [], []]);
  assert.equal(s.stores.bots.plaintextToken(AGENT), BOT_TOKEN);
  assert.equal(s.stores.speech.plaintextKey(), DEEPGRAM_KEY);
  assert.equal(s.stores.webSearch.braveKey(), BRAVE_KEY);
  assert.equal(s.services.serviceAccess, undefined);
});

test("a marker restored without its record reads as no key", async (t) => {
  const s = await start(t);
  await s.wire();
  // What a restore onto another vault finds: markers whose records this vault lacks.
  const other = createVaultTokenBackend({ socket: s.v.agentSocket, env: {} });
  for (const record of await other.list()) await other.remove(record.ref);
  await s.tokens.list();
  assert.deepEqual(s.stores.bots.compiled(), []);
  assert.equal(s.stores.speech.get().hasSecret, false);
  assert.equal(s.stores.speech.get().keyStorage, "missing");
  const search = s.stores.webSearch.get();
  assert.equal(search.ready, false);
  assert.equal(search.braveKeyStorage, "missing");
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 3,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
  // A change of the held refs reaches the bot's view too.
  s.invalidated.length = 0;
  await s.tokens.onChange();
  assert.ok(s.invalidated.includes("agent.senders"));
});

test("a broker that listens only on a later try refreshes the agents when a service key is a marker", async (t) => {
  const s = await start(t);
  // An earlier start moved the keys; this start finds them in the vault already.
  await s.wire();
  await s.services.githubBroker.close();
  s.requests.length = 0;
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
  assert.equal(s.services.githubBroker.port, null);
  assert.equal(s.services.serviceAccess.available, false);
  assert.equal(s.stores.webSearch.resolve().unavailable, true);
  assert.deepEqual(s.requests, []);
  listen();
  const deadline = Date.now() + 5000;
  while (!s.requests.length && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tries, 2);
  assert.deepEqual(s.requests, ["connection"]);
  assert.equal(s.services.serviceAccess.available, true);
  assert.equal(s.stores.webSearch.resolve().vault, true);
});

const HERMES = [
  { id: "h1", runtime: "hermes" },
  { id: "o1", runtime: "openclaw" },
];

const settled = () => new Promise((resolve) => setImmediate(resolve));

// Writes each service key the stores hold as plaintext to the export folder, as
// scripts/vault.mjs export leaves them, and marks the rows as in the vault.
async function exportServiceKeys(s) {
  const folder = path.join(s.dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const adapter of s.adapters())
    for (const entry of await adapter.plaintext()) {
      const ref = randomUUID();
      assert.equal(await adapter.commit(entry.id, ref, entry.secret), true);
      const { id: _id, ...binding } = entry;
      fs.writeFileSync(
        path.join(folder, `${ref}.json`),
        JSON.stringify({ ref, kind: adapter.kind, ...binding }),
        { mode: 0o600 },
      );
    }
}

test("a file-mode start that takes a service key back in refreshes the agents once", async (t) => {
  const s = await start(t, { mode: "file", agents: HERMES });
  // Nothing exported: nothing to refresh.
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, []);
  assert.deepEqual(s.applied, []);
  await exportServiceKeys(s);
  await s.wire();
  await settled();
  assert.equal(s.stores.speech.plaintextKey(), DEEPGRAM_KEY);
  // Once for the three keys: the Hermes homes compile the plaintext values again.
  assert.deepEqual(s.requests, ["connection"]);
  assert.deepEqual(s.applied, ["h1"]);
});

test("a vault-mode start whose broker gets a new port refreshes the agents once", async (t) => {
  const s = await start(t, { agents: HERMES });
  // The first start moves the keys: one refresh for the move.
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, ["connection"]);
  assert.deepEqual(s.applied, ["h1"]);
  const saved = s.services.githubBroker.port;
  await s.services.githubBroker.close();
  // Another process holds the saved port: the broker moves to a new one.
  const holder = net.createServer();
  await new Promise((resolve) => holder.listen(saved, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => holder.close(resolve)));
  s.requests.length = 0;
  s.applied.length = 0;
  await s.wire();
  await settled();
  assert.notEqual(s.services.githubBroker.port, saved);
  assert.deepEqual(s.requests, ["connection"]);
  assert.deepEqual(s.applied, ["h1"]);
  // The Brave door names the new port.
  assert.equal(
    new URL(s.stores.webSearch.resolve().baseUrl).port,
    String(s.services.githubBroker.port),
  );
});

test("a vault-mode start that moves keys onto a new broker port refreshes the agents once", async (t) => {
  const s = await start(t, { agents: HERMES, seeded: false });
  // A first start in vault mode with nothing to move saves the broker's port.
  await s.wire();
  await settled();
  assert.deepEqual(s.requests, []);
  const saved = s.services.githubBroker.port;
  await s.services.githubBroker.close();
  const holder = net.createServer();
  await new Promise((resolve) => holder.listen(saved, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => holder.close(resolve)));
  // Keys saved as files meanwhile: this start moves them and gets a new port.
  const files = openServiceStores(s.dataDir, {
    connections: s.services.providerConnections,
  });
  seed(files);
  files.close();
  await s.wire();
  await settled();
  assert.notEqual(s.services.githubBroker.port, saved);
  assert.deepEqual(s.requests, ["connection"]);
  assert.deepEqual(s.applied, ["h1"]);
});

test("a start's refresh applies only the Hermes agents that may run", async (t) => {
  const s = await start(t, { agents: HERMES });
  // The first start moves the keys: Hermes on and accepted, one apply per agent.
  await s.wire();
  await settled();
  assert.deepEqual(s.applied, ["h1"]);
  // Later starts with the keys held and the broker listening.
  for (const [name, change] of [
    ["Hermes switched off", { hermes: false }],
    ["maintenance", { maintenance: true }],
    ["an update recovery", { recovery: true }],
  ]) {
    await s.services.githubBroker.close();
    Object.assign(s.agentState, { hermes: true, maintenance: false, recovery: false });
    Object.assign(s.agentState, change);
    s.applied.length = 0;
    await s.wire();
    await settled();
    assert.deepEqual(s.applied, [], name);
  }
  await s.services.githubBroker.close();
  Object.assign(s.agentState, { hermes: true, maintenance: false, recovery: false });
  s.applied.length = 0;
  await s.wire();
  await settled();
  assert.deepEqual(s.applied, ["h1"]);
});

test("records no store names go with the reconciliation, per kind", async (t) => {
  const s = await start(t);
  // Records of an interrupted move or save: put, and no marker written.
  const bindings = [
    s.stores.bots.binding(),
    s.stores.speech.deepgramBinding(),
    s.stores.webSearch.braveBinding(),
  ];
  const strays = [];
  for (const binding of bindings)
    strays.push(await s.tokens.put(binding, ["stray", "record", binding.kind].join("-")));
  assert.equal((await s.v.backend.list()).length, 3);
  await s.wire();
  const records = await s.v.backend.list();
  for (const stray of strays)
    assert.equal(
      records.some((record) => record.ref === stray),
      false,
    );
  const named = (await markersOf(s.adapters())).flat();
  assert.deepEqual(records.map((record) => record.ref).sort(), [...named].sort());
  assert.deepEqual(records.map((record) => record.kind).sort(), [...KINDS].sort());

  // A store whose database does not exist keeps the records of its kind.
  const off = await start(t, { feature: false, seeded: false });
  fs.rmSync(path.join(off.dataDir, "assistants", "web-search.sqlite"));
  const brave = await off.tokens.put(
    {
      kind: "brave",
      origin: "https://api.search.brave.com",
      placement: { in: "header", name: "x-subscription-token", prefix: "" },
    },
    BRAVE_KEY,
  );
  const deepgram = await off.tokens.put(
    {
      kind: "deepgram",
      origin: "https://api.deepgram.com",
      placement: { in: "header", name: "authorization", prefix: "Token " },
    },
    DEEPGRAM_KEY,
  );
  assert.equal((await off.v.backend.list()).length, 2);
  await off.wire();
  const left = (await off.v.backend.list()).map((record) => record.ref);
  assert.ok(left.includes(brave));
  assert.equal(left.includes(deepgram), false);
});
