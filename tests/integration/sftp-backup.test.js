import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";
import { decryptCredentials } from "../../server/features/operations/archive.js";
import { ProjectMemory } from "../../server/features/memory/project-memory.js";
import { projectScope } from "../../server/features/memory/project-scope.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { queuePasswordRemoval } from "../../server/features/ssh/vault-password-removals.js";
import {
  captureSftpHosts,
  mergeRestoredSftpHosts,
  restoreSftpHosts,
  sftpHostsMember,
  sftpHostsOmission,
  sftpRestoreFile,
  unreadableSftpHostOmission,
} from "../../server/features/ssh/sftp-backup.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { archiveText, loadArchive } from "../helpers/backup-archive.js";
import { startSftpServer } from "../helpers/sftp-server.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

const passphrase = "sftp backup passphrase";
const secret = "pw-secret-7c41e";

async function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-sb-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const server = await startSftpServer({ users: { deploy: { password: secret } } });
  t.after(() => server.close());
  const dataDir = path.join(root, "live");
  fs.mkdirSync(dataDir);
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  const memory = new ProjectMemory({ dataDir });
  const scope = await memory.register(project);
  memory.close();
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog });
  const endpoint = {
    host: server.host,
    port: server.port,
    username: "deploy",
    hostKey: server.hostKey,
  };
  const ssh = await store.create({ name: "Shell", ...endpoint });
  const sftp = await store.create({
    name: "Webspace",
    ...endpoint,
    type: "sftp",
    auth: "password",
    password: secret,
    projectId: scope.id,
  });
  const keyed = await store.create({
    name: "Keyed",
    ...endpoint,
    username: "other",
    type: "sftp",
    auth: "key",
  });
  return { root, dataDir, server, scope, store, ssh, sftp, keyed };
}

async function restore(root, dataDir, made, options = {}, name = made.backup.id) {
  const target = path.join(root, `restored-${name}`);
  const report = await new Restore({ dataDir }).apply({
    archive: made.file,
    targetDataDir: target,
    ...options,
  });
  return { target, report };
}

/** Starts the SSH catalog of a data folder the way the server does. */
function start(dataDir) {
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  return { catalog, store: new SshAccessStore({ dataDir, catalog }) };
}

const sealed = (dataDir, includeHistory = false) =>
  new Backup({ dataDir }).create({
    includeHistory,
    withCredentials: true,
    passphrase,
  });

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

test("ordinary backup has no SFTP password anywhere", async (t) => {
  const { dataDir } = await setup(t);
  const made = await new Backup({ dataDir }).create({ includeHistory: false });
  const archive = loadArchive(made.file);
  assert.equal(archive.credentials, undefined);
  const text = archiveText(made.file);
  for (const needle of [secret, "ssh/passwords", sftpHostsMember])
    assert.equal(text.includes(needle), false, needle);
  assert.equal(JSON.stringify(archive.manifest).includes(secret), false);
  assert.equal(
    archive.files.some((member) => member.path.startsWith("ssh/")),
    false,
  );
});

test("ordinary backup lists the SFTP omission", async (t) => {
  const { dataDir } = await setup(t);
  const backup = new Backup({ dataDir });
  assert.ok(backup.plan({}).omissions.includes(sftpHostsOmission));
  assert.equal(backup.plan({}).components.includes("sealed-sftp-hosts"), false);
  const made = await backup.create({ includeHistory: false });
  assert.ok(made.manifest.omissions.includes(sftpHostsOmission));
  const credentialed = backup.plan({ withCredentials: true });
  assert.ok(credentialed.components.includes("sealed-sftp-hosts"));
  assert.equal(credentialed.omissions.includes(sftpHostsOmission), false);
});

