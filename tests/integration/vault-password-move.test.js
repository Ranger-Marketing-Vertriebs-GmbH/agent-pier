// Moving the SFTP password files of an installation that was enrolled later into the
// vault, at the next server start, against the real vault daemon (unprivileged,
// temporary folders) and an in-process SFTP target that checks the password. Each move
// stores the password under a fresh revision, commits it, and only then lets the
// reconciliation remove the old file. Interruptions are prepared by hand.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { movePasswordsToVault } from "../../server/features/ssh/vault-password-move.js";
import {
  drainPasswordRemovals,
  queuePasswordRemoval,
} from "../../server/features/ssh/vault-password-removals.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { startSftpServer } from "../helpers/sftp-server.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

const PASSWORD = "pw 'secret' %s \\ äö 🔑";

// A log that keeps every line, so a test can prove no password reached it.
function collector() {
  const lines = [];
  return {
    lines,
    warn: (line) => lines.push(String(line)),
    info: (line) => lines.push(String(line)),
  };
}

async function target(t) {
  const server = await startSftpServer({ users: { deploy: { password: PASSWORD } } });
  t.after(() => server.close());
  return server;
}

async function daemon(t, instances = [{ instanceId: "a" }]) {
  const layout = vault.layout(instances);
  let running = vault.start(layout);
  const stop = async () => {
    if (running.child.exitCode === null) running.child.kill("SIGTERM");
    await running.exited;
  };
  t.after(stop);
  await running.ready;
  return {
    layout,
    stop,
    stderr: () => running.stderr(),
    async restart() {
      running = vault.start(layout);
      await running.ready;
    },
  };
}

/**
 * An installation whose password accesses were saved in file mode; `enroll(socket)`
 * opens the same data in vault mode, as the next start after enrolling does.
 */
async function installation(t, server, count = 1) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-vpm-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const fileCatalog = new SshCatalog({ dataDir });
  fileCatalog.migrate();
  const fileStore = new SshAccessStore({ dataDir, catalog: fileCatalog });
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const access = await fileStore.create({
      name: `Site ${index}`,
      host: server.host,
      port: server.port,
      username: "deploy",
      hostKey: server.hostKey,
      type: "sftp",
      auth: "password",
      password: PASSWORD,
    });
    ids.push(access.id);
  }
  const passwords = path.join(dataDir, "ssh", "passwords");
  return {
    dataDir,
    ids,
    passwords,
    files: () =>
      fs.existsSync(passwords)
        ? fs.readdirSync(passwords, { recursive: true }).map(String).sort()
        : [],
    enroll(socket, instanceId = "a") {
      const keyBackend = createKeyBackend({
        dataDir,
        enrollment: { instanceId, socket },
      });
      const catalog = new SshCatalog({ dataDir });
      catalog.migrate();
      const store = new SshAccessStore({ dataDir, catalog, keyBackend });
      const client = new VaultClient({ socket, access: accessForSocket(socket) });
      return {
        catalog,
        store,
        client,
        row: (id) => catalog.read().sftpHosts.find((item) => item.id === id),
        records: async (id) => await client.listPasswords(id),
        move: (log = collector()) =>
          movePasswordsToVault({ store, backend: store.passwordBackend, log }),
      };
    },
  };
}

const bindingOf = (row, revision = row.credentialRevision) => ({
  revision,
  host: row.host,
  port: row.port,
  username: row.username,
  hostKey: row.hostKey,
});

// The end state of a finished move: the catalog's revision is the only record, with the
// row's binding; no password file is left; nothing is queued; the target accepts it.
async function assertMoved(vaulted, installed, id, fileRevision) {
  const row = vaulted.row(id);
  assert.notEqual(row.credentialRevision, fileRevision, "a fresh revision");
  assert.deepEqual(await vaulted.records(id), [bindingOf(row)]);
  assert.equal(fs.existsSync(path.join(installed.passwords, id)), false);
  assert.deepEqual(vaulted.catalog.read().passwordRemovals, []);
  assert.deepEqual(await vaulted.store.test(id), { ok: true });
}

