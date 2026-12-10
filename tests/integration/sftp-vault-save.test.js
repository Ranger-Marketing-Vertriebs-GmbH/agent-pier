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
import { relayAccessLine } from "../../server/features/ssh/vault-access-wire.js";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { createFilePasswordBackend } from "../../server/features/ssh/password-backend.js";
import {
  drainPasswordRemovals,
  queuePasswordRemoval,
} from "../../server/features/ssh/vault-password-removals.js";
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
  const client = new VaultClient({ socket, access: accessForSocket(socket) });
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
    accessKey: layout.accessKey,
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
function relayLogin(socket, accessId, revision, accessKey) {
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
    // The relay's first line names the same login and carries the access key.
    const sock = net.connect(relaySocketFor(socket));
    sock.write(relayAccessLine(`${accessId}.${revision}`, accessKey));
    client.connect({
      sock,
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
  const { catalog, store, socket, records, row, accessKey } = await vaultFixture(t);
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
  assert.equal(await relayLogin(socket, access.id, old, accessKey), true);
  assert.equal(await relayLogin(socket, access.id, randomUUID(), accessKey), false);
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
  assert.deepEqual(catalog.read().passwordRemovals, [{ accessId: access.id }]);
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

// Puts an access row into the catalog as a restore or an older release would.
async function writeRow(catalog, row) {
  await catalog.run(() =>
    catalog.replacePart("sftpHosts", [
      ...catalog.read().sftpHosts.filter((item) => item.id !== row.id),
      row,
    ]),
  );
}
const queue = (catalog, accessId) =>
  catalog.run(() => queuePasswordRemoval(catalog, accessId));
const drain = (catalog, store) =>
  drainPasswordRemovals({ catalog, backend: store.passwordBackend, log: quiet });
const revisionsOf = async (records, id) =>
  (await records(id)).map((record) => record.revision);

test("the queue never holds an access twice", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const [one, two] = [randomUUID(), randomUUID()];
  await queue(catalog, one);
  await queue(catalog, two);
  await queue(catalog, one);
  assert.deepEqual(catalog.read().passwordRemovals, [
    { accessId: one },
    { accessId: two },
  ]);
});

test("a restored access keeps its current revision, as a file and in the vault", async (t) => {
  const { catalog, store, stop, restart, records, row, dataDir } = await vaultFixture(t);
  const access = await store.create(sftp());
  const stored = row(access.id);
  await stop();
  await store.remove(access.id);
  assert.deepEqual(catalog.read().passwordRemovals, [{ accessId: access.id }]);
  await restart();
  // A restore brings the access back with its id and a password file.
  const restored = randomUUID();
  await writeRow(catalog, { ...stored, credentialRevision: restored });
  store.passwords.write(access.id, restored, "pw-restored");
  assert.deepEqual(await drain(catalog, store), { done: 1, left: 0 });
  assert.deepEqual(fs.readdirSync(passwordFolder(dataDir, access.id)), [restored]);
  assert.deepEqual(await records(access.id), []);
  // Moved into the vault, the restored revision survives the next drain too.
  await store.passwordBackend.put(
    { ...stored, accessId: access.id, revision: restored },
    "pw-restored",
  );
  fs.rmSync(store.passwords.file(access.id, restored));
  await queue(catalog, access.id);
  assert.deepEqual(await drain(catalog, store), { done: 1, left: 0 });
  assert.deepEqual(await revisionsOf(records, access.id), [restored]);
});

test("a drain keeps the revision the catalog names now, not the one at queueing", async (t) => {
  const { catalog, store, records, row } = await vaultFixture(t);
  const access = await store.create(sftp());
  const first = row(access.id).credentialRevision;
  await queue(catalog, access.id);
  // An older release changes the password: a new file, the catalog names it.
  const second = randomUUID();
  store.passwords.write(access.id, second, "pw-older-release");
  store.passwords.settle(access.id);
  await writeRow(catalog, { ...row(access.id), credentialRevision: second });
  assert.deepEqual(await drain(catalog, store), { done: 1, left: 0 });
  assert.equal(store.passwords.read(access.id, second), "pw-older-release");
  assert.deepEqual(await records(access.id), []);
  assert.notEqual(first, second);
});

test("a rollback the vault cannot finish queues the access and a later drain removes the orphan", async (t) => {
  const { catalog, store, stop, restart, records, row } = await vaultFixture(t);
  const access = await store.create(sftp());
  const old = row(access.id).credentialRevision;
  await assert.rejects(
    catalog.run(async () => {
      catalog.beforeCommit(() => {
        throw new Error("commit refused");
      });
      await store.update(access.id, { password: "pw-new" });
      await stop();
    }),
    /commit refused/,
  );
  await catalog.run(() => {});
  assert.deepEqual(catalog.read().passwordRemovals, [{ accessId: access.id }]);
  await restart();
  assert.equal((await records(access.id)).length, 2);
  assert.deepEqual(await drain(catalog, store), { done: 1, left: 0 });
  assert.deepEqual(await revisionsOf(records, access.id), [old]);
  assert.equal(row(access.id).credentialRevision, old);
});

test("a rolled-back create with the vault down leaves no record after the drain", async (t) => {
  const { dataDir, catalog, store, stop, restart, records } = await vaultFixture(t);
  let created;
  await assert.rejects(
    catalog.run(async () => {
      catalog.beforeCommit(() => {
        throw new Error("commit refused");
      });
      created = await store.create(sftp());
      await stop();
    }),
    /commit refused/,
  );
  await catalog.run(() => {});
  assert.deepEqual(catalog.read().passwordRemovals, [{ accessId: created.id }]);
  assert.equal(fs.existsSync(passwordFolder(dataDir, created.id)), false);
  await restart();
  assert.equal((await records(created.id)).length, 1);
  assert.deepEqual(await drain(catalog, store), { done: 1, left: 0 });
  assert.deepEqual(await records(created.id), []);
});

test("a vault without a relay keeps the entry and removes nothing the catalog keeps", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog });
  const access = await store.create(sftp());
  const revision = catalog.read().sftpHosts[0].credentialRevision;
  const gone = randomUUID();
  await queue(catalog, access.id);
  await queue(catalog, gone);
  const calls = [];
  const backend = {
    mode: "vault",
    relay: null,
    async has() {
      return true;
    },
    async remove(accessId, options) {
      calls.push([accessId, options]);
    },
  };
  assert.deepEqual(await drainPasswordRemovals({ catalog, backend, log: quiet }), {
    done: 0,
    left: 2,
  });
  assert.deepEqual(calls, [
    [access.id, { keepRevision: revision }],
    [gone, {}],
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

test("without a relay a password in the vault is kept queued, not reported missing", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog });
  const access = await store.create(sftp());
  await queue(catalog, access.id);
  const calls = [];
  // A vault serving no relay: has() cannot see its records and answers false.
  const backend = {
    mode: "vault",
    relay: null,
    async has() {
      return false;
    },
    async remove(accessId, options) {
      calls.push([accessId, options]);
    },
  };
  const lines = [];
  const missing = [];
  const result = await drainPasswordRemovals({
    catalog,
    backend,
    log: { warn: (line) => lines.push(line), info() {} },
    onMissing: (accessId) => missing.push(accessId),
  });
  assert.deepEqual(result, { done: 0, left: 1 });
  assert.deepEqual(catalog.read().passwordRemovals, [{ accessId: access.id }]);
  assert.deepEqual(calls, []);
  assert.deepEqual(missing, []);
  assert.deepEqual(lines, []);
});

