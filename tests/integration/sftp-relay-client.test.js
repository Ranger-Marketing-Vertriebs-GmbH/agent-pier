// The server's SFTP client reaching password accesses through the vault's relay, against
// the real vault daemon (unprivileged, temporary folders) and an in-process SFTP target:
// Test connection signs in through the relay, the relay's failures arrive as the SFTP
// problem codes callers already handle, and a vault problem names the vault.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { relayAccessLine } from "../../server/features/ssh/vault-access-wire.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { openSftp } from "../../server/features/sftp/sftp-client.js";
import { sshKeyPair, startSftpServer } from "../helpers/sftp-server.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

const PASSWORD = "pw-secret";

async function fixture(t, { password = PASSWORD } = {}) {
  const target = await startSftpServer({ users: { deploy: { password } } });
  t.after(() => target.close());
  const layout = vault.layout([{ instanceId: "a" }]);
  const daemon = vault.start(layout);
  const stop = async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  };
  t.after(stop);
  await daemon.ready;
  const socket = layout.entries[0].socket;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-src-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const keyBackend = createKeyBackend({
    dataDir,
    enrollment: { instanceId: "a", socket },
  });
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog, keyBackend });
  const create = (extra = {}) =>
    store.create({
      name: "Site",
      host: target.host,
      port: target.port,
      username: "deploy",
      hostKey: target.hostKey,
      type: "sftp",
      auth: "password",
      password,
      ...extra,
    });
  const row = (id) => catalog.read().sftpHosts.find((item) => item.id === id);
  const client = new VaultClient({ socket, access: accessForSocket(socket) });
  return { target, store, stop, create, row, client, layoutKey: layout.accessKey };
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a rejection");
}

function assertNoSecret(error, secret = PASSWORD) {
  for (const text of [String(error), String(error?.stack), JSON.stringify(error)])
    assert.ok(!text.includes(secret));
  assert.ok(!JSON.stringify(error?.testOutcome ?? {}).includes(secret));
}

test("Test connection of a vault password access succeeds through the relay", async (t) => {
  const { target, store, create, row, layoutKey } = await fixture(t);
  const access = await create();
  assert.deepEqual(await store.test(access.id), { ok: true });
  const connection = store.sftpConnection(access.id);
  assert.equal(Object.hasOwn(connection, "password"), false);
  assert.equal(
    connection.relay.login,
    `${access.id}.${row(access.id).credentialRevision}`,
  );
  const info = await connection.relay.info();
  // The relay's first line names the access's login and carries the access key.
  assert.deepEqual(info, {
    ...store.passwordBackend.relay,
    preamble: relayAccessLine(connection.relay.login, layoutKey),
  });
  assert.match(info.hostKey, /^ssh-ed25519 /);
  // The session works on the target's files and never offers the relay a password.
  fs.writeFileSync(path.join(target.root, "hello.txt"), "hi");
  const session = await openSftp(connection);
  try {
    assert.deepEqual(
      (await session.readdir("/")).map((entry) => entry.name),
      ["hello.txt"],
    );
  } finally {
    session.close();
  }
});

test("every path closes the relay connection, so tests in a row never run out of slots", async (t) => {
  const { store, create, client } = await fixture(t);
  const good = await create();
  const gone = await create({ name: "Gone" });
  await client.removePasswords(gone.id);
  // The relay serves 16 connections per instance; each test must give its slot back.
  for (let round = 0; round < 18; round += 1) {
    assert.deepEqual(await store.test(good.id), { ok: true });
    const error = await rejection(store.test(gone.id));
    assert.equal(error.code, "SSH_PASSWORD_NOT_IN_VAULT");
  }
});

test("a relay at its connection limit answers SFTP_BUSY, not an unreachable vault", async (t) => {
  const { store, create, layoutKey } = await fixture(t);
  const access = await create();
  const { relay } = await store.passwordBackend.probe();
  // Sixteen connections that never sign in hold every slot of the relay.
  const held = [];
  t.after(() => held.forEach((socket) => socket.destroy()));
  const line = relayAccessLine(store.sftpConnection(access.id).relay.login, layoutKey);
  for (let index = 0; index < 16; index += 1) {
    const socket = net.connect(relay.socket);
    socket.write(line);
    held.push(socket);
    await new Promise((resolve) => socket.once("data", resolve));
  }
  const error = await rejection(store.test(access.id));
  assert.equal(error.testOutcome?.code, "SFTP_BUSY");
  held.forEach((socket) => socket.destroy());
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(await store.test(access.id), { ok: true });
});

