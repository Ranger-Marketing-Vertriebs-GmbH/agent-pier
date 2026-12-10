import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import {
  createFileTokenBackend,
  createTokenBackend,
  ownNetworkSettings,
} from "../../server/features/ssh/token-backend.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { VaultTokenClient } from "../../server/features/ssh/vault-token-client.js";
import { NativeTelegramStore } from "../../server/features/assistant-channels/native-telegram-store.js";
import {
  AGENT_TELEGRAM_KIND,
  SERVICE_KEY_KINDS,
  VAULT_TOKEN_HEADER,
  VAULT_TOKEN_PLACEHOLDER,
  forwarderSocketFor,
  validRef,
  validSecret,
} from "../../server/features/ssh/vault-token-wire.js";
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";
import {
  forwarderRequest,
  startDestination,
  startForwarder,
} from "../helpers/vault-forwarder-fixture.js";

const base = fs.mkdtempSync("/tmp/apv-");
after(() => fs.rmSync(base, { recursive: true, force: true }));

const binding = {
  kind: "plane",
  origin: "https://plane.example",
  placement: { in: "header", name: "x-api-key", prefix: "" },
};

const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};

// A stub agent socket answering every request with `reply` (or `reply(socket)`).
async function stubVault(reply, { name = "501-a.sock" } = {}) {
  const dir = fs.mkdtempSync(path.join(base, "s-"));
  const socket = path.join(dir, name);
  if (typeof reply === "function") reply = reply(socket);
  const server = net.createServer((connection) => {
    const reader = new AgentFrameReader({ maxMessage: 1 << 20 });
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      for (const _frame of reader.push(chunk)) connection.write(encodeFrame(reply));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  after(() => server.close());
  return socket;
}

const versionReply = (...fields) =>
  Buffer.concat([
    Buffer.from([agentMessage.EXTENSION_RESPONSE]),
    ...fields.map((field) =>
      typeof field === "number" ? u32(field) : wireString(field),
    ),
  ]);

test("the file backend keeps every token with its store", async () => {
  const backend = createFileTokenBackend();
  assert.equal(backend.mode, "file");
  assert.equal(backend.fileReason, null);
  assert.equal(backend.fileReasonFor("github"), null);
  assert.deepEqual(await backend.probe(), { version: 0, forwarder: null, tokens: null });
  assert.equal(await backend.put(binding, "s"), null);
  const ref = randomUUID();
  assert.equal(backend.holds(ref), false);
  assert.equal(await backend.remove(ref), undefined);
  assert.deepEqual(await backend.list(), []);
  assert.throws(() => backend.access(ref), TypeError);
});

test("createTokenBackend follows the key backend's mode", () => {
  assert.equal(createTokenBackend({ keyBackend: null }).mode, "file");
  assert.equal(
    createTokenBackend({ keyBackend: { mode: "file", agentSocket: null } }).mode,
    "file",
  );
  const vault = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket: path.join(base, "501-a.sock") },
    env: {},
  });
  assert.equal(vault.mode, "vault");
  assert.equal(vault.fileReason, null);
  // Nothing asked yet: whether the vault holds a ref is unknown.
  assert.equal(vault.holds(randomUUID()), null);
});

test("ownNetworkSettings sees a proxy and each CA variable", () => {
  assert.equal(ownNetworkSettings({}), false);
  assert.equal(ownNetworkSettings({ HTTPS_PROXY: "http://p" }), true);
  assert.equal(ownNetworkSettings({ http_proxy: "http://p" }), true);
  assert.equal(ownNetworkSettings({ NODE_EXTRA_CA_CERTS: "/x" }), true);
  assert.equal(ownNetworkSettings({ SSL_CERT_FILE: "/x" }), true);
  assert.equal(ownNetworkSettings({ SSL_CERT_DIR: "/x" }), true);
  assert.equal(ownNetworkSettings({ NO_PROXY: "x" }), false);
  assert.equal(ownNetworkSettings({ SSL_CERT_DIR: "" }), false);
});

