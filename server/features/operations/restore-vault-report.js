// What a restored data directory holds without its secret: the logins a vault-mode
// backup carried only as a reference to the key vault (or, for email accounts and SFTP
// hosts, without their password), by kind and by name, never a secret. The scan reads
// the restore stage after every component is in place, files and SQLite stores
// read-only; a kind whose store cannot be read is named in `unchecked` instead of
// failing the restore. The restore cannot know where the folder will start, so the
// report says where such a secret is (docs/backups.md#tokens-in-the-key-vault).
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readSecretFile } from "../providers/provider-connections.js";
import { SshPasswordStore } from "../ssh/ssh-password-store.js";
import { HEADER_MARKER_PREFIX } from "../mcp-servers/mcp-header-markers.js";
import { mailRestoreFile } from "../mail/mail-backup.js";
import { sftpRestoreFile } from "../ssh/sftp-backup.js";

/** Kinds of secret that never travel in a backup, in either mode. */
export const SECRETS_NEVER_IN_BACKUP = Object.freeze(["mcpOAuthLogins", "speechKeys"]);

const label = (value) =>
  typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 100) : "";

const named = (rows) =>
  [...new Set(rows.map(label).filter(Boolean))].sort((a, b) => a.localeCompare(b));

// A JSON file of the stage; `fallback` when it is missing.
function json(file, fallback) {
  const value = readSecretFile(file, fallback);
  if (value === fallback) return value;
  if (!value || typeof value !== "object") throw new Error("invalid");
  return value;
}

const list = (value) => {
  if (!Array.isArray(value)) throw new Error("invalid");
  return value.filter((row) => row && typeof row === "object");
};

const identifier = /^[A-Za-z0-9_-]+$/;
// Whether the secret file `<folder>/<id><suffix>` holds vault references only.
const holdsRefs = (folder, id, suffix = ".json") =>
  typeof id === "string" &&
  identifier.test(id) &&
  Boolean(json(`${path.join(folder, id)}${suffix}`, null)?.vaultRefs);

// Rows of `sql` from the SQLite store `file`, opened read-only; none when the store or
// one of `tables` is missing.
function rows(file, tables, sql, ...params) {
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const present = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((row) => row.name),
    );
    if (!tables.every((table) => present.has(table))) return [];
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

// `@username` of a bot row's JSON body, or its id.
function botName(row) {
  let body = null;
  try {
    body = JSON.parse(row.body);
  } catch {}
  return typeof body?.username === "string" ? `@${body.username}` : String(row.id);
}

const scanners = {
  // Accounts that travelled without a password name no revision (mail-backup.js).
  mailAccounts(stage) {
    const value = json(path.join(stage, "mail", mailRestoreFile), { accounts: [] });
    return list(value.accounts)
      .filter((row) => row.credentialRevision === null)
      .map((row) => row.name);
  },
  // A host naming a revision without a password file: its password is in the vault.
  sftpHosts(stage) {
    const root = path.join(stage, "ssh");
    const value = json(path.join(root, sftpRestoreFile), { hosts: [] });
    const store = new SshPasswordStore({ root });
    return list(value.hosts)
      .filter(
        (row) =>
          typeof row.credentialRevision === "string" &&
          !fs.existsSync(store.file(row.id, row.credentialRevision)),
      )
      .map((row) => row.name);
  },
  providerConnections(stage) {
    return list(json(path.join(stage, "provider-connections.json"), []))
      .filter((row) => holdsRefs(path.join(stage, "provider-connection-secrets"), row.id))
      .map((row) => row.name);
  },
  accounts(stage) {
    return list(json(path.join(stage, "accounts.json"), []))
      .filter(
        (row) =>
          !row.internal &&
          holdsRefs(path.join(stage, "profiles"), row.id, `${path.sep}secret.json`),
      )
      .map((row) => row.name);
  },
  githubConnections(stage) {
    const value = json(path.join(stage, "repositories.json"), { credentials: [] });
    return list(value.credentials ?? [])
      .filter((row) => holdsRefs(path.join(stage, "repository-secrets"), row.id))
      .map((row) => row.name);
  },
  telegramChannels(stage) {
    return rows(
      path.join(stage, "assistants", "channels.sqlite"),
      ["channels", "channel_vault_refs"],
      "SELECT c.id, c.body FROM channels c JOIN channel_vault_refs r ON r.id=c.id",
    ).map(botName);
  },
  agentBots(stage) {
    return rows(
      path.join(stage, "assistants", "channels.sqlite"),
      ["native_telegram", "native_telegram_vault_refs"],
      "SELECT n.assistant_id AS id, n.body FROM native_telegram n JOIN native_telegram_vault_refs r ON r.assistant_id=n.assistant_id",
    ).map(botName);
  },
  braveKey(stage) {
    return rows(
      path.join(stage, "assistants", "web-search.sqlite"),
      ["brave_vault_ref"],
      "SELECT 1 FROM brave_vault_ref",
    ).length
      ? ["Brave Search"]
      : [];
  },
  // The sealed header rows are back in the store once restoreMcpServers ran.
  mcpHeaders(stage) {
    return rows(
      path.join(stage, "mcp-servers", "servers.sqlite"),
      ["servers", "server_secrets"],
      "SELECT DISTINCT s.name FROM servers s JOIN server_secrets x ON x.server_id=s.id WHERE x.kind='header' AND substr(x.value,1,?)=?",
      HEADER_MARKER_PREFIX.length,
      HEADER_MARKER_PREFIX,
    ).map((row) => row.name);
  },
};

export const SECRET_KINDS = Object.freeze(Object.keys(scanners));

/**
 * `{ <kind>: [names] , unchecked?: [kinds] }` for the kinds of `stage` that came back
 * without their secret; only kinds with entries appear, and `{}` when none did.
 */
export function secretsElsewhere(stage) {
  const found = {};
  const unchecked = [];
  for (const [kind, scan] of Object.entries(scanners)) {
    let names;
    try {
      names = named(scan(stage));
    } catch {
      unchecked.push(kind);
      continue;
    }
    if (names.length) found[kind] = names;
  }
  if (unchecked.length) found.unchecked = unchecked;
  return found;
}
