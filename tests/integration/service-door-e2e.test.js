// test-runner-timeout-ms: 120000
// The agents' service keys end to end in one process world: the stores hold vault
// markers, the OpenClaw and Hermes compilers write door values, and a request with
// those values goes to the GitHub broker's service door, through an in-process vault
// forwarder (scaled limits) to loopback fakes of the Telegram Bot API, Deepgram and
// Brave. The real keys exist only in the forwarder's records; the last test sweeps the
// data directory, the access tokens, both compiled configurations and every log line
// for them.
//
// Every socket is a temporary Unix socket or a loopback port; nothing touches the real
// home, an installed vault or a real upstream. The tests share the world and run in
// order: the outage, the removed record and the broker stop come last.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { NativeTelegramStore } from "../../server/features/assistant-channels/native-telegram-store.js";
import { ownBotRead } from "../../server/features/assistant-channels/telegram-senders-own.js";
import {
  readTelegramInputs,
  serviceDoor,
} from "../../server/features/assistant-channels/telegram-inputs.js";
import {
  desiredAgent,
  desiredState,
} from "../../server/features/assistants/agent-desired-state.js";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import { readHermesConfig } from "../../server/features/assistants/runtimes/hermes/hermes-config/home-merge.js";
import { hermesApplyWiring } from "../../server/features/assistants/runtimes/hermes/wiring.js";
import { compilerFor } from "../../server/features/assistants/runtimes/runtime-for.js";
import { ServiceAccess } from "../../server/features/assistants/service-access.js";
import { ServiceKeys } from "../../server/features/assistants/service-keys.js";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { createModelDoor } from "../../server/features/github-broker/model-door.js";
import { serviceDoorError } from "../../server/features/github-broker/service-door.js";
import {
  GATEWAY_HOLDER,
  agentHolder,
  sessionHolder,
} from "../../server/features/providers/model-access.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { createVaultFetch } from "../../server/features/ssh/vault-fetch.js";
import {
  forgetVaultAccess,
  vaultAccessFor,
} from "../../server/features/ssh/vault-access.js";
import { VaultTokenClient } from "../../server/features/ssh/vault-token-client.js";
import { createVaultWebSocket } from "../../server/features/ssh/vault-websocket.js";
import { privateDatabase } from "../../server/lib/private-database.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import {
  startFakeBotApi,
  startFakeBrave,
  startFakeDeepgram,
} from "../helpers/fake-service-upstreams.js";
import { goldenPaths, goldenScenarios } from "../helpers/openclaw-golden-scenarios.js";
import { collector, filesBelow } from "../helpers/token-store-seed.js";
import { startDestination, startForwarder } from "../helpers/vault-forwarder-fixture.js";

// --- The keys: word strings built at run time ----------------------------------------
const GATEWAY_BOT = 7000000001;
const AGENT_BOT = 7000000002;
const REAL_TOKEN = [GATEWAY_BOT, "word".repeat(8) + "abc"].join(":");
const AGENT_BOT_TOKEN = [AGENT_BOT, "pier".repeat(8) + "xyz"].join(":");
const REAL_DEEPGRAM_KEY = ["spoken", "words", "for", "the", "door"].join("-");
const REAL_BRAVE_KEY = ["searched", "words", "for", "the", "door"].join("-");
const MODEL_KEY = ["modelled", "words", "for", "the", "door", "test"].join("-");
const KEYS = [REAL_TOKEN, AGENT_BOT_TOKEN, REAL_DEEPGRAM_KEY, REAL_BRAVE_KEY, MODEL_KEY];

// A Telegram long poll of 45 s lasts 2 s here; POLL (120 s) lasts about 5.3 s, long
// enough for what a test does beside it on a loaded runner.
const SCALE = 2000 / 45;
const POLL = "getUpdates?timeout=120";
const POLL_MS = 120 * SCALE;
const BODY_BOUND = 1_048_576;
const limits = {
  ...forwarderLimits,
  // Above POLL_MS: a poll's head comes when the poll ends.
  headersMs: 8_000,
  kinds: {
    ...forwarderLimits.kinds,
    "agent-telegram": { maxRequests: 4, maxBodyBytes: BODY_BOUND },
  },
};
const BUSY = serviceDoorError(
  503,
  "overloaded_error",
  "AgentPier's service access is busy; retry shortly.",
);
const NO_VAULT = serviceDoorError(502, "api_error", "The key vault is not reachable.");
const MISSING = serviceDoorError(
  502,
  "api_error",
  "The key for this service is no longer in the key vault. Enter it again in AgentPier.",
);
const GRANT = serviceDoorError(
  403,
  "permission_error",
  "This agent may not use this service key.",
);
const TOO_LARGE = serviceDoorError(
  413,
  "request_too_large",
  "The request is too large for the key vault.",
);

// --- The world -------------------------------------------------------------------------
const cleanups = [];
const world = { after: (fn) => cleanups.push(fn) };
after(async () => {
  for (const fn of cleanups.reverse()) await fn();
});
// Filled by `before`.
const w = { compiled: [], doorSent: [], logs: {} };

/**
 * The vault's socket as AgentPier sees it: a Unix socket that passes every connection on
 * to the forwarder's and keeps what AgentPier sent. `stop()` is the vault gone (no
 * socket), `start()` the vault back.
 */
