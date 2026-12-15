import { serverMessages } from "../../lib/i18n/de.js";

// What AgentPier asks of a mod's process on behalf of the owner's browser: HTTP-style
// route calls (and, in mod-live.js, live reads). The mod answers over the same RPC
// connection as tool calls; there is no cap on concurrent calls to a mod, as for tools.
export const ROUTE_TIMEOUT_MS = 30_000;
export const RESULT_MAX_BYTES = 512 * 1024;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const messages = () => serverMessages.mods;
const fail = (code, status, text) => Object.assign(new Error(text), { code, status });

/** The record of a mod with an active revision whose manifest grants `permission`, else 404. */
export function grantedRecord(store, id, permission) {
  let record = null;
  try {
    record = store.get(id);
  } catch (error) {
    if (error?.code !== "MOD_UNKNOWN") throw error;
  }
  if (!record?.revision || !record.manifest?.permissions.includes(permission))
    throw fail("MOD_UNKNOWN", 404, messages().modUnknown(id));
  return record;
}

/** A call to the mod's process; errors become MOD_TIMEOUT (504), MOD_NOT_RUNNING (503) or 502. */
export async function callMod(supervisor, id, method, params, timeoutMs) {
  try {
    return await supervisor.call(id, method, params, timeoutMs);
  } catch (error) {
    if (error?.code === "MOD_TIMEOUT")
      throw fail("MOD_TIMEOUT", 504, messages().routeTimeout);
    if (error?.code === "MOD_ROUTE_RESULT")
      throw fail("MOD_ROUTE_RESULT", 502, messages().routeResult);
    if (error?.code === "MOD_NOT_RUNNING" || error?.code === "MOD_STOPPED")
      throw fail("MOD_NOT_RUNNING", 503, error.message);
    throw fail("MOD_ROUTE_FAILED", 502, messages().routeFailed);
  }
}

/** The value if it is JSON that fits the answer limit, else MOD_ROUTE_RESULT (502). */
export function checkedResult(value) {
  let size;
  try {
    size = Buffer.byteLength(JSON.stringify(value) ?? "");
  } catch {
    size = Infinity;
  }
  if (size > RESULT_MAX_BYTES)
    throw fail("MOD_ROUTE_RESULT", 502, messages().routeResult);
  return value;
}

export function createModRoutes({ store, supervisor, timeoutMs = ROUTE_TIMEOUT_MS }) {
  return {
    /** `{ method, path, query, body }` of a request -> `{ status, body }` of the mod. */
    async callRoute(id, { method, path, query = {}, body = null }) {
      if (!METHODS.includes(method) || typeof path !== "string")
        throw fail("MOD_UNKNOWN", 404, messages().modUnknown(id));
      grantedRecord(store, id, "routes");
      const result = await callMod(
        supervisor,
        id,
        "route.call",
        { method, path, query, body },
        timeoutMs,
      );
      const status = result?.status;
      if (!Number.isInteger(status) || status < 100 || status > 599)
        throw fail("MOD_ROUTE_RESULT", 502, messages().routeResult);
      // Only 200 and the error statuses a handler may choose (client-part.js); a
      // status that would ask the browser to sign in (401, 407) or any other is a 500.
      const honoured =
        status === 200 || (status >= 400 && status !== 401 && status !== 407);
      return {
        status: honoured ? status : 500,
        body: checkedResult(result.body ?? null),
      };
    },
  };
}
