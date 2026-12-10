// Mail connections through the key vault's mail relay: the vault signs in to the mail
// server itself and hands back a signed-in stream, so no password reaches this
// process. A credential names the relay socket and the vault's mail record.
import net from "node:net";
import { mailRelayFailureCode, mailRelayRequest } from "../ssh/vault-mail-wire.js";

const credentials = new WeakSet();

/** The relay credential of a mail account held in the vault: socket and record. */
export function relayCredential(socket, accountId, revision) {
  if (typeof socket !== "string" || !socket)
    throw new TypeError("A relay credential needs the relay socket");
  // Checks the ids now: the request line is written later, inside a socket event.
  mailRelayRequest(accountId, revision, "imap");
  const credential = Object.freeze({ socket, accountId, revision });
  credentials.add(credential);
  return credential;
}

export function isRelayCredential(value) {
  return typeof value === "object" && value !== null && credentials.has(value);
}

const mailCodes = Object.freeze({
  "auth-failed": "MAIL_AUTH_FAILED",
  "tls-failed": "MAIL_TLS_FAILED",
  unreachable: "MAIL_UNREACHABLE",
  timeout: "MAIL_TIMEOUT",
  // The vault no longer holds the record: the account's sign-in is gone.
  "unknown-record": "MAIL_AUTH_FAILED",
  busy: "MAIL_BUSY",
  refused: "MAIL_PROTOCOL",
});

/**
 * The MAIL_* code of a relay failure: the code of the failure line (imapflow's BYE
 * reason, nodemailer's response), MAIL_VAULT_UNREACHABLE when the relay socket failed
 * before it was handed over, else null.
 */
export function relayMailCode(error, byeReason) {
  const relay = mailRelayFailureCode(byeReason) ?? mailRelayFailureCode(error?.response);
  if (relay) return mailCodes[relay];
  return error?.code === "EMAILRELAY" ? "MAIL_VAULT_UNREACHABLE" : null;
}

function connect(credential, protocol) {
  const socket = net.connect(credential.socket);
  socket.once("connect", () =>
    socket.write(mailRelayRequest(credential.accountId, credential.revision, protocol)),
  );
  return socket;
}

/** An imapflow transport that opens the relay socket and names the record. */
export function imapRelayTransport(credential) {
  return {
    connect(_options, onConnect) {
      const socket = connect(credential, "imap");
      socket.once("connect", onConnect);
      return socket;
    },
  };
}

/** A nodemailer getSocket that opens the relay socket and names the record. */
export function smtpRelaySocket(credential) {
  return (_options, callback) => {
    const socket = connect(credential, "smtp");
    const failed = () => {
      socket.destroy();
      callback(
        Object.assign(new Error("The mail relay cannot be reached"), {
          code: "EMAILRELAY",
        }),
      );
    };
    socket.once("error", failed);
    socket.once("connect", () => {
      socket.off("error", failed);
      // Until nodemailer listens, a late error must not crash the process.
      socket.on("error", () => {});
      callback(null, { connection: socket });
    });
  };
}