async function startVaultSocket(target, folder) {
  w.relayDir = folder;
  const socket = path.join(folder, "v.sock");
  const streams = [];
  const open = new Set();
  const server = net.createServer((client) => {
    const stream = [];
    streams.push(stream);
    const upstream = net.connect(target);
    open.add(client);
    open.add(upstream);
    // Each side's end reaches the other as it is: an answer is flushed before its close.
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
    client.on("data", (chunk) => stream.push(Buffer.from(chunk)));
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
  return { socket, streams, start, stop };
}

/**
 * The token backend over the vault's socket, as token-backend-vault.js offers it to the
 * stores and ServiceKeys: records go to the forwarder's management path, the held refs
 * are its last list.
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
      return { version: 6, forwarder: socket, tokens: null };
    },
    async put({ kind, origin, placement }, secret) {
      const ref = randomUUID();
      await client.put({ ref, kind, origin, placement, secret });
      (held ??= new Map()).set(ref, { ref, kind, origin, placement });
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
    access(ref) {
      const origin = () => held?.get(ref)?.origin ?? null;
      return {
        ref,
        fetchImpl: createVaultFetch({ socket, ref, origin }),
        connect: createVaultWebSocket({ socket, ref, origin }),
      };
    },
  };
  return backend;
}

// The Gateway's agent (OpenClaw) and the Hermes agent, each with its own bot.
const gatewayProfile = (fields = {}) => ({
  id: "a1",
  name: "Agent a1",
  runtimeAgentId: "ap-a1",
  revision: 1,
  capabilities: { memory: true, webSearch: true },
  ...fields,
});
const hermesProfile = (fields = {}) => ({
  id: "h1",
  name: "Hermes helper",
  runtime: "hermes",
  runtimeAgentId: "ap-h1",
  revision: 1,
  shell: "off",
  capabilities: { memory: true, webSearch: true, webFetch: true },
  ...fields,
});
const people = [{ id: "100", name: "Ada" }];

/** Saves an agent's bot with its token put into the vault first (withToken). */
function saveBot(assistantId, botId, token) {
  const current = w.bots.get(assistantId);
  return w.bots.withToken(assistantId, token, (vaultRef) =>
    w.bots.save(
      assistantId,
      {
        identity: { id: botId, username: `bot_${assistantId}_e2e`, token },
        people: current ? undefined : people,
        vaultRef,
      },
      current ? current.revision : null,
    ),
  );
}

// What TelegramSenders hands to ownBotRead for a Hermes agent.
const ownSenders = () => ({
  store: w.bots,
  speech: w.speech,
  warn: (line) => w.logs.service.warn(line),
  stdioAgents: () => new Set(),
  sshAgents: () => new Set(),
  assistants: { models: { serviceAccess: w.access } },
});

/**
 * Compiles both runtimes as their starts do: the Gateway's openclaw.json from the
 * stores' reads with its door (and grantCompiled on it), the Hermes agent's home from
 * ownBotRead and its web search input. Both are written below the data directory.
 */
async function compileAll({ hermes = hermesProfile() } = {}) {
  // OpenClaw: the golden Telegram door start with the live stores' door values.
  const door = serviceDoor(w.access, GATEWAY_HOLDER);
  const scenario = goldenScenarios["telegram-door"]();
  const searchPlugins = goldenScenarios["web-search-door"]().teams.webTools.searchPlugins;
  const teams = {
    ...scenario.teams,
    profiles: [gatewayProfile()],
    telegram: readTelegramInputs(w.bots, w.speech, { door }),
    webTools: {
      ...scenario.teams.webTools,
      search: w.webSearch.resolve(GATEWAY_HOLDER),
      searchPlugins,
    },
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
  w.access.grantCompiled(GATEWAY_HOLDER, config);
  const openclaw = `${JSON.stringify(config, null, 2)}\n`;
  fs.mkdirSync(path.dirname(w.openclawFile), { recursive: true });
  fs.writeFileSync(w.openclawFile, openclaw, { mode: 0o600 });
  w.compiled.push(openclaw);

  // Hermes: the agent's apply reads its bot and its web search for its own holder.
  const channelBot = ownBotRead(ownSenders(), hermes);
  const inputs = await hermesApplyWiring({
    bridge: {
      start: async () => null,
      assistants: { models: { serviceAccess: w.access } },
    },
    webTools: { webSearch: w.webSearch },
  }).hermesInputs(hermes);
  const home = compileHome(desiredAgent(hermes, { channelBot, optionConnections: [] }), {
    workspace: path.join(w.dataDir, "assistants", "workspaces", "ap-h1"),
    web: { ...inputs.web, ddgs: false },
    existing: w.hermesExisting,
  });
  for (const [name, text] of Object.entries(home.files)) {
    const file = path.join(w.hermesHome, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o600 });
    w.compiled.push(text);
  }
  w.hermesExisting = {
    "config.yaml": home.files["config.yaml"],
    ".env": home.files[".env"],
  };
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

// What each runtime calls the services with, read from its compiled configuration.
function doorValues({ config, home }) {
  const account = config.channels.telegram.accounts["ap-a1"];
  const deepgram = config.models.providers.deepgram;
  const brave = config.plugins.entries.brave.config.webSearch;
  const env = envOf(home.files[".env"]);
  const yaml = readHermesConfig(home.files["config.yaml"]);
  const plugin = home.files["plugins/agentpier-web/__init__.py"];
  return {
    gateway: {
      telegram: `${account.apiRoot}/bot${account.botToken}`,
      deepgram: { url: deepgram.baseUrl, token: deepgram.apiKey },
      brave: { url: brave.baseUrl, token: brave.apiKey },
    },
    agent: {
      telegram: `${yaml.platforms.telegram.extra.base_url}${env.TELEGRAM_BOT_TOKEN}`,
      telegramFile: `${yaml.platforms.telegram.extra.base_file_url}${env.TELEGRAM_BOT_TOKEN}`,
      deepgram: {
        url: yaml.stt["agentpier-deepgram"].base_url,
        token: env.AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY,
      },
      brave: {
        url: /^_BRAVE_URL = "(.*)"$/m.exec(plugin)?.[1],
        token: env.AUXILIARY_AGENTPIER_WEB_SEARCH_API_KEY,
      },
    },
  };
}

/** One request to a URL on the broker; recorded in `w.doorSent`. */
function call(url, { method = "GET", headers = {}, body } = {}) {
  const target = new URL(url);
  assert.equal(target.hostname, "127.0.0.1");
  const sent = { method, path: `${target.pathname}${target.search}`, headers };
  w.doorSent.push(sent);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: Number(target.port),
        method,
        path: sent.path,
        headers: {
          ...(body !== undefined && { "content-length": Buffer.byteLength(body) }),
          ...headers,
        },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode, headers: res.headers, text });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

// The vault frees a request place a moment after its socket closed: a "busy" answer
// right after an earlier test's requests is retried for up to 2 s.
async function settled(request) {
  const end = Date.now() + 2000;
  for (;;) {
    const answer = await request();
    if (answer.status !== 503 || Date.now() > end) return answer;
    await delay(50);
  }
}

const json = (answer) => JSON.parse(answer.text);
const isRefusal = (answer, refusal) => {
  assert.equal(answer.status, refusal.status, answer.text);
  assert.deepEqual(json(answer), JSON.parse(refusal.body));
};

// The service calls of one holder.
const telegram = (base, method, options) => call(`${base}/${method}`, options);
const deepgram = ({ url, token }) =>
  call(`${url}/listen?model=nova-3`, {
    method: "POST",
    headers: { authorization: `Token ${token}`, "content-type": "audio/ogg" },
    body: "ogg-bytes",
  });
const brave = ({ url, token }, route = "/res/v1/web/search?q=pier") =>
  call(`${url}${route}`, { headers: { "x-subscription-token": token } });

before(async () => {
  w.root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-sde2e-")));
  world.after(() => fs.rmSync(w.root, { recursive: true, force: true }));
  w.dataDir = path.join(w.root, "data");
  fs.mkdirSync(w.dataDir);
  w.openclawFile = path.join(w.dataDir, "assistants", "state", "openclaw.json");
  w.hermesHome = path.join(w.dataDir, "assistants", "hermes", "ap-h1", "home");
  w.hermesExisting = {};
  w.logs = { service: collector(), broker: collector() };

  // The fakes, the forwarder with scaled limits and the vault's socket before it.
  w.bot = await startFakeBotApi(world, { scale: SCALE });
  w.deepgram = await startFakeDeepgram(world);
  w.brave = await startFakeBrave(world);
  w.model = await startDestination(world, (_req, res) => res.end('{"ok":true}'));
  // The server's VaultAccess of the vault socket: it has seen protocol 10 and holds the
  // key the forwarder knows.
  const vaultFolder = fs.mkdtempSync("/tmp/apv-");
  world.after(() => fs.rmSync(vaultFolder, { recursive: true, force: true }));
  const vaultPath = path.join(vaultFolder, "v.sock");
  forgetVaultAccess(vaultPath);
  world.after(() => forgetVaultAccess(vaultPath));
  const access = vaultAccessFor(vaultPath, { dataDir: vaultFolder });
  access.observe({ version: 10, digestKnown: true });
  w.accessKey = access.key();
  w.forwarder = await startForwarder(world, { limits, accessKey: w.accessKey });
  w.vault = await startVaultSocket(w.forwarder.socket, vaultFolder);
  w.tokens = vaultBackend(w.vault.socket);
  await w.tokens.list();

  // The GitHub broker on the data directory, the service door and a model door with a
  // single place, which a long poll must not take.
  const brokerHome = fs.mkdtempSync("/tmp/apsde-");
  world.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  w.brokerHome = brokerHome;
  w.accessFile = path.join(w.dataDir, "github-broker", "access.json");
  w.accessTokens = new AccessTokens({ file: w.accessFile, log: w.logs.broker });
  w.broker = new GithubBroker({
    dataDir: w.dataDir,
    routes: new BrokerRoutes({
      accessTokens: w.accessTokens,
      githubTokens: { refs: () => null },
      repositories: {
        credential: () => {
          throw new Error("not found");
        },
        secret: () => null,
      },
    }),
    accessTokens: w.accessTokens,
    forwarderSocket: w.vault.socket,
    directRequest: () => {
      throw new Error("the GitHub broker sends no request in this test");
    },
    log: w.logs.broker,
    home: brokerHome,
  });
  world.after(() => w.broker.close());
  await w.broker.start();
  w.modelRef = await w.tokens.put(
    {
      kind: "model-key",
      origin: w.model.origin,
      placement: { in: "header", name: "authorization", prefix: "Bearer " },
    },
    MODEL_KEY,
  );
  w.broker.useModelDoor(
    createModelDoor({
      routes: {
        resolve: (token) => w.accessTokens.resolve(token),
        target: (name, slot) =>
          name === "c-or1" && slot === "main"
            ? { ref: w.modelRef, origin: w.model.origin, basePaths: ["/v1"] }
            : null,
      },
      forwarderSocket: w.vault.socket,
      log: w.logs.broker,
      limits: { maxPerHolder: 1, maxRequests: 1 },
    }),
  );
  // The Gateway runs a model connection beside its services.
  w.broker.issueToken(GATEWAY_HOLDER, { models: ["c-or1"] });

  // The three stores on the data directory, bound to the fakes.
  w.channels = new ChannelStore({
    dataDir: w.dataDir,
    tokens: w.tokens,
    apiRoot: w.bot.origin,
  });
  w.bots = new NativeTelegramStore({
    db: w.channels.db,
    root: w.channels.root,
    tokens: () => w.channels.tokens,
    apiRoot: w.bot.origin,
  });
  w.speech = new SpeechConnections({
    dataDir: w.dataDir,
    tokens: w.tokens,
    deepgramOrigin: w.deepgram.origin,
  });
  w.connections = {};
  w.webSearch = new WebSearchSettings({
    dataDir: w.dataDir,
    connections: w.connections,
    tokens: w.tokens,
    braveOrigin: w.brave.origin,
  });
  world.after(() => {
    w.channels.close();
    w.speech.close();
    w.webSearch.close();
  });
  const keys = new ServiceKeys({
    tokens: w.tokens,
    bots: () => w.bots,
    speech: () => w.speech,
    webSearch: () => w.webSearch,
  });
  w.access = new ServiceAccess({
    broker: w.broker,
    keys,
    accessTokens: w.accessTokens,
    forwarderSocket: w.vault.socket,
    log: w.logs.service,
  });
  w.connections.serviceAccess = w.access;

  // The keys, entered as the settings pages save them: into the vault, markers stored.
  await saveBot("a1", GATEWAY_BOT, REAL_TOKEN);
  await saveBot("h1", AGENT_BOT, AGENT_BOT_TOKEN);
  const speechInput = { revision: w.speech.get().revision, apiKey: REAL_DEEPGRAM_KEY };
  await w.speech.withKey(speechInput, (vaultRef) =>
    w.speech.save(speechInput, { vaultRef }),
  );
  const searchInput = {
    revision: w.webSearch.get().revision,
    provider: "brave",
    braveKey: REAL_BRAVE_KEY,
  };
  await w.webSearch.withBraveKey(searchInput, (vaultRef) =>
    w.webSearch.save(searchInput, { vaultRef }),
  );
  assert.equal(w.bots.get("a1").keyStorage, "vault");
  assert.equal(w.bots.get("h1").keyStorage, "vault");
  assert.equal(w.speech.get().keyStorage, "vault");
  assert.equal(w.webSearch.get().braveKeyStorage, "vault");
  assert.equal(w.bots.plaintextToken("a1"), null);
  assert.equal(w.speech.plaintextKey(), null);
  assert.equal(w.webSearch.braveKey(), undefined);

  w.first = await compileAll();
  w.values = doorValues(w.first);
  w.tokensOf = {
    gateway: w.accessTokens.token(GATEWAY_HOLDER),
    agent: w.accessTokens.token(agentHolder("h1")),
  };
});

// Every upstream request of the Bot API fake so far carries the bot's real token in
// its path, and nothing AgentPier sent the door or the vault's socket names a key.
function noKeyOnTheWay() {
  for (const sent of w.doorSent) {
    const text = JSON.stringify(sent);
    for (const key of KEYS) assert.equal(text.split(key).length, 1, sent.path);
  }
  for (const stream of w.vault.streams) {
    const text = Buffer.concat(stream).toString("latin1");
    // A key the stores put into the vault travels once, on its management path.
    if (/^PUT \/\.vault\/access\/[A-Za-z0-9_-]{43}\/tokens\//.test(text)) continue;
    for (const key of KEYS) assert.equal(text.split(key).length, 1);
  }
}

const botPaths = (from = 0) => w.bot.requests.slice(from).map((entry) => entry.path);

test("Telegram through the door: a long poll beside sends, the real token upstream only", async () => {
  const base = w.values.gateway.telegram;
  const from = w.bot.requests.length;
  const started = Date.now();
  let polled = null;
  const poll = settled(() => telegram(base, POLL)).then((answer) => {
    polled = { answer, ms: Date.now() - started };
    return polled;
  });
  const end = Date.now() + 3000;
  while (w.bot.pending < 1 && Date.now() < end) await delay(10);
  assert.equal(w.bot.pending, 1, "the poll reached the Bot API");
  const sends = await Promise.all(
    ["one", "two", "three"].map((text) =>
      telegram(base, "sendMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: 100, text }),
      }),
    ),
  );
  for (const answer of sends) {
    assert.equal(answer.status, 200, answer.text);
    assert.equal(json(answer).ok, true);
  }
  assert.equal(polled, null, "the long poll is still open while the sends answer");
  const { answer, ms } = await poll;
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual(json(answer), { ok: true, result: [] });
  assert.ok(ms >= POLL_MS - 100, `the poll waited its scaled timeout (${ms} ms)`);
  const paths = botPaths(from);
  assert.equal(paths.length, 4);
  for (const upstream of paths) assert.ok(upstream.startsWith(`/bot${REAL_TOKEN}/`));
  assert.equal(paths.filter((p) => p.endsWith("/sendMessage")).length, 3);
  noKeyOnTheWay();
});

test("Telegram: a /file/bot… download and an upload just under the body bound pass; one over it is 413", async () => {
  const base = w.values.gateway.telegram;
  const from = w.bot.requests.length;
  const file = await settled(() =>
    telegram(base, "getFile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file_id: "file-one" }),
    }),
  );
  assert.equal(file.status, 200, file.text);
  const filePath = json(file).result.file_path;
  // OpenClaw downloads at <apiRoot>/file/bot<token>/<path>.
  const account = w.first.config.channels.telegram.accounts["ap-a1"];
  const download = await settled(() =>
    call(`${account.apiRoot}/file/bot${account.botToken}/${filePath}`),
  );
  assert.equal(download.status, 200, download.text);
  assert.equal(Number(download.headers["content-length"]), 4096);
  assert.equal(w.bot.requests.at(-1).path, `/file/bot${REAL_TOKEN}/documents/file_1.pdf`);

  // A multipart upload of exactly `size` bytes.
  const upload = (size) => {
    const head = Buffer.from(
      '--edge\r\ncontent-disposition: form-data; name="chat_id"\r\n\r\n100\r\n' +
        '--edge\r\ncontent-disposition: form-data; name="document"; filename="a.bin"\r\n' +
        "content-type: application/octet-stream\r\n\r\n",
    );
    const tail = Buffer.from("\r\n--edge--\r\n");
    const body = Buffer.concat([
      head,
      Buffer.alloc(size - head.length - tail.length, 1),
      tail,
    ]);
    assert.equal(body.length, size);
    return () =>
      telegram(base, "sendDocument", {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=edge" },
        body,
      });
  };
  const under = await settled(upload(BODY_BOUND));
  assert.equal(under.status, 200, under.text);
  assert.equal(json(under).result.document.file_size, BODY_BOUND);
  assert.equal(w.bot.requests.at(-1).bodySize, BODY_BOUND);
  const seen = w.bot.requests.length;
  isRefusal(await settled(upload(BODY_BOUND + 1)), TOO_LARGE);
  assert.equal(w.bot.requests.length, seen, "the upload over the bound never left");
  for (const upstream of botPaths(from))
    assert.ok(
      upstream.startsWith(`/bot${REAL_TOKEN}/`) ||
        upstream.startsWith(`/file/bot${REAL_TOKEN}/`),
    );
  noKeyOnTheWay();
});

test("Telegram: a fifth request at once is 503 with the service body, and polls take no model door place", async () => {
  const base = w.values.gateway.telegram;
  const idle = w.bot.pending;
  assert.equal(idle, 0);
  // Four long polls fill the agent-telegram budget of the vault.
  const polls = [];
  for (let i = 0; i < 4; i += 1) {
    polls.push(settled(() => telegram(base, POLL)));
    const want = i + 1;
    const end = Date.now() + 3000;
    while (w.bot.pending < want && Date.now() < end) await delay(10);
    assert.equal(w.bot.pending, want, "each poll reached the Bot API");
  }
  const seen = w.bot.requests.length;
  const fifth = await telegram(base, "sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: 100, text: "five" }),
  });
  isRefusal(fifth, BUSY);
  assert.equal(fifth.headers["content-type"], "application/json");
  assert.equal(w.bot.requests.length, seen);
  // The model door has one place; the polls hold none of it.
  const model = await call(
    `http://127.0.0.1:${w.broker.port}/model/c-or1/main/v1/chat/completions`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${w.tokensOf.gateway}`,
        "content-type": "application/json",
      },
      body: "{}",
    },
  );
  assert.equal(model.status, 200, model.text);
  assert.equal(w.model.requests.at(-1).headers.authorization, `Bearer ${MODEL_KEY}`);
  assert.equal(w.bot.pending, 4, "the polls are still open");
  for (const answer of await Promise.all(polls)) assert.equal(answer.status, 200);
  noKeyOnTheWay();
});

test("Deepgram batch through the door for the Gateway holder and for an agent holder", async () => {
  for (const holder of ["gateway", "agent"]) {
    const from = w.deepgram.requests.length;
    const answer = await settled(() => deepgram(w.values[holder].deepgram));
    assert.equal(answer.status, 200, answer.text);
    assert.equal(
      json(answer).results.channels[0].alternatives[0].transcript,
      "Hallo Welt.",
    );
    const [upstream] = w.deepgram.requests.slice(from);
    assert.equal(upstream.method, "POST");
    assert.equal(upstream.path, "/v1/listen?model=nova-3");
    assert.equal(upstream.headers.authorization, `Token ${REAL_DEEPGRAM_KEY}`);
    assert.equal(upstream.bodySize, "ogg-bytes".length);
  }
  // The Gateway's and the agent's door tokens differ; both are the compiled values.
  assert.equal(w.values.gateway.deepgram.token, w.tokensOf.gateway);
  assert.equal(w.values.agent.deepgram.token, w.tokensOf.agent);
  assert.notEqual(w.tokensOf.gateway, w.tokensOf.agent);
  noKeyOnTheWay();
});

test("Brave through the door for both holder kinds; /res/v1/llm/context passes", async () => {
  for (const holder of ["gateway", "agent"]) {
    const from = w.brave.requests.length;
    const search = await settled(() => brave(w.values[holder].brave));
    assert.equal(search.status, 200, search.text);
    assert.equal(json(search).web.results.length, 2);
    const context = await settled(() =>
      brave(w.values[holder].brave, "/res/v1/llm/context?q=pier"),
    );
    assert.equal(context.status, 200, context.text);
    const upstream = w.brave.requests.slice(from);
    assert.deepEqual(
      upstream.map((entry) => entry.path),
      ["/res/v1/web/search?q=pier", "/res/v1/llm/context?q=pier"],
    );
    for (const entry of upstream)
      assert.equal(entry.headers["x-subscription-token"], REAL_BRAVE_KEY);
  }
  noKeyOnTheWay();
});

test("a control header a holder sends is dropped by the door: the upstream never sees it", async () => {
  // Shaped like a keyed control value: a key, then a ref.
  const forged = `${randomBytes(32).toString("base64url")},${randomUUID()}`;
  const from = w.brave.requests.length;
  const { url, token } = w.values.gateway.brave;
  const answer = await settled(() =>
    call(`${url}/res/v1/web/search?q=pier`, {
      headers: { "x-subscription-token": token, "AgentPier-Vault-Token": forged },
    }),
  );
  assert.equal(answer.status, 200, answer.text);
  const [entry] = w.brave.requests.slice(from);
  assert.equal(entry.headers["agentpier-vault-token"], undefined);
  assert.equal(entry.headers["x-subscription-token"], REAL_BRAVE_KEY);
  const seen = JSON.stringify(entry);
  assert.equal(seen.includes(forged.split(",")[0]), false);
  assert.equal(seen.includes(w.accessKey), false);
  // The vault got the server's own control value, never the forged one.
  const vaultText = w.vault.streams.map((s) => Buffer.concat(s).toString("latin1"));
  assert.equal(
    vaultText.some((text) => text.includes(forged.split(",")[0])),
    false,
  );
});

test("a holder without the grant is refused: another agent's bot, a session's token", async () => {
  const counts = () => [
    w.bot.requests.length,
    w.deepgram.requests.length,
    w.brave.requests.length,
  ];
  const earlier = counts();
  const door = `http://127.0.0.1:${w.broker.port}/svc`;
  // Each holder with the other's bot id.
  isRefusal(
    await call(`${door}/telegram/bot${GATEWAY_BOT}:${w.tokensOf.agent}/getMe`),
    GRANT,
  );
  isRefusal(
    await call(`${door}/telegram/bot${AGENT_BOT}:${w.tokensOf.gateway}/getMe`),
    GRANT,
  );
  // A session's model door token reaches no service.
  const session = w.broker.issueToken(sessionHolder("s1"), { models: ["c-or1"] });
  isRefusal(await call(`${door}/telegram/bot${GATEWAY_BOT}:${session}/getMe`), GRANT);
  isRefusal(await deepgram({ url: `${door}/deepgram/v1`, token: session }), GRANT);
  isRefusal(await brave({ url: `${door}/brave`, token: session }), GRANT);
  assert.deepEqual(counts(), earlier);

  // The agent turns ineligible (shell on): its next apply drops its bot and Deepgram,
  // and its old door token is refused for them; its web search stays.
  await compileAll({ hermes: hermesProfile({ shell: "approval" }) });
  assert.deepEqual(w.accessTokens.resolve(w.tokensOf.agent).grants.services, ["brave"]);
  assert.equal(w.accessTokens.token(agentHolder("h1")), w.tokensOf.agent);
  isRefusal(await telegram(w.values.agent.telegram, "getMe"), GRANT);
  isRefusal(await deepgram(w.values.agent.deepgram), GRANT);
  assert.deepEqual(counts(), earlier);
  assert.equal((await settled(() => brave(w.values.agent.brave))).status, 200);
  // Eligible again: the next apply grants the bot back.
  await compileAll();
  assert.equal(
    (await settled(() => telegram(w.values.agent.telegram, "getMe"))).status,
    200,
  );
  assert.equal(w.bot.requests.at(-1).path, `/bot${AGENT_BOT_TOKEN}/getMe`);
  noKeyOnTheWay();
});

const python = spawnSync("python3", ["--version"]).status === 0 ? "python3" : null;

// Runs the Hermes web plugin's Brave backend (standard library only) against the door
// with the agent's .env key; answers what it printed.
function runBravePlugin(home) {
  const folder = fs.mkdtempSync(path.join(w.root, "py-"));
  fs.mkdirSync(path.join(folder, "agent"));
  fs.writeFileSync(path.join(folder, "agent", "__init__.py"), "");
  fs.writeFileSync(
    path.join(folder, "agent", "web_search_provider.py"),
    "class WebSearchProvider:\n    pass\n",
  );
  fs.mkdirSync(path.join(folder, "agentpier_web"));
  fs.writeFileSync(
    path.join(folder, "agentpier_web", "__init__.py"),
    home.files["plugins/agentpier-web/__init__.py"],
  );
  const runner = [
    "import json, sys",
    "sys.path.insert(0, sys.argv[1])",
    "import agentpier_web",
    "found = []",
    "class Ctx:",
    "    def register_web_search_provider(self, provider):",
    "        found.append(provider)",
    "agentpier_web.register(Ctx())",
    "brave = [p for p in found if p.name == 'agentpier-brave'][0]",
    "print(json.dumps({'names': [p.name for p in found], 'result': brave.search('pier', 2)}))",
  ].join("\n");
  const env = envOf(home.files[".env"]);
  return new Promise((resolve, reject) =>
    execFile(
      python,
      ["-I", "-c", runner, folder],
      {
        timeout: 20_000,
        env: {
          PATH: process.env.PATH,
          // No proxy of the host's: the door is on loopback.
          no_proxy: "127.0.0.1",
          AUXILIARY_AGENTPIER_WEB_SEARCH_API_KEY:
            env.AUXILIARY_AGENTPIER_WEB_SEARCH_API_KEY,
        },
      },
      (error, stdout) => (error ? reject(error) : resolve(JSON.parse(stdout))),
    ),
  );
}

test("what the compilers write reaches the fakes", async (t) => {
  const { gateway, agent } = w.values;
  const port = String(w.broker.port);
  // Door values, never keys: loopback door URLs and each holder's own token.
  for (const url of [
    gateway.telegram,
    gateway.deepgram.url,
    gateway.brave.url,
    agent.telegram,
    agent.deepgram.url,
    agent.brave.url,
  ]) {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, "127.0.0.1");
    assert.equal(parsed.port, port);
    assert.ok(parsed.pathname.startsWith("/svc/"));
  }
  assert.equal(gateway.telegram.split(":").at(-1), w.tokensOf.gateway);
  assert.equal(agent.telegram.split(":").at(-1), w.tokensOf.agent);
  assert.equal(gateway.brave.token, w.tokensOf.gateway);
  assert.equal(agent.brave.token, w.tokensOf.agent);
  // The Gateway is granted exactly what its file compiles; the Hermes agent its bot,
  // Deepgram and Brave.
  assert.deepEqual(w.accessTokens.resolve(w.tokensOf.gateway).grants, {
    models: ["c-or1"],
    services: ["brave", "deepgram", `t-${GATEWAY_BOT}`],
  });
  assert.deepEqual(w.accessTokens.resolve(w.tokensOf.agent).grants, {
    models: [],
    services: ["brave", "deepgram", `t-${AGENT_BOT}`],
  });

  // OpenClaw: accounts[id].apiRoot + "/bot" + botToken + "/getMe".
  const getMe = await settled(() => telegram(gateway.telegram, "getMe"));
  assert.equal(getMe.status, 200, getMe.text);
  assert.equal(json(getMe).result.id, GATEWAY_BOT);
  assert.equal(w.bot.requests.at(-1).path, `/bot${REAL_TOKEN}/getMe`);
  // Hermes: extra.base_url + the .env token, and base_file_url for a download.
  const agentMe = await settled(() => telegram(agent.telegram, "getMe"));
  assert.equal(agentMe.status, 200, agentMe.text);
  assert.equal(json(agentMe).result.id, AGENT_BOT);
  assert.equal(w.bot.requests.at(-1).path, `/bot${AGENT_BOT_TOKEN}/getMe`);
  const agentFile = await settled(() => call(`${agent.telegramFile}/documents/f.pdf`));
  assert.equal(agentFile.status, 200);
  assert.equal(w.bot.requests.at(-1).path, `/file/bot${AGENT_BOT_TOKEN}/documents/f.pdf`);
  for (const holder of [gateway, agent]) {
    assert.equal((await settled(() => deepgram(holder.deepgram))).status, 200);
    assert.equal(
      w.deepgram.requests.at(-1).headers.authorization,
      `Token ${REAL_DEEPGRAM_KEY}`,
    );
    assert.equal((await settled(() => brave(holder.brave))).status, 200);
    assert.equal(w.brave.requests.at(-1).headers["x-subscription-token"], REAL_BRAVE_KEY);
  }
  noKeyOnTheWay();

  await t.test(
    "the Hermes Brave backend itself, run by python3",
    { skip: !python && "python3 is not installed" },
    async () => {
      const from = w.brave.requests.length;
      const printed = await runBravePlugin(w.first.home);
      // In door mode Perplexity is not registered: the door token never goes there.
      assert.deepEqual(
        printed.names.sort(),
        ["agentpier-brave", "agentpier-fetch"].sort(),
      );
      assert.equal(printed.result.success, true, JSON.stringify(printed.result));
      assert.equal(printed.result.data.web.length, 2);
      const [upstream] = w.brave.requests.slice(from);
      assert.equal(new URL(upstream.path, "http://x").pathname, "/res/v1/web/search");
      assert.equal(upstream.headers["x-subscription-token"], REAL_BRAVE_KEY);
    },
  );
});

