import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { codingCliIds, isCodingCli } from "../clis/catalog.js";
import { isOwnerInteractiveSession } from "./owner-sessions.js";
import { modOrigin } from "../notifications/push-origin.js";
import { sessionScope } from "../chat/chat-delivery.js";
import {
  launchDefaults,
  launchModes,
} from "../assistants/coding-sessions/session-options.js";
import { signalLive } from "./mod-live.js";
import { privateDirectory, readJSON } from "../../lib/storage.js";

/*
 * What a mod's process may ask AgentPier to do (the supervisor calls `handle` for each
 * request of the mod). Every method checks a permission of the mod's ACTIVE manifest
 * first; a mod without an active revision has none. Errors carry `code` and `status`,
 * which the supervisor turns into the JSON-RPC error. Texts are English: a mod reads them.
 */
const HOUR_MS = 3_600_000;
const NOTIFY_PER_HOUR = 30;
const KEY_MAX = 200;
const VALUE_MAX_BYTES = 256 * 1024;
const FILE_MAX_BYTES = 16 * 1024 * 1024;
const RESUME_POLL_MS = 500;
const RESUME_TIMEOUT_MS = 60_000;
const RESUME_MAX_POLLS = RESUME_TIMEOUT_MS / RESUME_POLL_MS;
const DEFAULT_START_LIMIT = 6;
const RELOAD_ACTIVE = ["waiting", "reloading"];

const fail = (code, status, message) =>
  Object.assign(new Error(message), { code, status });

const text = (max) => z.string().min(1).max(max);
const schemas = {
  "notify.send": z.strictObject({
    title: text(120),
    message: z.string().max(1000).optional(),
  }),
  "sessions.list": z.strictObject({}),
  "sessions.send": z.strictObject({ sessionId: text(200), text: text(32000) }),
  "sessions.start": z
    .strictObject({
      sessionId: text(200).optional(),
      projectId: text(200).optional(),
      cli: z.string().refine(isCodingCli, "must be the id of a coding CLI").optional(),
      launchMode: text(40).optional(),
      text: text(32000),
    })
    .refine((p) => p.sessionId !== undefined || p.projectId !== undefined, {
      message: "sessionId or projectId is required",
    }),
  "live.signal": z.strictObject({ name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,30}$/) }),
  "storage.get": z.strictObject({ key: text(KEY_MAX) }),
  "storage.set": z.strictObject({
    key: text(KEY_MAX),
    value: z.unknown().refine((value) => value !== undefined, "value is required"),
  }),
  "storage.delete": z.strictObject({ key: text(KEY_MAX) }),
  "storage.list": z.strictObject({}),
};
const permissionOf = (method) => {
  if (method === "sessions.list") return "sessions.read";
  const group = method.split(".")[0];
  return ["storage", "notify", "live"].includes(group) ? group : method;
};

function parseParams(method, params) {
  const result = schemas[method].safeParse(params ?? {});
  if (!result.success)
    throw fail(
      "MOD_PARAMS_INVALID",
      400,
      `Invalid parameters for ${method}: ${result.error.issues
        .map((issue) => `${issue.path.join(".") || "params"} ${issue.message}`)
        .join("; ")}`,
    );
  return result.data;
}

// A whole file renamed into place, written without blocking the event loop.
async function writeAtomic(file, text) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await fsp.open(tmp, "wx", 0o600);
    try {
      await handle.writeFile(text);
    } finally {
      await handle.close();
    }
    await fsp.rename(tmp, file);
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

/** A session's project for mods: the first project of its AgentPier grant, else null. */
export const modSessionProjectId = (services, sessionId) =>
  services.sessionMcp?.grantFor(sessionId)?.projectIds?.[0] ?? null;

