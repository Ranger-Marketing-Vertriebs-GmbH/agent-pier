import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { MailAccountStore } from "../../server/features/mail/mail-account-store.js";
import { withImap } from "../../server/features/mail/mail-connection.js";
import { createMailPasswordBackend } from "../../server/features/mail/mail-password-backend.js";
import { relayCredential } from "../../server/features/mail/mail-relay-client.js";
import { drainMailRemovals } from "../../server/features/mail/mail-vault-passwords.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { serveVault } from "../../vault/agent-server.mjs";
import { KeyFiles } from "../../vault/key-files.mjs";
import { MailFiles } from "../../vault/mail-files.mjs";
import { serveMailRelay } from "../../vault/mail-relay.mjs";
import { createTlsTransport } from "../../vault/mail-transport.mjs";
import { startFakeImap } from "../helpers/fake-imap-server.js";
import { startFakeSmtp } from "../helpers/fake-smtp-server.js";
import { registerAccess } from "../helpers/vault-agent-client.js";

const owner = { role: "owner" };
const user = "owner@example.com";
const word = `pw "mail" {5} \\ ü ${randomUUID()}`;
const otherWord = `pw other ${randomUUID()}`;

// Serves the vault's agent socket and its mail relay in this process on `dir`; `stop`
// closes both and destroys their connections, as a vault that stops does.
async function serveVaultIn(dir, mail, ca) {
  const agentSocket = path.join(dir, "a.sock");
  const accessDigest = registerAccess(agentSocket, dir);
  const servers = [net.createServer(), net.createServer()];
  const clients = new Set();
  for (const server of servers)
    server.on("connection", (client) => {
      clients.add(client);
      client.on("close", () => clients.delete(client));
    });
  serveVault({
    server: servers[0],
    keyFiles: new KeyFiles({ root: path.join(dir, "keys") }),
    auditFile: path.join(dir, "audit.log"),
    uid: 501,
    instanceId: "a",
    mail,
    mailRelay: { socket: mailSocketFor(agentSocket) },
    accessDigest,
  });
  serveMailRelay({
    server: servers[1],
    records: mail,
    auditFile: path.join(dir, "audit.log"),
    uid: 501,
    instanceId: "a",
    log: () => {},
    transport: createTlsTransport({ ca }),
    accessDigest,
  });
  await new Promise((resolve) => servers[0].listen(agentSocket, resolve));
  await new Promise((resolve) => servers[1].listen(mailSocketFor(agentSocket), resolve));
  let stopped = null;
  const stop = () => {
    stopped ??= Promise.all(
      servers.map(
        (server) =>
          new Promise((resolve) => {
            server.close(() => resolve());
            for (const client of clients) client.destroy();
          }),
      ),
    );
    return stopped;
  };
  return { agentSocket, stop };
}