test("the vault stopped: the door answers 502 not reachable and nothing falls back", async () => {
  const counts = () => [
    w.bot.requests.length,
    w.deepgram.requests.length,
    w.brave.requests.length,
  ];
  const earlier = counts();
  await w.vault.stop();
  try {
    for (const holder of ["gateway", "agent"]) {
      const values = w.values[holder];
      isRefusal(await telegram(values.telegram, "getMe"), NO_VAULT);
      isRefusal(await deepgram(values.deepgram), NO_VAULT);
      isRefusal(await brave(values.brave), NO_VAULT);
    }
    assert.deepEqual(counts(), earlier, "no request reached a service");
    // The stores keep their markers; nothing turned into a key on disk or in a compile.
    assert.equal(w.bots.plaintextToken("a1"), null);
    assert.equal(w.speech.plaintextKey(), null);
    assert.equal(w.webSearch.braveKey(), undefined);
    const outage = await compileAll();
    assert.deepEqual(doorValues(outage), w.values);
  } finally {
    await w.vault.start();
  }
  assert.equal(
    (await settled(() => telegram(w.values.gateway.telegram, "getMe"))).status,
    200,
  );
  noKeyOnTheWay();
});

test("a record removed from the vault: 502 with the re-enter text; entering the key again repairs it", async () => {
  const base = w.values.gateway.telegram;
  const seen = w.bot.requests.length;
  // Removed behind AgentPier's back (a restore onto another vault): the forwarder knows
  // no such record.
  const old = w.bots.marker("a1");
  await new VaultTokenClient({ socket: w.vault.socket }).remove(old);
  isRefusal(await telegram(base, "getMe"), MISSING);
  // Once AgentPier has listed the vault, the door says the same before forwarding.
  await w.tokens.list();
  assert.equal(w.tokens.holds(old), false);
  isRefusal(await telegram(base, "getMe"), MISSING);
  assert.equal(w.bot.requests.length, seen);
  assert.equal(w.bots.get("a1").keyStorage, "missing");
  // The Gateway compiles no bot without its record.
  const gone = await compileAll();
  assert.equal(gone.config.channels?.telegram?.accounts?.["ap-a1"], undefined);

  // The owner enters the token again: a new record, the same door values.
  await saveBot("a1", GATEWAY_BOT, REAL_TOKEN);
  assert.notEqual(w.bots.marker("a1"), old);
  assert.equal(w.bots.get("a1").keyStorage, "vault");
  const back = await compileAll();
  assert.deepEqual(doorValues(back), w.values);
  const me = await settled(() => telegram(base, "getMe"));
  assert.equal(me.status, 200, me.text);
  assert.equal(w.bot.requests.at(-1).path, `/bot${REAL_TOKEN}/getMe`);
  noKeyOnTheWay();
});