test("credential backup seals the SFTP host", async (t) => {
  const { dataDir, sftp, ssh, keyed } = await setup(t);
  // Also with sealed history, which adds a seal record to the capsule.
  for (const includeHistory of [false, true]) {
    const made = await sealed(dataDir, includeHistory);
    const archive = loadArchive(made.file);
    assert.equal(made.manifest.includeHistory, includeHistory);
    assert.equal(made.manifest.omissions.includes(sftpHostsOmission), false);
    for (const member of archive.files)
      assert.equal(
        Buffer.from(member.content, "base64").toString("latin1").includes(secret),
        false,
        member.path,
      );
    assert.equal(archiveText(made.file).includes(secret), false);
    assert.equal(JSON.stringify(archive.manifest).includes(secret), false);
    const opened = await decryptCredentials(archive.credentials, passphrase);
    const member = opened.find((entry) => entry.path === sftpHostsMember);
    assert.ok(member, opened.map((entry) => entry.path).join(","));
    const value = JSON.parse(Buffer.from(member.content, "base64").toString("utf8"));
    assert.deepEqual(
      value.hosts.map((row) => row.id),
      [sftp.id],
    );
    assert.deepEqual(value.passwords, { [sftp.id]: secret });
    const ids = JSON.stringify(opened);
    for (const left of [ssh.id, keyed.id]) assert.equal(ids.includes(left), false);
  }
});

test("an unreadable password is named as omitted", async (t) => {
  const { dataDir, sftp } = await setup(t);
  const directory = path.join(dataDir, "ssh/passwords", sftp.id);
  const [revision] = fs.readdirSync(directory).filter((name) => name !== ".pending");
  // The store refuses a password file others may read.
  fs.chmodSync(path.join(directory, revision), 0o644);
  const made = await sealed(dataDir);
  assert.ok(
    made.manifest.omissions.includes(unreadableSftpHostOmission("Webspace")),
    made.manifest.omissions.join("|"),
  );
  assert.equal(archiveText(made.file).includes(secret), false);
  const opened = await decryptCredentials(loadArchive(made.file).credentials, passphrase);
  assert.equal(
    opened.some((entry) => entry.path === sftpHostsMember),
    false,
  );
});

test("restore refuses crafted SFTP rows", async (t) => {
  const { dataDir, sftp } = await setup(t);
  const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, "ssh/catalog.json")));
  const row = catalog.sftpHosts.find((entry) => entry.id === sftp.id);
  const other = { ...row, id: "00000000-0000-4000-8000-000000000001" };
  const cases = [
    [{ ...row, keyId: "00000000-0000-4000-8000-000000000002" }],
    // Two hosts at one address: the first start would drop the second.
    [row, other],
  ];
  for (const hosts of cases) {
    const stage = fs.mkdtempSync(path.join(path.dirname(dataDir), "stage-"));
    fs.mkdirSync(path.join(stage, "ssh"), { mode: 0o700 });
    const passwords = Object.fromEntries(hosts.map((entry) => [entry.id, secret]));
    fs.writeFileSync(
      path.join(stage, sftpHostsMember),
      JSON.stringify({ version: 1, hosts, passwords }),
      { mode: 0o600 },
    );
    assert.throws(
      () => restoreSftpHosts(stage, []),
      (error) => error.message === serverMessages.backups.unexpectedComponent,
    );
    assert.equal(fs.existsSync(path.join(stage, sftpHostsMember)), false);
    assert.equal(fs.existsSync(path.join(stage, "ssh/passwords")), false);
  }
});

test("wrong passphrase restores nothing", async (t) => {
  const { root, dataDir } = await setup(t);
  const made = await sealed(dataDir);
  const before = fs.readdirSync(root).sort();
  const target = path.join(root, "restored-wrong");
  await assert.rejects(
    new Restore({ dataDir }).apply({
      archive: made.file,
      targetDataDir: target,
      passphrase: "not the right passphrase",
    }),
    (error) => !error.message.includes(secret),
  );
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(fs.readdirSync(root).sort(), before);
  for (const file of walk(path.join(dataDir, "operations/restores")))
    assert.equal(fs.readFileSync(file, "latin1").includes(secret), false, file);
});

