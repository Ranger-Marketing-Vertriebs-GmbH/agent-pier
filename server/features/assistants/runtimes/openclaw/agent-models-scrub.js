// OpenClaw writes each agent's `<state>/agents/<id>/agent/models.json` in merge mode and
// keeps every provider entry already in it, with its key (2026.11.13,
// mergeWithExistingProviderSecrets). AgentPier's providers there (`ap-*`) are copies of
// openclaw.json's; in vault mode a start removes them while the Gateway is stopped, so a
// key compiled by an earlier start does not outlive its move into the key vault. OpenClaw
// writes the current ones again from openclaw.json at its next start.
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

// Whether the file was rewritten; a link, an unreadable or non-JSON file stays.
function scrubFile(file) {
  let parsed;
  try {
    if (!fs.lstatSync(file).isFile()) return false;
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (!isRecord(parsed) || !isRecord(parsed.providers)) return false;
  const keys = Object.keys(parsed.providers).filter((key) => key.startsWith("ap-"));
  if (!keys.length) return false;
  for (const key of keys) delete parsed.providers[key];
  writePrivateText(file, `${JSON.stringify(parsed, null, 2)}\n`);
  return true;
}

/** Drops every `ap-*` provider from each agent's models.json; the files rewritten. */
export function scrubAgentModelFiles(stateDir) {
  let rewritten = 0;
  for (const agent of realFolders(path.join(stateDir, "agents")))
    if (scrubFile(path.join(agent, "agent", "models.json"))) rewritten += 1;
  return rewritten;
}