test("a relay that drops the connection while the vault refuses the key says so", async (t) => {
  const { store, create, client } = await fixture(t);
  const access = await create();
  const connection = store.sftpConnection(access.id);
  assert.equal(connection.relay.refusesAccess(), false);
  const vaultAccess = client.access;
  vaultAccess.refused = true;
  t.after(() => (vaultAccess.refused = false));
  assert.equal(connection.relay.refusesAccess(), true);
  // A stand-in relay that takes each connection and closes it unanswered, as a relay
  // does on a refused key line or at its connection limit.
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "r.sock");
  const dropping = net.createServer((peer) => peer.destroy());
  await new Promise((resolve) => dropping.listen(socket, resolve));
  t.after(() => {
    dropping.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const { hostKey } = await connection.relay.info();
  const relay = (refusesAccess) => ({
    relay: {
      login: connection.relay.login,
      info: async () => ({ socket, hostKey }),
      refusesAccess,
    },
  });
  const denied = await rejection(openSftp(relay(() => true)));
  assert.equal(denied.code, "SSH_VAULT_ACCESS_DENIED");
  const busy = await rejection(openSftp(relay(() => false)));
  assert.equal(busy.code, "SFTP_BUSY");
  // The relay's own check asks the vault once with the key; this vault accepts it.
  await connection.relay.checkAccess();
  assert.equal(connection.relay.refusesAccess(), false);
  // Nothing known yet: one check decides; a failing check leaves the busy answer.
  let checks = 0;
  let refusing = false;
  const checked = (check) => ({
    relay: {
      ...relay(() => refusing).relay,
      checkAccess: async () => {
        checks += 1;
        await check();
      },
    },
  });
  const firstDenied = await rejection(openSftp(checked(() => (refusing = true))));
  assert.equal(firstDenied.code, "SSH_VAULT_ACCESS_DENIED");
  assert.equal(checks, 1);
  refusing = false;
  const failed = await rejection(
    openSftp(
      checked(() => {
        throw new Error("down");
      }),
    ),
  );
  assert.equal(failed.code, "SFTP_BUSY");
  assert.equal(checks, 2);
  // A cancelled call does not wait for the check: it ends as cancelled.
  const controller = new AbortController();
  const hanging = rejection(
    openSftp(
      checked(() => {
        controller.abort();
        return new Promise(() => {});
      }),
      { signal: controller.signal },
    ),
  );
  assert.equal((await hanging).code, "SFTP_CANCELLED");
  assert.equal(checks, 3);
});

test("the password backend's access check learns a refusal from the vault", async (t) => {
  const { randomBytes } = await import("node:crypto");
  const { accessDigest } = await import("../../server/features/ssh/vault-access-wire.js");
  const { createVaultPasswordBackend } =
    await import("../../server/features/ssh/password-backend-vault.js");
  const layout = vault.layout([
    {
      instanceId: "r",
      accessDigest: accessDigest(randomBytes(32).toString("base64url")),
    },
  ]);
  const daemon = vault.start(layout);
  t.after(async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  });
  await daemon.ready;
  const backend = createVaultPasswordBackend({
    socket: layout.entries[0].socket,
    passwords: {},
  });
  assert.equal(backend.refusesAccess(), false);
  await assert.rejects(backend.checkAccess(), { code: "SSH_VAULT_ACCESS_DENIED" });
  assert.equal(backend.refusesAccess(), true);
});

test("a wrong stored password reaches the client as SFTP_AUTH_FAILED", async (t) => {
  const { store, create } = await fixture(t);
  const access = await create({ password: "not-the-password" });
  const error = await rejection(store.test(access.id));
  assert.equal(error.testOutcome.code, "SFTP_AUTH_FAILED");
  assert.equal(error.testOutcome.hostKeyMismatch, false);
  assertNoSecret(error, "not-the-password");
});