test("restore brings the password host back", async (t) => {
  const { root, dataDir, sftp } = await setup(t);
  const made = await sealed(dataDir);
  const { target, report } = await restore(root, dataDir, made, { passphrase });
  assert.deepEqual(report.sftpHosts, { restored: 1, withoutProject: 1 });
  // The password travelled: nothing is elsewhere.
  assert.equal(report.secretsElsewhere, undefined);
  assert.deepEqual(report.secretsNeverInBackup, ["mcpOAuthLogins", "speechKeys"]);
  assert.equal(JSON.stringify(report).includes(secret), false);
  // Only the password store holds the password; the capsule member is gone.
  assert.equal(fs.existsSync(path.join(target, sftpHostsMember)), false);
  const holding = walk(target).filter((file) =>
    fs.readFileSync(file, "latin1").includes(secret),
  );
  assert.equal(holding.length, 1, holding.join(","));
  assert.ok(holding[0].startsWith(path.join(target, "ssh/passwords", sftp.id)));
  assert.equal(fs.statSync(path.join(target, "ssh")).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(target, "ssh/passwords")).mode & 0o777, 0o700);
  // Until the first start imports the host, its password directory is still pending.
  assert.ok(fs.existsSync(path.join(target, "ssh/passwords", sftp.id, ".pending")));
  assert.ok(fs.existsSync(path.join(target, "ssh/sftp-restore.json")));
  const { store } = start(target);
  const back = store.list();
  assert.deepEqual(
    back.map((row) => [row.id, row.type, row.auth, row.hasPassword]),
    [[sftp.id, "sftp", "password", true]],
  );
  assert.equal(fs.statSync(holding[0]).mode & 0o777, 0o600);
  // The startup import settled the restored password instead of removing it.
  assert.equal(fs.existsSync(path.join(target, "ssh/sftp-restore.json")), false);
  assert.equal(
    fs.existsSync(path.join(target, "ssh/passwords", sftp.id, ".pending")),
    false,
  );
  assert.deepEqual(await store.test(sftp.id), { ok: true });
  // A second start keeps the host and its password.
  const again = start(target).store;
  assert.equal(again.list().length, 1);
  assert.equal(again.sftpConnection(sftp.id).password, secret);
});

test("restore maps the host's project", async (t) => {
  const { root, dataDir, sftp, scope } = await setup(t);
  const made = await sealed(dataDir);
  const moved = path.join(root, "moved");
  fs.mkdirSync(moved);
  const { target, report } = await restore(root, dataDir, made, {
    passphrase,
    projectMap: { [scope.id]: moved },
  });
  assert.deepEqual(report.sftpHosts, { restored: 1, withoutProject: 0 });
  const expected = (await projectScope(moved, { known: false })).id;
  assert.notEqual(expected, scope.id);
  assert.equal(start(target).store.get(sftp.id).projectId, expected);
  // Without a mapping the host comes back without a project.
  const { target: unmapped } = await restore(
    root,
    dataDir,
    made,
    { passphrase },
    "unmapped",
  );
  assert.equal(start(unmapped).store.get(sftp.id).projectId, null);
});

test("key SFTP host and SSH host stay omitted", async (t) => {
  const { root, dataDir, ssh, keyed } = await setup(t);
  const made = await sealed(dataDir);
  assert.ok(
    made.manifest.omissions.includes(
      "Managed SSH accesses, private keys and session assignments",
    ),
  );
  const { target } = await restore(root, dataDir, made, { passphrase });
  const ids = start(target)
    .store.list()
    .map((row) => row.id);
  for (const id of [ssh.id, keyed.id]) assert.equal(ids.includes(id), false);
  assert.equal(fs.existsSync(path.join(target, "ssh/keys", keyed.keyId ?? "-")), false);
});

