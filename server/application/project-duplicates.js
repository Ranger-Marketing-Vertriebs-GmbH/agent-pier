import fs from "node:fs";
import { createHash } from "node:crypto";
import { serverMessages } from "../lib/i18n/de.js";
import { problem } from "../lib/storage.js";
import { identifier } from "../features/memory/memory-validation.js";
import {
  currentDuplicateIds,
  listedRows,
  withDuplicates,
} from "../features/memory/project-duplicates.js";
import { sessionRecords } from "./project-cleanup.js";
import { agentsHoldProjects } from "./project-data-removal.js";

const changed = () => problem(serverMessages.memory.duplicateChanged, 409);
const unsafe = () => problem(serverMessages.memory.duplicateMergeUnsafe, 409);
const skipped = Symbol("not merged at start-up");

/** [kind, folder or Git directory, device, inode] of a stored identity, or null. */
function identityParts(identity) {
  try {
    const parts = JSON.parse(identity);
    return Array.isArray(parts) && parts.length === 4 ? parts : null;
  } catch {
    return null;
  }
}
/**
 * Whether the older row `older` names the very folder its current row `current` is:
 * its folder (a plain-folder row from before `git init`) or the current row's Git
 * directory, with the same inode on disk now. Only its device number may differ. A
 * replaced folder (another inode) is another project and never qualifies.
 */
function sameFolder(older, current) {
  const was = identityParts(older.identity);
  const now = identityParts(current.identity);
  if (!was || !now || ![older.cwd, now[1]].includes(was[1])) return false;
  try {
    return (
      String(fs.statSync(was[1], { bigint: true }).ino) === was[3] &&
      String(fs.statSync(now[1], { bigint: true }).ino) === now[3]
    );
  } catch {
    return false;
  }
}

/**
 * Older project rows of a folder (a replaced folder, a Git identity that owned data
 * of its own, rows that both hold knowledge) stay untouched until the owner merges
 * one into the folder's current project. Nothing merges automatically; a merge the
 * owner started and that was interrupted resumes on the next start.
 */