// A vault-mode store over fake TLS mail servers that accept `word` for `user`.
async function setUp(t) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const dataDir = path.join(dir, "data");
  const imap = await startFakeImap({ security: "tls", users: { [user]: word } });
  const smtp = await startFakeSmtp({ security: "tls", users: { [user]: word } });
  const mail = new MailFiles({ root: path.join(dir, "vault-mail") });
  const ca = [imap.ca, smtp.ca];
  let vault = await serveVaultIn(dir, mail, ca);
  t.after(async () => {
    await vault.stop();
    await Promise.all([imap.close(), smtp.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const logged = [];
  const changes = [];
  const store = new MailAccountStore({
    dataDir,
    audit: { append() {} },
    passwordBackend: createMailPasswordBackend({
      keyBackend: { mode: "vault", agentSocket: vault.agentSocket },
      passwords: new SshPasswordStore({ root: path.join(dataDir, "mail") }),
      env: {},
    }),
    log: { warn: (line) => logged.push(line) },
    onStorageChange: () => changes.push(true),
  });
  await store.ready;
  const input = (password, over = {}) => ({
    name: "Work",
    address: user,
    preset: "generic",
    imap: { host: "127.0.0.1", port: imap.port, security: "tls" },
    smtp: { host: "127.0.0.1", port: smtp.port, security: "tls" },
    ...(password === undefined ? {} : { password }),
    ...over,
  });
  return {
    store,
    dataDir,
    mail,
    imap,
    smtp,
    input,
    logged,
    changes,
    socket: mailSocketFor(vault.agentSocket),
    stopVault: () => vault.stop(),
    startVault: async () => {
      vault = await serveVaultIn(dir, mail, ca);
    },
  };
}

const passwordsDir = (dataDir) => path.join(dataDir, "mail/passwords");
const catalogText = (dataDir) =>
  fs.readFileSync(path.join(dataDir, "mail/accounts.json"), "utf8");
const catalog = (dataDir) => JSON.parse(catalogText(dataDir));
const revisionOf = (dataDir, id) =>
  catalog(dataDir).accounts.find((row) => row.id === id).credentialRevision;
const listFolders = (store, id) =>
  store.withImap(id, async (client) => (await client.list()).map((f) => f.path));

test("a new account's password goes to the vault and into no file", async (t) => {
  const { store, dataDir, mail, input, changes } = await setUp(t);
  const account = await store.create(input(word), owner);
  assert.deepEqual(
    [account.hasPassword, account.passwordStorage, account.passwordFileReason],
    [true, "vault", null],
  );
  assert.equal(fs.existsSync(path.join(passwordsDir(dataDir), account.id)), false);
  assert.equal(mail.count(), 1);
  assert.deepEqual(
    mail.list(account.id).map((record) => record.revision),
    [revisionOf(dataDir, account.id)],
  );
  assert.deepEqual(await store.test(account.id, owner), {
    imap: { ok: true },
    smtp: { ok: true },
  });
  assert.ok((await listFolders(store, account.id)).includes("INBOX"));
  assert.ok(
    !JSON.stringify([account, store.list(), catalogText(dataDir)]).includes(word),
  );
  assert.deepEqual(store.vaultCounts(), { inVault: 1 });
  assert.deepEqual(store.removals(), []);
  assert.equal(catalog(dataDir).passwordRemovals, undefined);
  assert.equal(changes.length, 1);
});

test("a new password puts a new revision and removes the old record", async (t) => {
  const { store, dataDir, mail, input, imap, smtp } = await setUp(t);
  const account = await store.create(input(word), owner);
  const before = revisionOf(dataDir, account.id);
  imap.users[user] = otherWord;
  smtp.users[user] = otherWord;
  const updated = await store.update(account.id, { password: otherWord }, owner);
  assert.equal(updated.passwordStorage, "vault");
  const after = revisionOf(dataDir, account.id);
  assert.notEqual(after, before);
  assert.deepEqual(
    mail.list(account.id).map((record) => record.revision),
    [after],
  );
  assert.equal(mail.get(account.id, after).password, otherWord);
  assert.deepEqual(store.removals(), []);
  assert.equal(fs.existsSync(passwordsDir(dataDir)), false);
  assert.deepEqual(await store.test(account.id, owner), {
    imap: { ok: true },
    smtp: { ok: true },
  });
});

test("in the vault a changed user name needs the password again; other fields do not", async (t) => {
  const { store, dataDir, mail, input, stopVault } = await setUp(t);
  const { id } = await store.create(input(word), owner);
  const revision = revisionOf(dataDir, id);
  const before = catalogText(dataDir);
  for (const change of [
    { imap: { username: "other@example.com" } },
    { smtp: { username: "other@example.com" } },
  ]) {
    await assert.rejects(store.update(id, change, owner), {
      status: 400,
      message: serverMessages.mail.passwordRequiredForUser,
    });
    await assert.rejects(store.testInput({ accountId: id, ...change }), {
      message: serverMessages.mail.passwordRequiredForUser,
    });
  }
  assert.equal(catalogText(dataDir), before);
  // A rename asks nothing of the vault: it works while the vault is stopped.
  await stopVault();
  const renamed = await store.update(id, { name: "Renamed" }, owner);
  assert.equal(renamed.name, "Renamed");
  assert.equal(revisionOf(dataDir, id), revision);
  assert.equal(mail.list(id).length, 1);
});

test("a changed user name with a password goes to the vault with the new binding", async (t) => {
  const { store, dataDir, mail, input } = await setUp(t);
  const { id } = await store.create(input(word), owner);
  const updated = await store.update(
    id,
    { smtp: { username: "sender@example.com" }, password: word },
    owner,
  );
  assert.equal(updated.passwordStorage, "vault");
  const [record] = mail.list(id);
  assert.equal(record.revision, revisionOf(dataDir, id));
  assert.equal(record.smtpUser, "sender@example.com");
  assert.equal(record.imapUser, user);
});

test("an unencrypted account stays a file with reason insecure", async (t) => {
  const { store, dataDir, mail, input } = await setUp(t);
  const plain = await startFakeImap({ security: "none", users: { [user]: word } });
  const plainSmtp = await startFakeSmtp({ security: "none", users: { [user]: word } });
  t.after(() => Promise.all([plain.close(), plainSmtp.close()]));
  const account = await store.create(
    input(word, {
      allowPlaintext: true,
      imap: { host: "127.0.0.1", port: plain.port, security: "none" },
      smtp: { host: "127.0.0.1", port: plainSmtp.port, security: "none" },
    }),
    owner,
  );
  assert.deepEqual(
    [account.hasPassword, account.passwordStorage, account.passwordFileReason],
    [true, "file", "insecure"],
  );
  const file = path.join(
    passwordsDir(dataDir),
    account.id,
    revisionOf(dataDir, account.id),
  );
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(file, "utf8"), word);
  assert.equal(fs.existsSync(path.join(path.dirname(file), ".pending")), false);
  assert.equal(mail.count(), 0);
  assert.deepEqual(store.vaultCounts(), { inVault: 0 });
  assert.deepEqual(await store.test(account.id, owner), {
    imap: { ok: true },
    smtp: { ok: true },
  });
  // A new password of a file account replaces its file; the old one goes.
  const before = revisionOf(dataDir, account.id);
  await store.update(account.id, { password: otherWord }, owner);
  const after = revisionOf(dataDir, account.id);
  assert.deepEqual(fs.readdirSync(path.join(passwordsDir(dataDir), account.id)), [after]);
  assert.notEqual(after, before);
  assert.deepEqual(store.removals(), []);
});

test("a stopped vault refuses a save and never falls back to a file", async (t) => {
  const { store, dataDir, input, stopVault, logged } = await setUp(t);
  const existing = await store.create(input(word), owner);
  const before = catalogText(dataDir);
  await stopVault();
  await assert.rejects(store.create(input(word, { name: "New" }), owner), {
    code: "MAIL_VAULT_UNREACHABLE",
    status: 503,
  });
  await assert.rejects(store.update(existing.id, { password: otherWord }, owner), {
    code: "MAIL_VAULT_UNREACHABLE",
  });
  assert.deepEqual(
    store.list().map((account) => account.id),
    [existing.id],
  );
  assert.deepEqual(catalog(dataDir).accounts, JSON.parse(before).accounts);
  assert.equal(fs.existsSync(passwordsDir(dataDir)), false);
  // Review Focus 4: the account's connections name the vault, not a file.
  await assert.rejects(
    store.withImap(existing.id, (c) => c.list()),
    { code: "MAIL_VAULT_UNREACHABLE" },
  );
  await assert.rejects(
    store.sendRaw(existing.id, {
      envelope: { from: user, to: ["bob@example.org"] },
      raw: "Subject: Hi\r\n\r\nHello\r\n",
    }),
    { code: "MAIL_VAULT_UNREACHABLE" },
  );
  assert.equal(fs.existsSync(passwordsDir(dataDir)), false);
  assert.ok(!JSON.stringify(logged).includes(word));
});

test("a commit that fails leaves no record and keeps the old password", async (t) => {
  const { store, dataDir, mail, input } = await setUp(t);
  const { id } = await store.create(input(word), owner);
  const old = revisionOf(dataDir, id);
  const save = store.save;
  // Only the commit of the new revision fails; the queue writes go through.
  store.save = function (rows, ...rest) {
    const row = rows.find((item) => item.id === id);
    if (row && row.credentialRevision !== old) {
      store.save = save;
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    }
    return save.call(this, rows, ...rest);
  };
  await assert.rejects(store.update(id, { password: otherWord }, owner), {
    code: "ENOSPC",
  });
  assert.equal(store.save, save);
  assert.equal(revisionOf(dataDir, id), old);
  assert.deepEqual(
    mail.list(id).map((record) => record.revision),
    [old],
  );
  assert.deepEqual(store.removals(), []);
  assert.deepEqual(await store.test(id, owner), {
    imap: { ok: true },
    smtp: { ok: true },
  });
});

// Review Focus 5
test("an account edited while its connection is open", async (t) => {
  const { store, dataDir, mail, input, imap, smtp, socket } = await setUp(t);
  const { id } = await store.create(input(word), owner);
  const old = revisionOf(dataDir, id);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let signedIn;
  const opened = new Promise((resolve) => (signedIn = resolve));
  const open = store.withImap(id, async (client) => {
    signedIn();
    await held;
    return (await client.list()).length;
  });
  await opened;
  // The mail servers take the new password from now on.
  imap.users[user] = otherWord;
  smtp.users[user] = otherWord;
  await store.update(id, { password: otherWord }, owner);
  release();
  assert.ok((await open) > 0);
  assert.equal(mail.list(id).length, 1);
  assert.notEqual(revisionOf(dataDir, id), old);
  // A new connection with the old revision finds no record.
  await assert.rejects(
    withImap(store.credentials(id).account, relayCredential(socket, id, old), (c) =>
      c.list(),
    ),
    { code: "MAIL_AUTH_FAILED" },
  );
  assert.ok((await listFolders(store, id)).includes("INBOX"));
});

test("removing an account removes its records; a vault that is down keeps the id queued", async (t) => {
  const { store, dataDir, mail, input, stopVault, startVault, logged, changes } =
    await setUp(t);
  const first = await store.create(input(word), owner);
  const second = await store.create(input(word, { name: "Second" }), owner);
  assert.equal(mail.count(), 2);
  const removed = [];
  store.onRemoved = (id) => removed.push(id);
  await store.remove(first.id, owner);
  assert.deepEqual(removed, [first.id]);
  assert.equal(mail.count(), 1);
  assert.deepEqual(store.removals(), []);
  await stopVault();
  const seen = changes.length;
  await store.remove(second.id, owner);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.removals(), [second.id]);
  assert.deepEqual(catalog(dataDir).passwordRemovals, [second.id]);
  assert.equal(changes.length, seen + 1);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /MAIL_VAULT_UNREACHABLE/);
  assert.equal(mail.count(), 1);
  await startVault();
  assert.deepEqual(await drainMailRemovals(store), { done: 1, left: 0 });
  assert.deepEqual(store.removals(), []);
  assert.equal(catalog(dataDir).passwordRemovals, undefined);
  assert.equal(mail.count(), 0);
});