const assertNoPassword = (lines) => {
  for (const line of lines) assert.ok(!line.includes(PASSWORD), "no password in a log");
};

test("every password file moves, is proven by password-list and is deleted", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server, 3);
  const vaulted = installed.enroll(layout.entries[0].socket);
  const before = new Map(installed.ids.map((id) => [id, vaulted.row(id)]));
  const log = collector();
  const result = await vaulted.move(log);
  assert.deepEqual(result.moved.toSorted(), installed.ids.toSorted());
  assert.deepEqual(result.kept, []);
  assert.equal(result.skipped, false);
  assert.deepEqual(installed.files(), []);
  for (const id of installed.ids) {
    await assertMoved(vaulted, installed, id, before.get(id).credentialRevision);
    // Only the revision changed: the binding is the one the owner saved.
    assert.deepEqual(
      { ...vaulted.row(id), credentialRevision: null },
      { ...before.get(id), credentialRevision: null },
    );
  }
  assertNoPassword(log.lines);
});

test("a second run changes nothing", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server, 2);
  const vaulted = installed.enroll(layout.entries[0].socket);
  await vaulted.move();
  const catalog = JSON.stringify(vaulted.catalog.read());
  const records = await Promise.all(installed.ids.map((id) => vaulted.records(id)));
  assert.deepEqual(await vaulted.move(), { moved: [], kept: [], skipped: false });
  assert.equal(JSON.stringify(vaulted.catalog.read()), catalog);
  assert.deepEqual(
    await Promise.all(installed.ids.map((id) => vaulted.records(id))),
    records,
  );
});

test("a run killed after the put finishes on the next start", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server);
  const [id] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  const row = vaulted.row(id);
  // The killed run had queued the access and put a fresh revision; an older crashed run
  // even left a record of the file's revision bound to an earlier port, which a put of
  // that revision with the current binding would be refused for.
  await vaulted.catalog.run(() => queuePasswordRemoval(vaulted.catalog, id));
  const orphan = randomUUID();
  await vaulted.client.putPassword({ accessId: id, ...bindingOf(row, orphan) }, PASSWORD);
  await vaulted.client.putPassword(
    { accessId: id, ...bindingOf(row), port: row.port + 1 },
    PASSWORD,
  );
  const result = await vaulted.move();
  assert.deepEqual(result.moved, [id]);
  await assertMoved(vaulted, installed, id, row.credentialRevision);
});

test("a run killed after the commit or before the file removal finishes on the next start", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  for (const staleRecord of [true, false]) {
    const installed = await installation(t, server);
    const [id] = installed.ids;
    const vaulted = installed.enroll(layout.entries[0].socket);
    const row = vaulted.row(id);
    const next = randomUUID();
    await vaulted.client.putPassword({ accessId: id, ...bindingOf(row, next) }, PASSWORD);
    // Killed before the reconciliation: the file's revision may still have a record.
    if (staleRecord)
      await vaulted.client.putPassword({ accessId: id, ...bindingOf(row) }, PASSWORD);
    await vaulted.catalog.run(() => {
      vaulted.catalog.replacePart(
        "sftpHosts",
        vaulted.catalog
          .read()
          .sftpHosts.map((item) =>
            item.id === id ? { ...item, credentialRevision: next } : item,
          ),
      );
      queuePasswordRemoval(vaulted.catalog, id);
    });
    assert.equal(
      fs.existsSync(path.join(installed.passwords, id, row.credentialRevision)),
      true,
    );
    const result = await vaulted.move();
    assert.deepEqual(result.moved, [], "nothing was left to move");
    assert.equal(vaulted.row(id).credentialRevision, next);
    await assertMoved(vaulted, installed, id, row.credentialRevision);
  }
});

