// `vault.mjs export` against real key files: keys are created through the server's key
// store in vault mode while the real daemon runs (unprivileged), the daemon stops, and
// export writes them back as identity files that sign in file mode.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { WireReader } from "../../server/features/ssh/ssh-agent-protocol.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { readEnrollment } from "../../server/features/ssh/vault-enrollment.js";
import { drainPasswordRemovals } from "../../server/features/ssh/vault-password-removals.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../../server/features/ssh/vault-token-wire.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";
import { MailAccountStore } from "../../server/features/mail/mail-account-store.js";
import { mailBinding } from "../../server/features/mail/mail-password-backend.js";
import { runVaultCommand } from "../../scripts/vault.mjs";
import { sshKeyPair } from "../helpers/sftp-server.js";
import { ensureAccessKey } from "../../server/features/ssh/vault-access-key.js";
import { forwarderRequest, keyForwarder } from "../helpers/vault-forwarder-fixture.js";
import { vaultCommandFixture } from "../helpers/vault-command-fixture.js";

const exportArgs = (f) => ["export", "--data-dir", f.dataDir];

function keyPair(root, name) {
  const file = path.join(root, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  return fs.readFileSync(file, "utf8");
}

/** Installs, creates two catalog keys (one of them twice) and an orphan, stops the vault. */
async function enrolledWithKeys(t, { orphan = false, platform = "linux" } = {}) {
  const f = vaultCommandFixture(t, { platform });
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  const enrollment = readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile });
  const keyBackend = createKeyBackend({ dataDir: f.dataDir, enrollment });
  const catalog = new SshCatalog({ dataDir: f.dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir: f.dataDir, catalog, keyBackend });
  const generated = await store.keyStore.create({ name: "Generated" });
  const imported = keyPair(f.root, "imported");
  const first = await store.keyStore.create({ name: "First", privateKey: imported });
  const second = await store.keyStore.create({ name: "Second", privateKey: imported });
  let orphanKey = null;
  if (orphan) {
    const text = keyPair(f.root, "orphan");
    orphanKey = await new VaultClient({
      socket: enrollment.socket,
      access: accessForSocket(enrollment.socket),
    }).importKey(text);
  }
  await f.stopDaemon();
  const keyFolder = path.join(f.paths.stateDir, String(f.uid), enrollment.instanceId);
  return { f, enrollment, keys: [generated, first, second], orphanKey, keyFolder };
}

async function assertSignsFromFile(dataDir, key) {
  const backend = createFileKeyBackend({ dataDir });
  const data = Buffer.from(`sign as ${key.id}`);
  const reply = new WireReader(await backend.sign(key, data, 0));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(key.publicKey).verify(data, reply.string()), true);
}

const serviceCalls = (f) =>
  f.calls
    .map((call) => call.join(" "))
    .filter((call) => /^(systemctl|launchctl)/.test(call));
const stopThenStart = [
  "systemctl stop dev.agentpier.vault.service",
  "systemctl start dev.agentpier.vault.service",
];

const identity = (f, id) => path.join(f.dataDir, "ssh", "identities", id, "identity");

test("export restores key files with the catalog's key ids and unenrolls", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
  f.calls.length = 0;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  for (const key of keys) {
    const file = identity(f, key.id);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile());
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    await assertSignsFromFile(f.dataDir, key);
  }
  assert.deepEqual(f.readEnrollment().instances, []);
  assert.equal(fs.existsSync(keyFolder), false);
  assert.equal(fs.existsSync(path.join(f.dataDir, "ssh", "vault-export-orphans")), false);
  assert.deepEqual(serviceCalls(f), stopThenStart);
  assert.match(
    f.output(),
    /other enrolled AgentPier instances cannot use their keys, SFTP passwords, email passwords and API tokens until it is back/,
  );
  assert.match(f.output(), /Restart AgentPier\./);
  // The server now reads no enrollment and uses its files again.
  assert.equal(
    readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile }),
    null,
  );
  await f.stopDaemon();

  f.lines.length = 0;
  assert.equal(
    await runVaultCommand(exportArgs(f), f.options),
    0,
    "a second run is harmless",
  );
  assert.match(f.output(), /not enrolled/);
});

test("export writes vault keys without a catalog row to vault-export-orphans", async (t) => {
  const { f, orphanKey } = await enrolledWithKeys(t, { orphan: true });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const blob = Buffer.from(orphanKey.split(" ")[1], "base64");
  const name = `${createHash("sha256").update(blob).digest("hex")}.key`;
  const file = path.join(f.dataDir, "ssh", "vault-export-orphans", name);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const parsed = ssh2.utils.parseKey(fs.readFileSync(file, "utf8"));
  assert.equal(`${parsed.type} ${parsed.getPublicSSH().toString("base64")}`, orphanKey);
  assert.ok(f.output().includes(file));
});

test("export refuses a symlinked identity target and changes nothing in the vault", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  const elsewhere = path.join(f.root, "elsewhere");
  fs.writeFileSync(elsewhere, "untouched");
  fs.symlinkSync(elsewhere, identity(f, keys[1].id));
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.match(error.message, /symlink/);
    assert.match(error.message, /unchanged/);
    return true;
  });
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "untouched");
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
});

test("a failure while writing the second key leaves enrollment and vault untouched", async (t) => {
  const { f, keyFolder } = await enrolledWithKeys(t);
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  const keysBefore = fs.readdirSync(keyFolder).sort();
  let writes = 0;
  const openSync = f.options.fs.openSync;
  f.options.fs = {
    ...f.options.fs,
    openSync(file, flags, mode) {
      if (String(file).endsWith("/identity") && ++writes === 2)
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return openSync(file, flags, mode);
    },
  };
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.match(error.message, /may already be written/);
    return true;
  });
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.deepEqual(fs.readdirSync(keyFolder).sort(), keysBefore);
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
});