test("a rotated host key fails as a mismatch and needs the password to save", async (t) => {
  const { target, store, create } = await fixture(t);
  // Pinned to a key the target no longer presents.
  const access = await create({ hostKey: target.otherHostKey });
  const error = await rejection(store.test(access.id));
  assert.equal(error.testOutcome.code, "SFTP_HOST_KEY_MISMATCH");
  assert.equal(error.testOutcome.hostKeyMismatch, true);
  const refused = await rejection(store.update(access.id, { hostKey: target.hostKey }));
  assert.equal(refused.status, 409);
  assert.equal(refused.code, "SSH_PASSWORD_REBIND_REQUIRED");
  await store.update(access.id, { hostKey: target.hostKey, password: PASSWORD });
  assert.deepEqual(await store.test(access.id), { ok: true });
});

test("a silent target reaches the client as SFTP_TIMEOUT", async (t) => {
  const sockets = new Set();
  const silent = net.createServer((socket) => sockets.add(socket));
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    silent.close();
  });
  const { store, create } = await fixture(t);
  const access = await create({ port: silent.address().port });
  const started = Date.now();
  const error = await rejection(store.test(access.id));
  assert.equal(error.testOutcome.code, "SFTP_TIMEOUT");
  // The relay's own 10 s back timeout answers before the client's 15 s.
  assert.ok(Date.now() - started < 15000);
});

test("a stopped vault fails with SSH_VAULT_UNREACHABLE and never reads a file", async (t) => {
  const { store, create, stop } = await fixture(t);
  const access = await create();
  await stop();
  let reads = 0;
  const read = store.passwords.read.bind(store.passwords);
  store.passwords.read = (...args) => {
    reads += 1;
    return read(...args);
  };
  const error = await rejection(store.test(access.id));
  assert.equal(error.code, "SSH_VAULT_UNREACHABLE");
  assert.equal(error.status, 503);
  assert.equal(error.testOutcome, undefined);
  assert.equal(reads, 0);
});

test("a record missing from the vault fails with SSH_PASSWORD_NOT_IN_VAULT", async (t) => {
  const { store, create, client } = await fixture(t);
  const access = await create();
  // Removed behind the store's back.
  await client.removePasswords(access.id);
  const error = await rejection(store.test(access.id));
  assert.equal(error.code, "SSH_PASSWORD_NOT_IN_VAULT");
  assert.equal(error.status, 409);
  assert.equal(error.testOutcome, undefined);
});

test("a password still in a file is used as before", async (t) => {
  const { store, create, row, client } = await fixture(t);
  const access = await create();
  const revision = row(access.id).credentialRevision;
  // Not moved yet: the file is there and the vault has no record.
  store.passwords.write(access.id, revision, PASSWORD);
  await client.removePasswords(access.id);
  const connection = store.sftpConnection(access.id);
  assert.equal(connection.password, PASSWORD);
  assert.equal(connection.relay, undefined);
  assert.deepEqual(await store.test(access.id), { ok: true });
});

test("a 1024-byte password with quotes, percent signs and emoji works end to end", async (t) => {
  let password = "ä'\"%\\ 🔑".repeat(93);
  password += "x".repeat(1024 - Buffer.byteLength(password));
  assert.equal(Buffer.byteLength(password), 1024);
  const { store, create } = await fixture(t, { password });
  const access = await create();
  assert.deepEqual(await store.test(access.id), { ok: true });
});

let fakeRelays = 0;

// A stand-in relay on a Unix socket that records every sign-in attempt and refuses it.
async function fakeRelay(t) {
  const pair = sshKeyPair();
  const attempts = [];
  const handshakes = [];
  const server = new ssh2.Server({ hostKeys: [pair.private] }, (client) => {
    handshakes.push(client);
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      attempts.push({ method: ctx.method, username: ctx.username, secret: ctx.password });
      ctx.reject(["none", "password", "publickey", "keyboard-interactive"]);
    });
  });
  const socket = path.join(vault.base, `fake-${(fakeRelays += 1)}.sock`);
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const hostKey = pair.public.split(/\s+/).slice(0, 2).join(" ");
  return { socket, hostKey, attempts, connections: () => handshakes.length };
}

const login = `${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}.${"2".repeat(8)}-2222-4222-8222-${"2".repeat(12)}`;

