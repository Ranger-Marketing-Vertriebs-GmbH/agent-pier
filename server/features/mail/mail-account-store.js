import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { serverMessages } from "../../lib/i18n/de.js";
import { privateDirectory, problem, readJSON, writePrivate } from "../../lib/storage.js";
import { auditActor } from "../audit/audit-actor.js";
import { SshPasswordStore } from "../ssh/ssh-password-store.js";
import { accountInput } from "./mail-account-fields.js";
import { mailRestoreFile, mergeRestoredMailAccounts } from "./mail-backup.js";
import { smtpSend, testMailAccount, withImap } from "./mail-connection.js";
import {
  createMailPasswordBackend,
  mailVaultUnreachable,
} from "./mail-password-backend.js";
import { relayCredential } from "./mail-relay-client.js";
import { MailTextCache } from "./mail-text-cache.js";
import {
  drainMailRemovals,
  exclusive,
  moveMailPasswords,
  removeEmptyMailFolders,
  removeMailAccount,
  saveMailPassword,
} from "./mail-vault-passwords.js";

const VERSION = 1;
// Field names in the order an update audit lists them.
const fieldNames = [
  "name",
  "address",
  "displayName",
  "preset",
  "imap",
  "smtp",
  "allowPlaintext",
  "saveSent",
];

// Also given to the backend's own password store (mail-vault-wiring.js).
export const mailPasswordMessages = {
  notFound: serverMessages.mail.accountNotFound,
  unavailable: serverMessages.mail.passwordUnavailable,
  invalid: serverMessages.mail.invalidPassword,
};

const resultCode = (side) => (side?.ok ? "ok" : side?.code);

/**
 * Agents' email accounts: `mail/accounts.json` holds the non-secret fields, each
 * password lives in its own 0600 file `mail/passwords/<accountId>/<revision>` (the
 * SFTP password store) or, in vault mode, in the key vault (mail-password-backend.js,
 * mail-vault-passwords.js). A password file is written before the catalog commit and
 * settled after it, so startup can drop a crashed write. Passwords never reach a view,
 * an audit record, a log or an error.
 */
export class MailAccountStore {
  constructor({
    dataDir,
    audit,
    tlsCa = undefined,
    connect = { testMailAccount, withImap, smtpSend },
    passwordBackend = undefined,
    log = console,
    onStorageChange = null,
    barrier = null,
  }) {
    this.root = path.join(path.resolve(dataDir), "mail");
    this.file = path.join(this.root, "accounts.json");
    this.audit = audit;
    this.tlsCa = tlsCa;
    this.connect = connect;
    this.passwords = new SshPasswordStore({
      root: this.root,
      messages: mailPasswordMessages,
    });
    this.passwordBackend =
      passwordBackend ?? createMailPasswordBackend({ passwords: this.passwords, tlsCa });
    this.log = log;
    /** Called after a vault-mode save or removal: where passwords live may have changed. */
    this.onStorageChange = onStorageChange;
    // Extracted attachment text per account (the attachment-text search); under the
    // data folder, never in a backup, removed with its account.
    this.textCache = new MailTextCache({
      root: path.join(this.root, "text-cache"),
      identity: (id) => {
        try {
          return mailboxIdentity(this.row(id));
        } catch {
          return null;
        }
      },
    });
    /** Called with an account id before the account is removed (grants, cards). */
    this.onRemoved = null;
    // In vault mode the start moves password files into the vault, with the queued
    // removals reconciled before and after; a vault that is down never fails it.
    this.ready = Promise.resolve()
      .then(() => this.recover())
      .then(() => {
        if (this.passwordBackend.mode !== "vault") return;
        const settle = async () => {
          await drainMailRemovals(this);
          await moveMailPasswords(this);
          await drainMailRemovals(this);
          await removeEmptyMailFolders(this);
        };
        return (barrier ? barrier.run(settle) : settle()).catch(() => {});
      });
  }

