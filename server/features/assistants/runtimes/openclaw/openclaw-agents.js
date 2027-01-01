import { agentCreateTimeoutMs, agentDeleteTimeoutMs } from "./gateway-client.js";
import { configWrite } from "./live-patch.js";
import { waitForAgentInRoster } from "./agent-roster.js";
import {
  admissionDone,
  degradedAgents,
  noteRefusal,
  pendingAdmission,
  restartableRefusal,
  settledAdmission,
} from "./agent-admission.js";
import { openClawMemory } from "./openclaw-memory.js";
import { discoverAccountModels, onAccountLogin } from "./account-model-discovery.js";
import {
  wikiError,
  wikiGetParams,
  wikiRefusalListing,
  wikiListing,
  wikiPageOf,
} from "./openclaw-wiki.js";
import { openClawUsage } from "./openclaw-usage.js";

// With semantic memory search on, the first search after a start or ten idle minutes
// loads the embedding model: 6 to 9 s on an Apple silicon Mac, more than the client's
// default 10 s on a busy one.
const memorySearchTimeoutMs = 30000;

// Binds the methods `over(current)` builds to the supervisor's client of each call,
// with `on(connection)` binding them to the client behind a handle of
// host.connection() (openclaw-sessions.js explains the bound view).
export const boundPort = (over, supervisor, clientOf) => ({
  ...over(() => supervisor.client),
  on: (connection) => Object.freeze(over(() => clientOf(connection))),
});

/**
 * The agents sub-port (agent-runtime.js): OpenClaw's agent roster. agents.create,
 * agents.update and agents.delete write OpenClaw's configuration, so each waits for
 * the connection's admission and runs after every earlier configuration write on it
 * (live-patch.js `configWrite`), on the one client it started on; a create and a
 * delete with their own longer budgets (gateway-client.js). The admission
 * state is per connection (agent-admission.js). Answers are OpenClaw's own
 * (`{ agents }`, `{ agentId }`).
 */
export const openClawAgents = (supervisor, clientOf) =>
  boundPort(agentsOver, supervisor, clientOf);

function agentsOver(current) {
  const call = async (...args) => current().call(...args);
  // One client for the wait and the write, as the write is serialized on it.
  const write = async (method, params, ...options) => {
    const client = current();
    return configWrite(client, (call) => call(method, params, ...options));
  };
  // An agent now on a ChatGPT login finds its account's models (account-model-
  // discovery.js) in the background, on the client of the write.
  const discover = (agentId, model) => {
    if (typeof agentId === "string" && onAccountLogin(model))
      discoverAccountModels(current(), [agentId]);
  };
  return {
    list: () => call("agents.list", {}),
    // The tokens and cost of all its sessions over the last days (openclaw-usage.js).
    usage: ({ agentId, days, now }) => openClawUsage(call).agent({ agentId, days, now }),
    create: async ({ name, workspace, model }) => {
      const created = await write(
        "agents.create",
        { name, workspace, model },
        { timeoutMs: agentCreateTimeoutMs },
      );
      discover(created?.agentId, model);
      return created;
    },
    update: async ({ agentId, name, model }) => {
      const updated = await write("agents.update", { agentId, name, model });
      discover(agentId, model);
      return updated;
    },
    delete: ({ agentId, deleteFiles }) =>
      write(
        "agents.delete",
        { agentId, deleteFiles },
        { timeoutMs: agentDeleteTimeoutMs },
      ),
    // Resolves once the roster names `agentId` (a new agent loads after its write).
    waitListed: async ({ agentId, ...options }) =>
      waitForAgentInRoster(current(), agentId, options),
    // Resolves once the runtime admitted the agents it prepares; never rejects.
    settled: async () => settledAdmission(current()),
    // Resolves once every agent was admitted or refused: true when it admitted any.
    admitted: async () => admissionDone(current()),
    // The runtime agent ids the connection refused to admit (synchronous).
    degraded: () => new Set(degradedAgents(current())),
    // Records an admission refusal a call reported; returns it, or null.
    noteRefusal: ({ error }) => noteRefusal(current(), error),
    // The refusal only says the Gateway still inspects the agent's database.
    admitting: (refusal) => refusal?.code === pendingAdmission,
    // The roster entry was refused for a reason a Gateway restart clears.
    restartable: (agent) => restartableRefusal(agent?.admissionRefusal),
  };
}

/**
 * The agentFiles sub-port: an agent's workspace files the Gateway serves
 * (AGENTS.md, MEMORY.md, …) and its memory search. `get` answers `{ file }` with
 * OpenClaw's `content`, `hash` or `missing`; `set` writes only over the expected
 * hash or absence it is given. `memory` is how OpenClaw writes its memory files
 * (openclaw-memory.js), pure and the same in every view.
 */
export const openClawAgentFiles = (supervisor, clientOf) =>
  boundPort(agentFilesOver, supervisor, clientOf);

const changedFile = /^agent file "[^"]*" changed since it was read$/;
function agentFilesOver(current) {
  const call = async (...args) => current().call(...args);
  return {
    memory: openClawMemory,
    get: ({ agentId, name }) => call("agents.files.get", { agentId, name }),
    set: ({ agentId, name, content, expectedHash, expectedMissing }) =>
      call("agents.files.set", {
        agentId,
        name,
        content,
        ...(expectedHash !== undefined && { expectedHash }),
        ...(expectedMissing !== undefined && { expectedMissing }),
      }).catch((error) => {
        // OpenClaw answers a file that changed meanwhile as INVALID_REQUEST; the port's
        // code for it is CONFLICT (agent-runtime.js).
        throw error?.answered && changedFile.test(error.remoteMessage ?? "")
          ? Object.assign(error, { code: "CONFLICT", status: 409 })
          : error;
      }),
    // OpenClaw's memory_search tool in the agent's main session. tools.invoke builds
    // only the Gateway's own tools (2026.10.9 tools-invoke-shared: no file tools, and
    // no view_image or pdf without an agent directory) yet checks the full allowlists,
    // so the Gateway logs once that read, write, edit, view_image and pdf are unknown
    // there. An agent's turns build them all; the names are OpenClaw's own.
    // The agent's memory wiki, read only (openclaw-wiki.js).
    wikiPages: async ({ agentId }) => {
      try {
        return wikiListing(await call("wiki.overview", { agentId }));
      } catch (error) {
        const listing = wikiRefusalListing(error);
        if (listing) return listing;
        throw wikiError(error);
      }
    },
    wikiPage: async ({ agentId, lookup }) => {
      try {
        return wikiPageOf(await call("wiki.get", wikiGetParams(agentId, lookup)));
      } catch (error) {
        throw wikiError(error);
      }
    },
    searchMemory: ({ agentId, query, maxResults }) =>
      call(
        "tools.invoke",
        {
          name: "memory_search",
          agentId,
          sessionKey: `agent:${agentId}:main`,
          args: { query, maxResults },
        },
        { timeoutMs: memorySearchTimeoutMs },
      ),
  };
}
