import test from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";
import { decryptCredentials } from "../../server/features/operations/archive.js";
import { MailAccountStore } from "../../server/features/mail/mail-account-store.js";
import {
  captureMailAccounts,
  mailAccountsCapsule,
  mailAccountsMember,
  mailCatalogUnreadableOmission,
  mailAccountsOmission,
  mailAccountsPresent,
  mailRestoreFile,
  mergeRestoredMailAccounts,
  restoreMailAccounts,
  unreadableMailAccountOmission,
} from "../../server/features/mail/mail-backup.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { archiveText, loadArchive } from "../helpers/backup-archive.js";

const passphrase = "mail backup passphrase";
const secret = "mail-pw-secret-3f9a2";

async function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-mb-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "live");
  fs.mkdirSync(dataDir);
  const store = new MailAccountStore({ dataDir });
  await store.ready;
  const account = await store.create({
    name: "Support",
    address: "support@example.com",
    imap: { host: "imap.example.com" },
    smtp: { host: "smtp.example.com" },
    password: secret,
  });
  return { root, dataDir, store, account };
}

async function start(dataDir) {
  const store = new MailAccountStore({ dataDir });
  await store.ready;
  return store;
}

const sealed = (dataDir, includeHistory = false) =>
  new Backup({ dataDir }).create({ includeHistory, withCredentials: true, passphrase });

async function restore(root, dataDir, made, name = made.backup.id) {
  const target = path.join(root, `restored-${name}`);
  const report = await new Restore({ dataDir }).apply({
    archive: made.file,
    targetDataDir: target,
    passphrase,
  });
  return { target, report };
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

function catalogRow(dataDir, id) {
  const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, "mail/accounts.json")));
  return catalog.accounts.find((row) => row.id === id);
}

function stageWith(dataDir, value) {
  const stage = fs.mkdtempSync(path.join(path.dirname(dataDir), "stage-"));
  fs.mkdirSync(path.join(stage, "mail"), { mode: 0o700 });
  fs.writeFileSync(path.join(stage, mailAccountsMember), JSON.stringify(value), {
    mode: 0o600,
  });
  return stage;
}

test("a host without mail accounts lists nothing about them", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-mb-empty-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  assert.equal(mailAccountsPresent(dataDir), false);
  const backup = new Backup({ dataDir });
  for (const withCredentials of [false, true]) {
    const plan = backup.plan({ withCredentials });
    assert.equal(plan.components.includes("sealed-mail-accounts"), false);
    assert.equal(plan.omissions.includes(mailAccountsOmission), false);
  }
});

test("an ordinary backup lists the omission and holds nothing of mail", async (t) => {
  const { dataDir } = await setup(t);
  assert.equal(mailAccountsPresent(dataDir), true);
  const backup = new Backup({ dataDir });
  const plan = backup.plan({});
  assert.ok(plan.omissions.includes(mailAccountsOmission));
  assert.equal(plan.components.includes("sealed-mail-accounts"), false);
  const made = await backup.create({ includeHistory: false });
  assert.ok(made.manifest.omissions.includes(mailAccountsOmission));
  const archive = loadArchive(made.file);
  assert.equal(archive.credentials, undefined);
  const text = archiveText(made.file);
  for (const needle of [secret, "mail/passwords", mailAccountsMember, "support@example"])
    assert.equal(text.includes(needle), false, needle);
  assert.equal(
    archive.files.some((member) => member.path.startsWith("mail/")),
    false,
  );
});

test("a passphrase backup seals the accounts with their passwords", async (t) => {
  const { dataDir, account } = await setup(t);
  const credentialed = new Backup({ dataDir }).plan({ withCredentials: true });
  assert.ok(credentialed.components.includes("sealed-mail-accounts"));
  assert.equal(credentialed.omissions.includes(mailAccountsOmission), false);
  for (const includeHistory of [false, true]) {
    const made = await sealed(dataDir, includeHistory);
    assert.equal(made.manifest.omissions.includes(mailAccountsOmission), false);
    const archive = loadArchive(made.file);
    assert.equal(archiveText(made.file).includes(secret), false);
    assert.equal(
      archive.files.some((member) => member.path.startsWith("mail/")),
      false,
    );
    const opened = await decryptCredentials(archive.credentials, passphrase);
    const member = opened.find((entry) => entry.path === mailAccountsMember);
    assert.ok(member, opened.map((entry) => entry.path).join(","));
    const value = JSON.parse(Buffer.from(member.content, "base64").toString("utf8"));
    assert.equal(value.version, 1);
    // Without accounts lacking a password the member is as older releases wrote it.
    assert.deepEqual(Object.keys(value), ["version", "accounts", "passwords"]);
    assert.deepEqual(
      value.accounts.map((row) => row.id),
      [account.id],
    );
    assert.deepEqual(value.passwords, { [account.id]: secret });
  }
});

