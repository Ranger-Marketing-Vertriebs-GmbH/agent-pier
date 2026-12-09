// The HTTP tokens of `vault.mjs export`: the instance's token records are read from the
// vault's state folder as root (no link followed) and written back as the instance user
// to <data>/vault-export/http-tokens/<ref>.json, the files the server takes in at its
// next start in file mode (takeInExportedTokens in vault-token-move.js: a regular file
// of the server's user without group or other bits, holding a valid record of its ref).
// An oauth record (an MCP server's login) is written as the vault stores it: record
// version 2 with both tokens and without the fixed placement.
// No token reaches the output, an error or a log.
import path from "node:path";
import {
  OAUTH_KIND,
  OAUTH_RECORD_VERSION,
  validRef,
} from "../server/features/ssh/vault-token-wire.js";
import { parseTokenRecord } from "../vault/token-files.mjs";
import {
  lstatOrNull,
  ownFolder,
  readPlain,
  stamp,
  writeSecret,
} from "./vault-export-passwords.mjs";

const recordName = /^(.+)\.json$/;

/**
 * The instance's token records (tokens/<ref>.json below `keyFolder`), sorted by ref.
 * No link is followed; anything in the folder that is not a usable record (leftover
 * temp files of an interrupted write aside) stops the export, because the folder is
 * deleted afterwards.
 */
export function readVaultTokens(fsImpl, keyFolder) {
  const root = path.join(keyFolder, "tokens");
  const stat = lstatOrNull(fsImpl, root);
  if (!stat) return [];
  if (!stat.isDirectory())
    throw new Error(`${root} is not a directory; no token is read through it.`);
  const records = [];
  for (const name of fsImpl.readdirSync(root).sort()) {
    if (name.startsWith(".tmp-")) continue;
    const file = path.join(root, name);
    const ref = recordName.exec(name)?.[1];
    let record = null;
    try {
      if (validRef(ref)) record = parseTokenRecord(readPlain(fsImpl, file, "utf8"), ref);
    } catch {
      // Reported below.
    }
    if (!record) throw new Error(`${file} is not a vault token record.`);
    records.push(record);
  }
  return records.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

// The file text of one record: version 2 for kind oauth (as the vault stores it),
// version 1 with the binding and secret for every other kind.
function exportText(record) {
  if (record.kind === OAUTH_KIND) {
    const { placement: _placement, ...rest } = record;
    return JSON.stringify({ version: OAUTH_RECORD_VERSION, ...rest });
  }
  const { ref, kind, origin, placement, secret } = record;
  return JSON.stringify({ version: 1, ref, kind, origin, placement, secret });
}

/**
 * Runs inside `asUser`. Writes each record to <real>/vault-export/http-tokens/<ref>.json
 * (0600, the owner's, both folders 0700 and the owner's). Answers
 * { written: [{ ref, kind, file, aside }] }: `aside` is null, "kept" for an identical
 * file, or the path a different file that was there was moved to.
 */
export function writeVaultTokens(options, { real, owner, records }) {
  const { fs: fsImpl } = options;
  const written = [];
  for (const record of records) {
    const { ref, kind } = record;
    const folder = ownFolder(fsImpl, real, ["vault-export", "http-tokens"], owner, 0);
    const file = path.join(folder, `${ref}.json`);
    const text = exportText(record);
    const aside = writeSecret(fsImpl, file, Buffer.from(`${text}\n`), owner, () =>
      path.join(folder, `${ref}.json.before-export-${stamp()}`),
    );
    written.push({ ref, kind, file, aside });
  }
  return { written };
}

/** The export's lines about HTTP tokens: count, kinds, refs and paths, never a token. */
export function tokenLines({ written }) {
  const lines = [`Exported ${written.length} HTTP token(s).`];
  for (const { ref, kind, file, aside } of written) {
    lines.push(`  ${kind} token ${ref}: ${file}`);
    if (aside && aside !== "kept")
      lines.push(`    the different file that was there is kept as ${aside}`);
  }
  if (written.length)
    lines.push(
      "Start AgentPier once: it takes these files in and deletes them. Files it leaves name no saved connection; delete them once they are not needed (they hold the token in plain text).",
    );
  return lines;
}
