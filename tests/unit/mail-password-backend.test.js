import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import {
  createMailPasswordBackend,
  mailBinding,
  mailVaultUnreachable,
  sameMailBinding,
} from "../../server/features/mail/mail-password-backend.js";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { serveVault } from "../../vault/agent-server.mjs";
import { KeyFiles } from "../../vault/key-files.mjs";
import { MailFiles } from "../../vault/mail-files.mjs";
import { registerAccess } from "../helpers/vault-agent-client.js";

// Short paths: Unix socket paths are limited to 104 bytes on macOS.
const base = fs.mkdtempSync("/tmp/apv-");
after(() => fs.rmSync(base, { recursive: true, force: true }));
let counter = 0;
const word = `pw "mail" {5} \\ ü ${randomUUID()}`;

// A vault served in this process; `mailRelay` names the mail socket its version reply
// carries (default: the one its agent socket implies).
async function vault({ served = true, foreignDigest = false } = {}) {
  const dir = fs.mkdtempSync(path.join(base, "v-"));
  const socket = path.join(dir, `${counter++}.sock`);
  const mail = new MailFiles({ root: path.join(dir, "mail") });
  const server = net.createServer();
  const connections = new Set();
  server.on("connection", (client) => {
    connections.add(client);
    client.on("close", () => connections.delete(client));
  });
  serveVault({
    server,
    keyFiles: new KeyFiles({ root: path.join(dir, "keys") }),
    auditFile: path.join(dir, "audit.log"),
    uid: 501,
    instanceId: "inst",
    mail,
    mailRelay: served ? { socket: mailSocketFor(socket) } : null,
    accessDigest: foreignDigest
      ? (registerAccess(socket, dir), "0".repeat(64))
      : registerAccess(socket, dir),
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  after(() => {
    for (const client of connections) client.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return { socket, mail };
}

const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};

// A vault of protocol 8: its version reply ends after the token count.
async function oldVaultSocket() {
  const socket = path.join(fs.mkdtempSync(path.join(base, "o-")), "8.sock");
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
  after(() => new Promise((resolve) => server.close(resolve)));
  return socket;
}

function dataDir() {
  const dir = fs.mkdtempSync(path.join(base, "d-"));
  return dir;
}

const passwordsIn = (dir) => new SshPasswordStore({ root: path.join(dir, "mail") });

const backendFor = (socket, { dir = dataDir(), env = {}, tlsCa } = {}) =>
  createMailPasswordBackend({
    keyBackend: { mode: "vault", agentSocket: socket },
    passwords: passwordsIn(dir),
    env,
    tlsCa,
  });

// A catalog row; `imap` and `smtp` overrides merge into the defaults.
const row = ({ imap, smtp, ...over } = {}) => ({
  id: randomUUID(),
  name: "Work",
  address: "owner@example.com",
  imap: {
    host: "imap.example.com",
    port: 993,
    security: "tls",
    username: "owner@example.com",
    ...imap,
  },
  smtp: {
    host: "smtp.example.com",
    port: 587,
    security: "starttls",
    username: "sender@example.com",
    ...smtp,
  },
  allowPlaintext: false,
  ...over,
});

test("the binding names the servers and users; the comparison ignores ids", () => {
  const r = row({ smtp: { username: "" } });
  const revision = randomUUID();
  const binding = mailBinding(r, revision);
  assert.deepEqual(binding, {
    accountId: r.id,
    revision,
    imap: { host: "imap.example.com", port: 993, security: "tls" },
    smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
    imapUser: "owner@example.com",
    smtpUser: "owner@example.com",
  });
  assert.equal(
    sameMailBinding(binding, { ...binding, accountId: randomUUID(), revision: "x" }),
    true,
  );
  for (const change of [
    { imap: { ...binding.imap, port: 143 } },
    { smtp: { ...binding.smtp, host: "other.example.com" } },
    { smtp: { ...binding.smtp, security: "tls" } },
    { imapUser: "other@example.com" },
    { smtpUser: "other@example.com" },
  ])
    assert.equal(sameMailBinding(binding, { ...binding, ...change }), false);
  const error = mailVaultUnreachable();
  assert.equal(error.code, "MAIL_VAULT_UNREACHABLE");
  assert.equal(error.key, "mailVaultUnreachable");
  assert.equal(error.status, 503);
  assert.equal(error.message, serverMessages.mail.mailVaultUnreachable);
});

test("reasons an account stays a file", async () => {
  const { socket } = await vault();
  const backend = backendFor(socket);
  const withCa = backendFor(socket, { env: { NODE_EXTRA_CA_CERTS: "/tmp/ca.pem" } });
  const withStoreCa = backendFor(socket, { tlsCa: "CA" });
  const oldVault = backendFor(await oldVaultSocket());
  const fileBackend = createMailPasswordBackend({ passwords: passwordsIn(dataDir()) });
  assert.equal(backend.fileReason(row({ imap: { security: "none" } })), "insecure");
  assert.equal(backend.fileReason(row({ smtp: { security: "none" } })), "insecure");
  assert.equal(withCa.fileReason(row()), "proxy-or-ca");
  assert.equal(withStoreCa.fileReason(row()), "proxy-or-ca");
  assert.equal(
    backendFor(socket, { env: { NODE_EXTRA_CA_CERTS: "" } }).fileReason(row()),
    null,
  );
  assert.equal(backend.fileReason(row()), null);
  // An outer session tools door's certificate (this server runs in a session) is no CA.
  const door = {
    NODE_EXTRA_CA_CERTS: "/door/cert.pem",
    AGENTPIER_SESSION_TOOLS_CA: "/door/cert.pem",
  };
  assert.equal(backendFor(socket, { env: door }).fileReason(row()), null);
  // Before a probe answered, the vault's version is unknown.
  assert.equal(oldVault.fileReason(row()), null);
  assert.deepEqual(await oldVault.probe(), {
    version: 8,
    mailSocket: null,
    mailPasswords: null,
  });
  assert.equal(oldVault.fileReason(row()), "update-needed");
  assert.equal(fileBackend.fileReason(row({ imap: { security: "none" } })), null);
  assert.equal(fileBackend.mode, "file");
  assert.equal(fileBackend.socket, null);
  assert.deepEqual(await fileBackend.probe(), {
    version: 0,
    mailSocket: null,
    mailPasswords: null,
  });
  assert.equal(await fileBackend.offer(row(), randomUUID(), word), false);
  assert.equal(fileBackend.location(randomUUID(), randomUUID()), "file");
});

test("offer stores and proves; it answers false where the vault cannot take the record", async () => {
  const { socket, mail } = await vault();
  const backend = backendFor(socket);
  assert.equal(backend.mode, "vault");
  assert.equal(backend.socket, mailSocketFor(socket));
  const r = row();
  const revision = randomUUID();
  assert.equal(await backend.offer(r, revision, word), true);
  assert.equal(backend.location(r.id, revision), "vault");
  assert.deepEqual(mail.get(r.id, revision), {
    ...mailBinding(r, revision),
    password: word,
  });
  assert.deepEqual(await backend.probe(), {
    version: 10,
    mailSocket: mailSocketFor(socket),
    mailPasswords: 1,
  });
  // Unencrypted servers never reach the vault.
  assert.equal(
    await backend.offer(row({ imap: { security: "none" } }), randomUUID(), word),
    false,
  );
  const oldVault = backendFor(await oldVaultSocket());
  assert.equal(await oldVault.offer(r, randomUUID(), word), false);
  const noMail = await vault({ served: false });
  const noMailSocket = backendFor(noMail.socket);
  assert.equal(await noMailSocket.offer(r, randomUUID(), word), false);
  assert.equal(noMail.mail.count(), 0);
  // Outside the vault's bounds: a host name with a trailing dot.
  assert.equal(
    await backend.offer(row({ imap: { host: "imap.example.com." } }), randomUUID(), word),
    false,
  );
  assert.equal(mail.count(), 1);
  for (let i = 0; i < 7; i += 1)
    assert.equal(await backend.offer(r, randomUUID(), word), true);
  // The vault keeps 8 revisions of an account at most.
  assert.equal(await backend.offer(r, randomUUID(), word), false);
  assert.equal(mail.list(r.id).length, 8);
});

test("remove takes the vault's records first and the files last", async () => {
  const { socket, mail } = await vault();
  const dir = dataDir();
  const backend = backendFor(socket, { dir });
  const passwords = passwordsIn(dir);
  const r = row();
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  for (const revision of [first, second]) await backend.offer(r, revision, word);
  passwords.write(r.id, third, "pw-secret");
  assert.equal(backend.location(r.id, third), "file");
  assert.equal(await backend.remove(r.id, { keepRevision: second }), true);
  assert.deepEqual(
    mail.list(r.id).map((record) => record.revision),
    [second],
  );
  assert.equal(fs.existsSync(passwords.file(r.id, third)), false);
  assert.equal(await backend.remove(r.id), true);
  assert.equal(mail.count(), 0);
  // A vault without the mail socket removes nothing: only the files go.
  const noMail = backendFor((await vault({ served: false })).socket, { dir });
  passwords.write(r.id, first, "pw-secret");
  assert.equal(await noMail.remove(r.id), false);
  assert.equal(fs.existsSync(passwords.hostDirectory(r.id)), false);
  const fileBackend = createMailPasswordBackend({ passwords });
  passwords.write(r.id, first, "pw-secret");
  assert.equal(await fileBackend.remove(r.id, { revision: first }), true);
  assert.equal(fs.existsSync(passwords.file(r.id, first)), false);
});

test("a vault that does not answer is MAIL_VAULT_UNREACHABLE and writes nothing", async () => {
  const dir = dataDir();
  const down = backendFor(path.join(base, "nobody.sock"), { dir });
  const seen = [];
  down.onReachability = (reachable) => seen.push(reachable);
  const r = row();
  const revision = randomUUID();
  await assert.rejects(down.offer(r, revision, word), {
    code: "MAIL_VAULT_UNREACHABLE",
    status: 503,
  });
  await assert.rejects(down.remove(r.id), { code: "MAIL_VAULT_UNREACHABLE" });
  await assert.rejects(down.probe(), { code: "MAIL_VAULT_UNREACHABLE" });
  assert.deepEqual(seen, [false, false, false]);
  assert.equal(fs.existsSync(path.join(dir, "mail/passwords")), false);
  // A file is kept when the vault does not answer.
  const passwords = passwordsIn(dir);
  passwords.write(r.id, revision, "pw-secret");
  await assert.rejects(down.remove(r.id), { code: "MAIL_VAULT_UNREACHABLE" });
  assert.equal(fs.existsSync(passwords.file(r.id, revision)), true);
  assert.deepEqual(seen, [false, false, false, false]);
  // Each call that reached the vault reports it (version, put, list); an offer that
  // never asked it reports nothing.
  const { socket } = await vault();
  const up = backendFor(socket);
  const heard = [];
  up.onReachability = (reachable) => heard.push(reachable);
  assert.equal(
    await up.offer(row({ imap: { security: "none" } }), randomUUID(), word),
    false,
  );
  assert.deepEqual(heard, []);
  assert.equal(await up.offer(r, randomUUID(), word), true);
  assert.deepEqual(heard, [true, true, true]);
});

test("no error of a backend names the password", async () => {
  const down = backendFor(path.join(base, "nobody.sock"));
  const error = await down.offer(row(), randomUUID(), word).catch((caught) => caught);
  assert.equal(JSON.stringify([error.message, error.stack]).includes(word), false);
});

test("a vault that refuses the access key: offer and remove fail with the denial, files stay", async () => {
  const { socket, mail } = await vault({ foreignDigest: true });
  const dir = dataDir();
  const backend = backendFor(socket, { dir });
  const seen = [];
  backend.onReachability = (reachable) => seen.push(reachable);
  const r = row();
  const denied = { code: "SSH_VAULT_ACCESS_DENIED", status: 503 };
  await assert.rejects(backend.offer(r, randomUUID(), word), denied);
  const passwords = passwordsIn(dir);
  const revision = randomUUID();
  passwords.write(r.id, revision, word);
  await assert.rejects(backend.remove(r.id), denied);
  assert.equal(fs.existsSync(passwords.file(r.id, revision)), true);
  assert.equal(mail.count(), 0);
  assert.ok(seen.length > 0 && seen.every((reachable) => reachable === true));
});