test("the attachment text cache is in no backup", async (t) => {
  const { dataDir, store, account } = await setup(t);
  const cached = "cached-invoice-text-8c41";
  const key = store.textCache.key({
    accountId: account.id,
    folder: "INBOX",
    uidValidity: "1",
    uid: 1,
    part: "2",
  });
  assert.equal(
    store.textCache.set(account.id, key, { text: cached, truncated: false }),
    true,
  );
  assert.ok(fs.existsSync(path.join(dataDir, "mail/text-cache", account.id)));
  const plain = await new Backup({ dataDir }).create({ includeHistory: true });
  const made = [plain, await sealed(dataDir, true)];
  for (const backup of made) {
    const archive = loadArchive(backup.file);
    assert.equal(archiveText(backup.file).includes(cached), false);
    assert.equal(
      archive.files.some((member) => member.path.includes("text-cache")),
      false,
    );
  }
  const opened = await decryptCredentials(
    loadArchive(made[1].file).credentials,
    passphrase,
  );
  assert.deepEqual(
    opened.map((entry) => entry.path).filter((member) => member.startsWith("mail/")),
    [mailAccountsMember],
  );
  for (const entry of opened)
    assert.equal(
      Buffer.from(entry.content, "base64").toString("utf8").includes(cached),
      false,
    );
});

test("an account whose password cannot be read is named as omitted", async (t) => {
  const { dataDir, account } = await setup(t);
  const { credentialRevision } = catalogRow(dataDir, account.id);
  // The store refuses a password file others may read.
  fs.chmodSync(
    path.join(dataDir, "mail/passwords", account.id, credentialRevision),
    0o644,
  );
  const made = await sealed(dataDir);
  assert.ok(
    made.manifest.omissions.includes(unreadableMailAccountOmission("Support")),
    made.manifest.omissions.join("|"),
  );
  assert.equal(archiveText(made.file).includes(secret), false);
  const opened = await decryptCredentials(loadArchive(made.file).credentials, passphrase);
  assert.equal(
    opened.some((entry) => entry.path === mailAccountsMember),
    false,
  );
});

test("a restore brings the account back with its id and password", async (t) => {
  const { root, dataDir, account } = await setup(t);
  const made = await sealed(dataDir);
  const { target, report } = await restore(root, dataDir, made);
  assert.deepEqual(report.mailAccounts, { restored: 1 });
  assert.equal(report.secretsElsewhere, undefined);
  assert.equal(JSON.stringify(report).includes(secret), false);
  // Only the password store holds the password; the capsule member is gone.
  assert.equal(fs.existsSync(path.join(target, mailAccountsMember)), false);
  const holding = walk(target).filter((file) =>
    fs.readFileSync(file, "latin1").includes(secret),
  );
  assert.equal(holding.length, 1, holding.join(","));
  assert.ok(holding[0].startsWith(path.join(target, "mail/passwords", account.id)));
  assert.equal(fs.statSync(holding[0]).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(target, "mail")).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(target, "mail/passwords")).mode & 0o777, 0o700);
  // Until the first start imports the account, its password directory is pending.
  const pending = path.join(target, "mail/passwords", account.id, ".pending");
  assert.ok(fs.existsSync(pending));
  assert.ok(fs.existsSync(path.join(target, "mail", mailRestoreFile)));
  const store = await start(target);
  const [back] = store.list();
  assert.equal(back.id, account.id);
  assert.equal(back.address, "support@example.com");
  assert.equal(back.imap.host, "imap.example.com");
  assert.equal(store.credentials(account.id).secret, secret);
  assert.equal(fs.existsSync(path.join(target, "mail", mailRestoreFile)), false);
  assert.equal(fs.existsSync(pending), false);
  // A second start keeps the account and its password.
  const again = await start(target);
  assert.equal(again.list().length, 1);
  assert.equal(again.credentials(account.id).secret, secret);
});

