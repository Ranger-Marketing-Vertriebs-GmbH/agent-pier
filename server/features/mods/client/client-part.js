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

/**
 * Connects this process to AgentPier. `tools` maps each tool name of mod.json to
 * `async (input, session) => result`; `onStart(host)` runs once AgentPier has
 * greeted the mod (restore schedules from storage there). Returns the host API.
 */
export function connect({ tools = {}, onStart } = {}) {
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
    storage: {
      get: (key) => call("storage.get", { key }),
      set: (key, value) => call("storage.set", { key, value }),
      delete: (key) => call("storage.delete", { key }),
      list: () => call("storage.list"),
    },
  };
  return host;
}