test("an account without a revision asks for its password", async (t) => {
  const { store, dataDir, mail, input } = await setUp(t);
  const { id } = await store.create(input(word), owner);
  // A row a restore left without its password (and the vault without its record).
  const rows = catalog(dataDir).accounts.map((row) => ({
    ...row,
    credentialRevision: null,
  }));
  store.save(rows);
  mail.remove(id);
  const view = store.get(id);
  assert.deepEqual(
    [view.hasPassword, view.passwordStorage, view.passwordFileReason],
    [false, "missing", null],
  );
  assert.deepEqual(store.vaultCounts(), { inVault: 0 });
  // The key tells an agent MAIL_AUTH_FAILED, not a retry with CONFLICT.
  await assert.rejects(
    store.withImap(id, (c) => c.list()),
    {
      status: 409,
      key: "mailAuthFailed",
      message: serverMessages.mail.passwordUnavailable,
    },
  );
  await assert.rejects(store.update(id, { name: "Renamed" }, owner), {
    status: 400,
    message: serverMessages.mail.invalidPassword,
  });
  await assert.rejects(store.testInput({ accountId: id }), {
    message: serverMessages.mail.invalidPassword,
  });
  const saved = await store.update(id, { password: word }, owner);
  assert.deepEqual([saved.hasPassword, saved.passwordStorage], [true, "vault"]);
  assert.equal(mail.list(id).length, 1);
  assert.ok((await listFolders(store, id)).includes("INBOX"));
});