test("export on macOS boots the daemon out and back in", async (t) => {
  const { f, keys } = await enrolledWithKeys(t, { platform: "darwin" });
  f.calls.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  assert.deepEqual(serviceCalls(f), [
    "launchctl bootout system/dev.agentpier.vault",
    // The fixture's bootout fails as a real one does for an unloaded daemon; print
    // confirms the daemon is gone.
    "launchctl print system/dev.agentpier.vault",
    `launchctl bootstrap system ${f.paths.serviceFile}`,
  ]);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  await f.stopDaemon();
});

test("export succeeds with a warning when the vault does not start again", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  f.failing.add("systemctl start dev.agentpier.vault.service");
  f.calls.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  assert.deepEqual(serviceCalls(f), stopThenStart);
  assert.match(f.output(), /did not start again/);
  assert.match(f.output(), /sudo systemctl start dev\.agentpier\.vault\.service/);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  assert.deepEqual(f.readEnrollment().instances, []);
});

test("export goes on when stopping fails because the vault is not running", async (t) => {
  // As on a host where the unit was never loaded: stop fails, is-active says inactive.
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  f.failing.add("systemctl stop dev.agentpier.vault.service");
  f.calls.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  assert.deepEqual(serviceCalls(f), [
    "systemctl stop dev.agentpier.vault.service",
    "systemctl is-active dev.agentpier.vault.service",
    "systemctl start dev.agentpier.vault.service",
  ]);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  assert.deepEqual(f.readEnrollment().instances, []);
  assert.equal(fs.existsSync(keyFolder), false);
  await f.stopDaemon();
});

test("export aborts unchanged when stopping fails while the vault is active", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  f.failing.add("systemctl stop dev.agentpier.vault.service");
  f.answers.set("systemctl is-active dev.agentpier.vault.service", "active\n");
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  const keysBefore = fs.readdirSync(keyFolder).sort();
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), /stop/);
  assert.deepEqual(serviceCalls(f), [
    "systemctl stop dev.agentpier.vault.service",
    "systemctl is-active dev.agentpier.vault.service",
  ]);
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.deepEqual(fs.readdirSync(keyFolder).sort(), keysBefore);
  for (const key of keys) assert.equal(fs.existsSync(identity(f, key.id)), false);
});

const runWith = (f, override) => {
  const run = f.options.run;
  f.options.run = (command, args, ...rest) => {
    const answer = override([command, ...args].join(" "));
    return answer === undefined ? run(command, args, ...rest) : answer;
  };
};
const exitWith = (status, stdout) =>
  Object.assign(new Error("exit"), { status, stdout, stderr: "" });

for (const [state, goesOn] of [
  ["failed", true],
  ["unknown", true],
  ["activating", false],
  ["deactivating", false],
  ["reloading", false],
])
  test(`a failed stop with is-active "${state}" ${goesOn ? "counts as stopped" : "aborts"}`, async (t) => {
    const { f, keys, keyFolder } = await enrolledWithKeys(t);
    f.failing.add("systemctl stop dev.agentpier.vault.service");
    runWith(f, (call) => {
      if (call === "systemctl is-active dev.agentpier.vault.service")
        throw exitWith(state === "reloading" ? 0 : 3, `${state}\n`);
    });
    const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
    if (goesOn) {
      assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
      for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
      await f.stopDaemon();
      return;
    }
    await assert.rejects(runVaultCommand(exportArgs(f), f.options), /failed/);
    assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
    assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
  });

test("a failed stop counts as stopped when systemd itself is gone", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  f.failing.add("systemctl stop dev.agentpier.vault.service");
  runWith(f, (call) => {
    if (call === "systemctl is-active dev.agentpier.vault.service")
      throw Object.assign(new Error("spawn systemctl ENOENT"), { code: "ENOENT" });
  });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  await f.stopDaemon();
});

test("export on macOS aborts unchanged when bootout fails and the daemon is still loaded", async (t) => {
  const { f, keyFolder } = await enrolledWithKeys(t, { platform: "darwin" });
  runWith(f, (call) => {
    if (call === "launchctl bootout system/dev.agentpier.vault") throw exitWith(5, "");
    if (call === "launchctl print system/dev.agentpier.vault") return "state = running\n";
  });
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), /exit/);
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
});

test("export keeps a different existing identity file aside and leaves an identical one", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  const other = keyPair(f.root, "other");
  // keys[0] has a stale file holding another key; keys[1] already holds its own key.
  fs.writeFileSync(identity(f, keys[0].id), other, { mode: 0o600 });
  const vaultText = fs
    .readdirSync(path.join(f.paths.stateDir, String(f.uid)), { recursive: true })
    .map((name) => path.join(f.paths.stateDir, String(f.uid), name))
    .filter((file) => file.endsWith(".key"))
    .map((file) => fs.readFileSync(file, "utf8"))
    .find(
      (text) =>
        ssh2.utils.parseKey(text).getPublicSSH().toString("base64") ===
        keys[1].publicKey.split(" ")[1],
    );
  fs.writeFileSync(identity(f, keys[1].id), vaultText, { mode: 0o600 });
  const identicalBefore = fs.statSync(identity(f, keys[1].id)).ino;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const folder = path.dirname(identity(f, keys[0].id));
  const aside = fs
    .readdirSync(folder)
    .filter((name) => name.startsWith("identity.before-export-"));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(folder, aside[0]), "utf8"), other);
  assert.equal(fs.statSync(path.join(folder, aside[0])).mode & 0o777, 0o600);
  assert.ok(f.output().includes(path.join(folder, aside[0])));
  await assertSignsFromFile(f.dataDir, keys[0]);
  assert.equal(fs.statSync(identity(f, keys[1].id)).ino, identicalBefore);
  assert.equal(
    fs
      .readdirSync(path.dirname(identity(f, keys[1].id)))
      .some((n) => n.includes("before-export")),
    false,
  );
});

