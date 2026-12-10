import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Duplex } from "node:stream";
import test from "node:test";
import { ACCESS_FIRST_MS } from "../../server/features/ssh/vault-access-wire.js";
import { mailRelayRequest } from "../../server/features/ssh/vault-mail-wire.js";
import { mailRelayLimits } from "../../vault/mail-relay.mjs";
import { createTlsTransport, transportFailure } from "../../vault/mail-transport.mjs";
import { startFakeImap } from "../helpers/fake-imap-server.js";
import { startFakeSmtp } from "../helpers/fake-smtp-server.js";
import {
  ask,
  closedPort,
  mailRecord,
  onLines,
  plainTransport,
  relayOutput,
  scriptedServer,
  startMailRelay,
  until,
  word,
} from "../helpers/vault-mail-fixture.js";

const users = { "owner@example.com": word };

const imapBye = (code) => `* BYE [ALERT] agentpier ${code}\r\n`;
const smtpFailure = (code) => `554 agentpier ${code}\r\n`;
const request = (r, protocol) => mailRelayRequest(r.accountId, r.revision, protocol);
const outcomes = (v) =>
  v.auditLines().map(({ action, accountId, revision, protocol, outcome }) => ({
    action,
    accountId,
    revision,
    protocol,
    outcome,
  }));
const audited = (r, protocol, outcome) => ({
  action: "mail-relay",
  accountId: r.accountId,
  revision: r.revision,
  protocol,
  outcome,
});

// A record bound to `port` for `protocol`; the other server stays at its default.
function recordFor(protocol, port, security, over = {}) {
  const base = mailRecord(over);
  return { ...base, [protocol]: { host: base[protocol].host, port, security } };
}

// Opens an IMAP session through the relay and reads its PREAUTH greeting.
async function imapSession(v, r) {
  const c = await ask(v.socket, v.keyWord + request(r, "imap"));
  assert.match(
    await c.read(/\r\n/),
    /^\* PREAUTH \[CAPABILITY IMAP4rev1 [^\]]*\] agentpier\r\n$/,
  );
  return c;
}

test("IMAP over TLS: PREAUTH greeting, then the session is piped", async (t) => {
  const imap = await startFakeImap({ security: "tls", users });
  t.after(() => imap.close());
  const v = await startMailRelay(t, { transport: createTlsTransport({ ca: imap.ca }) });
  const r = mailRecord({ imap: { host: "127.0.0.1", port: imap.port, security: "tls" } });
  v.records.put(r);
  const c = await ask(
    v.socket,
    v.keyWord + mailRelayRequest(r.accountId, r.revision, "imap"),
  );
  assert.match(
    await c.read(/\r\n/),
    /^\* PREAUTH \[CAPABILITY IMAP4rev1 [^\]]*\] agentpier\r\n$/,
  );
  c.write('Z1 LIST "" "*"\r\n');
  assert.match(await c.read(/Z1 OK/), /\* LIST .*INBOX/);
  assert.equal(imap.signIns, 1);
  assert.deepEqual(outcomes(v), [audited(r, "imap", "ok")]);
  assert.equal(v.relay.open(), 1);
  c.destroy();
  await until(() => v.relay.open() === 0);
  assert.deepEqual(outcomes(v), [audited(r, "imap", "ok")]);
});

