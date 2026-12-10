// The mail relay of one vault instance, on the instance's mail socket. A client writes
// one request line, `<accountId>.<revision> imap|smtp`; the relay opens the record's
// mail server with TLS, signs in with the stored user and password (mail-imap.mjs,
// mail-smtp.mjs), answers the client with a greeting that says it is signed in and
// then pipes the bytes both ways. A connection that cannot get there gets one failure
// line (vault-mail-wire.js) and is closed. The password leaves the daemon only in the
// sign-in's commands to the mail server. Audit and log lines name the account and the
// outcome, never a host, a user or the password.
//
// From vault protocol 10 on, the request line starts with the installation's access key,
// `<key> <accountId>.<revision> imap|smtp` (vault-access-wire.js); a line without it
// (or with a wrong one) gets the `access-denied` failure line when it names a protocol,
// is closed, and is audited `access-denied` (access-gate.mjs).
import path from "node:path";
import { createAccessGate } from "./access-gate.mjs";
import { appendAudit } from "./audit.mjs";
import { MailFiles } from "./mail-files.mjs";
import { createImapSignIn } from "./mail-imap.mjs";
import { LineReader } from "./mail-lines.mjs";
import { createSmtpSignIn } from "./mail-smtp.mjs";
import { tlsTransport, transportFailure } from "./mail-transport.mjs";
import {
  ACCESS_FIRST_MS,
  splitAccessWord,
} from "../server/features/ssh/vault-access-wire.js";
import {
  mailRelayFailureLine,
  parseMailRelayRequest,
} from "../server/features/ssh/vault-mail-wire.js";

export const mailRelayLimits = Object.freeze({
  maxConnections: 32,
  // The request line (with the access key) arrives within this, the sign-in within
  // `signInMs` after it.
  requestMs: ACCESS_FIRST_MS,
  signInMs: 15_000,
  idleMs: 120_000,
  maxMs: 900_000,
  maxLineBytes: 8192,
  maxLines: 256,
  // The longest keyed line is 123 bytes (vault-mail-relay.test.js).
  requestBytes: 192,
});

const signIns = { imap: createImapSignIn, smtp: createSmtpSignIn };
const greets = /^(?:EHLO|HELO) /i;
// Audited, not logged: these two need no mail server and a local client can cause
// them at any rate for free.
const quiet = new Set(["busy", "unknown-record"]);

// Ends `socket` once its queued writes went out, then destroys it.
const endSoon = (socket) => socket.end(() => socket.destroy());

/**
 * Serves the mail relay on `server` (a bound net.Server). `open()` counts the
 * connections that hold a slot: those past their request line, until both of their
 * sockets closed. `transport` is for tests only.
 */