  // Adds the accounts a restore left, then drops passwords of writes that crashed
  // before their catalog commit and the revisions a crashed password change left
  // beside the committed one.
  recover() {
    if (!fs.existsSync(this.root)) return;
    // A failed cleanup only leaves files behind; it never stops startup.
    try {
      // Before the cleanup: a restored password stays pending until this import.
      this.importRestored();
      const rows = this.rows();
      this.passwords.removeOrphans(rows.map((row) => row.id));
      for (const row of rows) this.passwords.removeOthers(row.id, row.credentialRevision);
      this.textCache.removeOrphans(rows.map((row) => row.id));
    } catch (error) {
      console.warn(`Mail accounts kept their password files (${error.code || "error"}).`);
    }
  }

  /** Adds the accounts a restore left behind; repeated after an interruption. */
  importRestored() {
    const file = path.join(this.root, mailRestoreFile);
    if (!fs.existsSync(file)) return;
    let readable;
    try {
      readable = Array.isArray(readJSON(file, null)?.accounts);
    } catch {
      readable = false;
    }
    // Never echoes the file: it is removed with the passwords nobody can import.
    if (!readable) console.warn("Mail accounts: the restore file could not be read.");
    const merged = mergeRestoredMailAccounts(file, {
      version: VERSION,
      accounts: this.rows(),
    });
    if (merged) this.save(merged.accounts);
    fs.rmSync(file, { force: true });
  }

  catalog() {
    let catalog;
    try {
      catalog = readJSON(this.file, { version: VERSION, accounts: [] });
    } catch {
      catalog = null;
    }
    // Never echoes the file: a parse error would quote its content.
    if (catalog?.version !== VERSION || !Array.isArray(catalog.accounts))
      throw Object.assign(problem(serverMessages.mail.catalogUnreadable, 500), {
        code: "MAIL_CATALOG_UNREADABLE",
      });
    return catalog;
  }

  rows() {
    return this.catalog().accounts;
  }

  /** The account ids queued for reconciling their vault records (mail-vault-passwords.js). */
  removals() {
    const queued = this.catalog().passwordRemovals;
    return Array.isArray(queued) ? queued.filter((id) => typeof id === "string") : [];
  }

  save(rows, removals = this.removals()) {
    privateDirectory(this.root);
    // Even a failed write may have changed the catalog: identities are read again.
    this.textCache.forgetIdentities();
    writePrivate(this.file, {
      version: VERSION,
      accounts: rows,
      ...(removals.length && { passwordRemovals: removals }),
    });
  }

  row(id) {
    const row = this.rows().find((item) => item.id === id);
    if (!row) throw problem(serverMessages.mail.accountNotFound, 404);
    return row;
  }

  // Where the account's password lives: "missing" (no revision, in either mode, such
  // as after a restore without it), null in file mode, else "file" or "vault".
  passwordStorage(row) {
    if (!row.credentialRevision) return "missing";
    if (this.passwordBackend.mode !== "vault") return null;
    return this.passwordBackend.location(row.id, row.credentialRevision);
  }

  view(row) {
    const storage = this.passwordStorage(row);
    return {
      id: row.id,
      name: row.name,
      address: row.address,
      displayName: row.displayName,
      preset: row.preset,
      imap: { ...row.imap },
      smtp: { ...row.smtp },
      allowPlaintext: row.allowPlaintext,
      saveSent: row.saveSent,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastTest: row.lastTest ?? null,
      hasPassword: Boolean(row.credentialRevision),
      passwordStorage: storage,
      passwordFileReason:
        storage === "file" ? this.passwordBackend.fileReason(row) : null,
    };
  }

  /** How many accounts keep their password in the key vault. */
  vaultCounts() {
    return {
      inVault: this.rows().filter((row) => this.passwordStorage(row) === "vault").length,
    };
  }