test("versionInfo reads a protocol 2 reply without forwarder fields", async () => {
  const two = await stubVault(versionReply(2, "", "", 0));
  assert.deepEqual(await new VaultClient({ socket: two }).versionInfo(), {
    version: 2,
    relaySocket: null,
    relayHostKey: null,
    passwords: 0,
    forwarderSocket: null,
    tokens: null,
    mailSocket: null,
    mailPasswords: null,
    digestKnown: null,
  });
  const empty = await stubVault(versionReply(3, "", "", 1, "", 0));
  assert.deepEqual(await new VaultClient({ socket: empty }).versionInfo(), {
    version: 3,
    relaySocket: null,
    relayHostKey: null,
    passwords: 1,
    forwarderSocket: null,
    tokens: 0,
    mailSocket: null,
    mailPasswords: null,
    digestKnown: null,
  });
  const served = await stubVault(versionReply(3, "", "", 1, "/run/v/501-a.http.sock", 7));
  const info = await new VaultClient({ socket: served }).versionInfo();
  assert.equal(info.forwarderSocket, "/run/v/501-a.http.sock");
  assert.equal(info.tokens, 7);
  // A reply that names a forwarder socket but ends before the token count is refused.
  const cut = await stubVault(versionReply(3, "", "", 1, "/run/v/501-a.http.sock"));
  await assert.rejects(new VaultClient({ socket: cut }).versionInfo(), {
    code: "SSH_VAULT_REFUSED",
  });
});

test("versionInfo reads a protocol 8 reply without mail fields", async () => {
  // A protocol 8 reply ends after the token count.
  const eight = await stubVault(versionReply(8, "", "", 2, "/run/v/501-a.http.sock", 4));
  assert.deepEqual(await new VaultClient({ socket: eight }).versionInfo(), {
    version: 8,
    relaySocket: null,
    relayHostKey: null,
    passwords: 2,
    forwarderSocket: "/run/v/501-a.http.sock",
    tokens: 4,
    mailSocket: null,
    mailPasswords: null,
    digestKnown: null,
  });
});

test("a protocol 2 vault keeps new tokens with their stores and says why", async () => {
  const socket = await stubVault(versionReply(2, "", "", 0));
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket: socket },
  });
  const observed = [];
  backend.onReachability = (reachable) => observed.push(reachable);
  assert.deepEqual(await backend.probe(), { version: 2, forwarder: null, tokens: null });
  assert.equal(backend.fileReason, "update-needed");
  assert.equal(backend.fileReasonFor("plane"), "update-needed");
  assert.equal(backend.fileReasonFor("github"), "update-needed");
  assert.equal(await backend.put(binding, "made-up"), null);
  assert.equal(backend.holds(randomUUID()), null);
  // The vault answers: list and remove have nothing to do and report it reachable.
  assert.deepEqual(await backend.list(), []);
  assert.equal(await backend.remove(randomUUID()), undefined);
  assert.equal(backend.holds(randomUUID()), null);
  assert.deepEqual(observed, [true, true, true, true]);
  // A marker's request finds no forwarder: that is the update, not an outage.
  await assert.rejects(
    backend.access(randomUUID()).fetchImpl("https://plane.example/x"),
    { code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.deepEqual(observed, [true, true, true, true]);
});

test("an agent socket without a forwarder path is a set-up problem, not an outage", async () => {
  // forwarderSocketFor answers null for a socket that does not end in .sock.
  const socket = await stubVault(versionReply(3, "", "", 0, "", 0), { name: "agent" });
  assert.equal(forwarderSocketFor(socket), null);
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket: socket },
    env: {},
  });
  const observed = [];
  backend.onReachability = (reachable) => observed.push(reachable);
  assert.deepEqual(await backend.probe(), { version: 3, forwarder: null, tokens: 0 });
  assert.equal(backend.fileReason, "no-forwarder");
  // Protocol 3 is too old for github tokens before the forwarder counts.
  assert.equal(backend.fileReasonFor("github"), "update-needed");
  assert.deepEqual(await backend.list(), []);
  assert.equal(await backend.remove(randomUUID()), undefined);
  assert.equal(await backend.put(binding, "made-up"), null);
  assert.deepEqual(observed, [true, true, true, true]);
});

