import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  smtpSend,
  testMailAccount,
  withImap,
} from "../../server/features/mail/mail-connection.js";
import { relayCredential } from "../../server/features/mail/mail-relay-client.js";
import {
  accessForSocket,
  forgetVaultAccess,
} from "../../server/features/ssh/vault-access.js";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { registerAccess } from "../helpers/vault-agent-client.js";
import { MailFiles } from "../../vault/mail-files.mjs";
import { mailRelayLimits, serveMailRelay } from "../../vault/mail-relay.mjs";
import { createTlsTransport } from "../../vault/mail-transport.mjs";
import { startFakeImap } from "../helpers/fake-imap-server.js";
import { startFakeSmtp } from "../helpers/fake-smtp-server.js";
import {
  closedPort,
  mailRecord,
  plainTransport,
  scriptedServer,
  until,
  word,
} from "../helpers/vault-mail-fixture.js";

const users = { "owner@example.com": word };
const fast = { connection: 1500, greeting: 3000, socket: 2000 };
// For calls that must succeed: a loaded machine may need longer than `fast`.
const patient = { connection: 20000, greeting: 20000, socket: 20000 };

// The vault's mail relay served in-process; `stop()` closes it and destroys its
// sockets, as a vault that stops does. The server's VaultAccess of the instance
// (`access`) holds the key the relay knows the digest of (or `digest`) and has seen
// protocol `protocol`; it cannot probe, as no agent socket is served.
async function startRelay(t, { transport, limits, protocol = 10, digest } = {}) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(dir, "a.mail.sock");
  const agentSocket = path.join(dir, "a.sock");
  const ownDigest = registerAccess(agentSocket, dir);
  const access = accessForSocket(agentSocket);
  access.observe({ version: protocol, digestKnown: true });
  const records = new MailFiles({ root: path.join(dir, "mail") });
  const server = net.createServer();
  const clients = new Set();
  server.on("connection", (client) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
  });
  const relay = serveMailRelay({
    server,
    records,
    auditFile: path.join(dir, "audit.log"),
    uid: 501,
    instanceId: "a",
    log: () => {},
    limits,
    transport,
    accessDigest: digest === undefined ? ownDigest : digest,
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  let stopped = null;
  const stop = () => {
    stopped ??= new Promise((resolve) => {
      server.close(() => resolve());
      for (const client of clients) client.destroy();
    });
    return stopped;
  };
  t.after(async () => {
    await stop();
    forgetVaultAccess(agentSocket);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { socket, records, relay, stop, access, auditFile: path.join(dir, "audit.log") };
}

// The account as the server knows it: the hosts and ports of the record, no password.
function accountOf(record) {
  return {
    address: "owner@example.com",
    imap: { ...record.imap, username: "owner@example.com" },
    smtp: { ...record.smtp, username: "" },
    allowPlaintext: false,
  };
}

// A record in a fresh relay, its credential and the account; `imapPort`/`smtpPort`
// default to fake servers started with `security`.
async function setUp(
  t,
  security,
  { over = {}, transport, limits, ports, protocol, digest } = {},
) {
  let imap = null;
  let smtp = null;
  if (!ports) {
    imap = await startFakeImap({ security, users });
    smtp = await startFakeSmtp({ security, users });
    t.after(() => Promise.all([imap.close(), smtp.close()]));
  }
  const relay = await startRelay(t, {
    transport: transport ?? createTlsTransport({ ca: (imap ?? smtp)?.ca }),
    limits,
    protocol,
    digest,
  });
  const record = mailRecord({
    imap: { host: "127.0.0.1", port: ports?.imap ?? imap.port, security },
    smtp: { host: "127.0.0.1", port: ports?.smtp ?? smtp.port, security },
    ...over,
  });
  relay.records.put(record);
  const credential = relayCredential(relay.socket, record.accountId, record.revision);
  return { credential, account: accountOf(record), record, imap, smtp, relay };
}

const failed = (code) => ({ imap: { ok: false, code }, smtp: { ok: false, code } });

// A failed call leaves no relay connection open.
const allClosed = (setup) => until(() => setup.relay.relay.open() === 0);

const message = {
  envelope: { from: "owner@example.com", to: ["to@example.com"] },
  raw: "Subject: hi\r\n\r\nbody\r\n",
};

async function listSendAndTest(t, security) {
  const { credential, account, smtp } = await setUp(t, security);
  assert.deepEqual(await testMailAccount(account, credential, { timeouts: patient }), {
    imap: { ok: true },
    smtp: { ok: true },
  });
  const folders = await withImap(account, credential, (client) => client.list(), {
    timeouts: patient,
  });
  assert.ok(folders.some((folder) => folder.path === "INBOX"));
  const sent = await smtpSend(account, credential, message, { timeouts: patient });
  assert.deepEqual(sent, { accepted: 1, rejected: 0 });
  assert.equal(smtp.messages.length, 1);
  assert.deepEqual(smtp.messages[0].envelope, message.envelope);
}

test("list, send and test go through the relay without a password in this process", async (t) => {
  await listSendAndTest(t, "tls");
});

test("STARTTLS accounts work the same", async (t) => {
  await listSendAndTest(t, "starttls");
});

test("each failure line maps to its mail code", async (t) => {
  // A wrong password in the record: the servers refuse the sign-in.
  const wrong = await setUp(t, "tls", { over: { password: `wrong ${randomUUID()}` } });
  assert.deepEqual(
    await testMailAccount(wrong.account, wrong.credential, { timeouts: fast }),
    failed("MAIL_AUTH_FAILED"),
  );
  await allClosed(wrong);

  // A record the vault no longer holds.
  const removed = await setUp(t, "tls");
  removed.relay.records.remove(removed.record.accountId);
  assert.deepEqual(
    await testMailAccount(removed.account, removed.credential, { timeouts: fast }),
    failed("MAIL_AUTH_FAILED"),
  );
  await allClosed(removed);

  // Nothing listens at the mail server's port.
  const port = await closedPort();
  const closed = await setUp(t, "tls", {
    ports: { imap: port, smtp: port },
    transport: createTlsTransport(),
  });
  assert.deepEqual(
    await testMailAccount(closed.account, closed.credential, { timeouts: fast }),
    failed("MAIL_UNREACHABLE"),
  );
  await allClosed(closed);

  // The relay checks the certificate against the system roots, which miss the fakes'.
  const untrusted = await setUp(t, "tls", { transport: createTlsTransport() });
  assert.deepEqual(
    await testMailAccount(untrusted.account, untrusted.credential, { timeouts: fast }),
    failed("MAIL_TLS_FAILED"),
  );
  await allClosed(untrusted);

  // A mail server that offers no sign-in.
  const imapPort = (await scriptedServer(t, (s) => s.write("* BYE busy\r\n"))).port;
  const smtpPort = (await scriptedServer(t, (s) => s.write("554 go away\r\n"))).port;
  const refusing = await setUp(t, "tls", {
    ports: { imap: imapPort, smtp: smtpPort },
    transport: plainTransport(),
  });
  assert.deepEqual(
    await testMailAccount(refusing.account, refusing.credential, { timeouts: fast }),
    failed("MAIL_PROTOCOL"),
  );
  await allClosed(refusing);
});

test("a full relay answers busy, which is MAIL_BUSY", async (t) => {
  const { credential, account } = await setUp(t, "tls", {
    limits: { ...mailRelayLimits, maxConnections: 1 },
  });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let opened;
  const open = new Promise((resolve) => (opened = resolve));
  const holding = withImap(
    account,
    credential,
    async (client) => {
      opened();
      await held;
      return client.list();
    },
    { timeouts: fast },
  );
  await open;
  await assert.rejects(
    withImap(account, credential, (client) => client.list(), { timeouts: fast }),
    { code: "MAIL_BUSY", key: "mailBusy" },
  );
  await assert.rejects(smtpSend(account, credential, message, { timeouts: fast }), {
    code: "MAIL_BUSY",
  });
  release();
  assert.ok((await holding).some((folder) => folder.path === "INBOX"));
});

// Review Focus 4
test("a vault that is not there is MAIL_VAULT_UNREACHABLE, and one that stops mid-session rejects the call", async (t) => {
  const { credential, account, relay } = await setUp(t, "tls");
  const gone = relayCredential("/tmp/apv-none/x.mail.sock", randomUUID(), randomUUID());
  assert.deepEqual(
    await testMailAccount(account, gone, { timeouts: fast }),
    failed("MAIL_VAULT_UNREACHABLE"),
  );
  await assert.rejects(smtpSend(account, gone, message, { timeouts: fast }), {
    code: "MAIL_VAULT_UNREACHABLE",
    key: "mailVaultUnreachable",
  });

  const running = withImap(
    account,
    credential,
    async (client) => {
      await relay.stop();
      return client.list();
    },
    { timeouts: fast },
  );
  await assert.rejects(running, (error) => {
    assert.match(error.code, /^MAIL_/);
    assert.equal(String(error.message).includes(word), false);
    return true;
  });
  await assert.rejects(
    withImap(account, credential, (client) => client.list(), { timeouts: fast }),
    { code: "MAIL_VAULT_UNREACHABLE" },
  );
  assert.deepEqual(
    await testMailAccount(account, credential, { timeouts: fast }),
    failed("MAIL_VAULT_UNREACHABLE"),
  );
});

test("a relay that refuses the access key fails as an unreachable vault and has the access probed", async (t) => {
  for (const options of [
    // The access saw an older vault: the line goes without the key.
    { protocol: 9 },
    // The relay knows another installation's key.
    { digest: accessDigest(randomBytes(32).toString("base64url")) },
  ]) {
    const setup = await setUp(t, "tls", options);
    let probes = 0;
    setup.relay.access.refresh = async () => {
      probes += 1;
    };
    assert.deepEqual(
      await testMailAccount(setup.account, setup.credential, { timeouts: fast }),
      failed("MAIL_VAULT_UNREACHABLE"),
    );
    // Once per protocol; the open connection is never retried.
    assert.equal(probes, 2);
    assert.equal(setup.imap.signIns, 0);
    const audit = fs.readFileSync(setup.relay.auditFile, "utf8");
    assert.match(audit, /"action":"access-denied"/);
    assert.equal(audit.includes(setup.record.accountId), false);
    await allClosed(setup);
  }
});