test("a restore refuses crafted mail members and leaves nothing behind", async (t) => {
  const { dataDir, account } = await setup(t);
  const row = catalogRow(dataDir, account.id);
  const passwords = { [account.id]: secret };
  const other = "00000000-0000-4000-8000-000000000001";
  const cases = [
    { version: 2, accounts: [row], passwords },
    { version: 1, accounts: "x", passwords },
    // An account without its password.
    { version: 1, accounts: [row], passwords: {} },
    { version: 1, accounts: [{ ...row, credentialRevision: null }], passwords },
    { version: 1, accounts: [{ ...row, credentialRevision: null }], passwords: {} },
    { version: 1, accounts: [{ ...row, id: "../x" }], passwords: { "../x": secret } },
    { version: 1, accounts: [{ ...row, credentialRevision: "x" }], passwords },
    // Accounts without a password: no revision, no password entry, no duplicate id.
    { version: 1, accounts: [], passwords: {}, accountsWithoutPassword: "x" },
    { version: 1, accounts: [], passwords: {}, accountsWithoutPassword: [row] },
    {
      version: 1,
      accounts: [],
      passwords,
      accountsWithoutPassword: [{ ...row, credentialRevision: null }],
    },
    {
      version: 1,
      accounts: [row],
      passwords,
      accountsWithoutPassword: [{ ...row, credentialRevision: null }],
    },
    {
      version: 1,
      accounts: [],
      passwords: {},
      accountsWithoutPassword: [{ ...row, credentialRevision: null, password: secret }],
    },
    { version: 1, accounts: [row, row], passwords },
    { version: 1, accounts: [{ ...row, password: secret }], passwords },
    {
      version: 1,
      accounts: [{ ...row, imap: { ...row.imap, security: "none" } }],
      passwords,
    },
    { version: 1, accounts: [{ ...row, address: "Bob <b@example.com>" }], passwords },
    { version: 1, accounts: [row], passwords: { [account.id]: "a\nb" } },
    { version: 1, accounts: [{ ...row, id: other }], passwords },
  ];
  for (const value of cases) {
    const stage = stageWith(dataDir, value);
    assert.throws(
      () => restoreMailAccounts(stage),
      (error) => error.message === serverMessages.backups.unexpectedComponent,
      JSON.stringify(value).slice(0, 120),
    );
    assert.equal(fs.existsSync(path.join(stage, mailAccountsMember)), false);
    assert.equal(fs.existsSync(path.join(stage, "mail/passwords")), false);
    assert.equal(fs.existsSync(path.join(stage, "mail", mailRestoreFile)), false);
  }
  const empty = fs.mkdtempSync(path.join(path.dirname(dataDir), "stage-"));
  assert.equal(restoreMailAccounts(empty), null);
});

test("the startup import never duplicates or overwrites an account", async (t) => {
  const { root, dataDir, account } = await setup(t);
  const made = await sealed(dataDir);
  const { target } = await restore(root, dataDir, made);
  const pending = path.join(target, "mail", mailRestoreFile);
  const copy = fs.readFileSync(pending);
  await start(target);
  // An import interrupted after its catalog write runs again on the next start.
  fs.writeFileSync(pending, copy, { mode: 0o600 });
  const restarted = await start(target);
  assert.deepEqual(
    restarted.list().map((row) => row.id),
    [account.id],
  );
  assert.equal(fs.existsSync(pending), false);
  // An existing account with the same id keeps its own fields.
  await restarted.update(account.id, { name: "Renamed" });
  const crafted = JSON.parse(copy);
  crafted.accounts[0].name = "From backup";
  const current = JSON.parse(fs.readFileSync(path.join(target, "mail/accounts.json")));
  fs.writeFileSync(pending, JSON.stringify(crafted), { mode: 0o600 });
  assert.equal(mergeRestoredMailAccounts(pending, current), null);
  const third = await start(target);
  assert.deepEqual(
    third.list().map((row) => row.name),
    ["Renamed"],
  );
  assert.equal(third.credentials(account.id).secret, secret);
});