test("export makes newly created folders durable in their parents", async (t) => {
  const { f, keys } = await enrolledWithKeys(t, { orphan: true });
  fs.rmSync(path.dirname(identity(f, keys[0].id)), { recursive: true });
  const synced = [];
  const { fsyncSync, openSync } = f.options.fs;
  const directories = new Map();
  f.options.fs = {
    ...f.options.fs,
    openSync(file, flags, mode) {
      const descriptor = openSync(file, flags, mode);
      if (flags === "r") directories.set(descriptor, String(file));
      return descriptor;
    },
    fsyncSync(descriptor) {
      if (directories.has(descriptor)) synced.push(directories.get(descriptor));
      return fsyncSync(descriptor);
    },
  };
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const real = fs.realpathSync(f.dataDir);
  for (const parent of [
    path.join(real, "ssh", "identities"),
    path.join(real, "ssh"),
    path.join(real, "ssh", "identities", keys[0].id),
    path.join(real, "ssh", "vault-export-orphans"),
  ])
    assert.ok(synced.includes(parent), `${parent} was synced: ${synced.join(", ")}`);
});

test("export matches the stored data directory as text and never resolves it", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  const resolved = [];
  const { realpathSync } = f.options.fs;
  f.options.fs = {
    ...f.options.fs,
    realpathSync(target) {
      resolved.push(String(target));
      return realpathSync(target);
    },
  };
  const link = path.join(f.root, "data-link");
  fs.symlinkSync(f.dataDir, link);
  assert.equal(await runVaultCommand(["export", "--data-dir", link], f.options), 0);
  await f.stopDaemon();
  assert.deepEqual(resolved, [link]);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
});

test("export of a deleted OS user gives the files the data directory's group", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  runWith(f, (call) => {
    if (call.startsWith("id -g ")) throw exitWith(1, "");
  });
  const owners = [];
  f.options.asUser = (owner, action) => {
    owners.push(owner);
    return action();
  };
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const gid = fs.statSync(f.dataDir).gid;
  // The files, then the access key after the instance is unenrolled.
  assert.deepEqual(owners, [
    { uid: f.uid, gid },
    { uid: f.uid, gid },
  ]);
  assert.match(
    f.output(),
    new RegExp(`no user with uid ${f.uid} exists any more.*gid ${gid}`),
  );
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
});

// Reports `uid` as the owner of `target` (lstat, so a link itself or a real directory).
function ownedBy(f, target, uid) {
  const { lstatSync } = f.options.fs;
  f.options.fs = {
    ...f.options.fs,
    lstatSync(file, ...rest) {
      const stat = lstatSync(file, ...rest);
      if (String(file) !== target) return stat;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid });
    },
  };
}

function assertUnchanged(f, { keyFolder, keys }, before) {
  assert.deepEqual(serviceCalls(f), [], "the vault was not stopped");
  assert.deepEqual(f.readEnrollment(), before);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
  for (const key of keys) assert.equal(fs.existsSync(identity(f, key.id)), false);
}

test("export refuses a data directory the enrolled user does not own and changes nothing", async (t) => {
  const enrolled = await enrolledWithKeys(t);
  const { f } = enrolled;
  const before = f.readEnrollment();
  ownedBy(f, fs.realpathSync(f.dataDir), f.uid + 1);
  f.calls.length = 0;
  await assert.rejects(
    runVaultCommand(exportArgs(f), f.options),
    new RegExp(`is not a directory owned by uid ${f.uid}; nothing was changed`),
  );
  assertUnchanged(f, enrolled, before);
});

test("export refuses a data directory reached through another user's link", async (t) => {
  const enrolled = await enrolledWithKeys(t);
  const { f } = enrolled;
  const before = f.readEnrollment();
  // Another user's link to the enrolled directory: exporting through it would
  // unenroll an instance that is not the link owner's.
  const link = path.join(f.root, "someone-elses-data");
  fs.symlinkSync(f.dataDir, link);
  ownedBy(f, link, f.uid + 1);
  f.calls.length = 0;
  await assert.rejects(
    runVaultCommand(["export", "--data-dir", link], f.options),
    new RegExp(`${link} is a link owned by uid ${f.uid + 1}`),
  );
  assertUnchanged(f, enrolled, before);
});

// SFTP passwords: unusual characters, so the files must hold the bytes exactly.
const PASSWORDS = ["pw 'one' %s \\ äö 🔑", 'pw "two" $HOME ✓'];

/**
 * Installs and saves two SFTP password accesses in vault mode (their records live in the
 * vault), puts `extra` records straight into the vault, and stops it.
 */
