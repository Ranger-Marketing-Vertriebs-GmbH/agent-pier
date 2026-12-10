import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import ssh2 from "ssh2";
import { createVaultBackend } from "../../server/features/ssh/key-backend-vault.js";
import { publicKeyBlob } from "../../server/features/ssh/ssh-agent-keys.js";
import { WireReader } from "../../server/features/ssh/ssh-agent-protocol.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const { utils } = ssh2;
const { layout, start, cleanup } = createVaultDaemonFixture();
after(cleanup);

async function daemon() {
  const l = layout([{ instanceId: "a" }]);
  const d = start(l);
  await d.ready;
  return { l, d, socket: l.entries[0].socket };
}

const stop = async (d) => {
  d.child.kill("SIGTERM");
  await d.exited;
};

function opensshRsa() {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  return privateKey;
}

const data = Buffer.from("data to sign");

function verifies(publicKey, signatureBlob, message) {
  const reader = new WireReader(signatureBlob);
  const algorithm = reader.text();
  const raw = reader.string();
  const key = utils.parseKey(publicKey);
  const hash = { "rsa-sha2-256": "sha256", "rsa-sha2-512": "sha512" }[algorithm];
  assert.equal(algorithm === "ssh-ed25519" || Boolean(hash), true);
  return key.verify(message, raw, hash) === true;
}

test("generate, sign, has and remove round-trip through the daemon", async () => {
  const { d, socket } = await daemon();
  const backend = createVaultBackend({ socket });
  assert.equal(backend.mode, "vault");
  assert.equal(backend.agentSocket, socket);
  const { publicKey } = await backend.generate();
  assert.match(publicKey, /^ssh-ed25519 [A-Za-z0-9+/]+/);
  const key = { id: "k", publicKey };
  assert.equal(await backend.has(key), true);
  const signature = await backend.sign(key, data, 0, {});
  assert.equal(verifies(publicKey, signature, data), true);
  assert.equal(verifies(publicKey, signature, Buffer.from("other")), false);
  await backend.remove(key);
  assert.equal(await backend.has(key), false);
  await backend.remove(key);
  await stop(d);
});

test("sign accepts an explicit keyBlob and refuses a key it cannot identify", async () => {
  const { d, socket } = await daemon();
  const backend = createVaultBackend({ socket });
  const { publicKey } = await backend.generate();
  const keyBlob = publicKeyBlob(publicKey);
  assert.ok(await backend.sign({ id: "k" }, data, 0, { keyBlob }));
  await assert.rejects(backend.sign({ id: "k" }, data, 0, {}), {
    code: "SSH_AGENT_KEY_UNSUPPORTED",
  });
  await stop(d);
});

test("sign with flags 0 on an RSA key throws SSH_AGENT_LEGACY unless allowSha1", async () => {
  const { d, socket } = await daemon();
  const backend = createVaultBackend({ socket });
  const { publicKey } = await backend.import(opensshRsa());
  const key = { id: "r", publicKey };
  await assert.rejects(backend.sign(key, data, 0, {}), { code: "SSH_AGENT_LEGACY" });
  const sha2 = await backend.sign(key, data, 2, {});
  assert.equal(new WireReader(sha2).text(), "rsa-sha2-256");
  assert.equal(verifies(publicKey, sha2, data), true);
  const sha1 = await backend.sign(key, data, 0, { allowSha1: true });
  assert.equal(new WireReader(sha1).text(), "ssh-rsa");
  await stop(d);
});

test("import of an encrypted or garbage key is refused", async () => {
  const { d, socket } = await daemon();
  const backend = createVaultBackend({ socket });
  await assert.rejects(backend.import("garbage"), { code: "SSH_VAULT_REFUSED" });
  const encrypted = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: {
      type: "pkcs8",
      format: "pem",
      cipher: "aes-256-cbc",
      passphrase: "secret",
    },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;
  await assert.rejects(backend.import(encrypted), { code: "SSH_VAULT_REFUSED" });
  await stop(d);
});