test("in file mode an account without a revision also asks for its password", async (t) => {
  const dir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, "data");
  const store = new MailAccountStore({ dataDir, audit: { append() {} } });
  await store.ready;
  const { id } = await store.create(
    {
      name: "Work",
      address: user,
      preset: "generic",
      imap: { host: "127.0.0.1", port: 993, security: "tls" },
      smtp: { host: "127.0.0.1", port: 465, security: "tls" },
      password: word,
    },
    owner,
  );
  assert.equal(store.get(id).passwordStorage, null);
  // A credential backup restored on a machine without the vault.
  const rows = catalog(dataDir).accounts.map((row) => ({
    ...row,
    credentialRevision: null,
  }));
  store.save(rows);
  const view = store.get(id);
  assert.deepEqual(
    [view.hasPassword, view.passwordStorage, view.passwordFileReason],
    [false, "missing", null],
  );
  await assert.rejects(
    store.withImap(id, (c) => c.list()),
    {
      status: 409,
      key: "mailAuthFailed",
      message: serverMessages.mail.passwordUnavailable,
    },
  );
});

test("testInput runs a typed password in the server and a saved one through the vault", async (t) => {
  const { store, input } = await setUp(t);
  const { id } = await store.create(input(word), owner);
  assert.deepEqual(await store.testInput({ accountId: id }), {
    imap: { ok: true },
    smtp: { ok: true },
  });
  // A typed password goes straight to the servers; the CA here is the vault's only,
  // so the server's own TLS check refuses the fake's certificate.
  const typed = await store.testInput({ accountId: id, password: word });
  assert.equal(typed.imap.ok, false);
  assert.equal(typed.imap.code, "MAIL_TLS_FAILED");
});