test("IMAP with STARTTLS and SMTP with TLS and STARTTLS sign in against the fakes", async (t) => {
  const imap = await startFakeImap({ security: "starttls", users });
  t.after(() => imap.close());
  const v1 = await startMailRelay(t, { transport: createTlsTransport({ ca: imap.ca }) });
  const r1 = recordFor("imap", imap.port, "starttls");
  v1.records.put(r1);
  const c1 = await imapSession(v1, r1);
  c1.write("Z1 NOOP\r\n");
  assert.match(await c1.read(/Z1 /), /^Z1 OK/);
  assert.equal(imap.signIns, 1);
  assert.deepEqual(outcomes(v1), [audited(r1, "imap", "ok")]);

  for (const security of ["tls", "starttls"]) {
    const smtp = await startFakeSmtp({ security, users });
    t.after(() => smtp.close());
    const v = await startMailRelay(t, { transport: createTlsTransport({ ca: smtp.ca }) });
    const r = recordFor("smtp", smtp.port, security);
    v.records.put(r);
    const c = await ask(v.socket, v.keyWord + request(r, "smtp"));
    assert.equal(await c.read(/\r\n/), "220 agentpier ESMTP\r\n");
    c.write("EHLO test\r\n");
    const ehlo = await c.read(/^250 [^\r\n]*\r\n/m);
    assert.match(ehlo, /^250[- ]/);
    assert.doesNotMatch(ehlo, /STARTTLS|AUTH/i);
    c.write("MAIL FROM:<owner@example.com>\r\n");
    assert.match(await c.read(/\r\n/), /^250 /);
    assert.equal(smtp.signIns, 1, security);
    assert.deepEqual(outcomes(v), [audited(r, "smtp", "ok")]);
    c.destroy();
  }
});

test("a wrong password is auth-failed on both protocols", async (t) => {
  const imap = await startFakeImap({ security: "tls", users });
  const smtp = await startFakeSmtp({ security: "tls", users });
  t.after(() => Promise.all([imap.close(), smtp.close()]));
  const v = await startMailRelay(t, { transport: createTlsTransport({ ca: imap.ca }) });
  const other = `${word} other`;
  const ri = recordFor("imap", imap.port, "tls", { password: other });
  const rs = recordFor("smtp", smtp.port, "tls", { password: other });
  v.records.put(ri);
  v.records.put(rs);
  const ci = await ask(v.socket, v.keyWord + request(ri, "imap"));
  assert.equal(await ci.closed, imapBye("auth-failed"));
  const cs = await ask(v.socket, v.keyWord + request(rs, "smtp"));
  assert.equal(await cs.closed, smtpFailure("auth-failed"));
  assert.deepEqual(outcomes(v), [
    audited(ri, "imap", "auth-failed"),
    audited(rs, "smtp", "auth-failed"),
  ]);
  assert.equal(imap.signIns + smtp.signIns, 0);
  await until(() => v.relay.open() === 0);
});

test("an untrusted certificate and a certificate for another host are tls-failed, with TLS and STARTTLS", async (t) => {
  const imap = await startFakeImap({ security: "tls", users });
  const smtp = await startFakeSmtp({ security: "starttls", users });
  t.after(() => Promise.all([imap.close(), smtp.close()]));
  const untrusted = await startMailRelay(t, { transport: createTlsTransport() });
  const r1 = recordFor("imap", imap.port, "tls");
  const r2 = recordFor("smtp", smtp.port, "starttls");
  untrusted.records.put(r1);
  untrusted.records.put(r2);
  assert.equal(
    await (
      await ask(untrusted.socket, untrusted.keyWord + request(r1, "imap"))
    ).closed,
    imapBye("tls-failed"),
  );
  assert.equal(
    await (
      await ask(untrusted.socket, untrusted.keyWord + request(r2, "smtp"))
    ).closed,
    smtpFailure("tls-failed"),
  );

  // The fake's certificate names 127.0.0.1 only.
  const v = await startMailRelay(t, { transport: createTlsTransport({ ca: imap.ca }) });
  const r3 = mailRecord({
    imap: { host: "localhost", port: imap.port, security: "tls" },
  });
  v.records.put(r3);
  assert.equal(
    await (
      await ask(v.socket, v.keyWord + request(r3, "imap"))
    ).closed,
    imapBye("tls-failed"),
  );
  // The same after STARTTLS: the upgraded socket checks the bound host name too.
  const r4 = mailRecord({
    smtp: { host: "localhost", port: smtp.port, security: "starttls" },
  });
  v.records.put(r4);
  assert.equal(
    await (
      await ask(v.socket, v.keyWord + request(r4, "smtp"))
    ).closed,
    smtpFailure("tls-failed"),
  );
  assert.deepEqual(
    [...outcomes(untrusted), ...outcomes(v)].map(({ outcome }) => outcome),
    ["tls-failed", "tls-failed", "tls-failed", "tls-failed"],
  );
  assert.equal(imap.signIns + smtp.signIns, 0);
});