test("an unreadable password file stays and counts as needing attention", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server, 2);
  const [bad, good] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  const revision = vaulted.row(bad).credentialRevision;
  const file = path.join(installed.passwords, bad, revision);
  fs.chmodSync(file, 0o644);
  const log = collector();
  const status = await wireSshVault(
    { dataDir: installed.dataDir },
    { store: vaulted.store },
    () => ({ invalidate() {} }),
    { log },
  );
  assert.equal(fs.existsSync(file), true);
  assert.equal(vaulted.row(bad).credentialRevision, revision);
  assert.deepEqual(await vaulted.records(bad), []);
  assert.deepEqual(vaulted.catalog.read().passwordRemovals, []);
  assert.equal(fs.existsSync(path.join(installed.passwords, good)), false);
  assert.equal((await status.read()).passwordsNeedingAttention, 1);
  // The same rule marks the access: the marks add up to the count.
  const marked = () =>
    vaulted.store
      .list()
      .filter((access) => access.passwordNeedsAttention === true)
      .map((access) => access.id);
  assert.deepEqual(marked(), [bad]);
  // Fixed by the owner: the next start moves it and the count drops.
  fs.chmodSync(file, 0o600);
  const result = await vaulted.move(log);
  assert.deepEqual(result, { moved: [bad], kept: [], skipped: false });
  assert.equal((await status.read()).passwordsNeedingAttention, 0);
  assert.deepEqual(marked(), []);
  // A current revision found nowhere counts and is marked the same way.
  vaulted.store.missingPasswords.set(good, vaulted.row(good).credentialRevision);
  assert.equal((await status.read()).passwordsNeedingAttention, 1);
  assert.deepEqual(marked(), [good]);
  // Named as missing, so the list gives it no storage mark (storage-marks.js).
  assert.deepEqual(
    vaulted.store
      .list()
      .filter((access) => access.passwordMissing === true)
      .map((access) => access.id),
    [good],
  );
  assertNoPassword(log.lines);
});

test("stale revision files of a moved access are deleted with it", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server);
  const [id] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  const row = vaulted.row(id);
  vaulted.store.passwords.write(id, randomUUID(), "an older password");
  vaulted.store.passwords.settle(id);
  assert.equal(fs.readdirSync(path.join(installed.passwords, id)).length, 2);
  assert.deepEqual((await vaulted.move()).moved, [id]);
  assert.deepEqual(installed.files(), []);
  await assertMoved(vaulted, installed, id, row.credentialRevision);
});

test("a stopped vault leaves every file and the move resolves", async (t) => {
  const server = await target(t);
  const { layout, stop } = await daemon(t);
  const installed = await installation(t, server, 2);
  const vaulted = installed.enroll(layout.entries[0].socket);
  const files = installed.files();
  const catalog = JSON.stringify(vaulted.catalog.read());
  await stop();
  const log = collector();
  assert.deepEqual(await vaulted.move(log), { moved: [], kept: [], skipped: true });
  assert.deepEqual(installed.files(), files);
  assert.equal(JSON.stringify(vaulted.catalog.read()), catalog);
  assertNoPassword(log.lines);
});

test("a vault that stops during the move keeps every password readable somewhere", async (t) => {
  const server = await target(t);
  const vaultd = await daemon(t);
  const installed = await installation(t, server, 3);
  const vaulted = installed.enroll(vaultd.layout.entries[0].socket);
  const backend = vaulted.store.passwordBackend;
  // The vault goes away right after the second put.
  const put = backend.put;
  let puts = 0;
  backend.put = async (...args) => {
    const answer = await put(...args);
    puts += 1;
    if (puts === 2) await vaultd.stop();
    return answer;
  };
  const log = collector();
  const result = await vaulted.move(log);
  assert.deepEqual(result.kept, []);
  assert.equal(result.skipped, false);
  // Every password is still reachable: as the file of the catalog's revision, or as the
  // vault's record of it.
  await vaultd.restart();
  for (const id of installed.ids) {
    const { credentialRevision } = vaulted.row(id);
    const file = fs.existsSync(path.join(installed.passwords, id, credentialRevision));
    const record = (await vaulted.records(id)).some(
      (item) => item.revision === credentialRevision,
    );
    assert.ok(file || record, `access ${id} keeps its password`);
  }
  // The next start finishes the job.
  backend.put = put;
  await vaulted.move();
  for (const id of installed.ids) {
    assert.deepEqual(await vaulted.records(id), [bindingOf(vaulted.row(id))]);
    assert.deepEqual(await vaulted.store.test(id), { ok: true });
  }
  assert.deepEqual(installed.files(), []);
  assertNoPassword(log.lines);
});