test("the backend's requests carry the access key; the daemon refuses them without", async () => {
  const { d, socket } = await daemon();
  const backend = createVaultBackend({ socket });
  assert.equal(await backend.probe(), 10);
  const { publicKey } = await backend.generate();
  assert.equal(await backend.has({ id: "k", publicKey }), true);
  await assert.rejects(new VaultClient({ socket }).identities(), {
    code: "SSH_VAULT_ACCESS_DENIED",
  });
  await stop(d);
});

test("version and an unknown key remove report through the client", async () => {
  const { d, socket } = await daemon();
  const client = new VaultClient({ socket, access: accessForSocket(socket) });
  assert.equal(await client.version(), 10);
  assert.deepEqual(await client.identities(), []);
  await assert.rejects(client.remove(Buffer.from("nothing")), {
    code: "SSH_VAULT_REFUSED",
  });
  await assert.rejects(client.sign(Buffer.from("nothing"), data, 0), {
    code: "SSH_VAULT_REFUSED",
  });
  await stop(d);
});

test("a stopped daemon throws SSH_VAULT_UNREACHABLE and a restarted one serves again", async () => {
  const { l, d, socket } = await daemon();
  const backend = createVaultBackend({ socket });
  const { publicKey } = await backend.generate();
  await stop(d);
  await assert.rejects(backend.has({ id: "k", publicKey }), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  const again = start(l);
  await again.ready;
  assert.equal(await backend.has({ id: "k", publicKey }), true);
  await stop(again);
});

test("a missing socket path is unreachable", async () => {
  const client = new VaultClient({ socket: "/tmp/apv-missing.sock" });
  await assert.rejects(client.version(), { code: "SSH_VAULT_UNREACHABLE" });
});

async function until(condition) {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, "condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function fakeServer(onData) {
  const dir = fs.mkdtempSync("/tmp/apv-f");
  const socket = path.join(dir, "s.sock");
  const sockets = new Set();
  const closed = [];
  const server = net.createServer((connection) => {
    sockets.add(connection);
    connection.on("error", () => {});
    connection.on("close", () => closed.push(connection));
    connection.on("data", () => onData(connection));
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  return {
    socket,
    closed,
    close() {
      for (const connection of sockets) connection.destroy();
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("a silent server times out as unreachable and the socket is destroyed", async () => {
  const fake = await fakeServer(() => {});
  const client = new VaultClient({ socket: fake.socket, timeoutMs: 100 });
  await assert.rejects(client.version(), { code: "SSH_VAULT_UNREACHABLE" });
  await until(() => fake.closed.length === 1);
  fake.close();
});

test("the client destroys the socket after a reply the server never closes", async () => {
  const fake = await fakeServer((connection) =>
    connection.write(Buffer.from([0, 0, 0, 5, 29, 0, 0, 0, 1])),
  );
  assert.equal(await new VaultClient({ socket: fake.socket }).version(), 1);
  // A protocol-1 reply has no relay fields, no forwarder and no record counts.
  assert.deepEqual(await new VaultClient({ socket: fake.socket }).versionInfo(), {
    version: 1,
    relaySocket: null,
    relayHostKey: null,
    passwords: null,
    forwarderSocket: null,
    tokens: null,
    mailSocket: null,
    mailPasswords: null,
    digestKnown: null,
  });
  await until(() => fake.closed.length === 2);
  fake.close();
});

test("an oversized or malformed reply is refused", async () => {
  const oversized = await fakeServer((connection) => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(256 * 1024 + 1);
    connection.write(header);
  });
  await assert.rejects(new VaultClient({ socket: oversized.socket }).version(), {
    code: "SSH_VAULT_REFUSED",
  });
  oversized.close();
  const short = await fakeServer((connection) =>
    connection.write(Buffer.from([0, 0, 0, 2, 29, 1])),
  );
  await assert.rejects(new VaultClient({ socket: short.socket }).version(), {
    code: "SSH_VAULT_REFUSED",
  });
  short.close();
});
