// The mod side of the client library. scripts/build-mod-client.mjs joins it with
// mod-rpc.js into agentpier-mod.mjs, the single file every mod folder carries; edit
// this file (or mod-rpc.js) and rebuild, never agentpier-mod.mjs itself.
import { format } from "node:util";
import { createRpcPeer } from "../mod-rpc.js";

const API_VERSION = 1;
const HOST_TIMEOUT_MS = 90_000;
// sessions.start may wait a minute for a resume, then launch and deliver.
const START_TIMEOUT_MS = 180_000;

const clientError = (code, message) => Object.assign(new Error(message), { code });

// A route or live result must be JSON and at most 512 KiB: the host refuses more, and
// a line over the RPC limit would never arrive, so the mod answers with an error.
const RESULT_MAX_BYTES = 512 * 1024;
function sendable(value) {
  let size;
  try {
    size = Buffer.byteLength(JSON.stringify(value) ?? "null");
  } catch {
    size = Infinity;
  }
  if (size > RESULT_MAX_BYTES)
    throw clientError(
      "MOD_ROUTE_RESULT",
      "The result is not JSON or larger than 512 KiB.",
    );
  return value;
}

// A handler error's status counts for 400-599 except 401 and 407, which would make the
// browser ask for a sign-in; anything else answers 500.
const errorStatus = (status) =>
  Number.isInteger(status) &&
  status >= 400 &&
  status <= 599 &&
  status !== 401 &&
  status !== 407
    ? status
    : 500;

// "GET /items/:id" -> { method, segments }; a ":name" segment captures its value.
const compileRoutes = (routes) =>
  Object.entries(routes).map(([key, handler]) => {
    const [method, pattern = ""] = key.split(" ");
    return { method, segments: pattern.split("/").filter(Boolean), handler };
  });
const decode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
function matchRoute(table, method, path) {
  const parts = String(path).split("/").filter(Boolean);
  for (const route of table) {
    if (route.method !== method || route.segments.length !== parts.length) continue;
    const params = {};
    const fits = route.segments.every((segment, index) => {
      if (!segment.startsWith(":")) return segment === parts[index];
      params[segment.slice(1)] = decode(parts[index]);
      return true;
    });
    if (fits) return { handler: route.handler, params };
  }
  return null;
}

/**
 * Connects this process to AgentPier. `tools` maps each tool name of mod.json to
 * `async (input, session) => result`; `onStart(host)` runs once AgentPier has
 * greeted the mod (restore schedules from storage there). `routes` maps
 * "METHOD /path/:name" to `async ({ query, body, params }) => value` (the web part's
 * HTTP-style calls; a handler may throw an error with a `status`), `live` maps a
 * topic name of mod.json to `async () => value`. `hooks` maps a hook point of
 * mod.json to `async (payload, { point, version, session }) => result`: an event hook's
 * result is ignored; a filter hook returns an object to replace the value, undefined
 * to leave it, or false to veto. Returns the host API.
 */
export function connect({
  tools = {},
  routes = {},
  live = {},
  hooks = {},
  onStart,
} = {}) {
  const routeTable = compileRoutes(routes);
  // stdout carries the protocol: everything else a mod prints goes to stderr, which
  // AgentPier writes to the mod log.
  const toLog = (...args) => process.stderr.write(`${format(...args)}\n`);
  console.log = toLog;
  console.info = toLog;
  console.debug = toLog;
  const protocol = process.stdout.write.bind(process.stdout);
  process.stdout.write = (...args) => process.stderr.write(...args);

  let host;
  let greeted = false;
  const peer = createRpcPeer({
    write: (text) => protocol(text),
    onGarbage: (line) =>
      process.stderr.write(`Unreadable message from AgentPier: ${line.slice(0, 200)}\n`),
    onRequest: async (method, params) => {
      if (method === "mod.hello") {
        if (!greeted && onStart) {
          // After the answer is written: AgentPier counts the mod as running then.
          setImmediate(async () => {
            try {
              await onStart(host);
            } catch (error) {
              console.error("onStart failed:", error);
            }
          });
        }
        greeted = true;
        return { apiVersion: API_VERSION };
      }
      if (method === "tool.call") {
        const name = params?.tool;
        if (typeof name !== "string" || !Object.hasOwn(tools, name))
          throw clientError("MOD_TOOL_UNKNOWN", `This mod has no tool ${String(name)}.`);
        const result = await tools[name](params.input ?? {}, params.session ?? {});
        return result === undefined ? null : result;
      }
      if (method === "route.call") {
        const found = matchRoute(routeTable, params?.method, params?.path);
        if (!found)
          return {
            status: 404,
            body: { error: `No route ${params?.method} ${params?.path}` },
          };
        try {
          const value = await found.handler({
            query: params.query ?? {},
            body: params.body ?? null,
            params: found.params,
          });
          return { status: 200, body: sendable(value === undefined ? null : value) };
        } catch (error) {
          if (error?.code === "MOD_ROUTE_RESULT") throw error;
          const status = errorStatus(error?.status);
          return { status, body: { error: String(error?.message ?? error) } };
        }
      }
      if (method === "live.read") {
        const name = params?.name;
        if (typeof name !== "string" || !Object.hasOwn(live, name))
          throw clientError(
            "MOD_LIVE_UNKNOWN",
            `This mod has no live topic ${String(name)}.`,
          );
        const value = await live[name]();
        return { value: sendable(value === undefined ? null : value) };
      }
      if (method === "hook.event" || method === "hook.filter") {
        const point = params?.point;
        if (
          typeof point !== "string" ||
          !Object.hasOwn(hooks, point) ||
          typeof hooks[point] !== "function"
        )
          throw clientError("MOD_HOOK_UNKNOWN", `This mod has no hook ${String(point)}.`);
        const filter = method === "hook.filter";
        const context = {
          point,
          version: params.version,
          session: params.session ?? null,
        };
        const result = await hooks[point](
          filter ? params.value : params.payload,
          context,
        );
        if (!filter) return {};
        if (result === undefined) return {};
        if (result === false) return { veto: true };
        if (result === null || typeof result !== "object" || Array.isArray(result))
          throw clientError(
            "MOD_HOOK_RESULT",
            "A filter hook returns an object, undefined or false.",
          );
        return { value: sendable(result) };
      }
      throw clientError("MOD_METHOD_UNKNOWN", `Unknown method ${String(method)}.`);
    },
  });
  process.stdin.on("data", (chunk) => peer.feed(chunk));
  // AgentPier closed the pipe: it stopped the mod.
  process.stdin.on("end", () => {
    peer.close();
    process.exit(0);
  });

  const call = (method, params = {}, timeoutMs = HOST_TIMEOUT_MS) =>
    peer.request(method, params, timeoutMs);
  host = {
    modId: process.env.AGENTPIER_MOD_ID,
    storageDir: process.env.AGENTPIER_MOD_STORAGE,
    notify: (title, message) =>
      call("notify.send", message === undefined ? { title } : { title, message }),
    sessions: {
      list: () => call("sessions.list"),
      send: (sessionId, text) => call("sessions.send", { sessionId, text }),
      start: (params) => call("sessions.start", params, START_TIMEOUT_MS),
    },
    live: { signal: (name) => call("live.signal", { name }) },
    storage: {
      get: (key) => call("storage.get", { key }),
      set: (key, value) => call("storage.set", { key, value }),
      delete: (key) => call("storage.delete", { key }),
      list: () => call("storage.list"),
    },
  };
  return host;
}