test("restore does not duplicate an existing host", async (t) => {
  const { root, dataDir, sftp } = await setup(t);
  const made = await sealed(dataDir);
  const { target } = await restore(root, dataDir, made, { passphrase });
  const pending = path.join(target, "ssh/sftp-restore.json");
  const copy = fs.readFileSync(pending);
  start(target);
  // An import interrupted after its catalog write runs again on the next start.
  fs.writeFileSync(pending, copy, { mode: 0o600 });
  const { store, catalog } = start(target);
  assert.deepEqual(
    store.list().map((row) => row.id),
    [sftp.id],
  );
  assert.equal(fs.existsSync(pending), false);
  // A host with another id at the same address is not added twice either.
  const restored = JSON.parse(copy);
  restored.hosts[0].id = "00000000-0000-4000-8000-000000000000";
  fs.writeFileSync(pending, JSON.stringify(restored), { mode: 0o600 });
  start(target);
  assert.equal(JSON.parse(fs.readFileSync(catalog.file, "utf8")).sftpHosts.length, 1);
  assert.equal(start(target).store.sftpConnection(sftp.id).password, secret);
});

// Vault mode: a password the vault holds cannot be read, so the host travels without it
// and the restored instance decides at its start whether the vault still has it.

function collector() {
  const lines = [];
  return { lines, warn: (line) => lines.push(String(line)), info: () => {} };
}

const assertNoSecret = (lines) => {
  for (const line of lines)
    assert.equal(line.includes(secret), false, "no password in a log");
};

/** The SSH catalog and store of a data folder; `enrollment` null opens it in file mode. */
function open(dataDir, enrollment = null) {
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const keyBackend = createKeyBackend({ dataDir, enrollment });
  const store = new SshAccessStore({ dataDir, catalog, keyBackend });
  return {
    catalog,
    store,
    row: (id) => catalog.read().sftpHosts.find((item) => item.id === id),
  };
}

/** A server start: opens the folder and runs the start's vault wiring. */
async function firstStart(dataDir, enrollment = null) {
  const log = collector();
  const opened = open(dataDir, enrollment);
  await wireSshVault({ dataDir }, { store: opened.store }, () => ({ invalidate() {} }), {
    log,
  });
  assertNoSecret(log.lines);
  return opened;
}

async function daemon(t) {
  const layout = vault.layout([{ instanceId: "a" }, { instanceId: "b" }]);
  let running = vault.start(layout);
  t.after(async () => {
    if (running.child.exitCode === null) running.child.kill("SIGTERM");
    await running.exited;
  });
  await running.ready;
  const [a, b] = layout.entries.map(({ instanceId, socket }) => ({ instanceId, socket }));
  return {
    a,
    b,
    async stop() {
      running.child.kill("SIGTERM");
      await running.exited;
    },
    async restart() {
      running = vault.start(layout);
      await running.ready;
    },
    records: (id, instance = a) =>
      new VaultClient({
        socket: instance.socket,
        access: accessForSocket(instance.socket),
      }).listPasswords(id),
  };
}

// Lists `dataDir` as instance `a` through the enrollment test hook, so the backup's
// capture sees vault mode the way the server does.
function enrollForBackup(t, root, dataDir, socket) {
  const file = path.join(root, "enrolled.json");
  const entry = { uid: process.getuid(), dataDir, instanceId: "a", socket };
  fs.writeFileSync(file, JSON.stringify({ version: 1, instances: [entry] }));
  const previous = process.env.AGENTPIER_VAULT_ENROLLMENT;
  process.env.AGENTPIER_VAULT_ENROLLMENT = file;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENTPIER_VAULT_ENROLLMENT;
    else process.env.AGENTPIER_VAULT_ENROLLMENT = previous;
  });
}