test("switching to a key removes the records, queued while the vault is down, and back", async (t) => {
  const { catalog, store, stop, restart, records, row } = await vaultFixture(t);
  const key = await store.keyStore.create({ name: "Deploy key" });
  const first = await store.create(sftp());
  const second = await store.create(sftp({ name: "Second" }));
  await store.update(first.id, { auth: "key", keyId: key.id });
  assert.deepEqual(await records(first.id), []);
  await stop();
  await store.update(second.id, { auth: "key", keyId: key.id });
  assert.deepEqual(catalog.read().passwordRemovals, [{ accessId: second.id }]);
  await restart();
  assert.deepEqual(await drain(catalog, store), { done: 1, left: 0 });
  assert.deepEqual(await records(second.id), []);
  await store.update(first.id, { auth: "password", password: "pw-back" });
  assert.deepEqual(await revisionsOf(records, first.id), [
    row(first.id).credentialRevision,
  ]);
});

test("a rename keeps the binding whatever form the stored host key has", async (t) => {
  const { catalog, store, records, row } = await vaultFixture(t);
  const access = await store.create(sftp({ hostKey: `${hostKey} owner@laptop` }));
  assert.equal(row(access.id).hostKey, hostKey);
  const stored = await records(access.id);
  await store.update(access.id, { name: "Renamed" });
  // A row an older release kept with a comment and extra spaces.
  await writeRow(catalog, {
    ...row(access.id),
    hostKey: `${hostKey.replace(" ", "  ")} c`,
  });
  await store.update(access.id, { name: "Renamed again" });
  assert.equal(row(access.id).name, "Renamed again");
  assert.deepEqual(await records(access.id), stored);
});

