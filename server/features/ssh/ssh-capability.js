import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readJSON, problem, privateDirectory, writePrivate } from "../../lib/storage.js";

const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const hexPattern = /^[a-f0-9]{64}$/;
const sha256hex = (value) => createHash("sha256").update(value).digest("hex");
function checkedId(id) {
  if (typeof id !== "string" || !sessionIdPattern.test(id))
    throw problem("SSH capability unavailable.", 403);
  return id;
}
const capabilitiesRoot = (dataDir) => path.join(dataDir, "ssh", "capabilities");
/** The session's own folder: its token file, ready marker and plugin live here. */
export function capabilityFolder(dataDir, sessionId) {
  return path.join(dataDir, "ssh-tools", checkedId(sessionId));
}
/** The server-only record: the token's digest, never the token. */
export function capabilityRecordFile(dataDir, sessionId) {
  return path.join(capabilitiesRoot(dataDir), `${checkedId(sessionId)}.json`);
}
export function issueSshCapability(dataDir, { sessionId, accountId, tool }) {
  revokeSsh(dataDir, sessionId);
  const generation = randomUUID();
  const token = randomBytes(32).toString("hex");
  writePrivate(capabilityRecordFile(dataDir, sessionId), {
    sessionId,
    accountId,
    tool,
    generation,
    digest: sha256hex(token),
  });
  try {
    privateDirectory(path.join(dataDir, "ssh-tools"));
    const folder = privateDirectory(capabilityFolder(dataDir, sessionId));
    // Each process receives an immutable generation-specific credential file.
    const credentialFile = path.join(folder, `${generation}.json`);
    writePrivate(credentialFile, { sessionId, generation, token });
    return { generation, token, folder, credentialFile };
  } catch (error) {
    // No record without its token file: a half-issued capability is none.
    fs.rmSync(capabilityRecordFile(dataDir, sessionId), { force: true });
    throw error;
  }
}
export function readCapabilityRecord(dataDir, sessionId) {
  return readJSON(capabilityRecordFile(dataDir, sessionId), null);
}
export function authorizeSsh(dataDir, capability) {
  try {
    const current = readCapabilityRecord(dataDir, capability.sessionId);
    if (
      !current ||
      typeof capability.token !== "string" ||
      !hexPattern.test(capability.token) ||
      typeof current.digest !== "string" ||
      !hexPattern.test(current.digest) ||
      current.generation !== capability.generation ||
      !timingSafeEqual(
        Buffer.from(sha256hex(capability.token)),
        Buffer.from(current.digest),
      )
    )
      throw Error();
    const session = readJSON(
      path.join(dataDir, "sessions", `${capability.sessionId}.json`),
      null,
    );
    if (
      !session ||
      session.id !== capability.sessionId ||
      session.status !== "running" ||
      session.accountId !== current.accountId ||
      session.tool !== current.tool ||
      session.purpose === "login" ||
      session.pipeline?.headless ||
      session.sshTools?.generation !== current.generation
    )
      throw Error();
    return session;
  } catch {
    throw problem("SSH capability revoked or session unavailable.", 403);
  }
}
export function revokeSsh(dataDir, id) {
  fs.rmSync(capabilityFolder(dataDir, id), { recursive: true, force: true });
  fs.rmSync(capabilityRecordFile(dataDir, id), { force: true });
  fs.rmSync(path.join(capabilitiesRoot(dataDir), id), { recursive: true, force: true });
}
/** Removes the folders the old layout kept below `ssh/capabilities` (token in plain). */
export function sweepLegacyCapabilities(dataDir) {
  const root = capabilitiesRoot(dataDir);
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    // Nothing there, or no folder: no legacy folders to remove.
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  }
  for (const entry of entries)
    if (entry.isDirectory())
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
}