async function vaultSetup(t, { fileMode = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-sbv-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const server = await startSftpServer({ users: { deploy: { password: secret } } });
  t.after(() => server.close());
  const vaultd = await daemon(t);
  const dataDir = path.join(root, "live");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const live = open(dataDir, fileMode ? null : vaultd.a);
  const access = await live.store.create({
    name: "Webspace",
    host: server.host,
    port: server.port,
    username: "deploy",
    hostKey: server.hostKey,
    type: "sftp",
    auth: "password",
    password: secret,
  });
  const revision = live.row(access.id).credentialRevision;
  const file = path.join(dataDir, "ssh/passwords", access.id, revision);
  assert.equal(fs.existsSync(file), fileMode, "where the password went");
  return { root, server, vaultd, dataDir, live, access, revision };
}

const passwordFiles = (dataDir, id) => {
  const folder = path.join(dataDir, "ssh/passwords", id);
  return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
};

test("vault mode keeps a password host in the capsule without its password", async (t) => {
  const { dataDir, sftp } = await setup(t);
  const directory = path.join(dataDir, "ssh/passwords", sftp.id);
  const [revision] = fs.readdirSync(directory).filter((name) => name !== ".pending");
  // A password file is read even in vault mode (it was not moved yet).
  const filed = captureSftpHosts(dataDir, { vault: true });
  assert.deepEqual(filed.passwords, { [sftp.id]: secret });
  // Moved into the vault: no file is left to read.
  fs.rmSync(path.join(directory, revision));
  const captured = captureSftpHosts(dataDir, { vault: true });
  assert.deepEqual(
    captured.hosts.map((row) => [row.id, row.credentialRevision]),
    [[sftp.id, revision]],
  );
  assert.equal(Object.hasOwn(captured.passwords, sftp.id), false);
  assert.deepEqual(captured.omissions, []);
  // File mode still omits it.
  const plain = captureSftpHosts(dataDir, { vault: false });
  assert.deepEqual(plain.hosts, []);
  assert.deepEqual(plain.omissions, [unreadableSftpHostOmission("Webspace")]);
});

test("a restored row with a null revision and a password is refused", async (t) => {
  const { dataDir, sftp } = await setup(t);
  const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, "ssh/catalog.json")));
  const row = { ...catalog.sftpHosts.find((entry) => entry.id === sftp.id) };
  row.credentialRevision = null;
  const stage = (passwords) => {
    const folder = fs.mkdtempSync(path.join(path.dirname(dataDir), "stage-"));
    fs.mkdirSync(path.join(folder, "ssh"), { mode: 0o700 });
    fs.writeFileSync(
      path.join(folder, sftpHostsMember),
      JSON.stringify({ version: 1, hosts: [row], passwords }),
      { mode: 0o600 },
    );
    return folder;
  };
  assert.throws(
    () => restoreSftpHosts(stage({ [sftp.id]: secret }), []),
    (error) => error.message === serverMessages.backups.unexpectedComponent,
  );
  // Without a password it is a host whose password is missing.
  const missing = stage({});
  assert.deepEqual(restoreSftpHosts(missing, []), { restored: 1, withoutProject: 1 });
  assert.equal(fs.existsSync(path.join(missing, "ssh/passwords")), false);
  const restored = await firstStart(missing);
  assert.equal(restored.store.get(sftp.id).hasPassword, false);
});