test("an unreadable restore file leaves no password without its account", async (t) => {
  const { root, dataDir, account } = await setup(t);
  const made = await sealed(dataDir);
  const { target } = await restore(root, dataDir, made);
  const pending = path.join(target, "mail", mailRestoreFile);
  fs.writeFileSync(pending, "{not json", { mode: 0o600 });
  assert.equal(mergeRestoredMailAccounts(pending, { version: 1, accounts: [] }), null);
  const warn = t.mock.method(console, "warn", () => {});
  const store = await start(target);
  assert.deepEqual(store.list(), []);
  assert.equal(fs.existsSync(pending), false);
  // The unreadable file is reported without its content.
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(JSON.stringify(warn.mock.calls[0].arguments).includes("not json"), false);
  // A restore file that adds nothing new is no warning.
  warn.mock.resetCalls();
  fs.writeFileSync(pending, JSON.stringify({ version: 1, accounts: [] }), {
    mode: 0o600,
  });
  await start(target);
  assert.equal(warn.mock.callCount(), 0);
  // The pending password of the account that was never imported is removed.
  assert.equal(fs.existsSync(path.join(target, "mail/passwords", account.id)), false);
});

test("a wrong passphrase restores nothing", async (t) => {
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
});

test("an unreadable account list is named as omitted, never left out silently", async (t) => {
  const { dataDir } = await setup(t);
  const file = path.join(dataDir, mailAccountsMember);
  for (const content of [
    "{not json",
    JSON.stringify({ version: 2, accounts: [] }),
    "[]",
  ]) {
    fs.writeFileSync(file, content, { mode: 0o600 });
    assert.equal(mailAccountsPresent(dataDir), true, content);
    const backup = new Backup({ dataDir });
    for (const withCredentials of [false, true]) {
      const plan = backup.plan({ withCredentials });
      assert.ok(plan.omissions.includes(mailCatalogUnreadableOmission), content);
      const made = await (withCredentials
        ? sealed(dataDir)
        : backup.create({ includeHistory: false }));
      assert.equal(
        made.manifest.omissions.filter((item) => item === mailCatalogUnreadableOmission)
          .length,
        1,
        content,
      );
      assert.equal(archiveText(made.file).includes(secret), false);
      if (withCredentials) {
        const opened = await decryptCredentials(
          loadArchive(made.file).credentials,
          passphrase,
        );
        assert.equal(
          opened.some((entry) => entry.path === mailAccountsMember),
          false,
        );
      }
    }
  }
});

test("every catalog field survives capture and restore", async (t) => {
  const { dataDir, store, account } = await setup(t);
  await store.update(account.id, {
    displayName: "Support Team",
    preset: "generic",
    imap: { host: "imap.example.com", port: 143, security: "none", username: "imap-u" },
    smtp: { host: "smtp.example.com", port: 25, security: "none", username: "smtp-u" },
    allowPlaintext: true,
    saveSent: false,
    password: secret,
  });
  const row = catalogRow(dataDir, account.id);
  row.lastTest = { at: new Date().toISOString(), imap: "ok", smtp: "ok" };
  const catalog = { version: 1, accounts: [row] };
  fs.writeFileSync(path.join(dataDir, mailAccountsMember), JSON.stringify(catalog));
  const captured = captureMailAccounts(dataDir);
  assert.deepEqual(captured.accounts, [row]);
  const stage = stageWith(dataDir, { version: 1, ...captured });
  assert.deepEqual(restoreMailAccounts(stage), { restored: 1 });
  const file = JSON.parse(fs.readFileSync(path.join(stage, "mail", mailRestoreFile)));
  // Only the last test result is not carried over; any other field must round-trip.
  assert.deepEqual(file.accounts, [{ ...row, lastTest: null }]);
});

const passwordFile = (dataDir, row) =>
  path.join(dataDir, "mail/passwords", row.id, row.credentialRevision);

