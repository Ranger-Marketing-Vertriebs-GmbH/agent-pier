import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  imapOptions,
  mailErrorCode,
  smtpOptions,
} from "../../server/features/mail/mail-connection.js";
import {
  isRelayCredential,
  relayCredential,
  relayMailCode,
} from "../../server/features/mail/mail-relay-client.js";

function account({ security = "tls", port = 993, allowPlaintext = false } = {}) {
  return {
    address: "owner@example.com",
    imap: { host: "imap.example.com", port, security, username: "owner" },
    smtp: { host: "smtp.example.com", port: 465, security, username: "" },
    allowPlaintext,
  };
}

test("implicit TLS validates certificates and never logs", () => {
  const o = imapOptions(account({ security: "tls", port: 993 }), "pw");
  assert.equal(o.secure, true);
  assert.equal(o.tls.rejectUnauthorized, true);
  assert.equal(o.tls.minVersion, "TLSv1.2");
  assert.equal(o.logger, false);
  assert.equal(o.disableAutoIdle, true);
  assert.equal(Object.hasOwn(o, "doSTARTTLS"), false);
  assert.deepEqual(
    [o.connectionTimeout, o.greetingTimeout, o.socketTimeout],
    [15000, 15000, 60000],
  );
  assert.deepEqual(o.auth, { user: "owner", pass: "pw" });
  const s = smtpOptions(account({ security: "tls" }), "pw");
  assert.equal(s.secure, true);
  assert.equal(s.tls.rejectUnauthorized, true);
  assert.equal(s.tls.minVersion, "TLSv1.2");
  assert.equal(s.logger, false);
  assert.equal(s.debug, false);
  assert.deepEqual(
    [s.connectionTimeout, s.greetingTimeout, s.socketTimeout],
    [15000, 15000, 60000],
  );
});

test("STARTTLS is required, never optional", () => {
  const imap = imapOptions(account({ security: "starttls" }), "pw");
  assert.equal(imap.doSTARTTLS, true);
  assert.equal(imap.secure, false);
  const smtp = smtpOptions(account({ security: "starttls" }), "pw");
  assert.equal(smtp.requireTLS, true);
  assert.equal(smtp.secure, false);
  assert.equal(smtp.tls.rejectUnauthorized, true);
});

test("plaintext needs allowPlaintext", () => {
  assert.throws(() => imapOptions(account({ security: "none" }), "pw"), {
    code: "MAIL_PLAINTEXT_REFUSED",
    key: "mailPlaintextRefused",
  });
  assert.throws(() => smtpOptions(account({ security: "none" }), "pw"), {
    code: "MAIL_PLAINTEXT_REFUSED",
  });
  assert.equal(
    smtpOptions(account({ security: "none", allowPlaintext: true }), "pw").ignoreTLS,
    true,
  );
  const imap = imapOptions(account({ security: "none", allowPlaintext: true }), "pw");
  assert.equal(imap.secure, false);
  assert.equal(imap.doSTARTTLS, false);
});

test("SMTP uses the IMAP username unless its own is set", () => {
  const shared = account();
  assert.equal(smtpOptions(shared, "pw").auth.user, "owner");
  const own = { ...shared, smtp: { ...shared.smtp, username: "sender" } };
  assert.deepEqual(smtpOptions(own, "pw").auth, { user: "sender", pass: "pw" });
});

test("a custom CA and test timeouts are passed through", () => {
  const o = imapOptions(account(), "pw", {
    ca: "CA",
    timeouts: { connection: 1, greeting: 2, socket: 3 },
  });
  assert.equal(o.tls.ca, "CA");
  assert.deepEqual([o.connectionTimeout, o.greetingTimeout, o.socketTimeout], [1, 2, 3]);
  assert.equal(smtpOptions(account(), "pw", { ca: "CA" }).tls.ca, "CA");
  assert.equal(Object.hasOwn(imapOptions(account(), "pw").tls, "ca"), false);
});