test("transportFailure tells TLS failures from unreachable servers", () => {
  for (const code of [
    "EPROTO",
    "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ERR_SSL_WRONG_VERSION_NUMBER",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  ])
    assert.equal(transportFailure(Object.assign(new Error("x"), { code })), "tls-failed");
  for (const code of ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", undefined])
    assert.equal(
      transportFailure(Object.assign(new Error("x"), { code })),
      "unreachable",
    );
  assert.equal(transportFailure(undefined), "unreachable");
});

test("an unknown record, a closed port and a bad request line", async (t) => {
  const v = await startMailRelay(t, { transport: plainTransport() });
  const unknown = mailRecord();
  const c1 = await ask(v.socket, v.keyWord + request(unknown, "imap"));
  assert.equal(await c1.closed, imapBye("unknown-record"));

  const r = recordFor("smtp", await closedPort(), "tls");
  v.records.put(r);
  const c2 = await ask(v.socket, v.keyWord + request(r, "smtp"));
  assert.equal(await c2.closed, smtpFailure("unreachable"));

  for (const line of [
    "x imap\n",
    `${"a".repeat(200)}\n`,
    `${r.accountId}.${r.revision} pop3\n`,
  ]) {
    const c = await ask(v.socket, v.keyWord + line);
    assert.equal(await c.closed, "");
  }
  const lines = v.auditLines();
  assert.deepEqual(outcomes(v).slice(0, 2), [
    audited(unknown, "imap", "unknown-record"),
    audited(r, "smtp", "unreachable"),
  ]);
  assert.equal(lines.length, 5);
  for (const line of lines.slice(2)) {
    assert.deepEqual(Object.keys(line).sort(), [
      "action",
      "instanceId",
      "outcome",
      "time",
      "uid",
    ]);
    assert.equal(line.outcome, "refused");
  }
  // busy and unknown-record are audited, never logged: any local client can cause them.
  assert.deepEqual(v.logLines, ["mail relay of instance a: unreachable"]);
  await until(() => v.relay.open() === 0);
});

test("a request line without its end is refused once it holds 192 bytes", async (t) => {
  const v = await startMailRelay(t, { transport: plainTransport() });
  const c = await ask(v.socket, v.keyWord + "a".repeat(193));
  assert.equal(await c.closed, "");
  assert.equal(v.auditLines()[0].outcome, "refused");
});

test("the longest keyed request line stays below the request limit", async (t) => {
  const v = await startMailRelay(t, { transport: plainTransport() });
  for (const protocol of ["imap", "smtp"]) {
    const line = v.keyWord + mailRelayRequest(randomUUID(), randomUUID(), protocol);
    assert.ok(Buffer.byteLength(line) < mailRelayLimits.requestBytes, line.length);
  }
});

test("a client that sends no request line is closed after the request time", async (t) => {
  const v = await startMailRelay(t, {
    transport: plainTransport(),
    limits: { ...mailRelayLimits, requestMs: 200, signInMs: 60_000 },
  });
  const started = Date.now();
  const c = await ask(v.socket, "");
  assert.equal(await c.closed, "");
  assert.ok(Date.now() - started < 5000);
});

// Review Focus 1
test("a line of 8 KiB without an end is refused; a silent server times out", async (t) => {
  const never = await scriptedServer(t, (s) => s.write(Buffer.alloc(9000, 0x2a)));
  const quiet = await scriptedServer(t, () => {});
  const v = await startMailRelay(t, {
    transport: plainTransport(),
    limits: { ...mailRelayLimits, signInMs: 300 },
  });
  const r1 = recordFor("imap", never.port, "tls");
  const r2 = recordFor("imap", quiet.port, "tls");
  const r3 = recordFor("smtp", quiet.port, "tls");
  for (const r of [r1, r2, r3]) v.records.put(r);
  assert.equal(
    await (
      await ask(v.socket, v.keyWord + request(r1, "imap"))
    ).closed,
    imapBye("refused"),
  );
  for (const [r, protocol, line] of [
    [r2, "imap", imapBye("timeout")],
    [r3, "smtp", smtpFailure("timeout")],
  ]) {
    const started = Date.now();
    const c = await ask(v.socket, v.keyWord + request(r, protocol));
    assert.equal(await c.closed, line);
    const took = Date.now() - started;
    assert.ok(took >= 250, `took ${took} ms`);
  }
  assert.deepEqual(
    outcomes(v).map(({ outcome }) => outcome),
    ["refused", "timeout", "timeout"],
  );
  await until(() => v.relay.open() === 0);
});

// Review Focus 2
test("bytes after the STARTTLS answer are never used", async (t) => {
  for (const protocol of ["imap", "smtp"]) {
    const seen = [];
    const server = await scriptedServer(t, (s) => {
      if (protocol === "imap") {
        s.write("* OK hi\r\n");
        s.on("data", (d) => {
          seen.push(String(d));
          if (/A1 CAPABILITY/.test(d))
            s.write("* CAPABILITY IMAP4rev1 STARTTLS\r\nA1 OK\r\n");
          if (/A2 STARTTLS/.test(d))
            s.write("A2 OK begin\r\n* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n");
        });
        return;
      }
      s.write("220 hi\r\n");
      s.on("data", (d) => {
        seen.push(String(d));
        if (/^EHLO/.test(d)) s.write("250-hi\r\n250 STARTTLS\r\n");
        if (/^STARTTLS/.test(d)) s.write("220 go\r\n250-hi\r\n250 AUTH PLAIN\r\n");
      });
    });
    const transport = plainTransport();
    const v = await startMailRelay(t, { transport });
    const r = recordFor(protocol, server.port, "starttls");
    v.records.put(r);
    const c = await ask(v.socket, v.keyWord + request(r, protocol));
    assert.equal(
      await c.closed,
      protocol === "imap" ? imapBye("tls-failed") : smtpFailure("tls-failed"),
    );
    assert.equal(transport.secured, 0);
    const sent = seen.join("");
    assert.doesNotMatch(sent, /A3|A4|AUTH|LOGIN/);
    assert.ok(!sent.includes(word));
    assert.equal(seen.length, 2, protocol);
  }
});

test("bytes the server sends right after the sign-in reach the client after the greeting", async (t) => {
  const imapCommands = [];
  const imapServer = await scriptedServer(t, (s) => {
    s.write("* OK hi\r\n");
    let credentials = false;
    onLines(s, (line) => {
      if (credentials) {
        credentials = false;
        s.write("A4 OK\r\n");
      } else if (line === "A1 CAPABILITY")
        s.write("* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\nA1 OK\r\n");
      else if (line === "A4 AUTHENTICATE PLAIN") {
        credentials = true;
        s.write("+ \r\n");
      } else if (line === "A5 CAPABILITY") {
        // Late, so the client's early commands wait in the relay meanwhile.
        const answer = "* CAPABILITY IMAP4rev1 IDLE\r\nA5 OK done\r\n* 3 EXISTS\r\n";
        setTimeout(() => s.write(answer), 100);
      } else if (/^Z\d NOOP$/.test(line)) {
        imapCommands.push(line);
        s.write(`${line.slice(0, 2)} OK\r\n`);
      }
    });
  });
  const smtpServer = await scriptedServer(t, (s) => {
    s.write("220 hi\r\n");
    let signedIn = false;
    onLines(s, (line) => {
      if (/^EHLO/.test(line) && !signedIn) s.write("250-hi\r\n250 AUTH PLAIN\r\n");
      else if (/^EHLO/.test(line)) s.write("250-hi\r\n250 SIZE 1000\r\n250 extra\r\n");
      else if (/^AUTH PLAIN /.test(line)) {
        signedIn = true;
        s.write("235 ok\r\n");
      } else if (/^RSET/.test(line)) s.write("250 reset\r\n");
    });
  });
  const v = await startMailRelay(t, { transport: plainTransport() });
  const ri = recordFor("imap", imapServer.port, "tls");
  const rs = recordFor("smtp", smtpServer.port, "tls");
  v.records.put(ri);
  v.records.put(rs);

  // Commands the client sends before the greeting (with its request line and during
  // the sign-in) reach the server after the sign-in, in order.
  const ci = await ask(v.socket, v.keyWord + `${request(ri, "imap")}Z0 NOOP\r\n`);
  await new Promise((resolve) => setTimeout(resolve, 30));
  ci.write("Z1 NOOP\r\n");
  assert.equal(
    await ci.read(/Z1 OK\r\n/),
    "* PREAUTH [CAPABILITY IMAP4rev1 IDLE] agentpier\r\n* 3 EXISTS\r\nZ0 OK\r\nZ1 OK\r\n",
  );
  assert.deepEqual(imapCommands, ["Z0 NOOP", "Z1 NOOP"]);

  const cs = await ask(v.socket, v.keyWord + request(rs, "smtp"));
  assert.equal(await cs.read(/\r\n/), "220 agentpier ESMTP\r\n");
  // The client's next command, sent with its EHLO, reaches the server after the EHLO.
  cs.write("ehlo test\r\nRSET\r\n");
  assert.equal(
    await cs.read(/reset\r\n/),
    "250-hi\r\n250 SIZE 1000\r\n250 extra\r\n250 reset\r\n",
  );
  assert.deepEqual(
    outcomes(v).map(({ outcome }) => outcome),
    ["ok", "ok"],
  );
});

test("an SMTP client whose first line is no EHLO or HELO is closed", async (t) => {
  const smtp = await startFakeSmtp({ security: "tls", users });
  t.after(() => smtp.close());
  const v = await startMailRelay(t, { transport: createTlsTransport({ ca: smtp.ca }) });
  const r = recordFor("smtp", smtp.port, "tls");
  v.records.put(r);
  const c = await ask(v.socket, v.keyWord + request(r, "smtp"));
  assert.equal(await c.read(/\r\n/), "220 agentpier ESMTP\r\n");
  c.write("MAIL FROM:<owner@example.com>\r\n");
  assert.equal(await c.closed, "");
  await until(() => v.relay.open() === 0);

  const helo = await ask(v.socket, v.keyWord + request(r, "smtp"));
  assert.equal(await helo.read(/\r\n/), "220 agentpier ESMTP\r\n");
  helo.write("HELO test\r\n");
  assert.match(await helo.read(/^250 [^\r\n]*\r\n/m), /^250/);
  helo.destroy();
});

// Review Focus 5
test("a record removed while its session is open: the session goes on, a new one is unknown-record", async (t) => {
  const imap = await startFakeImap({ security: "tls", users });
  t.after(() => imap.close());
  const v = await startMailRelay(t, { transport: createTlsTransport({ ca: imap.ca }) });
  const r = mailRecord({ imap: { host: "127.0.0.1", port: imap.port, security: "tls" } });
  v.records.put(r);
  const c = await imapSession(v, r);
  assert.equal(v.records.remove(r.accountId), 1);
  c.write("Z2 NOOP\r\n");
  assert.match(await c.read(/Z2 /), /^Z2 OK/);
  const again = await ask(v.socket, v.keyWord + request(r, "imap"));
  assert.equal(await again.closed, imapBye("unknown-record"));
  assert.deepEqual(outcomes(v), [
    audited(r, "imap", "ok"),
    audited(r, "imap", "unknown-record"),
  ]);
});

test("the 33rd connection is busy; idle and hard limits close a session", async (t) => {
  assert.equal(mailRelayLimits.maxConnections, 32);
  assert.equal(mailRelayLimits.signInMs, 15_000);
  assert.equal(mailRelayLimits.idleMs, 120_000);
  assert.equal(mailRelayLimits.maxMs, 900_000);
  assert.equal(mailRelayLimits.maxLineBytes, 8192);
  assert.equal(mailRelayLimits.maxLines, 256);
  assert.equal(mailRelayLimits.requestBytes, 192);
  assert.equal(mailRelayLimits.requestMs, ACCESS_FIRST_MS);
  assert.ok(Object.isFrozen(mailRelayLimits));

  const imap = await startFakeImap({ security: "tls", users });
  t.after(() => imap.close());
  // The idle limit at its default, so a slow second sign-in cannot idle out the first.
  const v = await startMailRelay(t, {
    transport: createTlsTransport({ ca: imap.ca }),
    limits: { ...mailRelayLimits, maxConnections: 2 },
  });
  const r = mailRecord({ imap: { host: "127.0.0.1", port: imap.port, security: "tls" } });
  v.records.put(r);

  const first = await imapSession(v, r);
  const second = await imapSession(v, r);
  assert.equal(v.relay.open(), 2);
  const third = await ask(v.socket, v.keyWord + request(r, "imap"));
  assert.equal(await third.closed, imapBye("busy"));
  assert.equal(v.relay.open(), 2);
  first.destroy();
  second.destroy();
  await until(() => v.relay.open() === 0);
  assert.deepEqual(
    outcomes(v).map(({ outcome }) => outcome),
    ["ok", "ok", "busy"],
  );

  // No byte either way: the idle limit closes the session.
  const quiet = await startMailRelay(t, {
    transport: createTlsTransport({ ca: imap.ca }),
    limits: { ...mailRelayLimits, idleMs: 200 },
  });
  quiet.records.put(r);
  const lone = await imapSession(quiet, r);
  // Closing at all is the proof: nothing else ends a session that sends no byte.
  assert.equal(await lone.closed, "");
  await until(() => quiet.relay.open() === 0);
  assert.deepEqual(
    outcomes(quiet).map(({ outcome }) => outcome),
    ["ok"],
  );

  // Kept busy (the idle limit at its default): the hard limit closes it, counted from
  // the connection.
  const hard = await startMailRelay(t, {
    transport: createTlsTransport({ ca: imap.ca }),
    limits: { ...mailRelayLimits, maxMs: 600 },
  });
  hard.records.put(r);
  const started = Date.now();
  const busy = await imapSession(hard, r);
  const noop = setInterval(() => busy.write("Z NOOP\r\n"), 50);
  t.after(() => clearInterval(noop));
  await busy.closed;
  clearInterval(noop);
  const lived = Date.now() - started;
  assert.ok(lived >= 500, `lived ${lived} ms`);
  await until(() => hard.relay.open() === 0);
  assert.deepEqual(
    outcomes(hard).map(({ outcome }) => outcome),
    ["ok"],
  );
});

// Records the sockets a transport hands over.
function watched(transport) {
  const sockets = [];
  return {
    sockets,
    open: (where) => {
      const opened = transport.open(where);
      sockets.push(opened.socket);
      return opened;
    },
    secure: (socket, host) => transport.secure(socket, host),
  };
}

test("a server that never answers the TLS handshake times out; its socket closes before the slot frees", async (t) => {
  let serverSide = null;
  const silent = await scriptedServer(t, (s) => {
    serverSide = { closed: false };
    const seen = serverSide;
    s.on("close", () => (seen.closed = true));
    // Reads (and drops) the ClientHello, so the relay's close is seen.
    s.resume();
  });
  const transport = watched(createTlsTransport());
  const v = await startMailRelay(t, {
    transport,
    limits: { ...mailRelayLimits, signInMs: 300 },
  });
  const r = recordFor("imap", silent.port, "tls");
  v.records.put(r);
  const c = await ask(v.socket, v.keyWord + request(r, "imap"));
  await until(() => v.relay.open() === 1);
  assert.equal(await c.closed, imapBye("timeout"));
  await until(() => v.relay.open() === 0);
  // The slot is free only once the relay's socket to the server has closed.
  assert.equal(transport.sockets.length, 1);
  assert.equal(transport.sockets[0].closed, true);
  await until(() => serverSide?.closed === true);
  assert.deepEqual(outcomes(v), [audited(r, "imap", "timeout")]);
});

test("a client that leaves while the connect is pending: the socket is destroyed, the slot waits for its close", async (t) => {
  // A socket whose connect never completes and whose close the test lets happen.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let socket = null;
  const transport = {
    open: () => {
      socket = new Duplex({
        read() {},
        write(_chunk, _encoding, callback) {
          callback();
        },
        destroy(error, callback) {
          held.then(() => callback(error));
        },
      });
      return { socket, ready: new Promise(() => {}) };
    },
    secure: () => assert.fail("no upgrade"),
  };
  const v = await startMailRelay(t, { transport });
  const r = mailRecord();
  v.records.put(r);
  const c = await ask(v.socket, v.keyWord + request(r, "imap"));
  await until(() => socket !== null);
  c.destroy();
  await until(() => socket.destroyed);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(v.relay.open(), 1);
  release();
  await until(() => v.relay.open() === 0);
  assert.equal(socket.closed, true);
  await until(() => v.auditLines().length === 1);
  assert.deepEqual(outcomes(v), [audited(r, "imap", "aborted")]);
});

test("the client leaving before the greeting is audited as aborted and frees its slot", async (t) => {
  const quiet = await scriptedServer(t, () => {});
  const v = await startMailRelay(t, { transport: plainTransport() });
  const r = recordFor("imap", quiet.port, "tls");
  v.records.put(r);
  const c = await ask(v.socket, v.keyWord + request(r, "imap"));
  await until(() => v.relay.open() === 1);
  c.destroy();
  await until(() => v.relay.open() === 0);
  await until(() => v.auditLines().length === 1);
  assert.deepEqual(outcomes(v), [audited(r, "imap", "aborted")]);
  assert.deepEqual(v.logLines, []);
});

test("no audit or log line names a host, a user or the password", () => {
  const lines = relayOutput();
  assert.ok(lines.length > 20, `${lines.length} lines`);
  for (const line of lines) {
    assert.ok(!line.includes(word));
    assert.doesNotMatch(line, /127\.0\.0\.1|localhost|owner@example\.com/);
  }
});

test("a request line without the access key or with another one is access-denied", async (t) => {
  const v = await startMailRelay(t, { transport: plainTransport() });
  const r = mailRecord();
  v.records.put(r);
  const other = randomBytes(32).toString("base64url");
  for (const [line, answer] of [
    [request(r, "imap"), imapBye("access-denied")],
    [request(r, "smtp"), smtpFailure("access-denied")],
    [`${other} ${request(r, "imap")}`, imapBye("access-denied")],
    [`${other} ${request(r, "smtp")}`, smtpFailure("access-denied")],
    [`${request(r, "imap").trimEnd()} ${v.accessKey}\n`, ""],
    ["garbage\n", ""],
    [`${v.accessKey}${request(r, "imap")}`, imapBye("access-denied")],
  ]) {
    const c = await ask(v.socket, line);
    assert.equal(await c.closed, answer);
  }
  // No sign-in started; one audit line counts the denials of the minute.
  assert.deepEqual(
    v.auditLines().map(({ action, kind, count }) => ({ action, kind, count })),
    [{ action: "access-denied", kind: "mail", count: 1 }],
  );
  const text = [...v.auditLines().map((line) => JSON.stringify(line)), ...v.logLines];
  for (const line of text) {
    assert.equal(line.includes(v.accessKey), false);
    assert.equal(line.includes(other), false);
    assert.equal(line.includes(r.accountId), false);
  }
  await until(() => v.relay.open() === 0);
});

test("a relay of an instance without a digest refuses the right key too", async (t) => {
  const v = await startMailRelay(t, { transport: plainTransport(), digest: null });
  const r = mailRecord();
  v.records.put(r);
  const c = await ask(v.socket, v.keyWord + request(r, "smtp"));
  assert.equal(await c.closed, smtpFailure("access-denied"));
  assert.equal(v.auditLines()[0].action, "access-denied");
});
