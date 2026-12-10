import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { privateDirectory, problem, readJSON, writePrivate } from "../../lib/storage.js";
import { SshPasswordStore } from "../ssh/ssh-password-store.js";
import { readEnrollment } from "../ssh/vault-enrollment.js";
import { accountInput, accountRowKeys } from "./mail-account-fields.js";

/**
 * Email accounts in backups (docs/backups.md): the accounts and their passwords travel
 * only in the passphrase-sealed credentials capsule; ordinary backups hold nothing of
 * `mail/`. Restored accounts keep their ids, so agent grants match them again.
 */
export const mailAccountsMember = "mail/accounts.json";
export const mailAccountsOmission =
  "Email accounts and passwords (only in backups with a passphrase, then encrypted)";
/** Named when the account list itself cannot be read: never left out silently. */
export const mailCatalogUnreadableOmission =
  "Email accounts (their list could not be read)";
/** Accounts a restore left for the first start to add to the mail catalog. */
export const mailRestoreFile = "mail-restore.json";

const identifier = /^[0-9a-f-]{36}$/;
const rowKeys = new Set(accountRowKeys);

// The catalog's rows; `unreadable` when the file exists but is no version 1 catalog.
function catalogState(dataDir) {
  let catalog;
  try {
    catalog = readJSON(path.join(dataDir, mailAccountsMember), null);
  } catch {
    return { rows: [], unreadable: true };
  }
  if (catalog === null) return { rows: [], unreadable: false };
  if (catalog?.version !== 1 || !Array.isArray(catalog.accounts))
    return { rows: [], unreadable: true };
  return {
    rows: catalog.accounts.filter((row) => row && typeof row === "object"),
    unreadable: false,
  };
}
const accountRows = (dataDir) => catalogState(dataDir).rows;

/** Whether the account list of this data folder cannot be read. */
export const mailCatalogUnreadable = (dataDir) => catalogState(dataDir).unreadable;

/**
 * Whether this data folder holds email accounts. An account list that cannot be read
 * counts as present, so a backup never leaves the accounts out silently.
 */
export function mailAccountsPresent(dataDir) {
  const { rows, unreadable } = catalogState(dataDir);
  return unreadable || rows.length > 0;
}

/** The omission of an account whose password could not be read; names only its label. */
export const unreadableMailAccountOmission = (name) =>
  `Email account "${name}" (its password could not be read)`;

/**
 * The accounts of the published catalog with their current passwords, and the
 * omissions of accounts whose password could not be read; null without any account.
 * An account list that cannot be read seals nothing and is named as omitted. An account
 * without a saved password, or in vault mode one without a password file (its password
 * is in the key vault, which never hands it out), goes to `accountsWithoutPassword`
 * with `credentialRevision: null` and asks for its password after a restore. A file
 * that exists is read in both modes.
 */
export function captureMailAccounts(
  dataDir,
  { vault = readEnrollment({ dataDir }) !== null } = {},
) {
  const { rows, unreadable } = catalogState(dataDir);
  if (unreadable)
    return {
      accounts: [],
      passwords: {},
      accountsWithoutPassword: [],
      omissions: [mailCatalogUnreadableOmission],
    };
  if (!rows.length) return null;
  const store = new SshPasswordStore({ root: path.join(dataDir, "mail") });
  const noFile = (row) => {
    try {
      fs.lstatSync(store.file(row.id, row.credentialRevision));
      return false;
    } catch (error) {
      return error.code === "ENOENT";
    }
  };
  // The password; undefined when the account has none to carry, null when unreadable.
  const read = (row) => {
    if (row.credentialRevision === null) return undefined;
    try {
      return store.read(row.id, row.credentialRevision);
    } catch {
      return vault && noFile(row) ? undefined : null;
    }
  };
  const accounts = [];
  const passwords = Object.create(null);
  const accountsWithoutPassword = [];
  const omissions = [];
  for (let row of rows) {
    let password = read(row);
    if (typeof password !== "string" && row.credentialRevision !== null) {
      // A password change between the catalog and the password read (a missing file
      // too, in vault mode): read both again.
      row = accountRows(dataDir).find((next) => next.id === row.id);
      if (!row) continue;
      password = read(row);
    }
    if (password === null) {
      omissions.push(unreadableMailAccountOmission(row.name));
      continue;
    }
    if (password === undefined) {
      accountsWithoutPassword.push({ ...row, credentialRevision: null });
      continue;
    }
    passwords[row.id] = password;
    accounts.push(row);
  }
  return { accounts, passwords: { ...passwords }, accountsWithoutPassword, omissions };
}