async function enrolledWithPasswords(t, { extra = [] } = {}) {
  const f = vaultCommandFixture(t);
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  const enrollment = readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile });
  const keyBackend = createKeyBackend({ dataDir: f.dataDir, enrollment });
  const catalog = new SshCatalog({ dataDir: f.dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir: f.dataDir, catalog, keyBackend });
  const hostKey = sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");
  const accesses = [];
  for (const [index, password] of PASSWORDS.entries())
    accesses.push(
      await store.create({
        name: `Site ${index}`,
        host: "127.0.0.1",
        port: 2200 + index,
        username: "deploy",
        hostKey,
        type: "sftp",
        auth: "password",
        password,
      }),
    );
  const client = new VaultClient({
    socket: enrollment.socket,
    access: accessForSocket(enrollment.socket),
  });
  const rows = catalog.read().sftpHosts;
  const binding = (row, revision = row.credentialRevision) => ({
    accessId: row.id,
    revision,
    host: row.host,
    port: row.port,
    username: row.username,
    hostKey: row.hostKey,
  });
  for (const make of extra) {
    const { record, password } = make({ rows, binding, hostKey });
    await client.putPassword(record, password);
  }
  const keyFolder = path.join(f.paths.stateDir, String(f.uid), enrollment.instanceId);
  const recordFiles = () =>
    fs.existsSync(path.join(keyFolder, "passwords"))
      ? fs
          .readdirSync(path.join(keyFolder, "passwords"), { recursive: true })
          .map(String)
          .filter((name) => name.endsWith(".json"))
      : [];
  assert.equal(recordFiles().length, PASSWORDS.length + extra.length);
  assert.equal(
    fs.existsSync(path.join(f.dataDir, "ssh", "passwords", rows[0].id)),
    false,
    "the passwords live in the vault before the export",
  );
  await f.stopDaemon();
  return { f, catalog, rows, keyFolder, recordFiles, enrollment };
}

const passwordFile = (f, row) =>
  path.join(f.dataDir, "ssh", "passwords", row.id, row.credentialRevision);

test("export writes each vault password back as the instance user's 0600 file", async (t) => {
  const { f, rows, keyFolder } = await enrolledWithPasswords(t);
  const owners = [];
  const chowned = [];
  let asOwner = false;
  f.options.asUser = (owner, action) => {
    owners.push(owner);
    asOwner = true;
    try {
      return action();
    } finally {
      asOwner = false;
    }
  };
  // Every file written as the instance user is given to it.
  f.options.fs = {
    ...f.options.fs,
    fchownSync: (descriptor, uid, gid) => asOwner && chowned.push([uid, gid]),
  };
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  // One call writes keys and passwords; a second removes the access key after the
  // instance is unenrolled.
  assert.deepEqual(
    owners,
    [
      { uid: f.uid, gid: f.gid },
      { uid: f.uid, gid: f.gid },
    ],
    "two asUser calls: the export, then the access key removal",
  );
  for (const [index, row] of rows.entries()) {
    const file = passwordFile(f, row);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile());
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(stat.uid, f.uid);
    assert.equal(fs.readFileSync(file, "utf8"), PASSWORDS[index]);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.deepEqual(
      fs.readdirSync(path.dirname(file)),
      [row.credentialRevision],
      "no temp file or marker is left",
    );
  }
  assert.equal(fs.statSync(path.join(f.dataDir, "ssh", "passwords")).mode & 0o777, 0o700);
  assert.ok(chowned.length >= rows.length);
  assert.ok(chowned.every(([uid, gid]) => uid === f.uid && gid === f.gid));
  assert.equal(fs.existsSync(keyFolder), false, "the records go with the state");
  assert.deepEqual(f.readEnrollment().instances, []);
  assert.match(f.output(), /Exported 2 password\(s\)/);
});

test("the exported passwords are read by the file backend", async (t) => {
  const { f, catalog, rows } = await enrolledWithPasswords(t);
  // Queued reconciliations are left in the catalog: one plain, one of a restore.
  await catalog.run(async () => {
    catalog.replacePart("passwordRemovals", [
      { accessId: rows[0].id },
      { accessId: rows[1].id, restoredRevision: rows[1].credentialRevision },
    ]);
  });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  for (const [index, row] of rows.entries())
    assert.equal(
      new SshPasswordStore({ root: path.join(f.dataDir, "ssh") }).read(
        row.id,
        row.credentialRevision,
      ),
      PASSWORDS[index],
    );
  // The next server start in file mode: no enrollment, the restored-only drain runs
  // and a full drain as well; neither removes an exported password.
  assert.equal(
    readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile }),
    null,
  );
  const started = new SshCatalog({ dataDir: f.dataDir });
  started.migrate();
  const store = new SshAccessStore({
    dataDir: f.dataDir,
    catalog: started,
    keyBackend: createKeyBackend({ dataDir: f.dataDir, enrollment: null }),
  });
  assert.equal(store.passwordBackend.mode, "file");
  const log = { warn: (line) => assert.fail(line), info() {} };
  for (const restoredOnly of [true, false])
    await drainPasswordRemovals({
      catalog: started,
      backend: store.passwordBackend,
      log,
      restoredOnly,
    });
  for (const [index, row] of rows.entries()) {
    assert.equal(
      store.passwordBackend.read(row.id, row.credentialRevision),
      PASSWORDS[index],
    );
    const current = started.read().sftpHosts.find((item) => item.id === row.id);
    assert.equal(current.credentialRevision, row.credentialRevision);
  }
});

