import { serverMessages } from "../../lib/i18n/de.js";
import { restoreArtifacts } from "./artifact-backup.js";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Preferences } from "../settings/preferences.js";
import { normalizeProjectPath } from "../projects/project-groups.js";
import { projectScope } from "../memory/project-scope.js";
import { atomic, readJson } from "./files.js";
import { problem } from "../../lib/storage.js";
import { readsRuleFile } from "../tickets/rule-store.js";
import { parseManifest } from "../mods/mod-manifest.js";

export function database(file, fn, expectedVersion) {
  const db = new DatabaseSync(file);
  try {
    if (
      expectedVersion !== undefined &&
      db.prepare("PRAGMA user_version").get().user_version !== expectedVersion
    )
      throw problem(serverMessages.backups.unsupportedSqliteSchema, 409);
    const checks = db.prepare("PRAGMA integrity_check").all();
    if (checks.length !== 1 || Object.values(checks[0])[0] !== "ok")
      throw problem(serverMessages.backups.databaseIntegrity);
    return fn(db);
  } finally {
    db.close();
  }
}
export function backupProjects(directory) {
  const file = path.join(directory, "memory/memory.sqlite");
  return fs.existsSync(file)
    ? database(file, (db) =>
        db.prepare("SELECT id,name,cwd,kind FROM projects ORDER BY id").all(),
      )
    : [];
}
export async function mapProjects(directory, projectMap = {}) {
  if (
    !projectMap ||
    typeof projectMap !== "object" ||
    Array.isArray(projectMap) ||
    Object.keys(projectMap).length > 1000
  )
    throw problem(serverMessages.backups.invalidProjectMapping);
  const projects = backupProjects(directory),
    mappings = [],
    targets = new Set();
  for (const [oldId, cwd] of Object.entries(projectMap)) {
    const old = projects.find((project) => project.id === oldId);
    if (!old) throw problem(serverMessages.backups.unknownMappedProject);
    // The folder's own identity: the live registry does not decide the backup's rows.
    const scope = await projectScope(cwd, { known: false });
    if (
      targets.has(scope.id) ||
      projects.some(
        (p) => p.id === scope.id && p.id !== oldId && !Object.hasOwn(projectMap, p.id),
      )
    )
      throw problem(serverMessages.backups.projectMappingsCollide, 409);
    targets.add(scope.id);
    mappings.push({ from: oldId, to: scope.id, oldCwd: old.cwd, cwd: scope.cwd, scope });
  }
  if (projects.length)
    database(path.join(directory, "memory/memory.sqlite"), (db) => {
      db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
      try {
        db.exec("DELETE FROM capabilities");
        // Backups made before forgetting existed have no tombstones table.
        const tables = ["entries", "requests"];
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='tombstones'").get())
          tables.push("tombstones");
        for (const m of mappings) {
          const temporary = `import-${m.from}`;
          for (const table of tables)
            db.prepare(`UPDATE ${table} SET project_id=? WHERE project_id=?`).run(
              temporary,
              m.from,
            );
          db.prepare("UPDATE projects SET id=? WHERE id=?").run(temporary, m.from);
        }
        for (const m of mappings) {
          const temporary = `import-${m.from}`;
          for (const table of tables)
            db.prepare(`UPDATE ${table} SET project_id=? WHERE project_id=?`).run(
              m.to,
              temporary,
            );
          db.prepare(
            "UPDATE projects SET id=?,name=?,cwd=?,kind=?,identity=? WHERE id=?",
          ).run(
            m.to,
            m.scope.name,
            m.scope.cwd,
            m.scope.kind,
            m.scope.identity,
            temporary,
          );
        }
        if (db.prepare("PRAGMA foreign_key_check").all().length)
          throw problem(serverMessages.backups.invalidMemoryReferences);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  const definitionsFile = path.join(directory, "pipelines/definitions.json"),
    definitions = readJson(definitionsFile, null);
  if (definitions) {
    const verification = Object.create(null);
    for (const [id, steps] of Object.entries(definitions.verification || {}))
      verification[mappings.find((m) => m.from === id)?.to || id] = steps;
    definitions.verification = verification;
    // Risk rules and queue settings belong to a project like its verification steps.
    for (const kind of ["risk", "queue"]) {
      if (!definitions[kind]) continue;
      const mapped = Object.create(null);
      for (const [id, value] of Object.entries(definitions[kind]))
        mapped[mappings.find((m) => m.from === id)?.to || id] = value;
      definitions[kind] = mapped;
    }
    atomic(definitionsFile, definitions);
  }
  const preferencesFile = path.join(directory, "preferences.json"),
    preferences = readJson(preferencesFile, null);
  if (preferences) {
    const mapped = mappings.find((m) => m.oldCwd === preferences.defaultCwd);
    // Other settings come back as saved; only host-bound ones are remapped.
    const restored = { ...preferences };
    if (mapped) restored.defaultCwd = mapped.cwd;
    else delete restored.defaultCwd;
    if (Object.hasOwn(preferences, "defaultAccountIds"))
      restored.defaultAccountIds = new Preferences({
        dataDir: directory,
        accounts: { list: () => readJson(path.join(directory, "accounts.json"), []) },
      }).get().defaultAccountIds;
    atomic(preferencesFile, restored);
  }
  const groupsFile = path.join(directory, "project-groups.json"),
    groups = readJson(groupsFile, null);
  if (groups?.assignments && typeof groups.assignments === "object") {
    // Groups are kept as saved; only the folders they list move with the mapping.
    const moved = Object.create(null);
    for (const [from, id] of Object.entries(groups.assignments))
      moved[mappings.find((m) => normalizeProjectPath(m.oldCwd) === from)?.cwd || from] =
        id;
    atomic(groupsFile, { ...groups, assignments: { ...moved } });
  }
  const repositoriesFile = path.join(directory, "repositories.json"),
    repositories = readJson(repositoriesFile, null);
  if (repositories) {
    repositories.projects = (repositories.projects || []).map((project) => ({
      ...project,
      path: mappings.find((m) => m.oldCwd === project.path)?.cwd || project.path,
    }));
    atomic(repositoriesFile, repositories);
  }
  const ticketsFile = path.join(directory, "ticket-sources.json"),
    ticketSources = readJson(ticketsFile, null);
  if (ticketSources && typeof ticketSources === "object") {
    const byId = (id) => mappings.find((m) => m.from === id)?.to || id;
    if (Array.isArray(ticketSources.projects))
      ticketSources.projects = ticketSources.projects.map((link) => ({
        ...link,
        projectId: byId(link.projectId),
        repoPath: mappings.find((m) => m.oldCwd === link.repoPath)?.cwd || link.repoPath,
      }));
    if (Array.isArray(ticketSources.starts))
      ticketSources.starts = ticketSources.starts.map((start) => ({
        ...start,
        projectId: byId(start.projectId),
      }));
    atomic(ticketsFile, ticketSources);
  }
  // Label rules and their pickups move with the project. A rule's poll status belongs
  // to the old host and starts over. The queue (ticket-sequences.json) is not archived,
  // so a pickup of a queue item would skip a ticket that never ran here: only the
  // pickups of a restored start record stay, and the next pass queues the rest again
  // unless a start record holds them. Finished tickets are closed in the tracker, and a
  // rule picks up open tickets only.
  const rulesFile = path.join(directory, "ticket-rules.json"),
    ticketRules = readJson(rulesFile, null);
  // A file of another version stays as it is: the rule store loads it off and read-only
  // (rule-store.js), and its shape is not this version's to rewrite.
  if (
    ticketRules &&
    typeof ticketRules === "object" &&
    readsRuleFile(ticketRules.version)
  ) {
    const byId = (id) => mappings.find((m) => m.from === id)?.to || id;
    if (Array.isArray(ticketRules.rules))
      ticketRules.rules = ticketRules.rules.map((rule) => ({
        ...rule,
        projectId: byId(rule?.projectId),
        status: { checkedAt: null, error: null, notified: null },
      }));
    const started = new Set(
      (Array.isArray(ticketSources?.starts) ? ticketSources.starts : []).map(
        (start) => start?.id,
      ),
    );
    if (Array.isArray(ticketRules.pickups))
      ticketRules.pickups = ticketRules.pickups
        .filter(
          (pickup) => typeof pickup?.itemId === "string" && started.has(pickup.itemId),
        )
        .map((pickup) => ({ ...pickup, projectId: byId(pickup.projectId) }));
    atomic(rulesFile, ticketRules);
  }
  // Pipeline schedules move with the project. The queue is not archived, and times missed
  // before the restore must start nothing: without `countFrom` a schedule counts from the
  // restored instance's first start (pipelines/schedule-store.js), its last run forgotten.
  const schedulesFile = path.join(directory, "pipeline-schedules.json"),
    saved = readJson(schedulesFile, null);
  if (Array.isArray(saved?.schedules))
    atomic(schedulesFile, {
      ...saved,
      schedules: saved.schedules.map((schedule) => ({
        ...schedule,
        projectId:
          mappings.find((m) => m.from === schedule?.projectId)?.to || schedule?.projectId,
        countFrom: null,
        lastDay: null,
        run: null,
        skippedAt: null,
        error: null,
        notified: false,
      })),
    });
  restoreArtifacts(directory, mappings);
  return mappings.map(({ scope: _scope, ...mapping }) => mapping);
}
export function historicalOnly(directory) {
  let importedSessions = 0,
    importedRuns = 0;
  const sessions = path.join(directory, "sessions");
  if (fs.existsSync(sessions))
    for (const name of fs.readdirSync(sessions)) {
      if (!/^[A-Za-z0-9_-]+\.json$/.test(name)) continue;
      const file = path.join(sessions, name),
        session = readJson(file);
      const originalStatus = session.status;
      session.status = "stopped";
      session.imported = {
        originalStatus,
        restoredAt: new Date().toISOString(),
        historyOnly: true,
      };
      for (const key of [
        "pid",
        "panePid",
        "exitCode",
        "nativeBinding",
        "attachments",
        "memory",
        "agentbus",
        "requests",
        "nativeRequests",
        "reload",
        "sshTools",
        "agentpierTools",
        "restartGeneration",
      ])
        delete session[key];
      atomic(file, session);
      importedSessions++;
    }
  const runs = path.join(directory, "pipeline-runs/runs.sqlite");
  if (fs.existsSync(runs))
    database(runs, (db) => {
      for (const row of db.prepare("SELECT id,doc FROM runs").all()) {
        const run = JSON.parse(row.doc);
        run.imported = {
          originalStatus: run.status,
          restoredAt: new Date().toISOString(),
          historyOnly: true,
        };
        if (!["completed", "failed", "cancelled"].includes(run.status))
          run.status = "cancelled";
        run.finishedAt ||= new Date().toISOString();
        delete run.activeTurn;
        run.activeTurns = {};
        run.verifyJob = null;
        run.workspace = null;
        for (const key of [
          "pendingTurn",
          "pendingAdvance",
          "pendingConclusion",
          "cancelRequested",
          "usageResumeAt",
        ])
          delete run[key];
        run.phase = "imported";
        db.prepare("UPDATE runs SET revision=revision+1,doc=? WHERE id=?").run(
          JSON.stringify({ ...run, revision: run.revision + 1 }),
          row.id,
        );
        importedRuns++;
      }
    });
  return { importedSessions, importedRuns };
}

const MOD_ID = /^[a-z][a-z0-9-]{1,30}$/;
const MOD_REVISION = /^[0-9a-f]{16}$/;
const isStringList = (v) =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x);
/**
 * Mods come back switched off: restored code starts only after the owner enables it,
 * and no open request or session publish right from another time survives. The
 * archive's record is not trusted: the manifest is read again from the restored
 * revision's `mod.json`, and only known fields are kept, each checked or reset. A
 * mod without a valid active revision folder is dropped with its folders; a previous
 * revision stays only when its folder is in the backup.
 */
export function restoreMods(directory) {
  const root = path.join(directory, "mods"),
    indexFile = path.join(root, "index.json");
  let index = null;
  try {
    index = readJson(indexFile, null);
  } catch {
    index = null;
  }
  if (!index) {
    fs.rmSync(root, { recursive: true, force: true });
    return;
  }
  const present = (id, revision) =>
    typeof revision === "string" &&
    MOD_REVISION.test(revision) &&
    fs.existsSync(path.join(root, "installed", id, revision, "mod.json"));
  const now = new Date().toISOString();
  const mods = {};
  const source =
    index.mods && typeof index.mods === "object" && !Array.isArray(index.mods)
      ? index.mods
      : {};
  for (const [id, record] of Object.entries(source)) {
    if (!MOD_ID.test(id) || !record || typeof record !== "object" || record.id !== id)
      continue;
    if (!present(id, record.revision)) continue;
    let manifest;
    try {
      manifest = parseManifest(
        JSON.parse(
          fs.readFileSync(
            path.join(root, "installed", id, record.revision, "mod.json"),
            "utf8",
          ),
        ),
      );
    } catch {
      continue;
    }
    if (manifest.id !== id) continue;
    mods[id] = {
      id,
      manifest,
      revision: record.revision,
      previousRevision: present(id, record.previousRevision)
        ? record.previousRevision
        : null,
      enabled: false,
      developmentMode: false,
      order: Number.isSafeInteger(record.order) && record.order >= 0 ? record.order : 0,
      appliesTo:
        record.appliesTo === "all" ||
        (isStringList(record.appliesTo) && record.appliesTo.length)
          ? record.appliesTo
          : null,
      projectIds:
        record.projectIds === "all" || isStringList(record.projectIds)
          ? record.projectIds
          : "all",
      startLimitPerHour:
        Number.isSafeInteger(record.startLimitPerHour) &&
        record.startLimitPerHour >= 0 &&
        record.startLimitPerHour <= 10000
          ? record.startLimitPerHour
          : 6,
      pending: null,
      submittedBy: null,
      installedAt: typeof record.installedAt === "string" ? record.installedAt : now,
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : now,
    };
  }
  // Folders of dropped mods, pending revisions and older revisions do not stay.
  for (const area of ["installed", "storage"]) {
    const base = path.join(root, area);
    if (!fs.existsSync(base)) continue;
    for (const id of fs.readdirSync(base)) {
      const modDir = path.join(base, id);
      if (!mods[id]) fs.rmSync(modDir, { recursive: true, force: true });
      else if (area === "installed")
        for (const name of fs.readdirSync(modDir))
          if (![mods[id].revision, mods[id].previousRevision].includes(name))
            fs.rmSync(path.join(modDir, name), { recursive: true, force: true });
    }
  }
  atomic(indexFile, { version: 1, mods });
}
