import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createPasswordBackend } from "../../server/features/ssh/password-backend.js";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";

const HOST_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
const RELAY_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIhtMNMCtVm2+LfiqZBDWl0q2HSAeqv8zYpH9zKy7sXB";

// Short paths: Unix socket paths are limited to 104 bytes on macOS.
const base = fs.mkdtempSync("/tmp/apv-");
after(() => fs.rmSync(base, { recursive: true, force: true }));

function dataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-password-backend-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const storeFor = (dir) => new SshPasswordStore({ root: path.join(dir, "ssh") });

const binding = (overrides = {}) => ({
  accessId: randomUUID(),
  revision: randomUUID(),
  host: "sftp.example.test",
  port: 22,
  username: "deploy",
  hostKey: HOST_KEY,
  ...overrides,
});

const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};

const versionReply = ({ version, relaySocket = "", relayHostKey = "", count = 0 }) =>
  version < 2
    ? Buffer.concat([Buffer.from([agentMessage.EXTENSION_RESPONSE]), u32(version)])
    : Buffer.concat([
        Buffer.from([agentMessage.EXTENSION_RESPONSE]),
        u32(version),
        wireString(relaySocket),
        wireString(relayHostKey),
        u32(count),
      ]);

// A stub agent socket: `answer(payload)` returns the reply payload of each request.
async function stubVault(answer) {
  const dir = fs.mkdtempSync(path.join(base, "s-"));
  const socket = path.join(dir, "501-a.sock");
  const requests = [];
  const server = net.createServer((connection) => {
    const reader = new AgentFrameReader({ maxMessage: 1 << 20 });
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      for (const frame of reader.push(chunk)) {
        requests.push(frame);
        connection.write(encodeFrame(answer(frame)));
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  after(() => server.close());
  return { socket, requests };
}

const failure = () => Buffer.from([agentMessage.FAILURE]);
const isVersion = (frame) =>
  frame[0] === agentMessage.EXTENSION && frame.includes("version@agentpier.dev");

const vaultKeyBackend = (socket) => ({ mode: "vault", agentSocket: socket });

test("file mode writes, reads, settles and removes password files as before", async () => {
  const dir = dataDir();
  const passwords = storeFor(dir);
  const backend = createPasswordBackend({
    dataDir: dir,
    keyBackend: { mode: "file", agentSocket: null },
    passwords,
  });
  assert.equal(backend.mode, "file");
  assert.equal(backend.relay, null);
  assert.deepEqual(await backend.probe(), { version: 0, relay: null, passwords: null });
  const first = binding();
  assert.equal(await backend.put(first, "s3cret pw"), "file");
  assert.equal(backend.read(first.accessId, first.revision), "s3cret pw");
  assert.equal(backend.location(first.accessId, first.revision), "file");
  assert.equal(await backend.has(first.accessId, first.revision), true);
  const pending = path.join(dir, "ssh", "passwords", first.accessId, ".pending");
  assert.equal(fs.existsSync(pending), true);
  backend.settle(first.accessId);
  assert.equal(fs.existsSync(pending), false);

  const second = { ...first, revision: randomUUID() };
  const third = { ...first, revision: randomUUID() };
  await backend.put(second, "second");
  await backend.put(third, "third");
  await backend.remove(first.accessId, { revision: first.revision });
  assert.equal(await backend.has(first.accessId, first.revision), false);
  assert.equal(await backend.has(second.accessId, second.revision), true);
  await backend.remove(first.accessId, { keepRevision: third.revision });
  assert.equal(await backend.has(second.accessId, second.revision), false);
  assert.equal(backend.read(third.accessId, third.revision), "third");
  await backend.remove(first.accessId);
  assert.equal(fs.existsSync(path.join(dir, "ssh", "passwords", first.accessId)), false);
  await assert.rejects(
    backend.remove(first.accessId, { revision: first.revision, keepRevision: "x" }),
    TypeError,
  );
});

test("the file backend has read, the vault backend has none", async () => {
  const dir = dataDir();
  const passwords = storeFor(dir);
  const fileBackend = createPasswordBackend({
    dataDir: dir,
    keyBackend: { mode: "file", agentSocket: null },
    passwords,
  });
  const vaultBackend = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(path.join(base, "none.sock")),
    passwords,
  });
  assert.equal(typeof fileBackend.read, "function");
  assert.equal(vaultBackend.mode, "vault");
  assert.equal(typeof vaultBackend.read, "undefined");
  assert.equal("read" in vaultBackend, false);
});

test("a protocol-1 vault keeps new passwords in files", async () => {
  const dir = dataDir();
  const passwords = storeFor(dir);
  const { socket, requests } = await stubVault((frame) =>
    isVersion(frame) ? versionReply({ version: 1 }) : failure(),
  );
  const backend = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(socket),
    passwords,
  });
  const entry = binding();
  assert.deepEqual(await backend.probe(), { version: 1, relay: null, passwords: null });
  assert.equal(await backend.put(entry, "kept in a file"), "file");
  assert.equal(fs.existsSync(passwords.file(entry.accessId, entry.revision)), true);
  assert.equal(backend.location(entry.accessId, entry.revision), "file");
  assert.equal(backend.relay, null);
  // Only version requests reached the vault: no password-put.
  assert.equal(requests.every(isVersion), true);
  for (const frame of requests) assert.equal(frame.includes("kept in a file"), false);
  await backend.remove(entry.accessId);
  assert.equal(fs.existsSync(passwords.file(entry.accessId, entry.revision)), false);
  assert.equal(requests.every(isVersion), true);
});