test("a record without a current catalog row goes to vault-export-orphans/passwords", async (t) => {
  const unknown = randomUUID();
  const unknownRevision = randomUUID();
  const staleRevision = randomUUID();
  const { f, rows } = await enrolledWithPasswords(t, {
    extra: [
      ({ binding, rows: [row] }) => ({
        record: { ...binding(row), accessId: unknown, revision: unknownRevision },
        password: "orphaned pw ✓",
      }),
      // An older revision of a known access: dropped, the current one is exported.
      ({ binding, rows: [row] }) => ({
        record: binding(row, staleRevision),
        password: "stale pw",
      }),
    ],
  });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const folder = path.join(f.dataDir, "ssh", "vault-export-orphans", "passwords");
  const file = path.join(folder, `${unknown}.${unknownRevision}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(saved, {
    accessId: unknown,
    revision: unknownRevision,
    host: rows[0].host,
    port: rows[0].port,
    username: rows[0].username,
    hostKey: rows[0].hostKey,
    password: "orphaned pw ✓",
  });
  assert.deepEqual(fs.readdirSync(folder), [path.basename(file)]);
  assert.equal(
    fs.existsSync(path.join(f.dataDir, "ssh", "passwords", unknown)),
    false,
    "an orphan never lands where the server reads passwords",
  );
  assert.deepEqual(
    fs.readdirSync(path.join(f.dataDir, "ssh", "passwords", rows[0].id)),
    [rows[0].credentialRevision],
    "the stale revision is dropped",
  );
  assert.ok(f.output().includes(file));
  assert.match(f.output(), /1 password record\(s\) AgentPier no longer uses/);
});

test("a current revision held nowhere is reported as password missing", async (t) => {
  const { f, rows, keyFolder } = await enrolledWithPasswords(t);
  fs.rmSync(path.join(keyFolder, "passwords", rows[1].id), { recursive: true });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.readFileSync(passwordFile(f, rows[0]), "utf8"), PASSWORDS[0]);
  assert.equal(fs.existsSync(passwordFile(f, rows[1])), false);
  assert.match(f.output(), new RegExp(`password missing: access ${rows[1].id}`));
  assert.deepEqual(f.readEnrollment().instances, []);
});

test("a current password AgentPier cannot read from a file goes to the orphans, not reported missing", async (t) => {
  const { f, rows, keyFolder } = await enrolledWithPasswords(t);
  const recordFile = path.join(
    keyFolder,
    "passwords",
    rows[1].id,
    `${rows[1].credentialRevision}.json`,
  );
  const record = JSON.parse(fs.readFileSync(recordFile, "utf8"));
  record.password = "first line\nsecond line";
  fs.writeFileSync(recordFile, JSON.stringify(record));
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.existsSync(passwordFile(f, rows[1])), false);
  const orphan = path.join(
    f.dataDir,
    "ssh",
    "vault-export-orphans",
    "passwords",
    `${rows[1].id}.${rows[1].credentialRevision}.json`,
  );
  assert.equal(JSON.parse(fs.readFileSync(orphan, "utf8")).password, record.password);
  assert.match(f.output(), /Passwords AgentPier cannot read from a file/);
  assert.ok(f.output().includes(orphan));
  assert.doesNotMatch(f.output(), /password missing/);
  assert.ok(!f.output().includes("second line"));
});

test("a password file the server still holds is kept, a different one set aside", async (t) => {
  const { f, rows } = await enrolledWithPasswords(t);
  // rows[0]: the same password as a file (a move that did not finish); rows[1]: another.
  for (const [row, text] of [
    [rows[0], PASSWORDS[0]],
    [rows[1], "something else"],
  ]) {
    fs.mkdirSync(path.dirname(passwordFile(f, row)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(passwordFile(f, row), text);
    fs.chmodSync(passwordFile(f, row), row === rows[0] ? 0o600 : 0o644);
  }
  const identical = fs.statSync(passwordFile(f, rows[0])).ino;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.statSync(passwordFile(f, rows[0])).ino, identical);
  assert.equal(fs.readFileSync(passwordFile(f, rows[1]), "utf8"), PASSWORDS[1]);
  assert.deepEqual(
    fs.readdirSync(path.dirname(passwordFile(f, rows[1]))),
    [rows[1].credentialRevision],
    "nothing beside the password the server would remove later",
  );
  const folder = path.join(f.dataDir, "ssh", "vault-export-orphans", "passwords");
  const [aside] = fs.readdirSync(folder);
  assert.match(
    aside,
    new RegExp(`^${rows[1].id}\\.${rows[1].credentialRevision}\\.before-export-`),
  );
  assert.equal(fs.readFileSync(path.join(folder, aside), "utf8"), "something else");
  assert.equal(fs.statSync(path.join(folder, aside)).mode & 0o777, 0o600);
  assert.ok(f.output().includes(path.join(folder, aside)));
});

test("a malformed record stops the export before anything is deleted", async (t) => {
  const { f, rows, keyFolder, recordFiles } = await enrolledWithPasswords(t);
  const record = path.join(
    keyFolder,
    "passwords",
    rows[1].id,
    `${rows[1].credentialRevision}.json`,
  );
  fs.writeFileSync(record, "{ not json");
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  const recordsBefore = recordFiles().sort();
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.ok(error.message.includes(record));
    assert.match(error.message, /^Export stopped: .* is not a vault password record\./);
    assert.match(
      error.message,
      /Nothing was written; the vault and its enrollment are unchanged\.$/,
    );
    assert.doesNotMatch(error.message, /not json/, "no record content");
    return true;
  });
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.deepEqual(recordFiles().sort(), recordsBefore);
  assert.equal(fs.existsSync(passwordFile(f, rows[0])), false, "nothing was written");
});

test("a linked password folder stops the export and nothing is written through it", async (t) => {
  const { f, rows, keyFolder } = await enrolledWithPasswords(t);
  const elsewhere = path.join(f.root, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(path.join(f.dataDir, "ssh", "passwords"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(f.dataDir, "ssh", "passwords", rows[0].id));
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), /symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.ok(fs.existsSync(path.join(keyFolder, "passwords", rows[0].id)));
});

test("export removes the instance's agent and relay sockets", async (t) => {
  const { f, enrollment } = await enrolledWithPasswords(t);
  const relay = relaySocketFor(enrollment.socket);
  // Running again; the export's stop kills it as a real stop does after the privilege
  // drop, so its socket files stay behind for the export to remove.
  f.options.run("systemctl", ["start", "dev.agentpier.vault.service"]);
  for (let tries = 0; ; tries += 1) {
    try {
      if (
        (
          await new VaultClient({
            socket: enrollment.socket,
            access: accessForSocket(enrollment.socket),
          }).versionInfo()
        ).relaySocket
      )
        break;
    } catch (error) {
      if (tries > 100) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(fs.lstatSync(enrollment.socket).isSocket());
  assert.ok(fs.lstatSync(relay).isSocket());
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.existsSync(enrollment.socket), false);
  assert.equal(fs.existsSync(relay), false);
});

test("the export output names counts and paths, never a password", async (t) => {
  const { f, rows, keyFolder } = await enrolledWithPasswords(t, {
    extra: [
      ({ binding, rows: [row] }) => ({
        record: { ...binding(row), accessId: randomUUID(), host: "orphan.example" },
        password: "orphan-secret-pw",
      }),
    ],
  });
  fs.rmSync(path.join(keyFolder, "passwords", rows[1].id), { recursive: true });
  const logged = [];
  const { log } = console;
  const { warn } = console;
  console.log = (...args) => logged.push(args.join(" "));
  console.warn = (...args) => logged.push(args.join(" "));
  try {
    assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  } finally {
    console.log = log;
    console.warn = warn;
  }
  await f.stopDaemon();
  const output = [f.output(), ...logged].join("\n");
  for (const secret of [...PASSWORDS, "orphan-secret-pw"])
    assert.equal(output.includes(secret), false, "no password in the output");
  assert.equal(output.includes("orphan.example"), false, "no host name");
  assert.match(f.output(), /Exported 1 password\(s\)/);
  assert.ok(f.output().includes(passwordFile(f, rows[0])));
  assert.match(f.output(), /vault-export-orphans\/passwords\//);
  assert.match(f.output(), /password missing/);
});

const orphanPasswords = (f) =>
  path.join(f.dataDir, "ssh", "vault-export-orphans", "passwords");

test("older records of a missing current password are kept as orphans", async (t) => {
  const older = randomUUID();
  const { f, rows, keyFolder } = await enrolledWithPasswords(t, {
    extra: [
      ({ binding, rows: [, row] }) => ({
        record: binding(row, older),
        password: "the only copy left",
      }),
    ],
  });
  fs.rmSync(
    path.join(keyFolder, "passwords", rows[1].id, `${rows[1].credentialRevision}.json`),
  );
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const file = path.join(orphanPasswords(f), `${rows[1].id}.${older}.json`);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).password, "the only copy left");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(passwordFile(f, rows[1])), false);
  assert.match(f.output(), new RegExp(`password missing: access ${rows[1].id}`));
  assert.match(f.output(), /1 older record\(s\) of this access were kept/);
  assert.ok(f.output().includes(file));
  assert.equal(f.output().includes("the only copy left"), false);
});

test("records of an access that no longer signs in with a password are dropped", async (t) => {
  const { f, catalog, rows } = await enrolledWithPasswords(t);
  await catalog.run(async () => {
    catalog.replacePart(
      "sftpHosts",
      catalog
        .read()
        .sftpHosts.map((row) =>
          row.id === rows[1].id ? { ...row, auth: "key", credentialRevision: null } : row,
        ),
    );
  });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.readFileSync(passwordFile(f, rows[0]), "utf8"), PASSWORDS[0]);
  assert.equal(
    fs.existsSync(path.join(f.dataDir, "ssh", "passwords", rows[1].id)),
    false,
  );
  assert.equal(fs.existsSync(orphanPasswords(f)), false);
  assert.match(f.output(), /1 password record\(s\) AgentPier no longer uses/);
  assert.doesNotMatch(f.output(), /password missing/);
});

test("an identical password file the server would refuse is replaced", async (t) => {
  const { f, rows } = await enrolledWithPasswords(t);
  const file = passwordFile(f, rows[0]);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, PASSWORDS[0]);
  fs.chmodSync(file, 0o644);
  // A second link to it, as the server refuses (nlink 2).
  const link = path.join(f.root, "second-link");
  fs.linkSync(file, link);
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const stat = fs.lstatSync(file);
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(stat.nlink, 1);
  assert.equal(fs.statSync(link).mode & 0o777, 0o644, "the other link is not written");
  assert.equal(
    new SshPasswordStore({ root: path.join(f.dataDir, "ssh") }).read(
      rows[0].id,
      rows[0].credentialRevision,
    ),
    PASSWORDS[0],
  );
  assert.equal(fs.existsSync(orphanPasswords(f)), false, "nothing set aside");
});

test("without a catalog file every record goes to the orphans", async (t) => {
  const { f, rows } = await enrolledWithPasswords(t);
  fs.rmSync(path.join(f.dataDir, "ssh", "catalog.json"));
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  for (const [index, row] of rows.entries()) {
    const file = path.join(
      orphanPasswords(f),
      `${row.id}.${row.credentialRevision}.json`,
    );
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).password, PASSWORDS[index]);
    assert.equal(fs.existsSync(passwordFile(f, row)), false);
  }
  assert.deepEqual(f.readEnrollment().instances, []);
});

test("a malformed catalog stops the export before anything is removed", async (t) => {
  const { f, keyFolder, recordFiles } = await enrolledWithPasswords(t);
  fs.writeFileSync(path.join(f.dataDir, "ssh", "catalog.json"), "{ not json");
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  const recordsBefore = recordFiles().sort();
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), /Export stopped/);
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.deepEqual(recordFiles().sort(), recordsBefore);
  assert.ok(fs.existsSync(keyFolder));
  assert.equal(fs.existsSync(path.join(f.dataDir, "ssh", "passwords")), false);
});

for (const where of ["passwords", "orphans"])
  test(`a symlink at the ${where} folder stops the export and nothing is written through it`, async (t) => {
    const { f, keyFolder, recordFiles } = await enrolledWithPasswords(t, {
      extra:
        where === "orphans"
          ? [
              ({ binding, rows: [row] }) => ({
                record: { ...binding(row), accessId: randomUUID() },
                password: "unknown access pw",
              }),
            ]
          : [],
    });
    const elsewhere = path.join(f.root, "elsewhere");
    fs.mkdirSync(elsewhere);
    const linked =
      where === "passwords"
        ? path.join(f.dataDir, "ssh", "passwords")
        : orphanPasswords(f);
    fs.rmSync(linked, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(linked), { recursive: true });
    fs.symlinkSync(elsewhere, linked);
    const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
    const recordsBefore = recordFiles().sort();
    await assert.rejects(runVaultCommand(exportArgs(f), f.options), /symlink/);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
    assert.deepEqual(recordFiles().sort(), recordsBefore);
    assert.ok(fs.existsSync(keyFolder));
  });

test("records of a password access without a current revision are kept as orphans", async (t) => {
  // As the server's drain leaves a restored row whose password was found nowhere.
  const { f, catalog, rows } = await enrolledWithPasswords(t);
  await catalog.run(async () => {
    catalog.replacePart(
      "sftpHosts",
      catalog
        .read()
        .sftpHosts.map((row) =>
          row.id === rows[1].id ? { ...row, credentialRevision: null } : row,
        ),
    );
  });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.readFileSync(passwordFile(f, rows[0]), "utf8"), PASSWORDS[0]);
  const file = path.join(
    orphanPasswords(f),
    `${rows[1].id}.${rows[1].credentialRevision}.json`,
  );
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).password, PASSWORDS[1]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(
    fs.existsSync(path.join(f.dataDir, "ssh", "passwords", rows[1].id)),
    false,
  );
  assert.match(f.output(), new RegExp(`password missing: access ${rows[1].id}`));
  assert.match(f.output(), /1 older record\(s\) of this access were kept/);
  assert.doesNotMatch(f.output(), /AgentPier no longer uses/);
  assert.equal(f.output().includes(PASSWORDS[1]), false);
});

for (const [name, change] of [
  // A row of unknown shape might be a password access. (With a valid revision its
  // current record would be written as the password file.)
  [
    "without type, auth and revision",
    (row) => {
      const copy = { ...row };
      for (const field of ["type", "auth", "credentialRevision"]) delete copy[field];
      return copy;
    },
  ],
  [
    "with a revision that is not a string",
    (row) => ({
      ...row,
      credentialRevision: [row.credentialRevision],
    }),
  ],
])
  test(`records of a row ${name} are kept as orphans`, async (t) => {
    const { f, catalog, rows } = await enrolledWithPasswords(t);
    // Written as the file, past the store's own validation.
    const snapshot = JSON.parse(fs.readFileSync(catalog.file, "utf8"));
    snapshot.sftpHosts = snapshot.sftpHosts.map((row) =>
      row.id === rows[1].id ? change(row) : row,
    );
    fs.writeFileSync(catalog.file, JSON.stringify(snapshot));
    assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
    await f.stopDaemon();
    assert.equal(fs.readFileSync(passwordFile(f, rows[0]), "utf8"), PASSWORDS[0]);
    const file = path.join(
      orphanPasswords(f),
      `${rows[1].id}.${rows[1].credentialRevision}.json`,
    );
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).password, PASSWORDS[1]);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(
      fs.existsSync(path.join(f.dataDir, "ssh", "passwords", rows[1].id)),
      false,
    );
    assert.match(f.output(), new RegExp(`password missing: access ${rows[1].id}`));
    assert.doesNotMatch(f.output(), /AgentPier no longer uses/);
  });

// HTTP tokens: records put over the instance's forwarder socket while the vault runs.
const TOKEN_SECRETS = ["made-up-plane-token-41c9", "made-up-speech-token-8be2"];

async function enrolledWithTokens(t) {
  const f = vaultCommandFixture(t);
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  const enrollment = readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile });
  const forwarder = forwarderSocketFor(enrollment.socket);
  // The daemon's forwarder wants the installation's access key (of the data folder).
  keyForwarder(forwarder, ensureAccessKey(f.dataDir));
  const records = TOKEN_SECRETS.map((secret, index) => ({
    ref: randomUUID(),
    kind: index === 0 ? "plane" : "speech",
    origin: index === 0 ? "https://plane.example" : "https://speech.example",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret,
  }));
  for (const { ref, ...body } of records) {
    const answer = await forwarderRequest(forwarder, {
      method: "PUT",
      path: `/.vault/tokens/${ref}`,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(answer.status, 201);
  }
  const keyFolder = path.join(f.paths.stateDir, String(f.uid), enrollment.instanceId);
  assert.equal(fs.readdirSync(path.join(keyFolder, "tokens")).length, records.length);
  return { f, enrollment, forwarder, records, keyFolder };
}

const exportedToken = (f, ref) =>
  path.join(f.dataDir, "vault-export", "http-tokens", `${ref}.json`);

test("export writes the instance's tokens and removes them from the vault", async (t) => {
  const { f, forwarder, records, keyFolder } = await enrolledWithTokens(t);
  assert.ok(fs.lstatSync(forwarder).isSocket());
  f.lines.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  for (const record of records) {
    const file = exportedToken(f, record.ref);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
      version: 1,
      ...record,
    });
    assert.ok(f.output().includes(`${record.kind} token ${record.ref}: ${file}`));
  }
  assert.equal(fs.existsSync(path.join(keyFolder, "tokens")), false);
  assert.equal(fs.existsSync(forwarder), false);
  assert.match(f.output(), /Exported 2 HTTP token\(s\)\./);
  assert.match(f.output(), /Start AgentPier once: it takes these files in/);
  for (const secret of TOKEN_SECRETS)
    assert.equal(f.output().includes(secret), false, "no token in the output");
});

test("export stops before writing anything when a token record is unusable", async (t) => {
  const { f, records, keyFolder } = await enrolledWithTokens(t);
  await f.stopDaemon();
  const record = path.join(keyFolder, "tokens", `${records[1].ref}.json`);
  fs.writeFileSync(
    record,
    JSON.stringify({ version: 1, ...records[1], ref: records[0].ref }),
  );
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.ok(error.message.includes(record));
    assert.match(error.message, /^Export stopped: .* is not a vault token record\./);
    assert.match(error.message, /Nothing was written/);
    for (const secret of TOKEN_SECRETS)
      assert.equal(error.message.includes(secret), false);
    return true;
  });
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.equal(fs.readdirSync(path.join(keyFolder, "tokens")).length, 2);
  assert.equal(fs.existsSync(path.join(f.dataDir, "vault-export")), false);
});

// Email passwords: an account whose password the running vault holds (put over the
// agent socket) and whose password file is gone, as after the first-start move.
test("export writes an email password back as the file the server reads", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  const enrollment = readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile });
  const word = `pw "mail" {5} \\ ü ${randomUUID()}`;
  const files = new MailAccountStore({ dataDir: f.dataDir });
  await files.ready;
  const account = await files.create({
    name: "Support",
    address: "support@example.com",
    imap: { host: "imap.example.com" },
    smtp: { host: "smtp.example.com" },
    password: word,
  });
  const [row] = JSON.parse(
    fs.readFileSync(path.join(f.dataDir, "mail", "accounts.json"), "utf8"),
  ).accounts;
  const client = new VaultClient({
    socket: enrollment.socket,
    access: accessForSocket(enrollment.socket),
  });
  await client.putMail(mailBinding(row, row.credentialRevision), word);
  const passwordFile = path.join(
    f.dataDir,
    "mail",
    "passwords",
    account.id,
    row.credentialRevision,
  );
  fs.rmSync(passwordFile);
  const mail = mailSocketFor(enrollment.socket);
  assert.equal((await client.versionInfo()).mailSocket, mail);
  assert.ok(fs.lstatSync(mail).isSocket());
  const keyFolder = path.join(f.paths.stateDir, String(f.uid), enrollment.instanceId);
  assert.ok(fs.existsSync(path.join(keyFolder, "mail", account.id)));
  f.lines.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.statSync(passwordFile).mode & 0o777, 0o600);
  const store = new MailAccountStore({ dataDir: f.dataDir });
  await store.ready;
  assert.equal(store.credentials(account.id).secret, word);
  assert.match(f.output(), /Exported 1 email password\(s\)\./);
  assert.ok(
    f.output().includes(`password of email account ${account.id}: ${passwordFile}`),
  );
  assert.equal(f.output().includes(word), false, "no password in the output");
  assert.equal(fs.existsSync(mail), false);
  assert.equal(fs.existsSync(keyFolder), false);
});

test("export stops before writing anything when a mail record is unusable", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  const account = path.join(keyFolder, "mail", randomUUID());
  fs.mkdirSync(account, { recursive: true });
  const record = path.join(account, `${randomUUID()}.json`);
  fs.writeFileSync(record, JSON.stringify({ version: 1, password: "pw-secret" }));
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.ok(error.message.includes(record));
    assert.match(error.message, /^Export stopped: .* is not a vault mail record\./);
    assert.match(error.message, /Nothing was written/);
    assert.equal(error.message.includes("pw-secret"), false);
    return true;
  });
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.ok(fs.existsSync(record));
  for (const key of keys) assert.equal(fs.existsSync(identity(f, key.id)), false);
  assert.equal(fs.existsSync(path.join(f.dataDir, "mail")), false);
});

const accessFolder = (f) => path.join(f.dataDir, "vault-access");

test("export removes the access key and its folder; install makes a fresh one", async (t) => {
  const { f } = await enrolledWithKeys(t);
  const before = fs.readFileSync(path.join(accessFolder(f), "key"), "utf8");
  f.lines.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.existsSync(accessFolder(f)), false);
  assert.ok(
    f.output().includes(`Removed the vault access key in ${accessFolder(f)}.`),
    f.output(),
  );
  assert.equal(f.output().includes(before), false, "no key in the output");
  // Enrolling again registers a new key, never the old one.
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  await f.stopDaemon();
  const after = fs.readFileSync(path.join(accessFolder(f), "key"), "utf8");
  assert.equal(after.length, 43);
  assert.notEqual(after, before);
});

test("export keeps an access folder that holds more than the key", async (t) => {
  const { f } = await enrolledWithKeys(t);
  const other = path.join(accessFolder(f), "note");
  fs.writeFileSync(other, "kept", { mode: 0o600 });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.equal(fs.existsSync(path.join(accessFolder(f), "key")), false);
  assert.equal(fs.readFileSync(other, "utf8"), "kept");
});

test("export follows no link to the access key and still completes", async (t) => {
  const { f } = await enrolledWithKeys(t);
  // The folder replaced by a link: what it points to stays untouched.
  const elsewhere = path.join(f.root, "elsewhere");
  fs.renameSync(accessFolder(f), elsewhere);
  fs.symlinkSync(elsewhere, accessFolder(f));
  f.lines.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.ok(fs.existsSync(path.join(elsewhere, "key")));
  assert.ok(fs.lstatSync(accessFolder(f)).isSymbolicLink());
  assert.match(
    f.output(),
    /The vault access key in .* was not removed \(folder-type\); delete the folder by hand\./,
  );
  assert.deepEqual(f.readEnrollment().instances, []);
  // A linked key file in a real folder: the link goes, its target stays.
  fs.rmSync(accessFolder(f));
  fs.mkdirSync(accessFolder(f), { mode: 0o700 });
  fs.symlinkSync(path.join(elsewhere, "key"), path.join(accessFolder(f), "key"));
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  await f.stopDaemon();
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  assert.ok(fs.existsSync(path.join(elsewhere, "key")));
  assert.equal(fs.existsSync(accessFolder(f)), false);
});
