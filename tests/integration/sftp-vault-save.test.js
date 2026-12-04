// Saving and deleting password SFTP accesses in vault mode, against the real vault
// daemon (unprivileged, temporary folders): the password goes to the vault before the
// catalog commit, the records the catalog no longer names go after it, a failed commit
// keeps the old revision, and a removal the vault could not confirm stays queued.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import {
  drainPasswordRemovals,
  queuePasswordRemoval,
} from "../../server/features/ssh/vault-password-removals.js";
import { bindingChanged } from "../../server/features/ssh/sftp-host-access.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { sshKeyPair } from "../helpers/sftp-server.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

const publicKey = () => sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");
const hostKey = publicKey();
const otherHostKey = publicKey();
const quiet = { warn() {} };

function dataFolder(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-svs-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  return dataDir;
}

async function vaultFixture(t) {
  const layout = vault.layout([{ instanceId: "a" }]);
  let daemon = vault.start(layout);
  const stop = async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  };
  t.after(stop);
  await daemon.ready;
  const socket = layout.entries[0].socket;
  const dataDir = dataFolder(t);
  const keyBackend = createKeyBackend({
    dataDir,
    enrollment: { instanceId: "a", socket },
  });
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog, keyBackend });
  const client = new VaultClient({ socket });
  return {
    dataDir,
    catalog,
    store,
    socket,
    stop,
    async restart() {
      daemon = vault.start(layout);
      await daemon.ready;
    },
    records: async (id) =>
      (await client.listPasswords(id)).sort((a, b) =>
        a.revision.localeCompare(b.revision),
      ),
    row: (id) => catalog.read().sftpHosts.find((row) => row.id === id),
  };
}

const sftp = (extra = {}) => ({
  name: "Webspace",
  host: "sftp.example.test",
  port: 22,
  username: "deploy",
  hostKey,
  type: "sftp",
  auth: "password",
  password: "pw-secret",
  ...extra,
});

// Whether the vault's relay accepts the sign-in `<accessId>.<revision>`.
function relayLogin(socket, accessId, revision) {
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    client.once("ready", () => {
      client.end();
      resolve(true);
    });
    client.once("error", (error) => {
      client.destroy();
      if (error.level === "client-authentication") resolve(false);
      else reject(error);
    });
    client.connect({
      sock: net.connect(relaySocketFor(socket)),
      username: `${accessId}.${revision}`,
      readyTimeout: 5000,
      hostVerifier: () => true,
    });
  });
}

const passwordFolder = (dataDir, id) => path.join(dataDir, "ssh", "passwords", id);

test("creating a password access puts it into the vault and writes no file", async (t) => {
  const { dataDir, store, records, row } = await vaultFixture(t);
  assert.equal(store.passwordBackend.mode, "vault");
  const access = await store.create(sftp());
  assert.equal(access.hasPassword, true);
  const { credentialRevision } = row(access.id);
  assert.deepEqual(await records(access.id), [
    {
      revision: credentialRevision,
      host: "sftp.example.test",
      port: 22,
      username: "deploy",
      hostKey,
    },
  ]);
  assert.equal(fs.existsSync(passwordFolder(dataDir, access.id)), false);
});

test("changing host, port, user or host key without the password is refused in vault mode", async (t) => {
  const { catalog, store, records } = await vaultFixture(t);
  const access = await store.create(sftp());
  const before = JSON.stringify(catalog.read());
  const stored = await records(access.id);
  for (const change of [
    { host: "other.example.test", hostKey },
    { port: 2222, hostKey },
    { username: "other" },
    { hostKey: otherHostKey },
  ]) {
    await assert.rejects(store.update(access.id, change), {
      status: 409,
      code: "SSH_PASSWORD_REBIND_REQUIRED",
      message: serverMessages.ssh.passwordRebindRequired,
    });
    assert.equal(JSON.stringify(catalog.read()), before);
  }
  assert.deepEqual(await records(access.id), stored);
});

test("changing the binding with the password stores a new revision and removes the old", async (t) => {
  const { dataDir, catalog, store, records, row } = await vaultFixture(t);
  const access = await store.create(sftp());
  const old = row(access.id).credentialRevision;
  await store.update(access.id, {
    password: "pw-new",
    host: "other.example.test",
    hostKey: otherHostKey,
  });
  const next = row(access.id).credentialRevision;
  assert.notEqual(next, old);
  assert.deepEqual(await records(access.id), [
    {
      revision: next,
      host: "other.example.test",
      port: 22,
      username: "deploy",
      hostKey: otherHostKey,
    },
  ]);
  assert.deepEqual(catalog.read().passwordRemovals, []);
  assert.equal(fs.existsSync(passwordFolder(dataDir, access.id)), false);
});

test("renaming or changing the allowed folder needs no password", async (t) => {
  const { store, records, row } = await vaultFixture(t);
  const access = await store.create(sftp());
  const revision = row(access.id).credentialRevision;
  const stored = await records(access.id);
  const renamed = await store.update(access.id, { name: "Renamed" });
  assert.equal(renamed.name, "Renamed");
  const moved = await store.update(access.id, { remoteRoot: "/srv/www" });
  assert.equal(moved.remoteRoot, "/srv/www");
  assert.equal(row(access.id).credentialRevision, revision);
  assert.deepEqual(await records(access.id), stored);
});