test("an older server reading a version-2 reply still gets 2", async () => {
  const { socket } = await stubVault(() =>
    versionReply({
      version: 2,
      relaySocket: "/run/agentpier-vault/501-a.relay.sock",
      relayHostKey: RELAY_KEY,
      count: 3,
    }),
  );
  assert.equal(await new VaultClient({ socket }).version(), 2);
});

test("a relay socket other than the derived one is not followed", async () => {
  const dir = dataDir();
  const { socket } = await stubVault((frame) =>
    isVersion(frame)
      ? versionReply({
          version: 2,
          relaySocket: "/tmp/elsewhere.sock",
          relayHostKey: RELAY_KEY,
          count: 0,
        })
      : failure(),
  );
  const backend = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(socket),
    passwords: storeFor(dir),
  });
  const probed = await backend.probe();
  assert.equal(probed.version, 2);
  assert.equal(probed.relay, null);
  assert.equal(backend.relay, null);
});

test("a version-2 vault naming the derived relay socket and a host key gives a relay", async () => {
  const dir = dataDir();
  let relaySocket;
  let hostKey = RELAY_KEY;
  const { socket } = await stubVault((frame) =>
    isVersion(frame)
      ? versionReply({ version: 2, relaySocket, relayHostKey: hostKey, count: 4 })
      : failure(),
  );
  relaySocket = relaySocketFor(socket);
  const backend = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(socket),
    passwords: storeFor(dir),
  });
  assert.deepEqual(await backend.probe(), {
    version: 2,
    relay: { socket: relaySocket, hostKey: RELAY_KEY },
    passwords: 4,
  });
  assert.deepEqual(backend.relay, { socket: relaySocket, hostKey: RELAY_KEY });
  // Without a host key there is no relay, and the next probe says so.
  hostKey = "";
  assert.equal((await backend.probe()).relay, null);
  assert.equal(backend.relay, null);
});

test("an unreachable vault fails put and remove with SSH_VAULT_UNREACHABLE and writes no file", async () => {
  const dir = dataDir();
  const passwords = storeFor(dir);
  const seen = [];
  const backend = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(path.join(base, "gone.sock")),
    passwords,
  });
  backend.onReachability = (reachable) => seen.push(reachable);
  const entry = binding();
  for (const operation of [
    () => backend.put(entry, "never written"),
    () => backend.remove(entry.accessId),
    () => backend.remove(entry.accessId, { revision: entry.revision }),
    () => backend.probe(),
  ])
    await assert.rejects(operation(), (error) => {
      assert.equal(error.code, "SSH_VAULT_UNREACHABLE");
      assert.equal(error.status, 503);
      assert.equal(String(error.message).includes("never written"), false);
      return true;
    });
  assert.equal(fs.existsSync(path.join(dir, "ssh", "passwords", entry.accessId)), false);
  assert.deepEqual(seen, [false, false, false, false]);
});

test("an unreachable or refusing vault leaves existing password files in place", async () => {
  const dir = dataDir();
  const passwords = storeFor(dir);
  const accessId = randomUUID();
  const [oldRevision, newRevision] = [randomUUID(), randomUUID()];
  passwords.write(accessId, oldRevision, "old in a file");
  passwords.write(accessId, newRevision, "new in a file");
  const files = () =>
    [oldRevision, newRevision].map((revision) =>
      fs.existsSync(passwords.file(accessId, revision)),
    );
  const down = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(path.join(base, "gone.sock")),
    passwords,
  });
  for (const options of [{ keepRevision: newRevision }, { revision: oldRevision }, {}])
    await assert.rejects(down.remove(accessId, options), {
      code: "SSH_VAULT_UNREACHABLE",
    });
  assert.deepEqual(files(), [true, true]);

  let relaySocket;
  const { socket } = await stubVault((frame) =>
    isVersion(frame)
      ? versionReply({ version: 2, relaySocket, relayHostKey: RELAY_KEY })
      : failure(),
  );
  relaySocket = relaySocketFor(socket);
  const refusing = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(socket),
    passwords,
  });
  await assert.rejects(refusing.remove(accessId, { keepRevision: newRevision }), {
    code: "SSH_VAULT_REFUSED",
  });
  assert.deepEqual(files(), [true, true]);
  // Asking for both is refused before the vault is asked.
  const seen = [];
  refusing.onReachability = (reachable) => seen.push(reachable);
  await assert.rejects(
    refusing.remove(accessId, { revision: oldRevision, keepRevision: newRevision }),
    TypeError,
  );
  assert.deepEqual([files(), seen], [[true, true], []]);
});

test("has answered from a file reports no reachability", async () => {
  const dir = dataDir();
  const passwords = storeFor(dir);
  const backend = createPasswordBackend({
    dataDir: dir,
    keyBackend: vaultKeyBackend(path.join(base, "gone.sock")),
    passwords,
  });
  const seen = [];
  backend.onReachability = (reachable) => seen.push(reachable);
  const entry = binding();
  passwords.write(entry.accessId, entry.revision, "in a file");
  assert.equal(await backend.has(entry.accessId, entry.revision), true);
  assert.deepEqual(seen, []);
  await assert.rejects(backend.has(entry.accessId, randomUUID()), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  assert.deepEqual(seen, [false]);
});
