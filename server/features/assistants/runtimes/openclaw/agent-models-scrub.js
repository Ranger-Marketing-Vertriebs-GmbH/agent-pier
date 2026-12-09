// OpenClaw writes each agent's `<state>/agents/<id>/agent/models.json` in merge mode and
// keeps every provider entry already in it, with its key (2026.11.13,
// mergeWithExistingProviderSecrets). AgentPier's providers there (`ap-*`, and `deepgram`
// for voice notes) are copies of openclaw.json's; in vault mode a start removes them
// while the Gateway is stopped, so a key compiled by an earlier start does not outlive
// its move into the key vault. OpenClaw writes the current ones again from openclaw.json
// at its next start.
import fs from "node:fs";
import path from "node:path";
import { writePrivateText } from "../../../../lib/storage.js";

const isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function realFolders(folder) {
  try {
    return fs
      .readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(folder, entry.name));
  } catch {
    return [];
  }
}

// A real folder (no link), or false.
function realFolder(folder) {
  try {
    return fs.lstatSync(folder).isDirectory();
  } catch {
    return false;
  }
}

// Whether the file was rewritten; a link, an unreadable or non-JSON file stays. A write
// that fails throws (the caller counts it and leaves the file as it is).
function scrubFile(file) {
  let parsed;
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (!isRecord(parsed) || !isRecord(parsed.providers)) return false;
  const keys = Object.keys(parsed.providers).filter(
    (key) => key.startsWith("ap-") || key === "deepgram",
  );
  if (!keys.length) return false;
  for (const key of keys) delete parsed.providers[key];
  writePrivateText(file, `${JSON.stringify(parsed, null, 2)}\n`);
  return true;
}

/**
 * Drops every `ap-*` provider and `deepgram` from each agent's models.json; the files
 * rewritten. A file that cannot be rewritten (a read-only folder, a full disk) is left
 * as it is and the others are still cleaned, so the Gateway starts; one warning per run
 * names how many were left and their error codes, never a path, an agent or a key.
 */
export function scrubAgentModelFiles(stateDir, { warn = console.warn } = {}) {
  let rewritten = 0;
  const failed = [];
  for (const agent of realFolders(path.join(stateDir, "agents"))) {
    const folder = path.join(agent, "agent");
    if (!realFolder(folder)) continue;
    try {
      if (scrubFile(path.join(folder, "models.json"))) rewritten += 1;
    } catch (error) {
      // An fs error code only (EACCES, ENOSPC): no message, which names the path.
      const code = error?.code;
      failed.push(
        typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? code : "unknown",
      );
    }
  }
  if (failed.length)
    warn(
      `Agent model files left with earlier providers: ${failed.length} (${[...new Set(failed)].sort().join(", ")}).`,
    );
  return rewritten;
}
