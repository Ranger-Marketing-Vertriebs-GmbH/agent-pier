import fs from "node:fs";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { removeTreeSync } from "../../lib/remove-tree.js";
import { readJSON, problem } from "../../lib/storage.js";
import { safePath } from "../extensions/mcp-config.js";

export const sessionId = (id) => {
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id))
    throw problem("Invalid AgentPier session capability.", 403);
  return id;
};
const inside = (dataDir, area, id) => {
  const root = path.resolve(dataDir, area);
  const directory = path.resolve(root, sessionId(id));
  if (!directory.startsWith(root + path.sep))
    throw problem("Invalid AgentPier session capability.", 403);
  return directory;
};
/** The session's own folder: its credential and plugin, granted to its sandbox. */
export const capabilityDirectory = (dataDir, id) => inside(dataDir, "session-mcp", id);
/**
 * What the server trusts for the session (its grant, the credential's digest, the
 * revocation marker): never granted to a session, unlike capabilityDirectory.
 */
export const grantDirectory = (dataDir, id) => inside(dataDir, "session-mcp-grants", id);
export const tokenDigest = (token) => createHash("sha256").update(token).digest("hex");
export function privatePath(file, boundary) {
  safePath(file, boundary);
  if (fs.existsSync(file)) {
    const info = fs.lstatSync(file);
    if (
      (process.getuid && info.uid !== process.getuid()) ||
      (info.isFile() && info.nlink !== 1) ||
      info.mode & 0o077
    )
      throw problem("Unsafe AgentPier session capability storage.", 403);
  }
  return file;
}
export function revokeSessionMcp(dataDir, id) {
  for (const directory of [
    capabilityDirectory(dataDir, id),
    grantDirectory(dataDir, id),
  ]) {
    safePath(directory, dataDir);
    removeTreeSync(path.dirname(directory), id);
  }
}
/** A session's capability record as the server keeps it, or throws. */
function grantRecord(dataDir, id) {
  // A record an older release left in the session's own folder is never read.
  const directory = grantDirectory(dataDir, id);
  privatePath(directory, dataDir);
  const record = readJSON(
    privatePath(path.join(directory, "active.json"), dataDir),
    null,
  );
  if (!record || typeof record.generation !== "string") throw Error();
  return record;
}
/** A session's active capability record and its running session, or throws. */
function activeRecord(dataDir, id) {
  const record = grantRecord(dataDir, id);
  const { generation } = record;
  const session = readJSON(
    privatePath(path.join(dataDir, "sessions", `${id}.json`), dataDir),
    null,
  );
  if (
    !session ||
    session.id !== id ||
    session.status !== "running" ||
    session.accountId !== record.accountId ||
    session.tool !== record.tool ||
    session.purpose === "login" ||
    session.pipeline ||
    session.imported ||
    !session.agentpierTools?.enabled ||
    session.agentpierTools.generation !== generation
  )
    throw Error();
  return record;
}
function matchingRecord(dataDir, token, read) {
  try {
    if (typeof token !== "string" || token.length > 200) throw Error();
    const [id, generation, secret, extra] = token.split(".");
    if (extra || !/^[a-f0-9]{64}$/.test(secret)) throw Error();
    // Older grants may carry expiresAt. Access now follows the session lifecycle,
    // so those credentials remain usable without restarting their running CLI.
    const record = read(dataDir, id);
    if (
      record.generation !== generation ||
      typeof record.tokenHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.tokenHash) ||
      !timingSafeEqual(Buffer.from(record.tokenHash), Buffer.from(tokenDigest(secret)))
    )
      throw Error();
    return { token, extra: { grant: record.grant }, sessionId: id };
  } catch {
    throw problem("AgentPier access revoked or session unavailable.", 403);
  }
}
export function checkSessionCapability(dataDir, token) {
  return matchingRecord(dataDir, token, activeRecord);
}
/**
 * The session id of a credential the server's record still holds, whether or not its
 * session runs yet (a reload records the new generation in the session only after it
 * started the CLI); throws otherwise. Not access: checkSessionCapability decides that.
 */
export function sessionCredentialId(dataDir, token) {
  return matchingRecord(dataDir, token, grantRecord).sessionId;
}
/** The grant of a session's live capability, or null once revoked or ended. */
export function activeSessionGrant(dataDir, id) {
  try {
    return activeRecord(dataDir, id).grant;
  } catch {
    return null;
  }
}
