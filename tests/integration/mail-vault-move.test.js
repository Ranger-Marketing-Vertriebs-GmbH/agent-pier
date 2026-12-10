import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { MailAccountStore } from "../../server/features/mail/mail-account-store.js";
import {
  createMailPasswordBackend,
  mailBinding,
} from "../../server/features/mail/mail-password-backend.js";
import { createMailAccounts } from "../../server/features/mail/mail-vault-wiring.js";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";
import { serveVault } from "../../vault/agent-server.mjs";
import { KeyFiles } from "../../vault/key-files.mjs";
import { MailFiles } from "../../vault/mail-files.mjs";
import { serveMailRelay } from "../../vault/mail-relay.mjs";
import { createTlsTransport } from "../../vault/mail-transport.mjs";
import { startFakeImap } from "../helpers/fake-imap-server.js";
import { startFakeSmtp } from "../helpers/fake-smtp-server.js";
import { registerAccess } from "../helpers/vault-agent-client.js";

// The start of a vault-mode server over a data folder a file-mode server left: the
// password files move into the vault, queued removals are reconciled, and nothing is
// lost when the vault cannot take a password or does not answer.

const owner = { role: "owner" };
const user = "owner@example.com";
const accountName = `Work ${randomUUID()}`;
const word = `pw "mail" {5} \\ ü ${randomUUID()}`;
const unreachableLine =
  "Mail password files stay on disk until the next start: the key vault is not reachable.";
// Every warn line of every start in this file (the last test reads them).
const startLines = [];

// Serves the vault's agent socket and its mail relay in this process on `dir`.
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
  const stop = () =>
    Promise.all(
      servers.map(
        (server) =>
          new Promise((resolve) => {
            server.close(() => resolve());
            for (const client of clients) client.destroy();
          }),
      ),
    );
  return { agentSocket, stop };
}

const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};

