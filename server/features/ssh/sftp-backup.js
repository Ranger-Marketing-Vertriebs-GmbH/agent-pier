import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { nameValue, problem, readJSON, writePrivate } from "../../lib/storage.js";
import { publicKeyValue } from "./ssh-keys.js";
import { hostTuple } from "./ssh-management-records.js";
import { remoteRootValue } from "./sftp-host-fields.js";
import { SshPasswordStore, passwordValue } from "./ssh-password-store.js";
import { readEnrollment } from "./vault-enrollment.js";

/**
 * SFTP hosts in backups (docs/backups.md): password hosts travel only in the
 * passphrase-sealed credentials capsule, with their passwords; ordinary backups leave
 * them out. Key hosts are left out like SSH hosts and keys. In vault mode a password the
 * vault holds cannot be read: its host travels without it, still naming its revision,
 * and the restored instance's start decides whether its vault still holds that revision
 * (vault-password-removals.js) or the host asks for its password again.
 */
export const sftpHostsMember = "ssh/sftp-hosts.json";
export const sftpHostsOmission =
  "SFTP hosts and passwords (only in backups with a passphrase, then encrypted)";
/** Hosts a restore left for the first start to add to the SSH catalog. */
export const sftpRestoreFile = "sftp-restore.json";

const identifier = /^[0-9a-f-]{36}$/;
const fields = [
  "id",
  "name",
  "host",
  "port",
  "username",
  "keyId",
  "hostKey",
  "hostFingerprint",
  "createdAt",
  "projectId",
  "trustSource",
  "type",
  "auth",
  "remoteRoot",
  "credentialRevision",
];

function passwordHosts(dataDir) {
  let catalog;
  try {
    catalog = readJSON(path.join(dataDir, "ssh", "catalog.json"), null);
  } catch {
    return [];
  }
  return Array.isArray(catalog?.sftpHosts)
    ? catalog.sftpHosts.filter((row) => row?.type === "sftp" && row.auth === "password")
    : [];
}

/** Whether this data folder holds SFTP hosts that sign in with a password. */
export const sftpHostsPresent = (dataDir) => passwordHosts(dataDir).length > 0;

/** The omission of a host whose password could not be read; names only its label. */
export const unreadableSftpHostOmission = (name) =>
  `SFTP host "${name}" (its password could not be read)`;

/**
 * The password SFTP hosts of the published catalog with their current passwords, and
 * the omissions of hosts whose password could not be read; null without any host. In
 * vault mode a host without a password file (its password is in the vault, or it has
 * none) is kept without a password entry and without an omission; a password file that
 * exists but cannot be read is an omission in both modes.
 */
export function captureSftpHosts(
  dataDir,
  { vault = readEnrollment({ dataDir }) !== null } = {},
) {
  const rows = passwordHosts(dataDir);
  if (!rows.length) return null;
  const store = new SshPasswordStore({ root: path.join(dataDir, "ssh") });
  const read = (row) => {
    try {
      return store.read(row.id, row.credentialRevision);
    } catch {
      return null;
    }
  };
  // A password file that exists but cannot be read was not moved into the vault.
  const unreadableFile = (row) => {
    try {
      return fs.existsSync(store.file(row.id, row.credentialRevision));
    } catch {
      return false;
    }
  };
  const hosts = [];
  const passwords = Object.create(null);
  const omissions = [];
  for (let row of rows) {
    let password = read(row);
    if (password === null) {
      // A password change between the catalog and the password read: read both again.
      row = passwordHosts(dataDir).find((next) => next.id === row.id);
      if (!row) continue;
      password = read(row);
    }
    if (password === null && (!vault || unreadableFile(row))) {
      omissions.push(unreadableSftpHostOmission(row.name));
      continue;
    }
    if (password !== null) passwords[row.id] = password;
    hosts.push(row);
  }
  return { hosts, passwords: { ...passwords }, omissions };
}

// A row the server would refuse at its start fails the restore instead. A row without
// a password (vault mode) may name a revision or none; one without a revision never
// carries a password.
function restoredRow(row, passwords) {
  const password = Object.hasOwn(passwords, row?.id) ? passwords[row.id] : undefined;
  if (
    !row ||
    typeof row !== "object" ||
    typeof row.id !== "string" ||
    !identifier.test(row.id) ||
    row.type !== "sftp" ||
    row.auth !== "password" ||
    (row.keyId !== null && row.keyId !== undefined) ||
    (row.credentialRevision === null
      ? password !== undefined
      : typeof row.credentialRevision !== "string" ||
        !identifier.test(row.credentialRevision)) ||
    (row.projectId !== null && typeof row.projectId !== "string")
  )
    throw new Error("invalid");
  if (password !== undefined) passwordValue(password);
  nameValue(row.name);
  publicKeyValue(row.hostKey);
  remoteRootValue(row.remoteRoot);
  hostTuple(row);
  return Object.fromEntries(
    fields.filter((name) => row[name] !== undefined).map((name) => [name, row[name]]),
  );
}