test("restore brings a vault-mode host back without a password", async (t) => {
  const { root, dataDir, vaultd, access, revision } = await vaultSetup(t);
  enrollForBackup(t, root, dataDir, vaultd.a.socket);
  // A plain backup is unchanged: no SFTP host, the omission listed.
  const plain = await new Backup({ dataDir }).create({ includeHistory: false });
  assert.ok(plain.manifest.omissions.includes(sftpHostsOmission));
  assert.equal(archiveText(plain.file).includes(access.id), false);
  const made = await sealed(dataDir);
  assert.equal(
    made.manifest.omissions.includes(unreadableSftpHostOmission("Webspace")),
    false,
  );
  const opened = await decryptCredentials(loadArchive(made.file).credentials, passphrase);
  const member = opened.find((entry) => entry.path === sftpHostsMember);
  const value = JSON.parse(Buffer.from(member.content, "base64").toString("utf8"));
  assert.deepEqual(
    value.hosts.map((row) => [row.id, row.credentialRevision]),
    [[access.id, revision]],
  );
  assert.deepEqual(value.passwords, {});
  // Another machine without a vault, and another vault instance: the host is back,
  // asks for its password, and works once it is entered.
  for (const [name, enrollment] of [
    ["files", null],
    ["fresh-vault", vaultd.b],
  ]) {
    const { target, report } = await restore(root, dataDir, made, { passphrase }, name);
    assert.deepEqual(report.sftpHosts, { restored: 1, withoutProject: 0 });
    // The report names the host whose password stayed in the vault.
    assert.deepEqual(report.secretsElsewhere, { sftpHosts: ["Webspace"] });
    assert.deepEqual(passwordFiles(target, access.id), []);
    const { store, catalog } = await firstStart(target, enrollment);
    assert.deepEqual(
      store.list().map((row) => [row.id, row.hasPassword]),
      [[access.id, false]],
    );
    assert.equal(catalog.read().sftpHosts[0].credentialRevision, null);
    assert.deepEqual(catalog.read().passwordRemovals, []);
    await assert.rejects(
      store.test(access.id),
      (error) => error.message === serverMessages.ssh.passwordUnavailable,
    );
    const saved = await store.update(access.id, { password: secret });
    await store.passwordDrain;
    assert.equal(saved.hasPassword, true);
    assert.deepEqual(await store.test(access.id), { ok: true });
    if (enrollment)
      assert.deepEqual(
        (await vaultd.records(access.id, enrollment)).map((record) => record.revision),
        [catalog.read().sftpHosts[0].credentialRevision],
      );
  }
});

test("a vault-mode restore onto the same vault keeps the record it names", async (t) => {
  const { root, dataDir, vaultd, live, access, revision } = await vaultSetup(t);
  enrollForBackup(t, root, dataDir, vaultd.a.socket);
  const made = await sealed(dataDir);
  // Deleted while the vault was down: queued, and the vault still holds the record.
  await vaultd.stop();
  await live.store.remove(access.id);
  await live.store.passwordDrain;
  assert.deepEqual(live.catalog.read().passwordRemovals, [{ accessId: access.id }]);
  await vaultd.restart();
  const { target } = await restore(root, dataDir, made, { passphrase });
  const { store, catalog, row } = await firstStart(target, vaultd.a);
  assert.equal(row(access.id).credentialRevision, revision);
  assert.equal(store.get(access.id).hasPassword, true);
  assert.deepEqual(catalog.read().passwordRemovals, []);
  assert.deepEqual(
    (await vaultd.records(access.id)).map((record) => record.revision),
    [revision],
  );
  assert.deepEqual(await store.test(access.id), { ok: true });
});

test("a vault-mode restore whose revision the vault lost asks for the password", async (t) => {
  const { root, dataDir, vaultd, live, access, revision } = await vaultSetup(t);
  enrollForBackup(t, root, dataDir, vaultd.a.socket);
  const made = await sealed(dataDir);
  await live.store.update(access.id, { password: "changed after the backup" });
  await live.store.passwordDrain;
  const newer = live.row(access.id).credentialRevision;
  assert.deepEqual(
    (await vaultd.records(access.id)).map((record) => record.revision),
    [newer],
  );
  const { target } = await restore(root, dataDir, made, { passphrase });
  // A vault that does not answer decides nothing: the next start asks again.
  await vaultd.stop();
  const down = await firstStart(target, vaultd.a);
  assert.equal(down.row(access.id).credentialRevision, revision);
  assert.deepEqual(down.catalog.read().passwordRemovals, [
    { accessId: access.id, restoredRevision: revision },
  ]);
  await vaultd.restart();
  const { store, catalog, row } = await firstStart(target, vaultd.a);
  assert.equal(row(access.id).credentialRevision, null);
  assert.equal(store.get(access.id).hasPassword, false);
  assert.deepEqual(catalog.read().passwordRemovals, []);
  await store.update(access.id, { password: secret });
  await store.passwordDrain;
  assert.deepEqual(await store.test(access.id), { ok: true });
  // Entering it removed the newer record the restored catalog did not know.
  assert.deepEqual(
    (await vaultd.records(access.id)).map((record) => record.revision),
    [row(access.id).credentialRevision],
  );
});