  // Vault-mode saves and removals run one at a time (mail-vault-passwords.js).
  inTurn(operation) {
    return this.passwordBackend.mode === "vault"
      ? exclusive(this, operation)
      : operation();
  }

  list() {
    return this.rows().map((row) => this.view(row));
  }

  get(id) {
    return this.view(this.row(id));
  }

  async create(input, principal) {
    return this.inTurn(() => this.createAccount(input, principal));
  }

  async createAccount(input, principal) {
    const { password, ...fields } = accountInput(input);
    const now = new Date().toISOString();
    const row = {
      id: randomUUID(),
      ...fields,
      credentialRevision: randomUUID(),
      createdAt: now,
      updatedAt: now,
      lastTest: null,
    };
    if (this.passwordBackend.mode === "vault") {
      await saveMailPassword(this, row, password);
      this.record("mail.created", row.id, principal, {});
      return this.view(row);
    }
    const rows = this.rows();
    privateDirectory(this.root);
    this.passwords.write(row.id, row.credentialRevision, password);
    try {
      this.save([...rows, row]);
    } catch (error) {
      this.passwords.removeHost(row.id);
      throw error;
    }
    this.passwords.settle(row.id);
    this.record("mail.created", row.id, principal, {});
    return this.view(row);
  }

  async update(id, input, principal) {
    return this.inTurn(() => this.updateAccount(id, input, principal));
  }

  async updateAccount(id, input, principal) {
    const stored = this.row(id);
    const { password, ...fields } = accountInput(input, this.inputOptions(stored));
    const changed = fieldNames.filter(
      (key) => JSON.stringify(fields[key]) !== JSON.stringify(stored[key]),
    );
    if (password !== undefined) changed.push("password");
    // Nothing changed: no write, no new updatedAt, no audit.
    if (!changed.length) return this.view(stored);
    const row = {
      ...stored,
      ...fields,
      credentialRevision:
        password === undefined ? stored.credentialRevision : randomUUID(),
      updatedAt: new Date().toISOString(),
    };
    if (password !== undefined && this.passwordBackend.mode === "vault")
      await saveMailPassword(this, row, password);
    else this.commitUpdate(stored, row, password);
    // Another server or login may be another mailbox: its UIDs say nothing about the
    // text cached for the old one.
    if (mailboxIdentity(stored) !== mailboxIdentity(row)) this.textCache.clearAccount(id);
    this.record("mail.updated", id, principal, { fields: changed });
    return this.view(row);
  }

  // The options that bind a saved password: an account without one needs one, and a
  // password in the vault is bound to the user names too.
  inputOptions(existing) {
    return {
      existing,
      requirePassword: !existing.credentialRevision,
      boundUsers: this.passwordStorage(existing) === "vault",
    };
  }

  // File mode, and vault mode without a new password: today's statements and order.
  commitUpdate(stored, row, password) {
    const { id } = row;
    if (password !== undefined)
      this.passwords.write(id, row.credentialRevision, password);
    try {
      this.save(this.rows().map((item) => (item.id === id ? row : item)));
    } catch (error) {
      // The committed password stays: drop only the new revision and its marker.
      if (password !== undefined) {
        fs.rmSync(this.passwords.file(id, row.credentialRevision), { force: true });
        this.passwords.settle(id);
      }
      throw error;
    }
    if (password !== undefined) {
      this.passwords.settle(id);
      this.passwords.removeOthers(id, row.credentialRevision);
    }
  }

  async remove(id, principal) {
    return this.inTurn(() => this.removeAccount(id, principal));
  }

  async removeAccount(id, principal) {
    this.row(id);
    this.onRemoved?.(id);
    if (this.passwordBackend.mode === "vault") {
      await removeMailAccount(this, id);
      this.record("mail.deleted", id, principal, {});
      return;
    }
    // Pending before the commit: if removing the directory fails below, startup finds
    // a pending directory without a catalog row and removes it.
    if (fs.existsSync(this.passwords.hostDirectory(id))) this.passwords.markPending(id);
    try {
      this.save(this.rows().filter((item) => item.id !== id));
    } catch (error) {
      this.passwords.settle(id);
      throw error;
    }
    // Never throws, so the cached text goes even if the password removal fails.
    this.textCache.removeAccount(id);
    this.passwords.removeHost(id);
    this.record("mail.deleted", id, principal, {});
  }