/**
 * Prepares the sealed SFTP hosts of a restore `stage` for the first start: removes the
 * capsule member, maps each host's project through `projectMappings` (an unmapped
 * project leaves the host without one; those are counted as `withoutProject`), writes the
 * passwords the backup holds to the stage's password store and the hosts to
 * `ssh/sftp-restore.json`.
 * Returns null when the backup held no SFTP hosts.
 */
export function restoreSftpHosts(stage, projectMappings = []) {
  const file = path.join(stage, sftpHostsMember);
  if (!fs.existsSync(file)) return null;
  let value;
  try {
    value = readJSON(file, null);
  } catch {
    value = null;
  } finally {
    fs.rmSync(file, { force: true });
  }
  const passwords =
    value?.passwords && typeof value.passwords === "object" ? value.passwords : {};
  let hosts;
  try {
    if (value?.version !== 1 || !Array.isArray(value.hosts)) throw new Error("invalid");
    hosts = value.hosts.map((row) => restoredRow(row, passwords));
    // The first start would drop a second host at the same address.
    for (const key of [(row) => row.id, hostTuple])
      if (new Set(hosts.map(key)).size !== hosts.length) throw new Error("invalid");
  } catch {
    throw problem(serverMessages.backups.unexpectedComponent);
  }
  let withoutProject = 0;
  const mapped = hosts.map((row) => {
    if (row.projectId === null || row.projectId === undefined)
      return { ...row, projectId: null };
    const mapping = projectMappings.find((entry) => entry.from === row.projectId);
    if (!mapping) withoutProject++;
    return { ...row, projectId: mapping ? mapping.to : null };
  });
  const root = path.join(stage, "ssh");
  const store = new SshPasswordStore({ root });
  // Each password stays pending until the first start adds its host to the catalog.
  for (const row of mapped)
    if (Object.hasOwn(passwords, row.id))
      store.write(row.id, row.credentialRevision, passwords[row.id]);
  writePrivate(path.join(root, sftpRestoreFile), { version: 1, hosts: mapped });
  return { restored: mapped.length, withoutProject };
}

function tupleOf(row) {
  try {
    return hostTuple(row);
  } catch {
    return null;
  }
}

function hasPasswordFile(passwords, row) {
  try {
    return fs.existsSync(passwords.file(row.id, row.credentialRevision));
  } catch {
    return false;
  }
}

/**
 * The catalog `current` with the hosts of a restore file added, or null when the file
 * holds none. Hosts whose id or address the catalog already has are left out, so an
 * interrupted import can run again. A password host that names a revision without a
 * password file came from a vault-mode backup: it is queued for the start's
 * reconciliation with `restoredRevision`, which keeps the revision when the vault holds
 * it and otherwise leaves the host without a password. Queued entries are kept.
 */
export function mergeRestoredSftpHosts(file, current) {
  let value;
  try {
    value = readJSON(file, null);
  } catch {
    return null;
  }
  if (!Array.isArray(value?.hosts)) return null;
  const rows = [...current.keys, ...current.hosts, ...current.sftpHosts];
  const ids = new Set(rows.map((row) => row.id));
  const tuples = new Set(
    [...current.hosts, ...current.sftpHosts].map(tupleOf).filter(Boolean),
  );
  const added = [];
  for (const row of value.hosts) {
    const tuple = tupleOf(row);
    if (
      !tuple ||
      row.type !== "sftp" ||
      !identifier.test(row.id) ||
      ids.has(row.id) ||
      tuples.has(tuple)
    )
      continue;
    ids.add(row.id);
    tuples.add(tuple);
    added.push(row);
  }
  if (!added.length) return null;
  const passwords = new SshPasswordStore({ root: path.dirname(file) });
  let removals = current.passwordRemovals ?? [];
  for (const row of added) {
    if (
      row.auth !== "password" ||
      !row.credentialRevision ||
      hasPasswordFile(passwords, row)
    )
      continue;
    const entry = { accessId: row.id, restoredRevision: row.credentialRevision };
    removals = removals.some((item) => item.accessId === row.id)
      ? removals.map((item) => (item.accessId === row.id ? { ...item, ...entry } : item))
      : [...removals, entry];
  }
  return {
    ...current,
    sftpHosts: [...current.sftpHosts, ...added],
    ...(removals.length ? { passwordRemovals: removals } : {}),
  };
}