test("errors map to mail codes", () => {
  const code = (props) => mailErrorCode(Object.assign(new Error("server text"), props));
  assert.equal(code({ authenticationFailed: true }), "MAIL_AUTH_FAILED");
  assert.equal(code({ code: "EAUTH", responseCode: 535 }), "MAIL_AUTH_FAILED");
  assert.equal(code({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" }), "MAIL_TLS_FAILED");
  assert.equal(
    code({ code: "ESOCKET", originalCode: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }),
    "MAIL_TLS_FAILED",
  );
  assert.equal(code({ code: "ERR_TLS_CERT_ALTNAME_INVALID" }), "MAIL_TLS_FAILED");
  assert.equal(code({ code: "ETLS" }), "MAIL_TLS_FAILED");
  assert.equal(code({ tlsFailed: true }), "MAIL_TLS_FAILED");
  assert.equal(code({ code: "ECONNREFUSED" }), "MAIL_UNREACHABLE");
  assert.equal(code({ code: "ESOCKET", originalCode: "ENOTFOUND" }), "MAIL_UNREACHABLE");
  assert.equal(code({ code: "ETIMEDOUT" }), "MAIL_TIMEOUT");
  assert.equal(code({ code: "GREETING_TIMEOUT" }), "MAIL_TIMEOUT");
  assert.equal(code({ code: "CONNECT_TIMEOUT" }), "MAIL_TIMEOUT");
  assert.equal(code({ code: "ParserError3" }), "MAIL_PROTOCOL");
  assert.equal(code({}), "MAIL_PROTOCOL");
});

test("a relay credential needs no password, TLS or sign-in from the library", () => {
  const credential = relayCredential(
    "/tmp/apv-x/a.mail.sock",
    randomUUID(),
    randomUUID(),
  );
  assert.equal(isRelayCredential(credential), true);
  assert.equal(isRelayCredential("pw"), false);
  assert.equal(Object.isFrozen(credential), true);
  for (const security of ["tls", "starttls"]) {
    const imap = imapOptions(account({ security }), credential);
    assert.equal(imap.host, "imap.example.com");
    assert.equal(imap.port, 993);
    assert.equal(imap.secure, false);
    assert.equal(imap.doSTARTTLS, false);
    assert.equal(imap.disableCompression, true);
    assert.equal(typeof imap.transport.connect, "function");
    assert.equal(imap.transport.upgrade, undefined);
    assert.equal("auth" in imap, false);
    assert.equal("tls" in imap, false);
    assert.equal(imap.logger, false);
    assert.equal(imap.emitLogs, false);
    assert.equal(imap.disableAutoIdle, true);
    assert.deepEqual(
      [imap.connectionTimeout, imap.greetingTimeout, imap.socketTimeout],
      [15000, 20000, 60000],
    );
    const smtp = smtpOptions(account({ security }), credential);
    assert.equal(smtp.host, "smtp.example.com");
    assert.equal(smtp.secure, false);
    assert.equal(smtp.ignoreTLS, true);
    assert.equal(typeof smtp.getSocket, "function");
    assert.equal("auth" in smtp, false);
    assert.equal("tls" in smtp, false);
    assert.equal("requireTLS" in smtp, false);
    assert.equal(smtp.logger, false);
    assert.equal(smtp.debug, false);
    assert.equal(smtp.greetingTimeout, 20000);
  }
  // An explicit greeting timeout still wins; plaintext stays refused without consent.
  const timeouts = { greeting: 3000 };
  assert.equal(imapOptions(account(), credential, { timeouts }).greetingTimeout, 3000);
  assert.equal(smtpOptions(account(), credential, { timeouts }).greetingTimeout, 3000);
  assert.throws(() => imapOptions(account({ security: "none" }), credential), {
    code: "MAIL_PLAINTEXT_REFUSED",
  });
});

test("relay failure lines map to mail codes", () => {
  assert.equal(relayMailCode({}, "agentpier auth-failed"), "MAIL_AUTH_FAILED");
  assert.equal(relayMailCode({}, "agentpier unknown-record"), "MAIL_AUTH_FAILED");
  assert.equal(relayMailCode({}, "agentpier tls-failed"), "MAIL_TLS_FAILED");
  assert.equal(relayMailCode({}, "agentpier unreachable"), "MAIL_UNREACHABLE");
  assert.equal(relayMailCode({}, "agentpier timeout"), "MAIL_TIMEOUT");
  assert.equal(relayMailCode({ response: "554 agentpier busy" }), "MAIL_BUSY");
  assert.equal(relayMailCode({ response: "554 agentpier refused" }), "MAIL_PROTOCOL");
  assert.equal(
    relayMailCode({ response: "554 agentpier auth-failed" }),
    "MAIL_AUTH_FAILED",
  );
  assert.equal(relayMailCode({ code: "EMAILRELAY" }), "MAIL_VAULT_UNREACHABLE");
  assert.equal(relayMailCode({ response: "550 no such user" }), null);
  assert.equal(relayMailCode({}, "server going down"), null);
  assert.equal(relayMailCode(undefined), null);
});