  /**
   * The connection fields and secret of an account, in-process only: the password of a
   * file, or the relay credential of a password in the vault.
   */
  credentials(id) {
    const row = this.row(id);
    return { account: connection(row), secret: this.secret(row) };
  }

  secret(row) {
    const revision = row.credentialRevision;
    // An agent is told MAIL_AUTH_FAILED (do not retry; tell the owner), not CONFLICT.
    if (!revision)
      throw Object.assign(problem(serverMessages.mail.passwordUnavailable, 409), {
        key: "mailAuthFailed",
      });
    if (this.passwordStorage(row) !== "vault")
      return this.passwords.read(row.id, revision);
    if (!this.passwordBackend.socket) throw mailVaultUnreachable();
    return relayCredential(this.passwordBackend.socket, row.id, revision);
  }

  options() {
    return this.tlsCa === undefined ? {} : { ca: this.tlsCa };
  }

  async test(id, principal) {
    const { account, secret } = this.credentials(id);
    const result = await this.connect.testMailAccount(account, secret, this.options());
    const lastTest = {
      at: new Date().toISOString(),
      imap: resultCode(result.imap),
      smtp: resultCode(result.smtp),
    };
    // A concurrent removal must not bring the account back.
    const rows = this.rows();
    if (rows.some((row) => row.id === id)) {
      this.save(rows.map((row) => (row.id === id ? { ...row, lastTest } : row)));
      this.record(
        "mail.tested",
        id,
        principal,
        { imap: lastTest.imap, smtp: lastTest.smtp },
        result.imap?.ok && result.smtp?.ok ? "success" : "failure",
      );
    }
    return result;
  }

  /** Tests unsaved fields; with `accountId` they change that account and may reuse
   * its password, but only against the same servers (and, in the vault, the same user
   * names). A typed password is tried by this process; a saved one as `secret` passes.
   * Nothing is stored or audited. */
  async testInput(input) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw problem(serverMessages.mail.invalidAccount);
    const { accountId, ...raw } = input;
    const existing = accountId === undefined ? undefined : this.row(accountId);
    // The name only labels a saved account; a test needs none.
    const fields = accountInput(
      existing || raw.name !== undefined ? raw : { ...raw, name: "test" },
      existing ? this.inputOptions(existing) : { requirePassword: true },
    );
    const secret = fields.password ?? this.secret(existing);
    return this.connect.testMailAccount(connection(fields), secret, this.options());
  }

  async withImap(id, fn) {
    const { account, secret } = this.credentials(id);
    return this.connect.withImap(account, secret, fn, this.options());
  }

  async sendRaw(id, { envelope, raw }) {
    const { account, secret } = this.credentials(id);
    return this.connect.smtpSend(account, secret, { envelope, raw }, this.options());
  }

  // The change is committed: a failing audit must not undo it, so it is logged with
  // its code only.
  record(action, id, principal, details, outcome = "success") {
    try {
      this.audit?.append({
        action,
        resourceType: "mail",
        resourceId: id,
        source: "user",
        outcome,
        ...auditActor(principal),
        details: { kind: "account", ...details },
      });
    } catch (error) {
      console.error("Mail audit failed:", error?.code || "error");
    }
  }
}

const mailboxIdentity = ({ imap }) =>
  JSON.stringify([imap?.host, imap?.port, imap?.security, imap?.username]);

function connection({ address, imap, smtp, allowPlaintext }) {
  return { address, imap: { ...imap }, smtp: { ...smtp }, allowPlaintext };
}