test("the broker not listening: nothing is compiled for the three services", async () => {
  await w.broker.close();
  assert.equal(w.access.available, false);
  assert.equal(serviceDoor(w.access, GATEWAY_HOLDER), null);
  const { config, home } = await compileAll();
  // OpenClaw: no bot in the vault, no Deepgram provider, no Brave key.
  assert.equal(config.channels?.telegram?.accounts?.["ap-a1"], undefined);
  assert.equal(config.models?.providers?.deepgram, undefined);
  assert.equal(config.plugins?.entries?.brave?.config?.webSearch?.apiKey, undefined);
  // Hermes: no bot token, no Deepgram key, no Brave backend or key.
  const env = envOf(home.files[".env"]);
  assert.equal(env.TELEGRAM_BOT_TOKEN, undefined);
  assert.equal(env.AUXILIARY_AGENTPIER_DEEPGRAM_API_KEY, undefined);
  assert.equal(env.AUXILIARY_AGENTPIER_WEB_SEARCH_API_KEY, undefined);
  assert.equal(
    readHermesConfig(home.files["config.yaml"]).platforms?.telegram,
    undefined,
  );
  assert.doesNotMatch(
    home.files["plugins/agentpier-web/__init__.py"] ?? "",
    /_BRAVE_URL/,
  );
  // Nobody holds a service grant any more; the Gateway keeps its model.
  assert.deepEqual(w.accessTokens.resolve(w.tokensOf.gateway).grants, {
    models: ["c-or1"],
  });
  assert.deepEqual(w.accessTokens.resolve(w.tokensOf.agent).grants, { models: [] });
});

