// The guard against a session reaching the SSH store or the vault: every place a
// session must not reach, and what of a launch or its files names one. Shared by the
// SSH launch guard (tests/unit/ssh-session-grants-guard.test.js) and the composed
// launch of the sandbox grant chain (tests/matrix/sandbox-grant-chain.test.js).
import fs from "node:fs";
import path from "node:path";
import { enrollmentFile } from "../../server/features/ssh/vault-enrollment.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../../server/features/ssh/vault-token-wire.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";

// The real path of `file` through its nearest existing ancestor (macOS: `/private`).
function realForm(file) {
  for (let base = file; ; base = path.dirname(base)) {
    try {
      return path.join(fs.realpathSync(base), path.relative(base, file));
    } catch {
      if (path.dirname(base) === base) return file;
    }
  }
}

const under = (file, folder) => file === folder || file.startsWith(folder + path.sep);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every place a session must not reach, with its real path. */
export function forbiddenPlaces({ dataDir, agentSocket, enrollmentDir }) {
  const places = [
    path.join(dataDir, "ssh"),
    path.join(dataDir, "sessions"),
    path.join(dataDir, "vault-access"),
    path.dirname(enrollmentFile),
    enrollmentDir,
    agentSocket,
    relaySocketFor(agentSocket),
    forwarderSocketFor(agentSocket),
    mailSocketFor(agentSocket),
  ].filter(Boolean);
  return [...new Set(places.flatMap((place) => [place, realForm(place)]))];
}

/**
 * What of `launch` and `files` names a forbidden place: a grant that equals, lies
 * below or covers one; a text (environment value, argument, file content) that names
 * one or a path below it. `<data>/ssh-tools` and `<data>/ssh-agents` are other names.
 */
export function violations(places, { grants = [], texts = {} }) {
  const found = [];
  for (const grant of grants)
    for (const place of places)
      if (under(grant.path, place) || under(place, grant.path))
        found.push(`grant ${grant.access} ${grant.path} reaches ${place}`);
  for (const [where, text] of Object.entries(texts))
    for (const place of places)
      if (new RegExp(`${escaped(place)}(?![\\w.-])`).test(text))
        found.push(`${where} names ${place}`);
  return found;
}

// Every regular file and symlink target below `folder`, as `{ "file:<path>": text }`.
export function folderTexts(folder) {
  const texts = {};
  if (!fs.existsSync(folder)) return texts;
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) texts[`link:${file}`] = fs.readlinkSync(file);
    else if (entry.isFile()) texts[`file:${file}`] = fs.readFileSync(file, "utf8");
  }
  return texts;
}

export function launchTexts(launch) {
  return {
    ...Object.fromEntries(
      Object.entries(launch.env ?? {}).map(([key, value]) => [`env ${key}`, value]),
    ),
    ...Object.fromEntries(
      (launch.args ?? []).map((value, index) => [`arg ${index}`, String(value)]),
    ),
    command: String(launch.command ?? ""),
  };
}
