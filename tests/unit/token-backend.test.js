import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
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
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";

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

// A stub agent socket answering every request with `reply`.
async function stubVault(reply) {
  const dir = fs.mkdtempSync(path.join(base, "s-"));
  const socket = path.join(dir, "501-a.sock");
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
  });
  const empty = await stubVault(versionReply(3, "", "", 1, "", 0));
  assert.deepEqual(await new VaultClient({ socket: empty }).versionInfo(), {
    version: 3,
    relaySocket: null,
    relayHostKey: null,
    passwords: 1,
    forwarderSocket: null,
    tokens: 0,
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

test("a protocol 2 vault keeps new tokens with their stores and says why", async () => {
  const socket = await stubVault(versionReply(2, "", "", 0));
  const backend = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket: socket },
  });
  const observed = [];
  backend.onReachability = (reachable) => observed.push(reachable);
  assert.deepEqual(await backend.probe(), { version: 2, forwarder: null, tokens: null });
  assert.equal(backend.fileReason, "update-needed");
  assert.equal(await backend.put(binding, "made-up"), null);
  assert.equal(backend.holds(randomUUID()), null);
  assert.deepEqual(observed, [true, true]);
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