test("the client offers the relay only authentication none, never a password or key", async (t) => {
  const relay = await fakeRelay(t);
  const error = await rejection(
    openSftp({
      relay: {
        login,
        info: async () => ({ socket: relay.socket, hostKey: relay.hostKey }),
      },
      password: PASSWORD,
    }),
  );
  assert.equal(error.code, "SSH_PASSWORD_NOT_IN_VAULT");
  assert.deepEqual(
    relay.attempts.map(({ method, username }) => [method, username]),
    [["none", login]],
  );
  assert.ok(!JSON.stringify(relay.attempts).includes(PASSWORD));
});

test("a relay presenting another host key than the vault named is refused", async (t) => {
  const relay = await fakeRelay(t);
  const other = sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");
  const error = await rejection(
    openSftp({
      relay: { login, info: async () => ({ socket: relay.socket, hostKey: other }) },
    }),
  );
  assert.equal(error.code, "SSH_VAULT_UNREACHABLE");
  // Refused at the key exchange: it connected, and nothing was offered.
  assert.equal(relay.connections(), 1);
  assert.deepEqual(relay.attempts, []);
});

test("a vault without a relay or with a broken reply fails before connecting", async () => {
  const refused = (info) => rejection(openSftp({ relay: { login, info } }));
  // The password is in the vault, but the vault serves no relay to use it.
  const relayless = await refused(async () => null);
  assert.equal(relayless.code, "SSH_VAULT_NO_RELAY");
  assert.equal(relayless.status, 503);
  const down = Object.assign(new Error("down"), { code: "ECONNREFUSED" });
  assert.equal(
    (await refused(async () => Promise.reject(down))).code,
    "SSH_VAULT_UNREACHABLE",
  );
  const garbled = async () => ({ socket: "/nonexistent", hostKey: "not a key" });
  assert.equal((await refused(garbled)).code, "SSH_VAULT_UNREACHABLE");
  const gone = async () => ({
    socket: "/nonexistent/relay.sock",
    hostKey: sshKeyPair().public,
  });
  assert.equal((await refused(gone)).code, "SSH_VAULT_UNREACHABLE");
});

test("a relay that accepts and never answers fails as SSH_VAULT_UNREACHABLE", async (t) => {
  const folder = fs.mkdtempSync("/tmp/apv-silent-");
  const socket = path.join(folder, "relay.sock");
  const held = new Set();
  const silent = net.createServer((client) => {
    client.on("error", () => {});
    held.add(client);
  });
  await new Promise((resolve) => silent.listen(socket, resolve));
  t.after(() => {
    for (const client of held) client.destroy();
    silent.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const hostKey = sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");
  const error = await rejection(
    openSftp(
      { relay: { login, info: async () => ({ socket, hostKey }) } },
      { connectMs: 300 },
    ),
  );
  assert.equal(error.code, "SSH_VAULT_UNREACHABLE");
  assert.equal(held.size, 1);
});

// A Unix socket that keeps what a client writes up to the end of its SSH version line.
async function firstBytes(t, connection) {
  const folder = fs.mkdtempSync("/tmp/apv-first-");
  const socket = path.join(folder, "relay.sock");
  let received = Buffer.alloc(0);
  let done;
  const seen = new Promise((resolve) => (done = resolve));
  const server = net.createServer((client) => {
    client.on("error", () => {});
    client.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      const text = received.toString("latin1");
      if (/SSH-2\.0-[^\n]*\n/.test(text)) {
        done(text);
        client.destroy();
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => {
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const hostKey = sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");
  const info = async () => ({ socket, hostKey, ...connection });
  await rejection(openSftp({ relay: { login, info } }, { connectMs: 2000 }));
  return seen;
}

test("a relay target with a preamble writes it before the SSH handshake", async (t) => {
  const preamble = `one.${"a".repeat(64)} ${login.split(".")[0]}\n`;
  const text = await firstBytes(t, { preamble });
  assert.ok(text.startsWith(`${preamble}SSH-2.0-`), "preamble first, then SSH");
  assert.equal(text.split(preamble).length, 2, "written once");
});

test("a relay target without a preamble sends nothing before SSH", async (t) => {
  const text = await firstBytes(t, {});
  assert.ok(text.startsWith("SSH-2.0-"));
});