// A vault of `version` (3 by default) whose forwarder answers the first list only after
// `delayMs`, with the records as they were when that list arrived.
async function slowListVault(t, delayMs, version = 3) {
  const agentSocket = await stubVault((socket) =>
    versionReply(version, "", "", 0, forwarderSocketFor(socket), 0),
  );
  const records = new Map();
  let delayed = false;
  const server = http.createServer((req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
      res.end(value === undefined ? undefined : JSON.stringify(value));
    };
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const ref = req.url.slice("/.vault/tokens/".length);
      if (req.method === "GET") {
        const snapshot = { tokens: [...records.values()] };
        const wait = delayed ? 0 : delayMs;
        delayed = true;
        return setTimeout(() => reply(200, snapshot), wait);
      }
      if (req.method === "PUT") {
        const { kind, origin, placement } = JSON.parse(Buffer.concat(chunks));
        records.set(ref, { ref, kind, origin, placement });
        return reply(201, { result: "stored" });
      }
      records.delete(ref);
      reply(204);
    });
  });
  await new Promise((resolve) => server.listen(forwarderSocketFor(agentSocket), resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { agentSocket, records };
}

test("a list answered late never undoes a later put", async (t) => {
  const { agentSocket } = await slowListVault(t, 150);
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket },
    env: {},
  });
  const listed = backend.list();
  const ref = await backend.put(binding, "made-up");
  await listed;
  assert.equal(backend.holds(ref), true);
});

test("a list answered late never brings back a removed ref", async (t) => {
  const { agentSocket, records } = await slowListVault(t, 150);
  const ref = randomUUID();
  records.set(ref, { ref, ...binding });
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket },
    env: {},
  });
  const listed = backend.list();
  await backend.remove(ref);
  await listed;
  assert.equal(records.has(ref), false);
  assert.equal(backend.holds(ref), false);
});

const serviceBinding = (kind) => ({
  kind,
  origin: "https://service.example",
  placement: { in: "header", name: "x-subscription-token", prefix: "" },
});

test("a protocol 5 vault leaves the three service kinds files with update-needed", async (t) => {
  const { agentSocket, records } = await slowListVault(t, 0, 5);
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket },
    env: {},
  });
  assert.equal((await backend.probe()).version, 5);
  for (const kind of SERVICE_KEY_KINDS) {
    assert.equal(backend.fileReasonFor(kind), "update-needed");
    assert.equal(await backend.put(serviceBinding(kind), "eight888"), null);
  }
  assert.equal(backend.fileReasonFor("plane"), null);
  assert.equal(backend.fileReasonFor("model-key"), null);
  assert.equal(records.size, 0);
});

test("a protocol 6 vault takes them", async (t) => {
  const { agentSocket, records } = await slowListVault(t, 0, 6);
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket },
    env: {},
  });
  assert.equal((await backend.probe()).version, 6);
  for (const kind of SERVICE_KEY_KINDS) {
    assert.equal(backend.fileReasonFor(kind), null);
    const ref = await backend.put(serviceBinding(kind), "eight888");
    assert.ok(validRef(ref));
    assert.equal(records.get(ref).kind, kind);
    // A key shorter than 8 characters stays with its store.
    assert.equal(await backend.put(serviceBinding(kind), "seven77"), null);
  }
  assert.equal(records.size, SERVICE_KEY_KINDS.length);
});

test("the token client maps the forwarder's answers", async (t) => {
  const f = await startForwarder(t, { maxTokens: 1 });
  const client = new VaultTokenClient({ socket: f.socket });
  const ref = randomUUID();
  const record = { ref, ...binding, secret: "made-up-one" };
  assert.equal(await client.put(record), "stored");
  assert.equal(await client.put({ ...record, secret: "made-up-two" }), "same");
  const conflict = await client
    .put({ ...record, origin: "https://other.example" })
    .catch((error) => error);
  assert.equal(conflict.code, "SSH_VAULT_REFUSED");
  assert.equal(conflict.reason, "conflict");
  assert.equal(conflict.request, undefined);
  await assert.rejects(client.put({ ...record, ref: randomUUID(), secret: "ä" }), {
    code: "SSH_VAULT_REFUSED",
    reason: "invalid",
  });
  await assert.rejects(client.put({ ...record, ref: randomUUID() }), {
    code: "SSH_VAULT_REFUSED",
    reason: "limit",
  });
  assert.deepEqual(await client.list(), [
    { ref, kind: "plane", origin: binding.origin, placement: binding.placement },
  ]);
  await client.remove(ref);
  await client.remove(ref);
  assert.deepEqual(await client.list(), []);
  await assert.rejects(client.remove("../x"), TypeError);
  const gone = new VaultTokenClient({ socket: path.join(base, "none.http.sock") });
  await assert.rejects(gone.list(), { code: "SSH_VAULT_UNREACHABLE" });
});