test("in vault mode an account in the vault travels without its password", async (t) => {
  const { dataDir, account } = await setup(t);
  const row = catalogRow(dataDir, account.id);
  // The password moved to the vault: no file is left.
  fs.rmSync(passwordFile(dataDir, row));
  const captured = captureMailAccounts(dataDir, { vault: true });
  assert.deepEqual(captured, {
    accounts: [],
    passwords: {},
    accountsWithoutPassword: [{ ...row, credentialRevision: null }],
    omissions: [],
  });
  // File mode: a missing file is an omission, as before.
  const files = captureMailAccounts(dataDir, { vault: false });
  assert.deepEqual(files.omissions, [unreadableMailAccountOmission("Support")]);
  assert.deepEqual([files.accounts, files.accountsWithoutPassword], [[], []]);
});

test("in vault mode a password that is still a file travels with its account", async (t) => {
  const { dataDir, account } = await setup(t);
  const captured = captureMailAccounts(dataDir, { vault: true });
  assert.deepEqual(captured.passwords, { [account.id]: secret });
  assert.deepEqual(
    captured.accounts.map((row) => row.id),
    [account.id],
  );
  assert.deepEqual([captured.accountsWithoutPassword, captured.omissions], [[], []]);
  // A file that exists but cannot be read is an omission in vault mode too.
  fs.chmodSync(passwordFile(dataDir, catalogRow(dataDir, account.id)), 0o644);
  const refused = captureMailAccounts(dataDir, { vault: true });
  assert.deepEqual(refused.omissions, [unreadableMailAccountOmission("Support")]);
  assert.deepEqual(
    [refused.accounts, refused.passwords, refused.accountsWithoutPassword],
    [[], {}, []],
  );
});

test("in vault mode a password changed during the capture is read again", async (t) => {
  const { dataDir, store, account } = await setup(t);
  const before = catalogRow(dataDir, account.id);
  const changed = `pw changed ${randomUUID()}`;
  await store.update(account.id, { password: changed });
  // The capture read the old catalog row, whose file the change removed.
  const { readFileSync } = fs;
  let first = true;
  t.mock.method(fs, "readFileSync", function (file, ...rest) {
    if (first && file === path.join(dataDir, mailAccountsMember)) {
      first = false;
      return JSON.stringify({ version: 1, accounts: [before] });
    }
    return readFileSync.call(this, file, ...rest);
  });
  const captured = captureMailAccounts(dataDir, { vault: true });
  assert.equal(first, false);
  assert.deepEqual(captured.passwords, { [account.id]: changed });
  assert.deepEqual(captured.accounts, [catalogRow(dataDir, account.id)]);
  assert.deepEqual(captured.accountsWithoutPassword, []);
});

test("an account without a saved password travels without one in both modes", async (t) => {
  const { dataDir, account } = await setup(t);
  const row = { ...catalogRow(dataDir, account.id), credentialRevision: null };
  fs.writeFileSync(
    path.join(dataDir, mailAccountsMember),
    JSON.stringify({ version: 1, accounts: [row] }),
  );
  for (const vault of [true, false]) {
    const captured = captureMailAccounts(dataDir, { vault });
    assert.deepEqual(captured, {
      accounts: [],
      passwords: {},
      accountsWithoutPassword: [row],
      omissions: [],
    });
    assert.deepEqual(mailAccountsCapsule(captured), {
      version: 1,
      accounts: [],
      passwords: {},
      accountsWithoutPassword: [row],
    });
  }
});

test("a vault-mode capsule keeps accounts and passwords as older releases read them", async (t) => {
  const { dataDir, store, account } = await setup(t);
  const held = await store.create({
    name: "Sales",
    address: "sales@example.com",
    imap: { host: "imap.example.com" },
    smtp: { host: "smtp.example.com" },
    password: "pw-secret",
  });
  // The second account's password is in the vault.
  fs.rmSync(passwordFile(dataDir, catalogRow(dataDir, held.id)));
  const capsule = mailAccountsCapsule(captureMailAccounts(dataDir, { vault: true }));
  // The rule of older releases: every row of `accounts` has a revision and a password.
  for (const row of capsule.accounts) {
    assert.match(row.credentialRevision, /^[0-9a-f-]{36}$/);
    assert.equal(Object.hasOwn(capsule.passwords, row.id), true);
  }
  assert.deepEqual(
    capsule.accounts.map((row) => row.id),
    [account.id],
  );
  assert.deepEqual(Object.keys(capsule.passwords), [account.id]);
  assert.equal(
    JSON.stringify([capsule.accounts, capsule.passwords]).includes(held.id),
    false,
  );
  assert.deepEqual(
    capsule.accountsWithoutPassword.map((row) => [row.id, row.credentialRevision]),
    [[held.id, null]],
  );
});

