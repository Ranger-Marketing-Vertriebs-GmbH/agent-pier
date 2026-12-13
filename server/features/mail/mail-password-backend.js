// The seam between the mail account store and where its passwords live. In file mode a
// password is a 0600 file per account revision (SshPasswordStore under mail/). In
// vault mode the store offers each new password to the key vault daemon, which signs
// in to the mail servers itself through its mail relay (vault/mail-relay.mjs) and never
// hands a password back; an account the vault cannot take stays a file, and
// `fileReason` says why. Modelled on the SFTP password backend
// (ssh/password-backend-vault.js).
//
// backend.mode                     "file" | "vault"
// backend.socket                   the mail relay socket derived from the agent socket,
//                                  or null (always null for files)
// backend.onReachability           (reachable) => void | null; the vault backend
//                                  reports each operation's outcome to it
// await backend.probe()            { version, mailSocket, mailPasswords }
// backend.fileReason(row)          "insecure" | "proxy-or-ca" | "update-needed" | null
// await backend.offer(row, revision, password)
//                                  true once the vault holds and lists the revision with
//                                  the row's binding; false where it cannot take it
// await backend.remove(accountId, { revision?, keepRevision? })
//                                  the vault first, the files last; true when the vault
//                                  confirmed (or in file mode)
// backend.location(accountId, revision)
//                                  "file" when the password file exists, else "vault"
//
// A vault that does not answer is MAIL_VAULT_UNREACHABLE (503), one that refuses the
// access key SSH_VAULT_ACCESS_DENIED (503); nothing falls back to a file then. No error or log carries a password.
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { withoutSessionToolsCa } from "../../lib/clean-environment.js";
import { hasPasswordFile, removePasswordFiles } from "../ssh/password-backend-vault.js";
import { accessForSocket } from "../ssh/vault-access.js";
import { vaultAccessDenied } from "../ssh/ssh-errors.js";
import { VaultClient } from "../ssh/vault-client.js";
import { mailSocketFor } from "../ssh/vault-mail-wire.js";

const server = ({ host, port, security }) => ({ host, port, security });

// The vault protocol that brings the mail relay; a newer one serves it as well.
const MAIL_VAULT_PROTOCOL = 9;

/** What the vault binds a mail password of `row` under `revision` to. */
export function mailBinding(row, revision) {
  return {
    accountId: row.id,
    revision,
    imap: server(row.imap),
    smtp: server(row.smtp),
    imapUser: row.imap.username,
    smtpUser: row.smtp.username || row.imap.username,
  };
}

const sameServer = (a, b) =>
  a?.host === b?.host && a?.port === b?.port && a?.security === b?.security;

/** Whether two bindings name the same servers and users (ids and revisions aside). */
export function sameMailBinding(a, b) {
  return (
    sameServer(a?.imap, b?.imap) &&
    sameServer(a?.smtp, b?.smtp) &&
    a?.imapUser === b?.imapUser &&
    a?.smtpUser === b?.smtpUser
  );
}

/** The key vault holding the account's password does not answer. */
export function mailVaultUnreachable() {
  return Object.assign(problem(serverMessages.mail.mailVaultUnreachable, 503), {
    code: "MAIL_VAULT_UNREACHABLE",
    key: "mailVaultUnreachable",
  });
}

function createFileBackend({ passwords }) {
  return {
    mode: "file",
    socket: null,
    onReachability: null,
    async probe() {
      return { version: 0, mailSocket: null, mailPasswords: null };
    },
    fileReason() {
      return null;
    },
    async offer() {
      return false;
    },
    async remove(accountId, options = {}) {
      removePasswordFiles(passwords, accountId, options);
      return true;
    },
    location() {
      return "file";
    },
  };
}

const refused = (error) => error?.code === "SSH_VAULT_REFUSED";
const insecure = (row) => row.imap?.security === "none" || row.smtp?.security === "none";

function createVaultBackend({ agentSocket, passwords, env, tlsCa }) {
  const access = accessForSocket(agentSocket);
  const client = new VaultClient({ socket: agentSocket, access });
  const socket = mailSocketFor(agentSocket);
  // A trusted CA of its own (a proxy or a private CA) is not one the vault knows; an
  // outer session tools door's certificate is neither.
  const extra = withoutSessionToolsCa(env)?.NODE_EXTRA_CA_CERTS;
  const ownCa = tlsCa !== undefined || (typeof extra === "string" && extra !== "");
  // The version the last answered probe named; null before one answered.
  let version = null;

  // One vault call. Every call reports reachability as the SFTP password backend does:
  // false when the vault did not answer, true when it did (also with a refusal).
  async function ask(call) {
    try {
      const result = await call();
      backend.onReachability?.(true);
      return result;
    } catch (error) {
      if (error?.code === "SSH_VAULT_UNREACHABLE") {
        backend.onReachability?.(false);
        throw mailVaultUnreachable();
      }
      if (error?.code === "SSH_VAULT_ACCESS_DENIED") {
        backend.onReachability?.(true);
        throw vaultAccessDenied();
      }
      if (refused(error)) backend.onReachability?.(true);
      throw error;
    }
  }
  async function probe() {
    const info = await ask(() => (access ? access.refresh() : client.versionInfo()));
    version = info.version;
    return {
      version: info.version,
      mailSocket: info.mailSocket,
      mailPasswords: info.mailPasswords,
    };
  }
  // Whether the vault serves mail on the socket this instance's agent socket implies.
  const serves = (info) =>
    info.version >= MAIL_VAULT_PROTOCOL && Boolean(socket) && info.mailSocket === socket;

  const backend = {
    mode: "vault",
    socket,
    onReachability: null,
    probe,
    fileReason(row) {
      if (insecure(row)) return "insecure";
      if (ownCa) return "proxy-or-ca";
      if (version !== null && version < MAIL_VAULT_PROTOCOL) return "update-needed";
      return null;
    },
    async offer(row, revision, password) {
      if (insecure(row) || ownCa) return false;
      if (!serves(await probe())) return false;
      const binding = mailBinding(row, revision);
      try {
        await ask(() => client.putMail(binding, password));
      } catch (error) {
        if (refused(error)) return false;
        throw error;
      }
      // Proven only when the vault lists the revision with exactly this binding.
      let listed = null;
      try {
        listed = (await ask(() => client.listMail(row.id))).find(
          (record) => record.revision === revision,
        );
      } catch (error) {
        if (!refused(error)) throw error;
      }
      if (listed && sameMailBinding(listed, binding)) return true;
      try {
        await ask(() => client.removeMail(row.id, { revision }));
      } catch (error) {
        // The account is queued for removal: a later drain takes the stray record.
        if (!refused(error)) throw error;
      }
      return false;
    },
    // A vault that does not answer or refuses leaves every file in place.
    async remove(accountId, options = {}) {
      const confirmed = serves(await probe());
      if (confirmed) await ask(() => client.removeMail(accountId, options));
      removePasswordFiles(passwords, accountId, options);
      return confirmed;
    },
    location(accountId, revision) {
      return hasPasswordFile(passwords, accountId, revision) ? "file" : "vault";
    },
  };
  return backend;
}

/**
 * The vault backend exactly when the key backend is the vault's: one enrollment decides
 * keys, SFTP passwords, tokens and mail passwords alike.
 */
export function createMailPasswordBackend({
  keyBackend,
  passwords,
  env = process.env,
  tlsCa,
}) {
  if (keyBackend?.mode === "vault")
    return createVaultBackend({
      agentSocket: keyBackend.agentSocket,
      passwords,
      env,
      tlsCa,
    });
  return createFileBackend({ passwords });
}
