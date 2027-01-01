import fs from "node:fs";
import path from "node:path";
import { currentDuplicateIds } from "../features/memory/project-duplicates.js";
import { sessionRecords } from "./project-cleanup.js";
import { agentsHoldProjects } from "./project-data-removal.js";

const skipped = Symbol("not merged at start-up");
const backupLabel = "before-project-merge";

/** [kind, folder or Git directory, device, inode] of a stored identity, or null. */
function identityParts(identity) {
  try {
    const parts = JSON.parse(identity);
    return Array.isArray(parts) && parts.length === 4 ? parts : null;
  } catch {
    return null;
  }
}
function stat(place) {
  try {
    return fs.statSync(place, { bigint: true });
  } catch {
    return null;
  }
}
/**
 * Whether the older row `older` names the very folder its current row `current` is,
 * with only the device number differing: its folder, or the current row's Git
 * directory, has the same inode on disk now and existed when the older row was
 * registered (a folder made later may have reused the inode; a file system that
 * records no creation time never qualifies). A plain-folder row qualifies for a Git
 * row only when the folder holds a real `.git` directory (its own `git init`, not a
 * linked worktree's or submodule's `.git` file). A replaced folder never qualifies.
 */
export function sameFolder(older, current) {
  const was = identityParts(older.identity);
  const now = identityParts(current.identity);
  if (!was || !now || ![older.cwd, now[1]].includes(was[1])) return false;
  const before = stat(was[1]);
  const after = stat(now[1]);
  const registered = Date.parse(older.createdAt);
  if (
    !before ||
    !after ||
    String(before.ino) !== was[3] ||
    String(after.ino) !== now[3] ||
    !(Number(before.birthtimeMs) > 0) ||
    !(Number(before.birthtimeMs) <= registered)
  )
    return false;
  if (was[0] === now[0]) return true;
  if (was[0] !== "directory" || now[0] !== "git") return false;
  try {
    return (
      fs.lstatSync(path.join(older.cwd, ".git")).isDirectory() &&
      now[1] === path.join(older.cwd, ".git")
    );
  } catch {
    return false;
  }
}

/** Whether an agent holds the project (fails closed: an unreadable store holds). */
export function agentsHold(services, projectId) {
  try {
    return agentsHoldProjects(services, [projectId]);
  } catch {
    return true;
  }
}

/** Whether a session browser names the project (fails closed without the store). */
function browsersHold(services, id) {
  const store = services.browserStore;
  return !store || store.list().some((browser) => browser.projectIds.includes(id));
}

/**
 * Whether the older row holds pipeline or ticket work: verification steps, its own
 * risk rules or queue settings, queued or past runs, schedules, a ticket link, ticket rules or a
 * ticket sequence. A merge would combine these with the current row's own, so only
 * the owner merges such a row. Fails closed when a store is missing.
 */
function holdsWork(services, id) {
  const { pipelineDefinitions: definitions, pipelines, pipelineQueue } = services;
  const tickets = services.projectRebind?.tickets;
  if (!definitions || !pipelines || !pipelineQueue || !tickets) return true;
  return (
    definitions.hasVerification(id) ||
    definitions.getRisk(id).custom ||
    definitions.getQueueSettings(id).custom ||
    pipelines.store.hasProject(id) ||
    Boolean(pipelineQueue.ownsProject(id)) ||
    Boolean(services.pipelineSchedules?.store.ownsProject(id)) ||
    tickets.ownsProject(id)
  );
}

/**
 * Whether start-up may merge `fromId` into `toId` without the owner. It refuses an
 * older row an agent holds, an approval rule or a session browser names, or that
 * holds pipeline or ticket work (holdsWork); rows whose SSH access would mix; a move or merge recorded for
 * either row; and a plain-folder row and a Git row that both hold knowledge (the
 * `git init` rebind rule). Every such row stays for the owner's merge.
 */