test("a restored account without a password asks for it", async (t) => {
  const { dataDir, account } = await setup(t);
  const row = { ...catalogRow(dataDir, account.id), credentialRevision: null };
  const stage = stageWith(dataDir, {
    version: 1,
    accounts: [],
    passwords: {},
    accountsWithoutPassword: [row],
  });
  assert.deepEqual(restoreMailAccounts(stage), { restored: 1 });
  assert.equal(fs.existsSync(path.join(stage, mailAccountsMember)), false);
  // No password is written for it, and the account names no revision.
  assert.equal(fs.existsSync(path.join(stage, "mail/passwords", row.id)), false);
  const file = JSON.parse(fs.readFileSync(path.join(stage, "mail", mailRestoreFile)));
  assert.deepEqual(file.accounts, [{ ...row, lastTest: null }]);
  const restored = new MailAccountStore({ dataDir: stage });
  await restored.ready;
  assert.deepEqual(
    [restored.list()[0].hasPassword, restored.list()[0].id],
    [false, row.id],
  );
  assert.equal(restored.list()[0].address, "support@example.com");
  await assert.rejects(
    restored.withImap(row.id, () => {}),
    { status: 409 },
  );
  // A new password makes the account usable again.
  await restored.update(row.id, { password: secret });
  assert.equal(restored.credentials(row.id).secret, secret);
});

test("a backup with and without passwords restores each account as it travelled", async (t) => {
  const { dataDir, store, account } = await setup(t);
  const second = await store.create({
    name: "Sales",
    address: "sales@example.com",
    imap: { host: "imap.example.com" },
    smtp: { host: "smtp.example.com" },
    password: "pw-secret",
  });
  // The second account's password is in the vault.
  fs.rmSync(passwordFile(dataDir, catalogRow(dataDir, second.id)));
  const capsule = mailAccountsCapsule(captureMailAccounts(dataDir, { vault: true }));
  const stage = stageWith(dataDir, capsule);
  assert.deepEqual(restoreMailAccounts(stage), { restored: 2 });
  const restored = await start(stage);
  const views = Object.fromEntries(restored.list().map((view) => [view.id, view]));
  assert.equal(views[account.id].hasPassword, true);
  assert.equal(views[second.id].hasPassword, false);
  assert.equal(restored.credentials(account.id).secret, secret);
  assert.throws(() => restored.credentials(second.id), { status: 409 });
});

test("a sealed backup carries an account without a password through a restore", async (t) => {
  const { root, dataDir, store, account } = await setup(t);
  const second = await store.create({
    name: "Sales",
    address: "sales@example.com",
    imap: { host: "imap.example.com" },
    smtp: { host: "smtp.example.com" },
    password: "pw-secret",
  });
  // The second account names no saved password (as a restore without one leaves it).
  const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, mailAccountsMember)));
  catalog.accounts = catalog.accounts.map((row) =>
    row.id === second.id ? { ...row, credentialRevision: null } : row,
  );
  fs.writeFileSync(path.join(dataDir, mailAccountsMember), JSON.stringify(catalog));
  const made = await sealed(dataDir);
  const opened = await decryptCredentials(loadArchive(made.file).credentials, passphrase);
  const member = opened.find((entry) => entry.path === mailAccountsMember);
  const value = JSON.parse(Buffer.from(member.content, "base64").toString("utf8"));
  assert.deepEqual(
    value.accounts.map((row) => row.id),
    [account.id],
  );
  assert.deepEqual(
    value.accountsWithoutPassword.map((row) => row.id),
    [second.id],
  );
  const { target, report } = await restore(root, dataDir, made);
  assert.deepEqual(report.mailAccounts, { restored: 2 });
  // Only the account without its password is named.
  assert.deepEqual(report.secretsElsewhere, { mailAccounts: ["Sales"] });
  const back = await start(target);
  const views = Object.fromEntries(back.list().map((view) => [view.id, view]));
  assert.deepEqual(
    [views[account.id].hasPassword, views[second.id].hasPassword],
    [true, false],
  );
  assert.equal(back.credentials(account.id).secret, secret);
});