// The access still signs in with the file of `revision`, the only password it has.
async function assertKeptAsFile(vaulted, installed, id, revision) {
  assert.equal(vaulted.row(id).credentialRevision, revision);
  assert.deepEqual(fs.readdirSync(path.join(installed.passwords, id)), [revision]);
  assert.deepEqual(await vaulted.records(id), []);
  assert.deepEqual(vaulted.catalog.read().passwordRemovals, []);
  assert.deepEqual(await vaulted.store.test(id), { ok: true });
}

test("a relay gone during the move ends the run and keeps the file", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server, 3);
  const [first, second, third] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  const revisions = new Map(installed.ids.map((id) => [id, vaulted.row(id)]));
  const backend = vaulted.store.passwordBackend;
  // The second put finds no relay: like a vault without one, it writes a file.
  const put = backend.put;
  let puts = 0;
  backend.put = async (binding, password) => {
    puts += 1;
    if (puts !== 2) return put(binding, password);
    vaulted.store.passwords.write(binding.accessId, binding.revision, password);
    return "file";
  };
  const log = collector();
  const result = await vaulted.move(log);
  assert.deepEqual(result, { moved: [first], kept: [], skipped: false });
  assert.equal(puts, 2, "the run ended at the relay that went");
  assert.ok(log.lines.some((line) => line.includes("(SSH_VAULT_NO_RELAY)")));
  await assertMoved(vaulted, installed, first, revisions.get(first).credentialRevision);
  for (const id of [second, third])
    await assertKeptAsFile(vaulted, installed, id, revisions.get(id).credentialRevision);
  assertNoPassword(log.lines);
});

test("a put the vault refuses or does not prove keeps the file", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server, 3);
  const [refused, unproven, good] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  const revisions = new Map(installed.ids.map((id) => [id, vaulted.row(id)]));
  const backend = vaulted.store.passwordBackend;
  const { put, list } = backend;
  backend.put = async (binding, password) => {
    if (binding.accessId === refused)
      throw Object.assign(new Error("refused"), { code: "SSH_VAULT_REFUSED" });
    return put(binding, password);
  };
  // The vault stored the unproven access's record but lists another binding for it.
  backend.list = async (accessId) => {
    const records = await list(accessId);
    return accessId === unproven
      ? records.map((record) => ({ ...record, port: record.port + 1 }))
      : records;
  };
  const log = collector();
  const result = await vaulted.move(log);
  assert.deepEqual(result, { moved: [good], kept: [refused, unproven], skipped: false });
  backend.list = list;
  // The record of the unproven revision is gone again; the file is what signs in.
  for (const id of [refused, unproven])
    await assertKeptAsFile(vaulted, installed, id, revisions.get(id).credentialRevision);
  await assertMoved(vaulted, installed, good, revisions.get(good).credentialRevision);
  assert.ok(
    log.lines.some((line) => line.includes("2 SFTP password files could not be moved")),
  );
  assertNoPassword(log.lines);
});

// A vault that refuses this installation's access key: every keyed call is denied.
function refuseAccessKey(backend) {
  const calls = [];
  for (const name of ["put", "list", "has", "remove"]) {
    backend[name] = async () => {
      calls.push(name);
      throw Object.assign(new Error("denied"), { code: "SSH_VAULT_ACCESS_DENIED" });
    };
  }
  return calls;
}