export function mergesSafely(services, fromId, toId) {
  const { memory, sshManagement, requests } = services;
  return (
    memory.hasProject(fromId) &&
    memory.hasProject(toId) &&
    !memory.reboundTo(fromId) &&
    !memory.reboundTo(toId) &&
    !memory.pendingMerge(fromId) &&
    !(sshManagement.ownsProject(fromId) && sshManagement.ownsProject(toId)) &&
    !agentsHold(services, fromId) &&
    !(requests?.approvals.list(fromId).length ?? 1) &&
    !holdsWork(services, fromId) &&
    !browsersHold(services, fromId) &&
    !(
      memory.scopeOf(fromId).kind !== memory.scopeOf(toId).kind &&
      memory.ownsEntries(fromId) &&
      memory.ownsEntries(toId)
    )
  );
}

/**
 * What a merge of `fromId` into `toId` re-points outside memory.sqlite, by id (no
 * secret values, no key material), so it can be traced or undone by hand.
 */
function moves(services, fromId, toId) {
  const { sshManagement, secrets, artifacts, config, memory } = services;
  const catalog = sshManagement.catalog.read();
  const owned = (rows) =>
    rows.filter((row) => row.projectId === fromId).map((row) => row.id);
  return {
    fromId,
    toId,
    memoryEntries: memory.entryCounts(fromId),
    sshKeys: owned(catalog.keys),
    sshHosts: owned([...catalog.hosts, ...catalog.sftpHosts]),
    secrets: (secrets?.list() || [])
      .filter((secret) => secret.projectId === fromId)
      .map((secret) => secret.id),
    artifacts: Object.values(artifacts.store.state.records)
      .filter((record) => record.projectId === fromId)
      .map((record) => record.id),
    sessions: (sessionRecords(config.dataDir) || [])
      .filter(
        ({ data }) =>
          data?.memory?.projectId === fromId ||
          data?.sshTools?.project?.projectId === fromId ||
          data?.secrets?.projectId === fromId,
      )
      .map(({ data }) => data.id),
  };
}

/**
 * Before the first merge: a copy of memory.sqlite (`memory.sqlite.before-project-
 * merge-<time>`) and, next to it, `project-merges-<time>.json` naming every record
 * each merge re-points in the other stores (SSH catalog, secrets, artifacts, session
 * records). Both are private to the owner.
 */
function backup(services, planned) {
  const { memory } = services;
  const file = memory.backup(backupLabel);
  const manifest = file.replace(`memory.sqlite.${backupLabel}-`, "project-merges-");
  fs.writeFileSync(
    `${manifest}.json`,
    JSON.stringify({ backup: path.basename(file), merges: planned }, null, 2),
    { mode: 0o600, flag: "wx" },
  );
}

/**
 * Merges, at start-up, the older rows that name the very same folder as its current
 * row (sameFolder) when mergesSafely allows it, plain-folder rows first. Each merge
 * is the owner's merge (ProjectRebind#mergeDuplicate), audited with source "system";
 * see backup for what is kept first. Returns how many rows merged; a second run finds
 * nothing left to do.
 */
export async function mergeSameFolder(services) {
  const { memory, projectRebind } = services;
  const rows = memory.db
    .prepare("SELECT id,cwd,kind,identity,created_at AS createdAt FROM projects")
    .all()
    .map((row) => ({ ...row }))
    .sort(
      (a, b) =>
        (a.kind === "directory" ? 0 : 1) - (b.kind === "directory" ? 0 : 1) ||
        String(a.createdAt).localeCompare(String(b.createdAt)),
    );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const current = await currentDuplicateIds(rows);
  const merges = rows.filter((row) => {
    const target = byId.get(current.get(row.cwd));
    return (
      target &&
      target !== row &&
      sameFolder(row, target) &&
      mergesSafely(services, row.id, target.id)
    );
  });
  if (!merges.length) return 0;
  backup(
    services,
    merges.map((row) => moves(services, row.id, current.get(row.cwd))),
  );
  let merged = 0;
  for (const row of merges) {
    const toId = current.get(row.cwd);
    const check = async () => {
      if (!mergesSafely(services, row.id, toId)) throw skipped;
    };
    try {
      if (
        await projectRebind.mergeDuplicate(row.id, memory.scopeOf(toId), check, "system")
      )
        merged++;
    } catch (error) {
      if (error !== skipped)
        console.error(
          `AgentPier could not merge an older project entry; it retries next start: ${error?.code || error?.message || "unknown error"}`,
        );
    }
  }
  return merged;
}
