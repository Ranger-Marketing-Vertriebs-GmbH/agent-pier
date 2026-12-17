import path from "node:path";
import { isCodingCli } from "../clis/catalog.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { modsChanged } from "./live-topics.js";
import { exposedToolName } from "./mod-manifest.js";
import { createModHooks } from "./mod-hooks.js";
import { outdatedHooks } from "./hook-points.js";
import { matches } from "./mod-applicability.js";
import { createModHostApi } from "./mod-host-api.js";
import { createModLive } from "./mod-live.js";
import { createWebReports } from "./mod-web-reports.js";
import { createModTopics } from "./mod-live-topics.js";
import { createModRoutes } from "./mod-routes-proxy.js";
import { isOwnerInteractiveSession } from "./owner-sessions.js";
import { modOrigin } from "../notifications/push-origin.js";
import { resolveWebFile, webEntryOf } from "./mod-web-files.js";
import { ModStore } from "./mod-store.js";
import { ModSupervisor } from "./mod-supervisor.js";

const CALL_TIMEOUT_MS = 60_000;
const RUNNING_OR_COMING = ["starting", "running", "backoff"];

const messages = () => serverMessages.mods;
const fail = (code, status, key) =>
  Object.assign(new Error(messages()[key]), { code, status });
const isList = (value) =>
  Array.isArray(value) && value.length > 0 && value.every((item) => item);

// What `update` accepts, field by field; anything else is MOD_UPDATE_INVALID (400).
const SETTINGS = {
  developmentMode: (v) => typeof v === "boolean",
  appliesTo: (v) =>
    v === null || v === "all" || (isList(v) && v.every((id) => isCodingCli(id))),
  projectIds: (v) =>
    v === "all" ||
    (Array.isArray(v) && v.every((id) => typeof id === "string" && id.length > 0)),
  startLimitPerHour: (v) => Number.isSafeInteger(v) && v >= 1 && v <= 60,
  order: (v) => Number.isSafeInteger(v) && v >= 0,
};

/**
 * Ties the mod store, the supervisor and the host API to the application: submitting,
 * approving and running mods, and the tools they offer to sessions. Mod code never runs
 * here. With `AGENTPIER_MODS=off` nothing starts and no tool is offered.
 */