export function serveMailRelay({
  server,
  records,
  auditFile,
  uid,
  instanceId,
  log,
  limits = mailRelayLimits,
  transport = tlsTransport,
  // The digest of the installation's access key: no request is served without it.
  accessDigest = null,
}) {
  let sessions = 0;
  const gate = createAccessGate({
    digest: accessDigest,
    kind: "mail",
    auditFile,
    uid,
    instanceId,
    log,
  });

  function audit(details) {
    try {
      appendAudit(auditFile, { action: "mail-relay", uid, instanceId, ...details });
    } catch {
      log(`mail relay of instance ${instanceId}: cannot write the audit log`);
    }
  }

  // Connections past the first half only ever get `busy`.
  server.maxConnections = 2 * limits.maxConnections;
  server.on("connection", (client) => {
    try {
      serveConnection(client);
    } catch {
      log(`mail relay of instance ${instanceId}: cannot serve a connection`);
      client.destroy();
    }
  });

  function serveConnection(client) {
    // request → sign-in ⇄ upgrade → (ehlo, SMTP only) → piped; over after a failure or
    // once the client left before the pipe.
    let phase = "request";
    let ids = null;
    let audited = false;
    let counted = false;
    let settled = false;
    let clientClosed = false;
    // The mail server's current socket (the TLS one after STARTTLS), from the moment the
    // transport hands it over, and every socket the connection opened, all destroyed at
    // the end. `connecting` while the current one is not ready yet: its end is then the
    // transport's failure.
    let upstream = null;
    let upstreamClosed = false;
    let connecting = false;
    const sockets = [];
    let host = null;
    let machine = null;
    let reader = null;
    // The client's bytes read past its request line (and its EHLO line).
    let unread = Buffer.alloc(0);
    let idle = null;
    const expire = () => {
      if (phase === "request") client.destroy();
      else fail("timeout");
    };
    let signIn = setTimeout(expire, limits.requestMs);
    const hard = setTimeout(destroyAll, limits.maxMs);

    function outcome(name) {
      if (audited || !ids) return;
      audited = true;
      const { accountId, revision, protocol } = ids;
      audit({ accountId, revision, protocol, outcome: name });
    }

    function destroyAll() {
      if (phase !== "piped" && phase !== "ehlo") stop();
      client.destroy();
      for (const socket of sockets) socket.destroy();
    }

    // No sign-in step runs from here on; the password goes with the machine.
    function stop() {
      phase = "over";
      machine = null;
      reader = null;
      clearTimeout(signIn);
    }

    // Frees the slot once the client and the mail server's current socket are closed.
    function settle() {
      if (settled || !clientClosed || (upstream && !upstreamClosed)) return;
      settled = true;
      clearTimeout(signIn);
      clearTimeout(hard);
      clearTimeout(idle);
      if (counted) sessions -= 1;
      outcome("aborted");
      for (const socket of sockets) socket.destroy();
    }

    function fail(code) {
      if (phase !== "sign-in" && phase !== "upgrade") return;
      stop();
      outcome(code);
      if (!quiet.has(code)) log(`mail relay of instance ${instanceId}: ${code}`);
      for (const socket of sockets) socket.destroy();
      client.end(mailRelayFailureLine(ids.protocol, code), () => client.destroy());
    }

    // Every chunk either way restarts the idle timer (from the greeting on).
    function touch() {
      if (idle) idle.refresh();
      else idle = setTimeout(destroyAll, limits.idleMs);
    }

    client.on("error", destroyAll);
    client.on("close", () => {
      clientClosed = true;
      if (phase === "piped" && upstream) endSoon(upstream);
      else {
        if (phase !== "over") stop();
        for (const socket of sockets) socket.destroy();
      }
      settle();
    });

    // The request line: at most `requestBytes` bytes up to its `\n`.
    let request = Buffer.alloc(0);
    const onRequest = (chunk) => {
      request = Buffer.concat([request, chunk]);
      const end = request.indexOf(0x0a);
      if (end === -1 && request.length < limits.requestBytes) return;
      client.off("data", onRequest);
      client.pause();
      const whole = end !== -1 && end < limits.requestBytes;
      // An overlong line is checked for the key on what fits the limit.
      const line = request
        .subarray(0, whole ? end : limits.requestBytes)
        .toString("latin1");
      unread = request.subarray(end + 1);
      request = null;
      phase = "over";
      const keyed = splitAccessWord(line);
      if (!keyed || !gate.accepts(keyed.key)) return denied(whole ? line : null);
      const named = whole ? parseMailRelayRequest(keyed.rest) : null;
      if (named) return begin(named);
      audit({ outcome: "refused" });
      client.destroy();
    };
    // Nothing of the line is logged or audited; a line naming a protocol learns why.
    function denied(line) {
      gate.deny();
      const protocol = line?.slice(line.lastIndexOf(" ") + 1);
      if (protocol !== "imap" && protocol !== "smtp") return client.destroy();
      client.end(mailRelayFailureLine(protocol, "access-denied"), () => client.destroy());
    }
    client.on("data", onRequest);

    function begin(named) {
      ids = named;
      phase = "sign-in";
      clearTimeout(signIn);
      signIn = setTimeout(expire, limits.signInMs);
      if (sessions >= limits.maxConnections) return fail("busy");
      sessions += 1;
      counted = true;
      let record = null;
      try {
        record = records.get(ids.accountId, ids.revision);
      } catch {
        // An unreadable record is no record.
      }
      if (!record) return fail("unknown-record");
      // The request names one of two protocols; anything else never got here.
      const imap = ids.protocol === "imap";
      const target = imap ? record.imap : record.smtp;
      host = target.host;
      machine = (imap ? signIns.imap : signIns.smtp)({
        user: imap ? record.imapUser : record.smtpUser,
        password: record.password,
        starttls: target.security === "starttls",
        maxLines: limits.maxLines,
      });
      reader = new LineReader({ maxLineBytes: limits.maxLineBytes });
      const where = { host, port: target.port, secure: target.security === "tls" };
      let opened;
      try {
        opened = track(transport.open(where));
      } catch (error) {
        return fail(transportFailure(error));
      }
      opened.ready.then(
        () => run(() => feed(opened.socket, "sign-in")),
        (error) => fail(transportFailure(error)),
      );
    }

    // Makes the socket a transport handed over the mail server's current socket, at
    // once, so every end of the connection destroys it and its slot waits for its close.
    function track(opened) {
      const { socket } = opened;
      if (!sockets.includes(socket)) {
        sockets.push(socket);
        socket.on("error", () => {
          if (socket === upstream && (phase === "ehlo" || phase === "piped"))
            destroyAll();
          else onUpstreamEnd(socket);
        });
        socket.on("close", () => {
          if (socket === upstream) upstreamClosed = true;
          onUpstreamEnd(socket);
          settle();
        });
      }
      upstream = socket;
      upstreamClosed = socket.destroyed;
      connecting = true;
      return opened;
    }

    // The current socket is ready: its lines go to the sign-in from now on; after an
    // upgrade the sign-in's next step. No step when the connection moved on meanwhile.
    function feed(socket, expected) {
      if (phase !== expected || socket !== upstream) return {};
      phase = "sign-in";
      connecting = false;
      socket.on("data", onServerData);
      socket.resume();
      return expected === "upgrade" ? machine.secured() : {};
    }

    // Carries out the step `next()` returns; a throw fails the sign-in `refused`. True
    // when no more lines are to be fed.
    function run(next) {
      try {
        return act(next());
      } catch {
        fail("refused");
        return true;
      }
    }

    function onUpstreamEnd(socket) {
      // While a socket is not ready, its end is the transport's failure.
      if (socket !== upstream || connecting) return;
      if (phase === "sign-in") fail("unreachable");
      else if (phase === "ehlo") destroyAll();
      else if (phase === "piped") endSoon(client);
    }

    function onServerData(chunk) {
      // A chunk still delivered after a failure is dropped.
      if (phase !== "sign-in") return;
      reader.push(chunk);
      for (;;) {
        if (phase !== "sign-in") return;
        let line;
        try {
          line = reader.next();
        } catch {
          return fail("refused");
        }
        if (line === null) return;
        if (run(() => machine.line(line))) return;
      }
    }

    // Carries out one step of the sign-in; true when no more lines are to be fed.
    function act(step) {
      if (step.send) {
        upstream.write(step.send);
        return false;
      }
      if (step.fail) fail(step.fail);
      else if (step.upgrade) upgrade();
      else if (step.done) done(step.done);
      else return false;
      return true;
    }

    // STARTTLS was answered: nothing read in clear text after that answer is used.
    function upgrade() {
      if (reader.pending > 0) return fail("tls-failed");
      phase = "upgrade";
      const plain = upstream;
      plain.off("data", onServerData);
      plain.pause();
      let opened;
      try {
        opened = track(transport.secure(plain, host));
      } catch {
        return fail("tls-failed");
      }
      opened.ready.then(
        () => run(() => feed(opened.socket, "upgrade")),
        () => fail("tls-failed"),
      );
    }

    function done({ greeting, ehlo }) {
      clearTimeout(signIn);
      machine = null;
      upstream.off("data", onServerData);
      upstream.pause();
      outcome("ok");
      touch();
      client.write(greeting);
      if (ids.protocol === "imap") return pipe();
      // SMTP: the client's EHLO is answered with the server's last EHLO answer.
      phase = "ehlo";
      const lines = new LineReader({ maxLineBytes: limits.maxLineBytes });
      const onClientData = (chunk) => {
        touch();
        lines.push(chunk);
        let line;
        try {
          line = lines.next();
        } catch {
          return destroyAll();
        }
        if (line === null) return;
        client.off("data", onClientData);
        client.pause();
        if (!greets.test(line.toString("latin1"))) return destroyAll();
        client.write(ehlo);
        unread = lines.rest();
        pipe();
      };
      client.on("data", onClientData);
      const first = unread;
      unread = Buffer.alloc(0);
      onClientData(first);
      if (phase === "ehlo") client.resume();
    }

    // The server's bytes after its last sign-in answer go to the client, the client's
    // unread bytes to the server, then both directions are piped.
    function pipe() {
      phase = "piped";
      const rest = reader.rest();
      reader = null;
      if (rest.length) client.write(rest);
      if (unread.length) upstream.write(unread);
      unread = null;
      for (const [from, to] of [
        [client, upstream],
        [upstream, client],
      ]) {
        from.on("data", touch);
        from.pipe(to);
      }
    }
  }

  return { open: () => sessions };
}

/**
 * Serves the instance's mail relay with its mail records and returns them, or null
 * after closing the mail socket when the mail folder cannot be used.
 */
export function serveMailOf(instance, auditFile, { log, closeAndRemove, release }) {
  const { mail, instanceId, uid, accessDigest } = instance;
  try {
    const records = new MailFiles({ root: path.join(instance.keyRoot, "mail") });
    // The mail socket keeps the permanent error listener bound in main.mjs.
    mail.server.off("connection", mail.hold);
    serveMailRelay({
      server: mail.server,
      records,
      auditFile,
      uid,
      instanceId,
      log,
      accessDigest,
    });
    release(mail.server, mail.waiting);
    return records;
  } catch {
    log(`instance ${instanceId}: no mail relay, the mail folder cannot be used`);
    closeAndRemove([mail]);
    instance.mail = null;
    return null;
  }
}