export function createModHostApi(
  services,
  {
    store,
    now = Date.now,
    pollMs = RESUME_POLL_MS,
    writeText = writeAtomic,
    signal,
  } = {},
) {
  // Sliding one-hour windows, in memory: a restart of AgentPier resets them.
  const windows = new Map();
  const slot = (key, limit) => {
    const at = now();
    const times = (windows.get(key) || []).filter((time) => at - time < HOUR_MS);
    if (times.length >= limit) {
      windows.set(key, times);
      return false;
    }
    times.push(at);
    windows.set(key, times);
    return true;
  };

  const projectIdOf = (sessionId) => modSessionProjectId(services, sessionId);

  async function sessionOrNull(id) {
    try {
      const session = (await services.sessions.get(id)) ?? null;
      return isOwnerInteractiveSession(session, services) ? session : null;
    } catch (error) {
      if (error?.status === 404) return null;
      throw error;
    }
  }

  async function deliver(session, body) {
    try {
      await services.chatDelivery.send(session.id, {
        deliveryId: randomUUID(),
        deliveryScope: sessionScope(session),
        text: body,
        submit: true,
      });
    } catch (error) {
      throw fail(
        "MOD_DELIVERY_FAILED",
        error?.status === 409 ? 409 : 502,
        "The session did not accept the text.",
      );
    }
  }

  // Resumes a stopped session and waits until it runs again.
  async function resume(session) {
    let result = await services.reload.request(session.id, {
      requestId: randomUUID(),
      mode: "now",
    });
    const deadline = now() + RESUME_TIMEOUT_MS;
    for (
      let polls = 0;
      RELOAD_ACTIVE.includes(result?.state) &&
      now() < deadline &&
      polls < RESUME_MAX_POLLS;
      polls++
    ) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      result = await services.reload.status(session.id);
    }
    if (result?.state === "failed") throw new Error("reload failed");
    const current = await services.sessions.get(session.id);
    if (current?.status !== "running") throw new Error("session did not resume");
    return current;
  }

  // The CLI whose default account the owner set, else the first of the registry.
  function defaultCli() {
    const defaults = services.preferences?.get?.().defaultAccountIds ?? {};
    return codingCliIds().find((id) => defaults[id]) ?? codingCliIds()[0];
  }

  // The replaced session's AgentPier tools, as a reload would grant them again, but
  // never the scope to write mods: a mod never starts a mod-writing session.
  function toolsSelection(session) {
    const tools = session.agentpierTools;
    if (!(tools?.enabled || tools?.regranted) || !tools.selection) return false;
    const scopes = (tools.selection.scopes ?? []).filter((s) => s !== "mods:author");
    if (!scopes.length && !tools.selection.allResources) return false;
    return { ...tools.selection, scopes };
  }

  // The mod's own launch mode must be one the CLI offers (its definition).
  function checkLaunchMode(tool, mode) {
    const valid = launchModes[tool] ?? [];
    if (mode !== undefined && !valid.includes(mode))
      throw fail(
        "MOD_LAUNCH_MODE_INVALID",
        400,
        `${tool} has no launch mode ${mode}; valid modes: ${valid.join(", ")}.`,
      );
  }

  // The mode the owner last launched this CLI with, else the CLI's default.
  const ownerLaunchMode = (tool) =>
    services.preferences?.lastLaunchMode?.(tool) ?? launchDefaults.launchMode[tool];

  function launchBody(modName, session, params) {
    // A replacement carries the original's sandbox, launch mode, AgentBus and tools:
    // it is never less sandboxed than the session it replaces. A launch mode the mod
    // names wins over the carried-over one.
    if (session)
      return {
        cwd: session.cwd,
        accountId: session.accountId,
        tool: session.tool,
        name: session.name,
        ...(session.sandbox?.profile ? { nonoProfile: session.sandbox.profile } : {}),
        ...(params.launchMode || session.launchMode
          ? { launchMode: params.launchMode ?? session.launchMode }
          : {}),
        agentbus: session.agentbus?.enabled !== false,
        agentpierTools: toolsSelection(session),
      };
    // A new session: what a launch with untouched options gets (as an agent's start),
    // with the mod's launch mode or the one the owner last selected for the CLI.
    const project = services.memory.project(params.projectId);
    const tool = params.cli ?? defaultCli();
    return {
      cwd: project.cwd,
      tool,
      name: project.name || modName,
      launchMode: params.launchMode ?? ownerLaunchMode(tool),
      agentbus: launchDefaults.agentbus,
      agentpierTools: launchDefaults.agentpierTools,
    };
  }

  // A fallback notice counts against the mod's notify window; beyond it none is sent.
  async function notifyOwner(modId, manifest, body) {
    if (!slot(`notify:${modId}`, NOTIFY_PER_HOUR)) return false;
    try {
      await services.notifications?.notify({
        kind: "mod",
        [modOrigin]: true,
        modId,
        eventId: randomUUID(),
        title: manifest.name,
        preview: body,
      });
    } catch {
      /* A notice is advisory; the caller already has its answer. */
    }
    return true;
  }

  async function startSession(modId, record, params) {
    const { manifest } = record;
    const notified = { sessionId: null, started: "notified", delivered: false };
    const limit =
      Number.isSafeInteger(record.startLimitPerHour) && record.startLimitPerHour > 0
        ? record.startLimitPerHour
        : DEFAULT_START_LIMIT;
    let target = null;
    let started = null;
    try {
      const session = params.sessionId ? await sessionOrNull(params.sessionId) : null;
      if (session || params.projectId)
        checkLaunchMode(session?.tool ?? params.cli ?? defaultCli(), params.launchMode);
      if (session?.status === "running") {
        await deliver(session, params.text);
        return { sessionId: session.id, started: "delivered", delivered: true };
      }
      if (!session && !params.projectId) throw new Error("unknown session");
      if (!slot(`start:${modId}`, limit)) throw new Error("limit");
      if (session) {
        // A session that cannot be resumed continues as a new one in the same place.
        target = await resume(session).catch(() => null);
        if (target) started = "resumed";
      }
      if (!target) {
        target = await services.launch(launchBody(manifest.name, session, params));
        started = "new";
      }
      await deliver(target, params.text);
      return { sessionId: target.id, started, delivered: true };
    } catch (error) {
      if (error?.code === "MOD_LAUNCH_MODE_INVALID") throw error;
      const sent = await notifyOwner(modId, manifest, params.text);
      // A session that exists is reported, so the mod does not start another one.
      const result = target
        ? { sessionId: target.id, started, delivered: false }
        : { ...notified };
      if (!sent) result.notified = false;
      return result;
    }
  }

  // One copy of each mod's kv.json in memory, read on first use and dropped when the
  // mod stops or is deleted (releaseStorage). Writes persist in the order they were
  // made, one at a time per mod, each as a whole file renamed into place; a call
  // resolves once its own write is on disk.
  const kvs = new Map();
  const kvFile = (modId) => path.join(store.storageDir(modId), "kv.json");
  function kvOf(modId) {
    let entry = kvs.get(modId);
    if (!entry) {
      const data = Object.assign(Object.create(null), readJSON(kvFile(modId), {}));
      entry = { data, written: Promise.resolve() };
      kvs.set(modId, entry);
    }
    return entry;
  }
  async function writeFile(modId, text) {
    privateDirectory(store.storageDir(modId));
    await writeText(kvFile(modId), text);
  }
  // After a failed write the copy may differ from the file: once every write queued
  // so far has settled, the file is read again, still on the mod's one queue.
  async function kvReady(modId) {
    const entry = kvOf(modId);
    while (entry.stale) {
      const written = entry.written;
      await written;
      if (entry.written !== written || !entry.stale) continue;
      entry.data = Object.assign(Object.create(null), readJSON(kvFile(modId), {}));
      entry.stale = false;
    }
    return entry;
  }
  // Applies `change` to the copy, unless the whole would exceed the limit, and persists.
  async function kvChange(modId, change, undo) {
    const entry = await kvReady(modId);
    change(entry.data);
    const serialized = JSON.stringify(entry.data);
    if (Buffer.byteLength(serialized) > FILE_MAX_BYTES) {
      undo(entry.data);
      throw fail("MOD_STORAGE_LIMIT", 413, "The mod storage is full (16 MiB).");
    }
    const write = entry.written.then(() => writeFile(modId, serialized));
    entry.written = write.catch(() => {
      entry.stale = true;
    });
    return write;
  }

  const methods = {
    async "notify.send"(modId, _record, { title, message }) {
      if (!slot(`notify:${modId}`, NOTIFY_PER_HOUR))
        throw fail("MOD_RATE_LIMIT", 429, "At most 30 notifications per hour.");
      const outcome = await services.notifications?.notify({
        kind: "mod",
        [modOrigin]: true,
        modId,
        eventId: randomUUID(),
        title,
        ...(message ? { preview: message } : {}),
      });
      return { sent: Boolean(outcome?.sent) };
    },
    async "sessions.list"() {
      const sessions = (await services.sessions.list()).filter((s) =>
        isOwnerInteractiveSession(s, services),
      );
      return sessions.map((s) => ({
        id: s.id,
        name: s.name,
        cli: s.tool,
        projectId: projectIdOf(s.id),
        status: s.status,
      }));
    },
    async "sessions.send"(_modId, _record, { sessionId, text: body }) {
      const session = await sessionOrNull(sessionId);
      if (!session) throw fail("MOD_SESSION_UNKNOWN", 404, "Unknown session.");
      if (session.status !== "running")
        throw fail("MOD_SESSION_NOT_RUNNING", 409, "The session is not running.");
      await deliver(session, body);
      return { delivered: true };
    },
    "sessions.start": startSession,
    "live.signal": (modId, record, { name }) => signalLive(signal, modId, record, name),
    async "storage.get"(modId, _record, { key }) {
      const { data } = await kvReady(modId);
      // A copy, so the caller never holds the stored object.
      return { value: key in data ? structuredClone(data[key]) : null };
    },
    async "storage.set"(modId, _record, { key, value }) {
      const serialized = JSON.stringify(value);
      if (serialized === undefined || Buffer.byteLength(serialized) > VALUE_MAX_BYTES)
        throw fail("MOD_STORAGE_LIMIT", 413, "A value may be at most 256 KiB.");
      let had, before;
      await kvChange(
        modId,
        (data) => {
          had = key in data;
          before = data[key];
          data[key] = JSON.parse(serialized);
        },
        (data) => (had ? (data[key] = before) : delete data[key]),
      );
      return { ok: true };
    },
    async "storage.delete"(modId, _record, { key }) {
      if (!(key in (await kvReady(modId)).data)) return { deleted: false };
      let before;
      await kvChange(
        modId,
        (copy) => {
          before = copy[key];
          delete copy[key];
        },
        (copy) => (copy[key] = before),
      );
      return { deleted: true };
    },
    async "storage.list"(modId) {
      return { keys: Object.keys((await kvReady(modId)).data) };
    },
  };

  return {
    /** Waits until every storage write that was made is on disk. */
    async flushStorage() {
      await Promise.all([...kvs.values()].map((entry) => entry.written));
    },
    /** Waits for the mod's storage writes, then drops its copy (stopped or deleted). */
    async releaseStorage(modId) {
      const entry = kvs.get(modId);
      if (!entry) return;
      let written;
      do {
        written = entry.written;
        await written;
      } while (entry.written !== written);
      if (kvs.get(modId) === entry) kvs.delete(modId);
    },
    async handle(modId, method, params) {
      if (typeof method !== "string" || !Object.hasOwn(methods, method))
        throw fail("MOD_METHOD_UNKNOWN", 404, `Unknown method ${String(method)}.`);
      const record = store.get(modId);
      const permission = permissionOf(method);
      if (!record.revision || !record.manifest?.permissions?.includes(permission))
        throw fail("MOD_PERMISSION", 403, `The mod lacks the ${permission} permission.`);
      const data = parseParams(method, params);
      return methods[method](modId, record, data);
    },
  };
}