export class ProjectDuplicates {
  constructor(services) {
    this.services = services;
  }
  /**
   * The project list with duplicate folders described (see describeDuplicates). Rows
   * of a shared folder also say whether they hold pipeline work (verification steps,
   * saved risk rules or runs), so a list can keep an older row whose work its current
   * row lacks.
   */
  async describe(projects) {
    const { pipelineDefinitions, pipelines } = this.services;
    return (await withDuplicates(projects)).map((row) =>
      row.duplicateOf || row.olderDuplicates
        ? {
            ...row,
            pipelineWork:
              Boolean(pipelineDefinitions.getVerification(row.id).steps.length) ||
              pipelineDefinitions.getRisk(row.id).custom ||
              pipelines.store.hasProject(row.id),
          }
        : row,
    );
  }
  /**
   * The rows a project list in the browser shows: one per folder, the current row
   * (see listedRows). `holds(id)` keeps an older row the list still has to name.
   */
  async listed(rows, holds) {
    return listedRows(await this.describe(rows), holds);
  }
  /**
   * The projects of the SSH and Secrets owner pickers (SshManagement#projects), one
   * per folder; an older row stays while SSH access or a secret names it.
   */
  async sshProjects() {
    const { memory, sshManagement, secrets } = this.services;
    const registered = new Map(memory.projects().projects.map((row) => [row.id, row]));
    const rows = (await sshManagement.projects()).projects.map((row) => ({
      ...row,
      createdAt: registered.get(row.id)?.createdAt,
    }));
    const owners = new Set((secrets?.list() || []).map((secret) => secret.projectId));
    const holds = (id) => sshManagement.ownsProject(id) || owners.has(id);
    return {
      projects: (await this.listed(rows, holds)).map(
        ({ id, name, cwd, kind, duplicateOf }) => ({
          id,
          name,
          cwd,
          kind,
          ...(duplicateOf ? { duplicateOf } : {}),
        }),
      ),
    };
  }
  /** Whether an agent holds the project (fails closed: an unreadable store holds). */
  agentsHold(projectId) {
    try {
      return agentsHoldProjects(this.services, [projectId]);
    } catch {
      return true;
    }
  }
  /**
   * Whether start-up may merge `fromId` into `toId` without the owner: only when the
   * merge carries everything that names the older row. It does not carry agent
   * grants, owner approval rules or pipeline run history, and it refuses to mix SSH
   * access of both rows, to follow another recorded move, or to join the knowledge
   * of a plain-folder row with a Git row's own (the `git init` rebind rule).
   */
  carriesAll(fromId, toId) {
    const { memory, sshManagement, requests, pipelines } = this.services;
    return (
      memory.hasProject(fromId) &&
      memory.hasProject(toId) &&
      !memory.reboundTo(fromId) &&
      !memory.reboundTo(toId) &&
      !memory.pendingMerge(fromId) &&
      !(sshManagement.ownsProject(fromId) && sshManagement.ownsProject(toId)) &&
      !this.agentsHold(fromId) &&
      !(requests?.approvals.list(fromId).length ?? 1) &&
      !pipelines?.store.hasProject(fromId) &&
      !(
        memory.scopeOf(fromId).kind !== memory.scopeOf(toId).kind &&
        memory.ownsEntries(fromId) &&
        memory.ownsEntries(toId)
      )
    );
  }
  /**
   * Merges, at every start, the older rows that name the very same folder as its
   * current row (registered under an earlier device number, or as the plain folder
   * before `git init`) when the merge carries everything they hold (carriesAll).
   * The memory database is backed up first; each merge is the owner's merge
   * (ProjectRebind#mergeDuplicate), audited with source "system". Other older rows
   * stay, listed behind their current row, until the owner merges them. Returns how
   * many rows merged; a second run finds nothing left to do.
   */
  async mergeSameFolder() {
    const { memory, projectRebind } = this.services;
    const rows = memory.db
      .prepare("SELECT id,cwd,identity,created_at AS createdAt FROM projects")
      .all()
      .map((row) => ({ ...row }));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const current = await currentDuplicateIds(rows);
    const merges = rows.filter((row) => {
      const target = byId.get(current.get(row.cwd));
      return (
        target &&
        target !== row &&
        sameFolder(row, target) &&
        this.carriesAll(row.id, target.id)
      );
    });
    if (!merges.length) return 0;
    memory.backup("before-project-merge");
    let merged = 0;
    for (const row of merges) {
      const toId = current.get(row.cwd);
      const check = async () => {
        if (!this.carriesAll(row.id, toId)) throw skipped;
      };
      try {
        if (
          await projectRebind.mergeDuplicate(
            row.id,
            memory.scopeOf(toId),
            check,
            "system",
          )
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
  /** The current row and the older row it lists, or a 409 when that changed. */
  async pair(currentId, olderId) {
    const described = await withDuplicates(this.services.memory.projects().projects);
    const current = described.find((row) => row.id === currentId);
    const older = described.find((row) => row.id === olderId);
    if (!older || !current?.olderDuplicates?.some((row) => row.id === olderId))
      throw changed();
    return { current, older };
  }
  /** What a merge of the project `olderId` moves; sessions is null when unknown. */
  counts(olderId) {
    const { memory, sshManagement, artifacts, pipelineDefinitions, config } =
      this.services;
    const catalog = sshManagement.catalog.read();
    const sessions = sessionRecords(config.dataDir);
    const entries = memory.entryCounts(olderId);
    return {
      entries: entries.active,
      archivedEntries: entries.archived,
      capabilities: memory.capabilityCount(olderId),
      sshAccess: [...catalog.keys, ...catalog.hosts, ...catalog.sftpHosts].filter(
        (row) => row.projectId === olderId,
      ).length,
      artifacts: Object.values(artifacts.store.state.records).filter(
        (record) => record.projectId === olderId,
      ).length,
      verification: pipelineDefinitions.state.verification?.[olderId]?.length || 0,
      sessions: sessions
        ? sessions.filter(
            ({ data }) =>
              data?.memory?.projectId === olderId ||
              data?.sshTools?.project?.projectId === olderId,
          ).length
        : null,
    };
  }
  fingerprint(counts) {
    return createHash("sha256").update(JSON.stringify(counts)).digest("hex");
  }
  /** What a merge of `olderId` into `currentId` would move, with its fingerprint. */
  async preview(currentId, olderId) {
    identifier(currentId);
    identifier(olderId);
    await this.pair(currentId, olderId);
    const counts = this.counts(olderId);
    return { olderId, ...counts, fingerprint: this.fingerprint(counts) };
  }
  /** Refuses a move that would mix SSH access of two projects. */
  sshGuard(fromId, toId) {
    const { sshManagement } = this.services;
    if (sshManagement.ownsProject(fromId) && sshManagement.ownsProject(toId))
      throw unsafe();
  }
  /**
   * Merges `olderId` into `currentId` when nothing changed since the owner's preview
   * (`fingerprint`). Every check runs again inside the rebind queue, so concurrent
   * merges into one project see each other. Refuses a merge that would mix SSH
   * access of both projects or follow another recorded rebind.
   */
  async merge(currentId, { olderId, fingerprint } = {}) {
    const { memory, projectRebind } = this.services;
    identifier(currentId);
    identifier(olderId);
    if (memory.pendingMerge(olderId) === currentId) {
      await projectRebind.mergeDuplicate(olderId, memory.scopeOf(currentId), async () =>
        this.sshGuard(olderId, currentId),
      );
      return memory.project(currentId);
    }
    // Already merged and finished: change nothing.
    if (!memory.hasProject(olderId) && memory.reboundTo(olderId) === currentId)
      return memory.project(currentId);
    const check = async () => {
      await this.pair(currentId, olderId);
      if (
        typeof fingerprint !== "string" ||
        fingerprint !== this.fingerprint(this.counts(olderId))
      )
        throw changed();
      if (memory.reboundTo(olderId) || memory.reboundTo(currentId)) throw unsafe();
      this.sshGuard(olderId, currentId);
    };
    let merged;
    try {
      merged = await projectRebind.mergeDuplicate(
        olderId,
        memory.scopeOf(currentId),
        check,
      );
      if (!merged) throw unsafe();
    } catch (error) {
      if (error.status === 409) this.refused(currentId, olderId);
      throw error;
    }
    return memory.project(currentId);
  }
  refused(currentId, olderId) {
    this.services.audit.append({
      action: "project.updated",
      resourceType: "project",
      resourceId: currentId,
      projectId: currentId,
      source: "user",
      outcome: "failure",
      details: { fromProjectId: olderId },
    });
  }
  /**
   * Finishes merges an earlier start left pending (a refused one stays pending), then
   * merges older rows of the very same folder (mergeSameFolder).
   */
  async resume() {
    await this.resumePending();
    await this.mergeSameFolder().catch((error) =>
      console.error(
        `AgentPier could not merge older project entries; it retries next start: ${error?.code || error?.message || "unknown error"}`,
      ),
    );
  }
  async resumePending() {
    const { memory, projectRebind } = this.services;
    for (const { fromId, toId } of memory.pendingMerges()) {
      if (!memory.hasProject(toId)) continue;
      try {
        await projectRebind.mergeDuplicate(fromId, memory.scopeOf(toId), async () =>
          this.sshGuard(fromId, toId),
        );
      } catch (error) {
        console.error(
          `AgentPier could not finish a project merge; it retries next start: ${error?.code || error?.message || "unknown error"}`,
        );
      }
    }
  }
}
