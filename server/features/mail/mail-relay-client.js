// Mail connections through the key vault's mail relay: the vault signs in to the mail
// server itself and hands back a signed-in stream, so no password reaches this
// process. A credential names the relay socket and the vault's mail record. A vault
// that requires the access key gets it first on the request line; the key is read
// from the socket's access state (vault-access.js) when a connection opens. A relay
// that refuses the key fails the connection and has the access probed again for the
// next one; an open connection is never retried.
import net from "node:net";
import { accessForSocket, accessReady } from "../ssh/vault-access.js";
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
  // The vault refused this installation's access key: for mail, a vault not answering.
  "access-denied": "MAIL_VAULT_UNREACHABLE",
});

/**
 * The MAIL_* code of a relay failure: the code of the failure line (imapflow's BYE
 * reason, nodemailer's response), MAIL_VAULT_UNREACHABLE when the relay socket failed
 * before it was handed over, else null. With the `credential`, a refused access key or
 * a relay socket that failed has its access probed again for the next connection.
 */
export function relayMailCode(error, byeReason, credential) {
  const relay = mailRelayFailureCode(byeReason) ?? mailRelayFailureCode(error?.response);
  const code = relay
    ? mailCodes[relay]
    : error?.code === "EMAILRELAY"
      ? "MAIL_VAULT_UNREACHABLE"
      : null;
  if (credential && (relay === "access-denied" || (!relay && code)))
    accessForSocket(credential.socket)
      ?.refresh()
      .catch(() => {});
  return code;
}

/** Before a relay connection opens: the access probed once when it never was. */
export function relayReady(credential) {
  return accessReady(accessForSocket(credential?.socket));
}

function connect(credential, protocol) {
  const socket = net.connect(credential.socket);
  socket.once("connect", () => {
    const line = mailRelayRequest(credential.accountId, credential.revision, protocol);
    const key = accessForSocket(credential.socket)?.key() ?? null;
    socket.write(key ? `${key} ${line}` : line);
  });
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