test("a vault that refuses the access key stops the move at its first request", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server, 3);
  const vaulted = installed.enroll(layout.entries[0].socket);
  const files = installed.files();
  const rows = JSON.stringify(vaulted.catalog.read().sftpHosts);
  const calls = refuseAccessKey(vaulted.store.passwordBackend);
  const log = collector();
  const result = await vaulted.move(log);
  assert.deepEqual(result.kept, []);
  assert.deepEqual(result.moved, []);
  assert.deepEqual(calls, ["put"]);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /access key/);
  assert.equal(JSON.stringify(vaulted.catalog.read().sftpHosts), rows);
  assert.deepEqual(installed.files(), files);

  // Queued removals: the drain stops at its first denial and nothing is moved.
  await vaulted.catalog.run(() => {
    for (const id of installed.ids) queuePasswordRemoval(vaulted.catalog, id);
  });
  calls.length = 0;
  const again = collector();
  assert.deepEqual((await vaulted.move(again)).kept, []);
  assert.equal(calls.length, 1);
  assert.equal(again.lines.length, 1);
  assert.equal(vaulted.catalog.read().passwordRemovals.length, installed.ids.length);
});

// A vault of protocol 1: it answers key listings (none) and the version (1).
async function protocolOneVault(t) {
  const dir = fs.mkdtempSync("/tmp/apvm-");
  const socket = path.join(dir, "v.sock");
  const clients = new Set();
  const server = net.createServer((client) => {
    clients.add(client);
    client.on("data", (chunk) => {
      if (chunk[4] === 11) client.write(Buffer.from([0, 0, 0, 5, 12, 0, 0, 0, 0]));
      else client.write(Buffer.from([0, 0, 0, 5, 29, 0, 0, 0, 1]));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    for (const client of clients) client.destroy();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return socket;
}

test("a protocol-1 vault skips the move and the status says update needed", async (t) => {
  const server = await target(t);
  const socket = await protocolOneVault(t);
  const installed = await installation(t, server, 2);
  const files = installed.files();
  const vaulted = installed.enroll(socket);
  assert.deepEqual(await vaulted.move(), { moved: [], kept: [], skipped: true });
  assert.deepEqual(installed.files(), files);
  const status = await wireSshVault(
    { dataDir: installed.dataDir },
    { store: vaulted.store },
    () => ({ invalidate() {} }),
    { log: collector() },
  );
  const read = await status.read();
  assert.equal(read.updateNeeded, true);
  assert.equal(read.passwordsNeedingAttention, 0);
  assert.deepEqual(installed.files(), files);
});

test("a vault whose relay socket path is too long keeps the files and asks for nothing", async (t) => {
  const server = await target(t);
  // The agent socket fits the 103 bytes; the relay socket beside it does not.
  const probe = vault.layout([{ instanceId: "x" }]);
  const room = 103 - Buffer.byteLength(path.join(probe.runDir, "501-.sock")) - 2;
  const instanceId = "i".repeat(room);
  const { layout, stderr } = await daemon(t, [{ instanceId }]);
  assert.match(stderr(), /no relay, the socket path is too long/);
  const installed = await installation(t, server);
  const files = installed.files();
  const vaulted = installed.enroll(layout.entries[0].socket, instanceId);
  const status = await wireSshVault(
    { dataDir: installed.dataDir },
    { store: vaulted.store },
    () => ({ invalidate() {} }),
    { log: collector() },
  );
  assert.deepEqual(installed.files(), files);
  const read = await status.read();
  assert.deepEqual(
    [read.reachable, read.updateNeeded, read.passwordsNeedingAttention],
    [true, false, 0],
  );
  // Test connection keeps working from the file.
  assert.deepEqual(await vaulted.store.test(installed.ids[0]), { ok: true });
});

test("wireSshVault drains queued removals before and after it moves", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server);
  const [id] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  const row = vaulted.row(id);
  // Eight stray records of earlier failed saves fill the access's revisions: the move's
  // put is refused unless the queued reconciliation runs first.
  for (let index = 0; index < 8; index += 1)
    await vaulted.client.putPassword(
      { accessId: id, ...bindingOf(row, randomUUID()) },
      PASSWORD,
    );
  await vaulted.catalog.run(() => queuePasswordRemoval(vaulted.catalog, id));
  const invalidated = [];
  const status = await wireSshVault(
    { dataDir: installed.dataDir },
    { store: vaulted.store },
    () => ({ invalidate: (topic) => invalidated.push(topic) }),
    { log: collector() },
  );
  await assertMoved(vaulted, installed, id, row.credentialRevision);
  assert.ok(invalidated.includes("ssh.vault"));
  assert.equal((await status.read()).passwordsNeedingAttention, 0);
});

test("wireSshVault moves under the mutation barrier", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server);
  const vaulted = installed.enroll(layout.entries[0].socket);
  const calls = [];
  const barrier = {
    async run(callback) {
      calls.push("lease");
      const result = await callback();
      calls.push(installed.files().length ? "files left" : "released");
      return result;
    },
  };
  await wireSshVault(
    { dataDir: installed.dataDir },
    { store: vaulted.store, barrier },
    () => ({ invalidate() {} }),
    {
      log: collector(),
    },
  );
  assert.deepEqual(calls, ["lease", "released"]);
});