export function createModService(
  services,
  {
    dataDir,
    env = process.env,
    routeTimeoutMs,
    live,
    supervisorOptions = {},
    hookOptions = {},
  } = {},
) {
  const enabledGlobally = env.AGENTPIER_MODS !== "off";
  let closed = false;
  // The hook service reads the store's records once and starts over when they change.
  let forgetRecords = () => {};
  const announce = () => {
    forgetRecords();
    modsChanged(services.live);
  };
  // The app attaches its live hub after the services exist: look it up on each use.
  const hub = {
    define: (topic) => (live ?? services.live)?.define?.(topic),
    remove: (name) => (live ?? services.live)?.remove?.(name),
    invalidate: (name) => (live ?? services.live)?.invalidate?.(name),
  };
  const store = new ModStore({ dataDir, onChange: announce });
  // AgentPier's own lines; the supervisor marks the mod's output as the mod's.
  const log = (id, line) => store.appendLog(id, line, "agentpier");
  const hostApi = createModHostApi(services, {
    store,
    signal: (topic) => hub.invalidate(topic),
  });
  const supervisor = new ModSupervisor({
    ...supervisorOptions,
    log: (id, line, source) => store.appendLog(id, line, source),
    flushLog: (id) => store.flushLog(id),
    // A mod only ever sees MOD_* codes: anything else is an internal error to it.
    onRequest: async (modId, method, params) => {
      try {
        return await hostApi.handle(modId, method, params);
      } catch (error) {
        if (typeof error?.code === "string" && error.code.startsWith("MOD_")) throw error;
        throw Object.assign(new Error("The host could not handle the request."), {
          code: "MOD_INTERNAL",
          status: 500,
        });
      }
    },
  });
  supervisor.on("status", announce);
  const hooks = createModHooks(services, {
    ...hookOptions,
    store,
    supervisor,
    log,
    enabledGlobally,
  });
  forgetRecords = () => hooks.invalidate();
  const routes = createModRoutes({ store, supervisor, timeoutMs: routeTimeoutMs });
  const webReports = createWebReports({ store, log });
  const liveReads = createModLive({ store, supervisor, timeoutMs: routeTimeoutMs });
  const topics = createModTopics({
    hub,
    store,
    read: (id, name) => liveReads.readLive(id, name),
    log,
  });
  // A mod that stops or stays failed (restart budget used up) has no topics, except
  // while reconcile restarts it under a goal: its followers keep their subscription.
  const restarting = new Set();
  supervisor.on("status", (id, { state }) => {
    if (state === "failed" || (state === "stopped" && !restarting.has(id)))
      topics.drop(id);
  });

  // One chain of lifecycle steps per mod, so an old and a new process never overlap.
  const chains = new Map();
  const started = new Map(); // mod id -> the revision its process was started on
  const lifecycle = (id, task) => {
    const run = (chains.get(id) ?? Promise.resolve()).then(task).catch((error) => {
      try {
        log(id, `Lifecycle step failed: ${error?.message ?? error}`);
      } catch {
        // The mod may be gone; there is no log to write to.
      }
    });
    chains.set(id, run);
    return run;
  };

  function wanted(id) {
    if (!enabledGlobally || closed) return null;
    let record;
    try {
      record = store.get(id);
    } catch {
      return null;
    }
    if (!record.enabled || !record.revision || !record.manifest?.server) return null;
    return {
      revision: record.revision,
      spec: {
        cwd: store.revisionDir(id, record.revision),
        entry: record.manifest.server,
        storageDir: store.storageDir(id),
      },
    };
  }

  // Brings the process of one mod in line with its record (start, restart, stop) and
  // logs each start and stop with `reason`: enabled, disabled, approved, updated,
  // rolled back, server start.
  const reconcile = (id, reason) =>
    lifecycle(id, async () => {
      const goal = wanted(id);
      const state = supervisor.status(id).state;
      const note = (line) =>
        log(id, `${line[0].toUpperCase()}${line.slice(1)} (${reason}).`);
      if (!goal) {
        started.delete(id);
        topics.drop(id);
        if (state !== "stopped") {
          await supervisor.stop(id);
          note("stopped");
        }
        await hostApi.releaseStorage(id);
        return;
      }
      if (started.get(id) === goal.revision && RUNNING_OR_COMING.includes(state)) return;
      restarting.add(id);
      try {
        if (state !== "stopped") {
          await supervisor.stop(id);
          note("stopped");
        }
        await hostApi.releaseStorage(id);
        started.set(id, goal.revision);
        note(`started revision ${goal.revision.slice(0, 8)}`);
        supervisor.start(id, goal.spec);
      } finally {
        restarting.delete(id);
      }
      topics.sync(id);
    });

  // The owner's page shows a tool's name and description; schemas stay on the server.
  const shownTools = (manifest) =>
    manifest && {
      ...manifest,
      tools: (manifest.tools ?? []).map(({ name, description }) => ({
        name,
        description,
      })),
    };
  // `manifest` is the installed one only: a mod never approved has none (the store
  // keeps its first request's), so a request is never read as the installed version;
  // a request's manifest is under `pending`.
  // A mod without a `server` entry runs no process: the supervisor calls it stopped
  // for good, so once enabled (and mods are on) it reads "app" (its web part is what
  // runs), and only while disabled "stopped".
  const statusOf = (record) => {
    const state = supervisor.status(record.id).state;
    const serverless = Boolean(record.revision) && !record.manifest?.server;
    return serverless && record.enabled && enabledGlobally && state === "stopped"
      ? "app"
      : state;
  };
  const view = (record) => ({
    hookNotes: hooks.skippedFor(record),
    ...record,
    // Whether the installed version has a process; true until a version is approved.
    hasServer: record.revision ? Boolean(record.manifest?.server) : true,
    manifest: record.revision ? shownTools(record.manifest) : null,
    pending: record.pending && {
      ...record.pending,
      manifest: shownTools(record.pending.manifest),
      hookNotes: outdatedHooks(record.pending.manifest).map((note) => ({
        modId: record.id,
        ...note,
      })),
    },
    web: enabledGlobally ? webEntryOf(record) : null,
    status: statusOf(record),
    effectiveAppliesTo:
      record.appliesTo ?? (record.revision && record.manifest?.appliesTo) ?? "all",
  });

  async function reachableSession(sessionId) {
    let session = null;
    try {
      session = (await services.sessions.get(sessionId)) ?? null;
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
    if (!isOwnerInteractiveSession(session, services))
      throw fail("MOD_SESSION_UNKNOWN", 404, "sessionUnknown");
    return session;
  }

  async function announcePending(manifest, isNew) {
    services.inbox?.changed();
    const { pendingNewTitle, pendingChangeTitle, pendingPreview } = messages();
    try {
      await services.notifications?.notify({
        kind: "mod",
        [modOrigin]: true,
        modId: manifest.id,
        eventId: `mod-pending-${manifest.id}-${Date.now()}`,
        title: (isNew ? pendingNewTitle : pendingChangeTitle)(manifest.name),
        preview: pendingPreview,
      });
    } catch {
      // A notice is advisory; the request is stored either way.
    }
  }

  const clashes = new Set();
  const reportClash = (id, exposedName, owner) => {
    const key = `${id}\n${exposedName}`;
    if (clashes.has(key)) return;
    clashes.add(key);
    try {
      log(
        id,
        `Tool ${exposedName} is not offered: the mod ${owner} offers the same name.`,
      );
    } catch {
      // The mod may be gone.
    }
  };

  const api = {
    enabledGlobally,
    hooks,

    start() {
      if (!enabledGlobally) return;
      try {
        for (const record of store.list()) void reconcile(record.id, "server start");
      } catch (error) {
        console.error(
          `AgentPier could not start mods: ${error?.code || "unknown error"}`,
        );
      }
    },

    async close() {
      closed = true;
      await Promise.allSettled([...chains.values()]);
      topics.dropAll();
      for (const id of started.keys())
        if (supervisor.status(id).state !== "stopped")
          try {
            log(id, "Stopped (server stop).");
          } catch {
            // The mod may be gone.
          }
      await supervisor.stopAll();
      await hostApi.flushStorage();
      store.flushLogs();
    },

    /** Waits until every mod storage write is on disk (before a backup reads it). */
    flushStorage: () => hostApi.flushStorage(),

    list: () => store.list().map(view),
    get: (id) => view(store.get(id)),

    async submit({ sessionId, path: relative }) {
      const session = await reachableSession(sessionId);
      const draft = await store.intake({
        sourceDir: path.resolve(session.cwd, String(relative ?? "")),
        rootDir: session.cwd,
      });
      const { id, revision, manifest, widening, changedFiles } = draft;
      let record = null;
      try {
        record = store.get(id);
      } catch (error) {
        if (error?.code !== "MOD_UNKNOWN") throw error;
      }
      const published = { id, outcome: "published", widening: [], changedFiles: [] };
      // The active code again: whatever waits for the owner stays untouched.
      if (record?.revision === revision) return published;
      if (record?.pending?.revision === revision)
        return { id, outcome: "pending", widening, changedFiles };
      if (record?.revision && !widening.length && record.developmentMode) {
        store.activate(id, revision, { submittedBy: sessionId });
        // The publish also clears an older request that waited for the owner.
        if (record.pending) services.inbox?.changed();
        await reconcile(id, "updated");
        return { ...published, changedFiles };
      }
      store.setPending(id, {
        revision,
        manifest,
        widening,
        changedFiles,
        sessionId,
        createdAt: new Date().toISOString(),
      });
      await announcePending(manifest, !record?.revision);
      return { id, outcome: "pending", widening, changedFiles };
    },

    // Only the revision the owner reviewed: a newer request must be looked at first.
    // No await between the check and the activation, so no submit can slip in.
    async approve(id, { revision } = {}) {
      if (typeof revision !== "string" || !revision)
        throw fail("MOD_UPDATE_INVALID", 400, "updateInvalid");
      const { pending } = store.get(id);
      if (!pending) throw fail("MOD_NO_PENDING", 409, "noPending");
      if (pending.revision !== revision)
        throw fail("MOD_PENDING_CHANGED", 409, "pendingChanged");
      store.activate(id, revision, { submittedBy: pending.sessionId ?? null });
      services.inbox?.changed();
      await reconcile(id, "approved");
      return api.get(id);
    },

    reject(id) {
      store.get(id);
      store.setPending(id, null);
      services.inbox?.changed();
      return api.get(id);
    },

    async setEnabled(id, enabled) {
      const record = store.get(id);
      if (enabled && !record.revision)
        throw fail("MOD_NOT_INSTALLED", 409, "notInstalled");
      store.patch(id, { enabled: Boolean(enabled) });
      await reconcile(id, enabled ? "enabled" : "disabled");
      return api.get(id);
    },

    update(id, settings) {
      store.get(id);
      const entries = Object.entries(settings ?? {});
      if (
        !settings ||
        typeof settings !== "object" ||
        Array.isArray(settings) ||
        !entries.length ||
        entries.some(
          ([key, value]) => !Object.hasOwn(SETTINGS, key) || !SETTINGS[key](value),
        )
      )
        throw fail("MOD_UPDATE_INVALID", 400, "updateInvalid");
      store.patch(id, Object.fromEntries(entries));
      return api.get(id);
    },

    async rollback(id) {
      store.rollback(id);
      await reconcile(id, "rolled back");
      return api.get(id);
    },

    async remove(id, { deleteData = false } = {}) {
      store.get(id);
      // In the mod's chain, but a failure reaches the caller and writes no log line:
      // the log of a mod being removed must not be recreated.
      const step = (chains.get(id) ?? Promise.resolve()).then(async () => {
        started.delete(id);
        topics.drop(id);
        await supervisor.stop(id);
        // No write still in flight may land after the data is deleted.
        await hostApi.releaseStorage(id);
        store.remove(id, { deleteData });
      });
      chains.set(
        id,
        step.catch(() => {}),
      );
      try {
        await step;
      } finally {
        services.inbox?.changed();
      }
    },

    /** A line in the mod's log, for problems AgentPier finds with it. */
    log: (id, line) => log(id, line),

    logs: (id, { tail = 200 } = {}) => {
      store.get(id);
      return store.readLog(id, { tail });
    },

    // In the order of the list (order, then id): a clashing name, possible only in a
    // damaged or hand-edited index, keeps the first mod's tool and drops the later one.
    toolsFor({ cli, projectId }) {
      if (!enabledGlobally) return [];
      const tools = [];
      const owners = new Map();
      for (const record of store.list()) {
        if (!record.enabled || !record.revision || !record.manifest) continue;
        if (supervisor.status(record.id).state !== "running") continue;
        if (!matches(record, cli, projectId)) continue;
        for (const tool of record.manifest.tools) {
          const exposedName = exposedToolName(record.id, tool.name);
          if (owners.has(exposedName)) {
            reportClash(record.id, exposedName, owners.get(exposedName));
            continue;
          }
          owners.set(exposedName, record.id);
          tools.push({ exposedName, modId: record.id, tool });
        }
      }
      return tools;
    },

    /** An HTTP-style call to a mod's route handler: `{ status, body }`. */
    callRoute: (id, request) => routes.callRoute(id, request),

    /** A file of the active web folder: `{ path, type }`, else MOD_UNKNOWN (404). */
    webFile: (id, revision, relativePath) =>
      resolveWebFile({ store, enabledGlobally }, id, revision, relativePath),

    /** The current value of one of the mod's live topics. */
    readLive: (id, name) => liveReads.readLive(id, name),

    /** A web part's failure or load, reported by the owner's browser, into the log. */
    webReport: (id, body) => webReports.report(id, body),

    async callTool(exposedName, input, { sessionId, cli, projectId }) {
      const found = api
        .toolsFor({ cli, projectId })
        .find((item) => item.exposedName === exposedName);
      if (!found) throw fail("MOD_TOOL_UNKNOWN", 404, "toolUnknown");
      return supervisor.call(
        found.modId,
        "tool.call",
        { tool: found.tool.name, input, session: { id: sessionId, cli, projectId } },
        CALL_TIMEOUT_MS,
      );
    },
  };
  return api;
}
