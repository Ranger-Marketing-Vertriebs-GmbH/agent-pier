import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { privateDirectory, readJSON, writePrivate, problem } from "../../lib/storage.js";
import { shellQuote } from "../../lib/launch-serialization.js";

import { validateSshProjectBinding } from "./ssh-project-scope.js";
import { sshProblem } from "./ssh-errors.js";
import { isCodingCli } from "../clis/catalog.js";

const client = fileURLToPath(new URL("../../ssh.mjs", import.meta.url));

/**
 * The manual SSH helper for one granted host of a session, shell-quoted: alone it opens
 * an SSH shell, with ` -- <remote command>` it runs one command (typed into the
 * console of an interactive-shell host).
 */
export function helperCommand(dataDir, sessionId, accessId) {
  return [
    process.execPath,
    client,
    "--data-dir",
    path.resolve(dataDir),
    "--session",
    sessionId,
    "--access",
    accessId,
  ]
    .map(shellQuote)
    .join(" ");
}
function identifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value))
    throw problem(serverMessages.ssh.invalidBinding);
  return value;
}
function identity(session) {
  return [session.id, session.accountId, session.tool, session.createdAt];
}
/**
 * Whether a stored identity names this session. Its account does not count: switching
 * the account keeps the session, and with it the hosts the owner assigned.
 */
function sameSession(saved, session) {
  return (
    Array.isArray(saved) &&
    saved.length === 4 &&
    saved[0] === session.id &&
    saved[2] === session.tool &&
    saved[3] === (session.createdAt ?? null)
  );
}
function isEligible(session) {
  return Boolean(
    session &&
    session.status === "running" &&
    session.purpose !== "login" &&
    !session.pipeline?.headless &&
    (isCodingCli(session.tool) || session.tool === "shell"),
  );
}
function eligible(session) {
  if (!isEligible(session))
    throw problem(serverMessages.ssh.interactiveSessionsOnly, 409);
}

const typeOf = (access) => (access?.type === "sftp" ? "sftp" : "ssh");
// SSH hosts run commands, SFTP hosts only move files: neither stands in for the other.
function hostType(access, type) {
  if (typeOf(access) !== type)
    throw sshProblem(
      "SSH_HOST_TYPE",
      type === "ssh" ? serverMessages.ssh.sftpOnly : serverMessages.ssh.sshOnly,
      409,
    );
}

/** Convenience scoping under one OS user, not a sandbox boundary. */
export class SshSessions {
  constructor({ dataDir, store }) {
    this.dataDir = path.resolve(dataDir);
    this.store = store;
    this.directory = privateDirectory(path.join(this.dataDir, "ssh", "grants"));
    // Called with the session id after its assignments changed, with null after a
    // host was revoked from every session (assigned by the wiring: the live
    // `job.ssh-tools` topic).
    this.onChange = null;
  }
  changed(sessionId) {
    try {
      this.onChange?.(sessionId);
    } catch {
      console.error("AgentPier could not announce an SSH assignment.");
    }
  }
  file(id) {
    return path.join(this.directory, `${identifier(id)}.json`);
  }
  validate(ids = []) {
    if (!Array.isArray(ids) || ids.length > 30 || new Set(ids).size !== ids.length)
      throw problem(serverMessages.ssh.invalidBinding);
    for (const id of ids) this.store.get(identifier(id));
    return [...ids];
  }
  assigned(session) {
    const saved = readJSON(this.file(session.id), null);
    if (!sameSession(saved?.identity, session)) return [];
    const available = new Set(this.store.list().map((item) => item.id));
    return this.validateShape(saved.accessIds).filter((id) => available.has(id));
  }
  validateShape(ids) {
    if (!Array.isArray(ids) || ids.length > 30)
      throw problem(serverMessages.ssh.invalidStoredBinding);
    return ids.map(identifier);
  }
  async inherited(session) {
    eligible(session);
    if (!session.sshTools?.project) return [];
    const project = await validateSshProjectBinding(session.sshTools.project);
    return this.store
      .list()
      .filter((item) => item.projectId === project.projectId)
      .map((item) => item.id);
  }
  async effective(session) {
    const inherited = await this.inherited(session);
    return [...new Set([...this.assigned(session), ...inherited])];
  }
  /** effective() for the project SshManagement.context() already validated. */
  effectiveIn(session, project) {
    eligible(session);
    const inherited = this.store
      .list()
      .filter((item) => item.projectId === project.projectId)
      .map((item) => item.id);
    return [...new Set([...this.assigned(session), ...inherited])];
  }
  async get(session) {
    const running = isEligible(session);
    const inheritedIds = running ? await this.inherited(session) : [];
    const assignedIds = this.assigned(session);
    const accesses = this.store.list();
    const ssh = new Set(accesses.filter((a) => typeOf(a) === "ssh").map((a) => a.id));
    // A shell has no SFTP tools: it neither lists nor inherits SFTP hosts.
    const usable = (id) => session.tool !== "shell" || ssh.has(id);
    return {
      accesses: accesses.filter((access) => usable(access.id)),
      assignedIds,
      inheritedIds: inheritedIds.filter(usable),
      // The helper command runs SSH; SFTP hosts are reached through the sftp tools.
      // A stopped session keeps its assignment for a reload, but runs nothing.
      commands: (running ? [...new Set([...assignedIds, ...inheritedIds])] : [])
        .filter((id) => ssh.has(id))
        .map((id) => ({ id, command: helperCommand(this.dataDir, session.id, id) })),
    };
  }
  set(session, ids) {
    eligible(session);
    const accessIds = this.validate(ids);
    if (session.tool === "shell")
      for (const id of accessIds) hostType(this.store.get(id), "ssh");
    if (accessIds.length) {
      writePrivate(this.file(session.id), {
        identity: identity(session),
        accessIds,
      });
      this.changed(session.id);
    } else this.discard(session.id);
    return this.get(session);
  }
  discard(id) {
    fs.rmSync(this.file(id), { force: true });
    this.changed(id);
  }
  revokeAccess(id) {
    identifier(id);
    for (const name of fs.readdirSync(this.directory)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.json$/.test(name)) continue;
      const file = path.join(this.directory, name),
        saved = readJSON(file, null);
      if (!saved) continue;
      const accessIds = this.validateShape(saved.accessIds).filter(
        (value) => value !== id,
      );
      if (accessIds.length) writePrivate(file, { ...saved, accessIds });
      else fs.rmSync(file, { force: true });
    }
    this.changed(null);
  }
}
