// What the vault's mail relay and the server agree on: where the mail socket of an
// instance lives, the request line that names a mail record and a protocol, and the
// failure line the relay answers in place of the server's greeting. Shared by the
// daemon and the server, so it imports node builtins only.
import path from "node:path";
import { MAX_SOCKET_PATH_BYTES } from "./vault-relay-wire.js";

/** The codes of a failed relay connection, as its failure line names them. */
export const MAIL_RELAY_CODES = Object.freeze([
  "auth-failed",
  "tls-failed",
  "unreachable",
  "timeout",
  "unknown-record",
  "busy",
  "refused",
  "access-denied",
]);

const identifier = /^[0-9a-f-]{36}$/;
const request = /^([0-9a-f-]{36})\.([0-9a-f-]{36}) (imap|smtp)$/;
const failure = /^(?:\[ALERT\] |554 )?agentpier ([a-z-]+)$/;
const protocols = new Set(["imap", "smtp"]);
const agentSuffix = ".sock";
const mailSuffix = ".mail.sock";

/** The mail socket beside an instance's agent socket, or null when it cannot be one. */
export function mailSocketFor(agentSocket) {
  if (typeof agentSocket !== "string" || !path.isAbsolute(agentSocket)) return null;
  if (!agentSocket.endsWith(agentSuffix)) return null;
  const mail = `${agentSocket.slice(0, -agentSuffix.length)}${mailSuffix}`;
  return Buffer.byteLength(mail) > MAX_SOCKET_PATH_BYTES ? null : mail;
}

/** The request line naming a mail record and a protocol: `<accountId>.<revision> imap\n`. */
export function mailRelayRequest(accountId, revision, protocol) {
  if (
    typeof accountId !== "string" ||
    typeof revision !== "string" ||
    !identifier.test(accountId) ||
    !identifier.test(revision) ||
    !protocols.has(protocol)
  )
    throw new TypeError(
      "A mail relay request needs an account id, a revision and a protocol",
    );
  return `${accountId}.${revision} ${protocol}\n`;
}

/** The record and protocol a request line (without its `\n`) names, or null. */
export function parseMailRelayRequest(line) {
  const match = typeof line === "string" ? request.exec(line) : null;
  return match ? { accountId: match[1], revision: match[2], protocol: match[3] } : null;
}

/** The line the relay answers with when it cannot connect; an unknown code is `refused`. */
export function mailRelayFailureLine(protocol, code) {
  const known = MAIL_RELAY_CODES.includes(code) ? code : "refused";
  return protocol === "imap"
    ? `* BYE [ALERT] agentpier ${known}\r\n`
    : `554 agentpier ${known}\r\n`;
}

/** The relay code a failure text names, or null when it names none of the codes. */
export function mailRelayFailureCode(text) {
  const match = typeof text === "string" ? failure.exec(text.trim()) : null;
  return match && MAIL_RELAY_CODES.includes(match[1]) ? match[1] : null;
}