test("a backup from before the move restored after it moves under a fresh revision", async (t) => {
  const { root, dataDir, vaultd, access, revision } = await vaultSetup(t, {
    fileMode: true,
  });
  const made = await sealed(dataDir);
  // The live instance is enrolled later: its start moves the file to R'.
  const moved = await firstStart(dataDir, vaultd.a);
  const vaulted = moved.row(access.id).credentialRevision;
  assert.notEqual(vaulted, revision);
  assert.deepEqual(
    (await vaultd.records(access.id)).map((record) => record.revision),
    [vaulted],
  );
  const { target } = await restore(root, dataDir, made, { passphrase });
  assert.deepEqual(
    passwordFiles(target, access.id).sort(),
    [".pending", revision].sort(),
  );
  const { store, catalog, row } = await firstStart(target, vaultd.a);
  const fresh = row(access.id).credentialRevision;
  assert.ok(![revision, vaulted].includes(fresh), "a fresh revision");
  assert.deepEqual(
    (await vaultd.records(access.id)).map((record) => record.revision),
    [fresh],
  );
  assert.deepEqual(passwordFiles(target, access.id), []);
  assert.deepEqual(catalog.read().passwordRemovals, []);
  assert.deepEqual(await store.test(access.id), { ok: true });
});

test("importing restored hosts keeps the queued reconciliations", async (t) => {
  const { dataDir, sftp } = await setup(t);
  const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, "ssh/catalog.json")));
  const row = catalog.sftpHosts.find((entry) => entry.id === sftp.id);
  const root = fs.mkdtempSync(path.join(path.dirname(dataDir), "import-"));
  const file = path.join(root, sftpRestoreFile);
  const other = "00000000-0000-4000-8000-000000000009";
  const current = {
    version: 1,
    keys: [],
    hosts: [],
    sftpHosts: [],
    receipts: [],
    projects: [],
    passwordRemovals: [{ accessId: other }, { accessId: row.id }],
  };
  fs.writeFileSync(file, JSON.stringify({ version: 1, hosts: [row] }));
  // Without its password file: the start's reconciliation decides about it.
  assert.deepEqual(mergeRestoredSftpHosts(file, current).passwordRemovals, [
    { accessId: other },
    { accessId: row.id, restoredRevision: row.credentialRevision },
  ]);
  // With its password file nothing is added.
  fs.mkdirSync(path.join(root, "passwords", row.id), { recursive: true });
  fs.writeFileSync(path.join(root, "passwords", row.id, row.credentialRevision), secret);
  assert.deepEqual(
    mergeRestoredSftpHosts(file, current).passwordRemovals,
    current.passwordRemovals,
  );
});

test("vault mode still names a password file that cannot be read", async (t) => {
  const { dataDir, sftp } = await setup(t);
  const directory = path.join(dataDir, "ssh/passwords", sftp.id);
  const [revision] = fs.readdirSync(directory).filter((name) => name !== ".pending");
  // Not moved into the vault: the file exists, but the store refuses to read it.
  fs.chmodSync(path.join(directory, revision), 0o644);
  const captured = captureSftpHosts(dataDir, { vault: true });
  assert.deepEqual(captured.hosts, []);
  assert.deepEqual(captured.passwords, {});
  assert.deepEqual(captured.omissions, [unreadableSftpHostOmission("Webspace")]);
});

test("a file-mode start without restored hosts leaves the catalog untouched", async (t) => {
  const { dataDir, sftp } = await setup(t);
  // A plain entry a folder kept from an earlier time in vault mode.
  const { catalog } = open(dataDir);
  await catalog.run(() => queuePasswordRemoval(catalog, sftp.id));
  const before = {
    content: fs.readFileSync(catalog.file),
    mtime: fs.statSync(catalog.file).mtimeMs,
  };
  await new Promise((resolve) => setTimeout(resolve, 20));
  await firstStart(dataDir);
  assert.deepEqual(fs.readFileSync(catalog.file), before.content);
  assert.equal(fs.statSync(catalog.file).mtimeMs, before.mtime);
});
