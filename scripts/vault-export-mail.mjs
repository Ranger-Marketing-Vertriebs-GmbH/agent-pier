// The email passwords of `vault.mjs export`: the instance's mail records are read from
// the vault's key folder as root (no link followed) and written back as the instance
// user, each to the file the server's file backend reads
// (<data>/mail/passwords/<accountId>/<revision>, as MailAccountStore keeps it through
// SshPasswordStore). Only the catalog's current revision of an account is written
// there; other revisions of known accounts are dropped with the vault's state (they
// exist only between a password change and its clean-up); an account whose current
// revision is held nowhere is reported as missing. Records of accounts the
// catalog does not know go to mail/vault-export-orphans as JSON, where nothing reads
// them. No password reaches the output, an error or a log.
import path from "node:path";
import { parseMailRecord } from "../vault/mail-files.mjs";
import {
  lstatOrNull,
  ownFolder,
  readPlain,
  stamp,
  writeSecret,
} from "./vault-export-passwords.mjs";

const identifier = /^[0-9a-f-]{36}$/;
const recordName = /^([0-9a-f-]{36})\.json$/;
const validId = (value) => typeof value === "string" && identifier.test(value);

/**
 * The instance's mail records (mail/<accountId>/<revision>.json below `keyFolder`),
 * sorted. No link is followed; anything in the folder that is not a usable record
 * (leftover temp files of an interrupted write aside) stops the export, because the
 * folder is deleted afterwards.
 */
export function readVaultMail(fsImpl, keyFolder) {
  const root = path.join(keyFolder, "mail");
  const notRecord = (file) => new Error(`${file} is not a vault mail record.`);
  const stat = lstatOrNull(fsImpl, root);
  if (!stat) return [];
  if (!stat.isDirectory())
    throw new Error(`${root} is not a directory; no password is read through it.`);
  const records = [];
  for (const accountId of fsImpl.readdirSync(root).sort()) {
    const folder = path.join(root, accountId);
    if (!identifier.test(accountId) || !fsImpl.lstatSync(folder).isDirectory())
      throw notRecord(folder);
    for (const name of fsImpl.readdirSync(folder).sort()) {
      if (name.startsWith(".tmp-")) continue;
      const file = path.join(folder, name);
      const revision = recordName.exec(name)?.[1];
      let record = null;
      try {
        if (revision)
          record = parseMailRecord(readPlain(fsImpl, file, "utf8"), accountId, revision);
      } catch {
        // Reported below.
      }
      if (!record) throw notRecord(file);
      records.push(record);
    }
  }
  return records;
}

/**
 * The rows of `<real>/mail/accounts.json`, read as the instance user; none when the
 * file is missing or no version 1 catalog (every record then goes to the orphans).
 */
export function mailAccountRows(fsImpl, real) {
  try {
    const catalog = JSON.parse(
      fsImpl.readFileSync(path.join(real, "mail", "accounts.json"), "utf8"),
    );
    return catalog?.version === 1 && Array.isArray(catalog.accounts)
      ? catalog.accounts
      : [];
  } catch {
    return [];
  }
}

/**
 * Runs inside `asUser`. `rows` are the mail catalog's accounts. Answers
 * { written: [{ accountId, revision, file, aside }], orphans: [file], dropped: number,
 *   missing: [{ accountId, revision }] }: `aside` is null, "kept" for an identical file,
 * or the path the different file was moved to; `dropped` counts the other revisions of
 * known accounts; `missing` are accounts whose current revision is neither a record
 * nor a password file (accounts without a revision are not listed; their records go to
 * the orphans).
 */
export function writeVaultMail(options, { real, owner, records, rows }) {
  const { fs: fsImpl } = options;
  const current = new Map();
  for (const row of rows)
    if (row && validId(row.id))
      current.set(
        row.id,
        validId(row.credentialRevision) ? row.credentialRevision : null,
      );
  const orphanFile = (name) =>
    path.join(ownFolder(fsImpl, real, ["mail", "vault-export-orphans"], owner, 0), name);
  const result = { written: [], orphans: [], dropped: 0, missing: [] };
  for (const record of records) {
    const { accountId, revision, imap, smtp, imapUser, smtpUser, password } = record;
    // An account without a revision (restored without its password) keeps its records
    // aside too, as the SFTP export does.
    if (!current.has(accountId) || current.get(accountId) === null) {
      const text = JSON.stringify(
        { accountId, revision, imap, smtp, imapUser, smtpUser, password },
        null,
        2,
      );
      const file = orphanFile(`${accountId}.${revision}.json`);
      writeSecret(fsImpl, file, Buffer.from(`${text}\n`), owner, () =>
        orphanFile(`${accountId}.${revision}.json.before-export-${stamp()}`),
      );
      result.orphans.push(file);
      continue;
    }
    if (current.get(accountId) !== revision) {
      result.dropped += 1;
      continue;
    }
    const folder = ownFolder(fsImpl, real, ["mail", "passwords", accountId], owner, 0);
    const file = path.join(folder, revision);
    const aside = writeSecret(fsImpl, file, Buffer.from(password), owner, () =>
      orphanFile(`${accountId}.${revision}.before-export-${stamp()}`),
    );
    result.written.push({ accountId, revision, file, aside });
  }
  for (const [accountId, revision] of current) {
    if (revision === null) continue;
    const present =
      result.written.some((entry) => entry.accountId === accountId) ||
      lstatOrNull(fsImpl, path.join(real, "mail", "passwords", accountId, revision));
    if (!present) result.missing.push({ accountId, revision });
  }
  return result;
}

/** The export's lines about email passwords: counts, account ids and paths, no value. */
export function mailLines({ written, orphans, dropped, missing }) {
  const lines = [`Exported ${written.length} email password(s).`];
  for (const { accountId, file, aside } of written) {
    lines.push(`  password of email account ${accountId}: ${file}`);
    if (aside && aside !== "kept")
      lines.push(`    the different file that was there is kept as ${aside}`);
  }
  if (orphans.length)
    lines.push(
      "Email password records of accounts AgentPier does not know, or that have no saved password, were written to (they hold the password in plain text; delete them once they are not needed):",
      ...orphans.map((file) => `  ${file}`),
    );
  if (dropped)
    lines.push(
      `${dropped} email password record(s) AgentPier no longer uses (older revisions) were dropped.`,
    );
  for (const { accountId, revision } of missing)
    lines.push(
      `password missing: email account ${accountId} (revision ${revision}) is neither in the vault nor a file; enter its password again in AgentPier.`,
    );
  return lines;
}