// A vault backend whose passwords are files: a vault without a relay.
const relayless = (store, extra = {}) => ({
  ...createFilePasswordBackend({ passwords: store.passwords }),
  mode: "vault",
  ...extra,
});

test("without a relay a binding change needs no password", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog });
  store.passwordBackend = relayless(store);
  const access = await store.create(sftp());
  const revision = catalog.read().sftpHosts[0].credentialRevision;
  await store.update(access.id, { host: "other.example.test", hostKey: otherHostKey });
  assert.equal(catalog.read().sftpHosts[0].credentialRevision, revision);
  assert.equal(catalog.read().sftpHosts[0].host, "other.example.test");
});

test("a password the vault refuses is a failed save, not a rebind", async (t) => {
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog });
  const access = await store.create(sftp());
  const before = JSON.stringify(catalog.read());
  store.passwordBackend = relayless(store, {
    async put() {
      throw Object.assign(new Error("refused"), { code: "SSH_VAULT_REFUSED" });
    },
  });
  const failed = { status: 400, message: serverMessages.ssh.accessSaveFailed };
  await assert.rejects(store.update(access.id, { password: "pw-new" }), failed);
  await assert.rejects(store.create(sftp()), failed);
  assert.equal(JSON.stringify(catalog.read()), before);
});

test("the projection marks a password in the vault, never one in a file", async (t) => {
  const { store } = await vaultFixture(t);
  const access = await store.create(sftp());
  assert.equal(access.passwordInVault, true);
  assert.equal(store.get(access.id).passwordInVault, true);
  // The mark is read-only: a save never stores it in the catalog row.
  await store.update(access.id, { name: "Renamed" });
  assert.equal(
    store.raw().some((row) => "passwordInVault" in row),
    false,
  );
  // A password in a file (file mode, or vault mode without a relay) has no mark.
  const dataDir = dataFolder(t);
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const files = new SshAccessStore({ dataDir, catalog });
  const file = await files.create(sftp());
  assert.equal(file.hasPassword, true);
  assert.equal("passwordInVault" in file, false);
  files.passwordBackend = relayless(files);
  assert.equal("passwordInVault" in files.get(file.id), false);
});

test("the UI path changes and deletes a vault password inside its outer mutation", async (t) => {
  const { SshManagement } = await import("../../server/features/ssh/ssh-management.js");
  const { dataDir, catalog, store, records, row } = await vaultFixture(t);
  const management = new SshManagement({ dataDir });
  t.after(() => management.close());
  await management.ready;
  // The production store of a vault-mode instance, on the catalog its mutations use.
  management.catalog = catalog;
  management.store = store;
  const access = await management.performUi("createHost", { ...sftp(), projectId: null });
  const first = row(access.id).credentialRevision;
  // Session configs take the new login before the old record goes.
  const seen = [];
  store.beforePasswordDrain = async () =>
    seen.push((await records(access.id)).map((record) => record.revision));
  await management.performUi("updateHost", {
    id: access.id,
    body: { password: "pw-changed" },
  });
  const second = row(access.id).credentialRevision;
  assert.notEqual(second, first);
  await until(async () => (await records(access.id)).length === 1);
  assert.deepEqual(
    (await records(access.id)).map((record) => record.revision),
    [second],
  );
  assert.deepEqual(seen, [[first, second].sort()]);
  assert.deepEqual(catalog.read().passwordRemovals, []);

  await management.performUi("removeHost", { id: access.id });
  assert.equal(row(access.id), undefined);
  await until(async () => (await records(access.id)).length === 0);
  assert.deepEqual(catalog.read().passwordRemovals, []);
  assert.equal(fs.existsSync(passwordFolder(dataDir, access.id)), false);
});

async function until(check, { timeout = 5000 } = {}) {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