/**
 * The capsule member of a capture, or null when it holds no account. `accounts` and
 * `passwords` keep the meaning older releases read (every row has a revision and a
 * password); accounts without a password travel in `accountsWithoutPassword`, which
 * older releases ignore. The field is left out when empty.
 */
export function mailAccountsCapsule(captured) {
  const without = captured?.accountsWithoutPassword ?? [];
  if (!captured?.accounts.length && !without.length) return null;
  return {
    version: 1,
    accounts: captured.accounts,
    passwords: captured.passwords,
    ...(without.length && { accountsWithoutPassword: without }),
  };
}

const timestamp = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

const validRevision = (value) => typeof value === "string" && identifier.test(value);

// A row the server would refuse at its start fails the restore instead. A row of
// `accounts` has a revision and a password entry; a row of `accountsWithoutPassword`
// has `credentialRevision: null`, no password entry, and asks for its password.
function restoredRow(row, passwords, withPassword) {
  if (
    !row ||
    typeof row !== "object" ||
    Array.isArray(row) ||
    Object.keys(row).some((key) => !rowKeys.has(key)) ||
    typeof row.id !== "string" ||
    !identifier.test(row.id) ||
    !(withPassword
      ? validRevision(row.credentialRevision)
      : row.credentialRevision === null) ||
    !timestamp(row.createdAt) ||
    !timestamp(row.updatedAt) ||
    Object.hasOwn(passwords, row.id) !== withPassword
  )
    throw new Error("invalid");
  const { password: _checked, ...fields } = accountInput(
    {
      name: row.name,
      address: row.address,
      displayName: row.displayName,
      preset: row.preset,
      imap: row.imap,
      smtp: row.smtp,
      allowPlaintext: row.allowPlaintext,
      saveSent: row.saveSent,
      ...(withPassword && { password: passwords[row.id] }),
    },
    { requirePassword: withPassword },
  );
  return {
    id: row.id,
    ...fields,
    credentialRevision: withPassword ? row.credentialRevision : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    // The restored host has not tested the account yet.
    lastTest: null,
  };
}

/**
 * Prepares the sealed email accounts of a restore `stage` for the first start: removes
 * the capsule member, writes the passwords to the stage's password store (pending until
 * the import) and the accounts to `mail/mail-restore.json`; an account that travelled
 * without its password asks for it. Every row is checked before anything is written.
 * Returns null when the backup held no email accounts.
 */
export function restoreMailAccounts(stage) {
  const file = path.join(stage, mailAccountsMember);
  if (!fs.existsSync(file)) return null;
  let value;
  try {
    value = readJSON(file, null);
  } catch {
    value = null;
  } finally {
    fs.rmSync(file, { force: true });
  }
  let rows, passwords;
  try {
    const without = value?.accountsWithoutPassword ?? [];
    if (value?.version !== 1 || !Array.isArray(value.accounts) || !Array.isArray(without))
      throw new Error("invalid");
    passwords =
      value.passwords && typeof value.passwords === "object" ? value.passwords : {};
    rows = [
      ...value.accounts.map((row) => restoredRow(row, passwords, true)),
      ...without.map((row) => restoredRow(row, passwords, false)),
    ];
    const ids = new Set(rows.map((row) => row.id));
    // Every password belongs to one of the accounts.
    if (ids.size !== rows.length || Object.keys(passwords).some((id) => !ids.has(id)))
      throw new Error("invalid");
  } catch {
    throw problem(serverMessages.backups.unexpectedComponent);
  }
  const root = privateDirectory(path.join(stage, "mail"));
  const store = new SshPasswordStore({ root });
  // Each password stays pending until the first start adds its account to the catalog.
  for (const row of rows)
    if (row.credentialRevision !== null)
      store.write(row.id, row.credentialRevision, passwords[row.id]);
  writePrivate(path.join(root, mailRestoreFile), { version: 1, accounts: rows });
  return { restored: rows.length };
}

/**
 * The catalog `current` with the accounts of a restore file added, or null when the
 * file adds none. Accounts whose id the catalog already has are left out, so an
 * existing account is never overwritten and an interrupted import can run again.
 */
export function mergeRestoredMailAccounts(file, current) {
  let value;
  try {
    value = readJSON(file, null);
  } catch {
    return null;
  }
  if (!Array.isArray(value?.accounts)) return null;
  const ids = new Set(current.accounts.map((row) => row.id));
  const added = [];
  for (const row of value.accounts) {
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.id !== "string" ||
      !identifier.test(row.id) ||
      !(validRevision(row.credentialRevision) || row.credentialRevision === null) ||
      ids.has(row.id)
    )
      continue;
    ids.add(row.id);
    added.push(row);
  }
  return added.length ? { ...current, accounts: [...current.accounts, ...added] } : null;
}