test("a drain leaves an access alone whose current password is nowhere", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t);
  const installed = await installation(t, server);
  const [id] = installed.ids;
  const vaulted = installed.enroll(layout.entries[0].socket);
  await vaulted.move();
  const row = vaulted.row(id);
  // The current record is lost; only an older one remains.
  const older = randomUUID();
  await vaulted.client.putPassword({ accessId: id, ...bindingOf(row, older) }, PASSWORD);
  await vaulted.client.removePasswords(id, { revision: row.credentialRevision });
  await vaulted.catalog.run(() => queuePasswordRemoval(vaulted.catalog, id));
  const log = collector();
  const missing = [];
  assert.deepEqual(
    await drainPasswordRemovals({
      catalog: vaulted.catalog,
      backend: vaulted.store.passwordBackend,
      log,
      onMissing: (accessId, revision) => missing.push([accessId, revision]),
    }),
    { done: 0, left: 1 },
  );
  assert.deepEqual(missing, [[id, row.credentialRevision]]);
  assert.equal(log.lines.length, 1);
  assert.deepEqual(
    (await vaulted.records(id)).map((item) => item.revision),
    [older],
  );
  assert.deepEqual(vaulted.catalog.read().passwordRemovals, [{ accessId: id }]);
  // At start the same access counts as needing attention.
  const status = await wireSshVault(
    { dataDir: installed.dataDir },
    { store: vaulted.store },
    () => ({ invalidate() {} }),
    { log: collector() },
  );
  assert.equal((await status.read()).passwordsNeedingAttention, 1);
  assert.deepEqual(
    (await vaulted.records(id)).map((item) => item.revision),
    [older],
  );
});

test("two instances of one user never touch each other's records", async (t) => {
  const server = await target(t);
  const { layout } = await daemon(t, [{ instanceId: "a" }, { instanceId: "b" }]);
  const [socketA, socketB] = layout.entries.map((entry) => entry.socket);
  const first = await installation(t, server);
  const second = await installation(t, server);
  const a = first.enroll(socketA, "a");
  const b = second.enroll(socketB, "b");
  // Instance b holds a record under instance a's access id, too.
  const [idA] = first.ids;
  const [idB] = second.ids;
  const foreign = randomUUID();
  await b.client.putPassword(
    { accessId: idA, ...bindingOf(a.row(idA), foreign) },
    "another instance",
  );
  assert.deepEqual((await b.move()).moved, [idB]);
  const recordsB = {
    [idA]: await b.records(idA),
    [idB]: await b.records(idB),
  };
  assert.deepEqual((await a.move()).moved, [idA]);
  await assertMoved(a, first, idA, null);
  assert.deepEqual(await a.records(idB), []);
  assert.deepEqual(
    { [idA]: await b.records(idA), [idB]: await b.records(idB) },
    recordsB,
  );
  assert.deepEqual(
    recordsB[idA].map((item) => item.revision),
    [foreign],
  );
});