// A vault of protocol 8: its version reply ends after the token count; it refuses
// everything else.
async function oldVaultSocket(t, dir) {
  const socket = path.join(dir, "8.sock");
  const server = net.createServer((connection) => {
    const reader = new AgentFrameReader({ maxMessage: 1 << 20 });
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      for (const frame of reader.push(chunk)) {
        const version = frame.includes("version@agentpier.dev");
        connection.write(
          encodeFrame(
            version
              ? Buffer.concat([
                  Buffer.from([agentMessage.EXTENSION_RESPONSE]),
                  u32(8),
                  wireString(""),
                  wireString(""),
                  u32(0),
                  wireString(""),
                  u32(0),
                ])
              : Buffer.from([agentMessage.FAILURE]),
          ),
        );
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return socket;
}

// A data folder with one account a file-mode store saved, fake TLS mail servers that
// accept `word`, and a vault (`agentSocket`) holding the records in `mail`.
async function setUp(t, { security = "tls" } = {}) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const dataDir = path.join(dir, "data");
  const imap = await startFakeImap({ security, users: { [user]: word } });
  const smtp = await startFakeSmtp({ security, users: { [user]: word } });
  const mail = new MailFiles({ root: path.join(dir, "vault-mail") });
  const vault = await serveVaultIn(dir, mail, [imap.ca, smtp.ca]);
  t.after(async () => {
    await vault.stop();
    await Promise.all([imap.close(), smtp.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const fileStore = new MailAccountStore({ dataDir, audit: { append() {} } });
  await fileStore.ready;
  const account = await fileStore.create(
    {
      name: accountName,
      address: user,
      preset: "generic",
      imap: { host: "127.0.0.1", port: imap.port, security },
      smtp: { host: "127.0.0.1", port: smtp.port, security },
      password: word,
      ...(security === "none" && { allowPlaintext: true }),
    },
    owner,
  );
  return {
    dir,
    dataDir,
    mail,
    account,
    agentSocket: vault.agentSocket,
    stop: vault.stop,
  };
}

// A vault-mode store over `dataDir`; its warn lines go to `logged` and `startLines`.
function vaultStore(dataDir, { agentSocket, env = {} }) {
  const logged = [];
  const changes = [];
  const store = new MailAccountStore({
    dataDir,
    audit: { append() {} },
    passwordBackend: createMailPasswordBackend({
      keyBackend: { mode: "vault", agentSocket },
      passwords: new SshPasswordStore({ root: path.join(dataDir, "mail") }),
      env,
    }),
    log: {
      warn: (line) => {
        logged.push(line);
        startLines.push(line);
      },
    },
    onStorageChange: () => changes.push(true),
  });
  return { store, logged, changes };
}

const catalogFile = (dataDir) => path.join(dataDir, "mail/accounts.json");
const catalog = (dataDir) => JSON.parse(fs.readFileSync(catalogFile(dataDir), "utf8"));
const writeCatalog = (dataDir, value) =>
  fs.writeFileSync(catalogFile(dataDir), JSON.stringify(value));
const passwordFolder = (dataDir, id) => path.join(dataDir, "mail/passwords", id);
const revisionOf = (dataDir) => catalog(dataDir).accounts[0].credentialRevision;

test("the first start in vault mode moves password files into the vault", async (t) => {
  const { dataDir, mail, agentSocket } = await setUp(t);
  const before = revisionOf(dataDir);
  const { store, logged, changes } = vaultStore(dataDir, { agentSocket });
  await store.ready;
  const [account] = store.list();
  assert.equal(account.passwordStorage, "vault");
  const after = revisionOf(dataDir);
  assert.notEqual(after, before);
  assert.equal(fs.existsSync(passwordFolder(dataDir, account.id)), false);
  assert.deepEqual(
    mail.list(account.id).map((record) => record.revision),
    [after],
  );
  assert.equal(mail.get(account.id, after).password, word);
  assert.deepEqual(await store.test(account.id, owner), {
    imap: { ok: true },
    smtp: { ok: true },
  });
  assert.equal(catalog(dataDir).passwordRemovals, undefined);
  assert.deepEqual(store.vaultCounts(), { inVault: 1 });
  assert.deepEqual(logged, []);
  assert.equal(changes.length, 1);
  // The next start finds nothing to move and changes nothing.
  const again = vaultStore(dataDir, { agentSocket });
  await again.store.ready;
  assert.equal(revisionOf(dataDir), after);
  assert.equal(mail.count(), 1);
  assert.deepEqual(again.changes, []);
  assert.deepEqual(again.logged, []);
});

test("accounts the vault cannot take keep their file and their revision", async (t) => {
  const cases = [
    { reason: "insecure", security: "none", env: {} },
    { reason: "proxy-or-ca", env: { NODE_EXTRA_CA_CERTS: "/etc/proxy-ca.pem" } },
    { reason: "update-needed", env: {}, old: true },
  ];
  for (const { reason, security, env, old } of cases) {
    const { dir, dataDir, mail, account, agentSocket } = await setUp(t, { security });
    const before = revisionOf(dataDir);
    const socket = old ? await oldVaultSocket(t, dir) : agentSocket;
    const { store, logged, changes } = vaultStore(dataDir, { agentSocket: socket, env });
    await store.ready;
    const view = store.get(account.id);
    assert.deepEqual([view.passwordStorage, view.passwordFileReason], ["file", reason]);
    assert.equal(revisionOf(dataDir), before, reason);
    assert.equal(
      fs.readFileSync(path.join(passwordFolder(dataDir, account.id), before), "utf8"),
      word,
    );
    assert.equal(mail.count(), 0);
    assert.equal(catalog(dataDir).passwordRemovals, undefined);
    assert.deepEqual(logged, []);
    assert.deepEqual(changes, []);
  }
});

test("an unreadable password file stays and is counted in one line", async (t) => {
  const { dataDir, mail, account, agentSocket } = await setUp(t);
  const before = revisionOf(dataDir);
  const file = path.join(passwordFolder(dataDir, account.id), before);
  fs.chmodSync(file, 0o000);
  const { store, logged, changes } = vaultStore(dataDir, { agentSocket });
  await store.ready;
  fs.chmodSync(file, 0o600);
  assert.equal(revisionOf(dataDir), before);
  assert.equal(fs.readFileSync(file, "utf8"), word);
  assert.equal(store.get(account.id).passwordStorage, "file");
  assert.equal(mail.count(), 0);
  assert.deepEqual(logged, [
    "1 mail password files could not be moved into the key vault and stay on disk.",
  ]);
  assert.deepEqual(changes, []);
});

test("a vault that is down moves nothing and the start goes on", async (t) => {
  const { dir, dataDir, account } = await setUp(t);
  const before = catalog(dataDir);
  const { store, logged, changes } = vaultStore(dataDir, {
    agentSocket: path.join(dir, "down.sock"),
  });
  await store.ready;
  assert.deepEqual(logged, [unreachableLine]);
  assert.deepEqual(catalog(dataDir), before);
  assert.equal(
    fs.readFileSync(
      path.join(
        passwordFolder(dataDir, account.id),
        before.accounts[0].credentialRevision,
      ),
      "utf8",
    ),
    word,
  );
  const view = store.get(account.id);
  assert.deepEqual([view.passwordStorage, view.hasPassword], ["file", true]);
  assert.deepEqual(changes, []);
});

test("a vault that stops during the move keeps the file the catalog names", async (t) => {
  const { dataDir, mail, account, agentSocket, stop } = await setUp(t);
  const before = revisionOf(dataDir);
  const { store, logged, changes } = vaultStore(dataDir, { agentSocket });
  // The vault stops right after it took the password, before the move proved it.
  const offer = store.passwordBackend.offer;
  store.passwordBackend.offer = async (row, revision, password) => {
    mail.put({ ...mailBinding(row, revision), password });
    await stop();
    return offer.call(store.passwordBackend, row, revision, password);
  };
  await store.ready;
  assert.equal(revisionOf(dataDir), before);
  assert.equal(
    fs.readFileSync(path.join(passwordFolder(dataDir, account.id), before), "utf8"),
    word,
  );
  assert.equal(store.get(account.id).passwordStorage, "file");
  // The stray record stays queued for the next start's reconciliation.
  assert.deepEqual(catalog(dataDir).passwordRemovals, [account.id]);
  assert.equal(mail.count(), 1);
  assert.equal(logged[0], unreachableLine);
  assert.match(
    logged[1],
    /^Mail accounts kept 1 password removals .*MAIL_VAULT_UNREACHABLE/,
  );
  assert.equal(logged.length, 2);
  assert.deepEqual(changes, []);
});

test("a crash between put and commit leaves a record the next start removes", async (t) => {
  const { dataDir, mail, account, agentSocket } = await setUp(t);
  const row = catalog(dataDir).accounts[0];
  // What a crashed move left: the id queued and a record the catalog does not name.
  const stray = randomUUID();
  mail.put({ ...mailBinding(row, stray), password: word });
  writeCatalog(dataDir, { ...catalog(dataDir), passwordRemovals: [account.id] });
  const { store } = vaultStore(dataDir, { agentSocket });
  await store.ready;
  const revision = revisionOf(dataDir);
  assert.notEqual(revision, stray);
  assert.deepEqual(
    mail.list(account.id).map((record) => record.revision),
    [revision],
  );
  assert.equal(store.get(account.id).passwordStorage, "vault");
  assert.equal(fs.existsSync(passwordFolder(dataDir, account.id)), false);
  assert.equal(catalog(dataDir).passwordRemovals, undefined);
});

test("records of a removed account go at the next start", async (t) => {
  const { dataDir, mail, account, agentSocket } = await setUp(t);
  const goneId = randomUUID();
  const row = { ...catalog(dataDir).accounts[0], id: goneId };
  mail.put({ ...mailBinding(row, randomUUID()), password: word });
  writeCatalog(dataDir, { ...catalog(dataDir), passwordRemovals: [goneId] });
  assert.equal(mail.count(), 1);
  const { store } = vaultStore(dataDir, { agentSocket });
  await store.ready;
  assert.deepEqual(mail.list(goneId), []);
  // Only the remaining account's moved password is left.
  assert.deepEqual(
    mail.list(account.id).map((record) => record.revision),
    [revisionOf(dataDir)],
  );
  assert.equal(mail.count(), 1);
  assert.equal(catalog(dataDir).passwordRemovals, undefined);
});

test("createMailAccounts wires the store to the vault status and the barrier", async (t) => {
  const { dataDir, mail, agentSocket } = await setUp(t);
  const observe = () => {};
  const calls = { barrier: 0, changed: 0, counts: null };
  const sshVault = {
    observe,
    changed: () => (calls.changed += 1),
    setMailCounts: (counts) => (calls.counts = counts),
  };
  const sshManagement = (keyBackend) => ({
    store: { keyBackend },
    barrier: {
      run: (fn) => {
        calls.barrier += 1;
        return fn();
      },
    },
  });
  const config = { dataDir };
  const store = createMailAccounts(
    config,
    { append() {} },
    sshManagement({ mode: "vault", agentSocket }),
    sshVault,
    { env: {}, log: { warn: (line) => startLines.push(line) } },
  );
  await store.ready;
  assert.equal(store.passwordBackend.mode, "vault");
  assert.equal(store.passwordBackend.onReachability, observe);
  assert.equal(calls.barrier, 1);
  assert.equal(calls.changed, 1);
  assert.equal(mail.count(), 1);
  assert.equal(calls.counts(), 1);
  // File mode: no vault to observe and nothing counted in it.
  calls.barrier = 0;
  const fileStore = createMailAccounts(
    config,
    { append() {} },
    sshManagement({ mode: "file" }),
    sshVault,
    { env: {} },
  );
  await fileStore.ready;
  assert.equal(fileStore.passwordBackend.mode, "file");
  assert.equal(fileStore.passwordBackend.onReachability, null);
  assert.equal(calls.barrier, 0);
  assert.equal(calls.counts(), 0);
});

test("no log line of a start names a password, an address or a host", () => {
  assert.ok(startLines.length >= 2);
  const escape = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  for (const line of startLines)
    for (const secret of [word, user, "127.0.0.1", accountName])
      assert.doesNotMatch(line, escape(secret));
});