/** Where any of `secrets` (as it is, URL-encoded or base64) appears below `folder`. */
function sweep(folder, secrets) {
  const found = [];
  for (const { file, bytes } of filesBelow(folder))
    for (const secret of secrets)
      for (const form of encodings(secret))
        if (bytes.includes(form)) found.push({ file, secret });
  return found;
}
const encodings = (secret) => [
  ...new Set([
    secret,
    encodeURIComponent(secret),
    Buffer.from(secret).toString("base64"),
  ]),
];

test("sweep: the data directory, access.json, both compiled configurations and every log line hold none of the three keys", () => {
  // The sweep finds what is there: a planted string written by a real INSERT into a
  // scratch database opened as the stores open theirs, in its -wal while it is open
  // and in the database file once it is closed.
  const scratch = fs.mkdtempSync(path.join(w.root, "scratch-"));
  const planted = ["planted", "words", "for", "the", "sweep"].join("-");
  const db = privateDatabase(scratch, "planted.sqlite");
  db.exec("CREATE TABLE credentials(id INTEGER PRIMARY KEY, secret TEXT NOT NULL)");
  db.prepare("INSERT INTO credentials VALUES (1, ?)").run(planted);
  const file = path.join(scratch, "planted.sqlite");
  assert.deepEqual(sweep(scratch, [planted]), [{ file: `${file}-wal`, secret: planted }]);
  db.close();
  assert.deepEqual(sweep(scratch, [planted]), [{ file, secret: planted }]);
  fs.rmSync(scratch, { recursive: true, force: true });

  // The data directory: the three SQLite databases with their -wal files, access.json,
  // the broker's state, openclaw.json and the Hermes home.
  const files = filesBelow(w.dataDir).map(({ file }) => path.relative(w.dataDir, file));
  for (const expected of [
    "assistants/channels.sqlite",
    "assistants/web-search.sqlite",
    "speech/connections.sqlite",
    "github-broker/access.json",
    "assistants/state/openclaw.json",
    "assistants/hermes/ap-h1/home/.env",
    "assistants/hermes/ap-h1/home/config.yaml",
  ])
    assert.ok(files.includes(expected), `${expected} is swept`);
  assert.ok(
    files.some((file) => file.endsWith("-wal")),
    "a -wal file is swept",
  );
  assert.deepEqual(sweep(w.dataDir, KEYS), []);
  // The rest of the world AgentPier writes to: the root outside data/ (the Python
  // check's folder), the broker's home and the vault socket relay's folder.
  for (const folder of [w.root, w.brokerHome, w.relayDir])
    assert.deepEqual(sweep(folder, KEYS), [], folder);
  const access = fs.readFileSync(w.accessFile);
  for (const key of KEYS) assert.equal(access.includes(key), false);

  // Every compiled configuration, the outage's and the broker stop's included.
  assert.ok(w.compiled.length >= 10);
  for (const text of w.compiled)
    for (const key of KEYS)
      for (const form of encodings(key)) assert.equal(text.includes(form), false);

  // Every log line: the service door's, the broker's, the forwarder's and its audit.
  const lines = [
    ...w.logs.service.lines,
    ...w.logs.broker.lines,
    ...w.forwarder.logLines,
    ...w.forwarder.auditLines().map((line) => JSON.stringify(line)),
  ];
  assert.ok(w.logs.service.lines.length > 0, "the door logged its refusals");
  assert.ok(w.forwarder.auditLines().length > 0, "the vault audited its forwards");
  for (const line of lines)
    for (const key of KEYS)
      for (const form of encodings(key)) assert.equal(line.includes(form), false, line);
});
