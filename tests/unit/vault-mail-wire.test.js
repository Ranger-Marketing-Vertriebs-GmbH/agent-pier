import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  MAIL_RELAY_CODES,
  mailRelayFailureCode,
  mailRelayFailureLine,
  mailRelayRequest,
  mailSocketFor,
  parseMailRelayRequest,
} from "../../server/features/ssh/vault-mail-wire.js";

const id = randomUUID();
const rev = randomUUID();

test("the mail socket sits beside the agent socket", () => {
  assert.equal(
    mailSocketFor("/var/run/agentpier-vault/501-a.sock"),
    "/var/run/agentpier-vault/501-a.mail.sock",
  );
  assert.equal(mailSocketFor("/x/501-a"), null);
  assert.equal(mailSocketFor("x/501-a.sock"), null);
  assert.equal(mailSocketFor(undefined), null);
  assert.equal(mailSocketFor(`/${"d".repeat(95)}/a.sock`), null);
  // 103 bytes is the longest mail socket path taken.
  const longest = `/${"d".repeat(90)}/a.sock`;
  assert.equal(Buffer.byteLength(mailSocketFor(longest)), 103);
});

test("the request line names a record and a protocol", () => {
  assert.equal(mailRelayRequest(id, rev, "imap"), `${id}.${rev} imap\n`);
  assert.equal(mailRelayRequest(id, rev, "smtp"), `${id}.${rev} smtp\n`);
  assert.deepEqual(parseMailRelayRequest(`${id}.${rev} smtp`), {
    accountId: id,
    revision: rev,
    protocol: "smtp",
  });
  assert.deepEqual(parseMailRelayRequest(`${id}.${rev} imap`), {
    accountId: id,
    revision: rev,
    protocol: "imap",
  });
  for (const bad of [
    `${id}.${rev} pop3`,
    `${id}.${rev}  imap`,
    `${id} imap`,
    `${id}.${rev} imap\r`,
    `${id}.${rev} imap\n`,
    ` ${id}.${rev} imap`,
    "",
    undefined,
  ])
    assert.equal(parseMailRelayRequest(bad), null);
  assert.throws(() => mailRelayRequest(id, rev, "pop3"), TypeError);
  assert.throws(() => mailRelayRequest("x", rev, "imap"), TypeError);
  assert.throws(() => mailRelayRequest(id, undefined, "imap"), TypeError);
});

test("failure lines and their codes", () => {
  assert.deepEqual(
    [...MAIL_RELAY_CODES],
    [
      "auth-failed",
      "tls-failed",
      "unreachable",
      "timeout",
      "unknown-record",
      "busy",
      "refused",
    ],
  );
  assert.ok(Object.isFrozen(MAIL_RELAY_CODES));
  assert.equal(mailRelayFailureLine("imap", "busy"), "* BYE [ALERT] agentpier busy\r\n");
  assert.equal(
    mailRelayFailureLine("smtp", "auth-failed"),
    "554 agentpier auth-failed\r\n",
  );
  assert.equal(mailRelayFailureLine("smtp", "nope"), "554 agentpier refused\r\n");
  assert.equal(
    mailRelayFailureLine("imap", "nope"),
    "* BYE [ALERT] agentpier refused\r\n",
  );
  assert.equal(mailRelayFailureCode("agentpier auth-failed"), "auth-failed");
  assert.equal(mailRelayFailureCode("554 agentpier tls-failed"), "tls-failed");
  assert.equal(mailRelayFailureCode("[ALERT] agentpier busy"), "busy");
  assert.equal(mailRelayFailureCode(" 554 agentpier timeout\r\n"), "timeout");
  for (const code of MAIL_RELAY_CODES) {
    const line = mailRelayFailureLine("imap", code).trim();
    assert.equal(mailRelayFailureCode(line.slice("* BYE ".length)), code);
    assert.equal(mailRelayFailureCode(mailRelayFailureLine("smtp", code)), code);
  }
  assert.equal(mailRelayFailureCode("agentpier nope"), null);
  assert.equal(mailRelayFailureCode("too many agentpier busy connections"), null);
  assert.equal(mailRelayFailureCode("agentpier busy now"), null);
  assert.equal(mailRelayFailureCode("550 agentpier busy"), null);
  assert.equal(mailRelayFailureCode(undefined), null);
});