test("a failed commit removes the new revision and keeps the old one", async (t) => {
  const { catalog, store, socket, records, row } = await vaultFixture(t);
  const access = await store.create(sftp());
  const old = row(access.id).credentialRevision;
  await assert.rejects(
    catalog.run(async () => {
      catalog.beforeCommit(() => {
        throw new Error("commit refused");
      });
      await store.update(access.id, {
        password: "pw-new",
        host: "other.example.test",
        hostKey,
      });
    }),
    /commit refused/,
  );
  assert.deepEqual(
    (await records(access.id)).map((record) => record.revision),
    [old],
  );
  assert.equal(row(access.id).credentialRevision, old);
  assert.equal(row(access.id).host, "sftp.example.test");
  assert.deepEqual(catalog.read().passwordRemovals, []);
  assert.equal(await relayLogin(socket, access.id, old), true);
  assert.equal(await relayLogin(socket, access.id, randomUUID()), false);
});

test("deleting an access removes its records after the commit", async (t) => {
  const { catalog, store, records } = await vaultFixture(t);
  const access = await store.create(sftp());
  const kept = await store.create(sftp({ name: "Kept" }));
  await store.remove(access.id);
  assert.deepEqual(await records(access.id), []);
  assert.equal((await records(kept.id)).length, 1);
  assert.deepEqual(catalog.read().passwordRemovals, []);
});

test("a removal the vault cannot confirm stays queued and the next drain finishes it", async (t) => {
  const { catalog, store, stop, restart, records } = await vaultFixture(t);
  const access = await store.create(sftp());
  await stop();
  await store.remove(access.id);
  assert.equal(
    catalog.read().sftpHosts.some((row) => row.id === access.id),
    false,
  );
  assert.deepEqual(catalog.read().passwordRemovals, [
    { accessId: access.id, keepRevision: null },
  ]);
  await restart();
  assert.equal((await records(access.id)).length, 1);
  assert.deepEqual(
    await drainPasswordRemovals({ catalog, backend: store.passwordBackend, log: quiet }),
    { done: 1, left: 0 },
  );
  assert.deepEqual(await records(access.id), []);
  assert.deepEqual(catalog.read().passwordRemovals, []);
});

test("file mode saves, changes and deletes exactly as before", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog });
  assert.equal(store.passwordBackend.mode, "file");
  const row = (id) => catalog.read().sftpHosts.find((item) => item.id === id);
  const access = await store.create(sftp());
  const folder = passwordFolder(dataDir, access.id);
  const first = row(access.id).credentialRevision;
  assert.deepEqual(fs.readdirSync(folder), [first]);
  assert.equal(store.passwords.read(access.id, first), "pw-secret");
  // A file holds no binding: changing the host needs no password.
  await store.update(access.id, { host: "other.example.test", hostKey });
  assert.equal(row(access.id).credentialRevision, first);
  await store.update(access.id, { password: "pw-new" });
  const second = row(access.id).credentialRevision;
  assert.notEqual(second, first);
  assert.deepEqual(fs.readdirSync(folder), [second]);
  assert.equal(store.passwords.read(access.id, second), "pw-new");
  await store.remove(access.id);
  assert.equal(fs.existsSync(folder), false);
  assert.deepEqual(catalog.read().passwordRemovals, []);
});

test("a newer removal for an access replaces the queued one; no relay keeps the entry", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()];
  await catalog.run(() => {
    queuePasswordRemoval(catalog, { accessId: one, keepRevision: two });
    queuePasswordRemoval(catalog, { accessId: three, keepRevision: null });
    queuePasswordRemoval(catalog, { accessId: one, keepRevision: three });
  });
  assert.deepEqual(catalog.read().passwordRemovals, [
    { accessId: three, keepRevision: null },
    { accessId: one, keepRevision: three },
  ]);
  const calls = [];
  const backend = {
    mode: "vault",
    relay: null,
    async remove(accessId, options) {
      calls.push([accessId, options]);
    },
  };
  // Without a relay only files went: the vault confirmed nothing.
  assert.deepEqual(await drainPasswordRemovals({ catalog, backend, log: quiet }), {
    done: 0,
    left: 2,
  });
  assert.deepEqual(calls, [
    [three, {}],
    [one, { keepRevision: three }],
  ]);
  backend.relay = { socket: "relay", hostKey: "key" };
  assert.deepEqual(await drainPasswordRemovals({ catalog, backend, log: quiet }), {
    done: 2,
    left: 0,
  });
  assert.deepEqual(catalog.read().passwordRemovals, []);
  assert.deepEqual(await drainPasswordRemovals({ catalog, backend, log: quiet }), {
    done: 0,
    left: 0,
  });
});

test("bindingChanged compares host, port, user name and host key only", () => {
  const stored = { host: "a", port: 22, username: "u", hostKey: "k", name: "n" };
  assert.equal(bindingChanged(stored, { ...stored, name: "other" }), false);
  for (const field of ["host", "port", "username", "hostKey"])
    assert.equal(bindingChanged(stored, { ...stored, [field]: "x" }), true);
});