test("an agent bot record with its real path placement is listed and placed in the path", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  // The binding the agents' bot store gives the vault (native-telegram-store.js).
  const bound = NativeTelegramStore.prototype.binding.call({ apiRoot: `${d.origin}/x` });
  assert.deepEqual(bound, {
    kind: AGENT_TELEGRAM_KIND,
    origin: d.origin,
    placement: { in: "path", prefix: "bot" },
  });
  const secret = ["4242", "made", "up", randomUUID()].join("-");
  assert.ok(validSecret(bound.placement, secret, bound.kind));
  const client = new VaultTokenClient({ socket: f.socket });
  const ref = randomUUID();
  assert.equal(await client.put({ ref, ...bound, secret }), "stored");
  assert.deepEqual(await client.list(), [{ ref, ...bound }]);
  // A request through the forwarder carries the secret in its bot segment only.
  const res = await forwarderRequest(f.socket, {
    path: `/bot${VAULT_TOKEN_PLACEHOLDER}/getMe?x=1`,
    headers: { [VAULT_TOKEN_HEADER]: ref },
  });
  assert.equal(res.status, 200);
  assert.equal(d.requests.length, 1);
  assert.equal(d.requests[0].url, `/bot${secret}/getMe?x=1`);
  assert.equal(d.requests[0].headers[VAULT_TOKEN_HEADER.toLowerCase()], undefined);
});

test("the token client refuses a list reply it cannot trust", async (t) => {
  const dir = fs.mkdtempSync(path.join(base, "l-"));
  const socket = path.join(dir, "f.sock");
  let body = "";
  const server = (await import("node:http")).createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = new VaultTokenClient({ socket });
  const entry = { ref: randomUUID(), ...binding };
  for (const reply of [
    "not json",
    JSON.stringify({ tokens: [{ ...entry, ref: "x" }] }),
    JSON.stringify({ tokens: [{ ...entry, kind: "Bad" }] }),
    JSON.stringify({ tokens: [{ ...entry, origin: "ftp://x" }] }),
    JSON.stringify({ tokens: Array.from({ length: 501 }, () => entry) }),
    JSON.stringify({ tokens: [entry, entry] }),
  ]) {
    body = reply;
    await assert.rejects(client.list(), {
      code: "SSH_VAULT_REFUSED",
      reason: "unexpected",
    });
  }
  body = JSON.stringify({ tokens: [{ ...entry, secret: "made-up" }] });
  assert.deepEqual(await client.list(), [entry]);
});

test("the store adapter contract accepts an adapter that follows it", async () => {
  const id = "workspace";
  const entry = { origin: "https://plane.example", placement: binding.placement };
  const store = new Map([[id, { secret: "made-up", ref: null }]]);
  const adapter = {
    kind: "plane",
    markers: () => [...store.values()].filter((item) => item.ref).map((item) => item.ref),
    plaintext: () =>
      [...store]
        .filter(([, item]) => !item.ref)
        .map(([key, item]) => ({ id: key, ...entry, secret: item.secret })),
    commit(key, ref, secret) {
      const item = store.get(key);
      if (!item || item.ref || item.secret !== secret) return false;
      store.set(key, { secret: null, ref });
      return true;
    },
    settle() {},
    takeIn(ref, secret) {
      for (const [key, item] of store)
        if (item.ref === ref) {
          store.set(key, { secret, ref: null });
          return true;
        }
      return false;
    },
  };
  await checkTokenStoreAdapter(adapter, {
    kind: "plane",
    id,
    ...entry,
    secret: "made-up",
  });
  // An adapter that commits a stale secret fails the contract.
  store.set(id, { secret: "made-up", ref: null });
  const careless = {
    ...adapter,
    commit: (key, ref) => adapter.commit(key, ref, "made-up"),
  };
  await assert.rejects(
    checkTokenStoreAdapter(careless, { kind: "plane", id, ...entry, secret: "made-up" }),
    assert.AssertionError,
  );
});
