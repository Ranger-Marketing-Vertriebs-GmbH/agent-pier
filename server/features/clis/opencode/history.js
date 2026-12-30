import { serverMessages } from "../../../lib/i18n/de.js";
import { storedFolder } from "./data-copy.js";
import { problem } from "../../../lib/storage.js";
import { providerId } from "../../chat/history-files.js";
import { observeOpenCode } from "../../chat/opencode-observability.js";
import {
  listOpenCodeSessions,
  readOpenCodePage,
  readOpenCodeSubagent,
} from "../../chat/opencode-history-api.js";
import { OPENCODE_HISTORY_UNAVAILABLE } from "../../chat/opencode-history-store.js";
import { normalizeOpenCode } from "../../chat/opencode-rows.js";
import { discoverOpenCode } from "../../chat/slash-discovery-others.js";
import { configRoot } from "./profile.js";

// OpenCode history, page by page: over the session's server while it runs, else from the
// account's database. `history` is the ProviderHistory instance that knows the servers.

export const normalize = normalizeOpenCode;
export const observe = observeOpenCode;

/** The rows of a subagent whose parent is the session's own OpenCode session. */
export async function readSubagent(history, session, parentId, childId) {
  providerId(childId);
  history.environment(session);
  return readOpenCodeSubagent(history, session, { parentId, childId });
}

export async function list(history, session) {
  const found = await listOpenCodeSessions(history, session);
  return found.map(({ id, title, time }) => ({
    id,
    title: title || id,
    updatedAt: new Date(time.updated || Date.now()).toISOString(),
  }));
}

export const readPage = readOpenCodePage;

/**
 * What a launch takes for the observed or shown `provider/model`: with a provider
 * connection the model's id in that connection, and nothing for another provider's model.
 * A `#variant` goes along without a connection, for a conversation that has no model of
 * its own yet; any other keeps its variant itself.
 */
export function launchModel(session, shown) {
  const modelId = shown?.replace(/#[^#/]*$/, "");
  const own = session.provider?.cliModelId?.split("/")[0];
  if (!own || !modelId) return /#[\w.-]{1,100}$/.test(shown) ? shown : modelId;
  return modelId.startsWith(`${own}/`) ? modelId.slice(own.length + 1) : null;
}

/**
 * Reload needs identity and the latest model, never the complete conversation. A
 * session OpenCode does not have yet is created by the launch, which names its id.
 */
export async function readReloadContext(history, session, id) {
  providerId(id);
  history.environment(session);
  try {
    const content = await readPage(history, session, id, null);
    const { modelId } = content.observability.context;
    return { observability: { context: { modelId: launchModel(session, modelId) } } };
  } catch (error) {
    if (error.status === 404) return {};
    // OpenCode itself can still open what AgentPier cannot read, for example tables of
    // another version or a message above the limit: the reload only goes without the
    // last model.
    const unavailable =
      error.code === OPENCODE_HISTORY_UNAVAILABLE || error.status === 413;
    // The session being reloaded still runs OpenCode 1 on its data, which is copied
    // once it ended (session-reload-lifecycle.js): its database answers meanwhile.
    if (!unavailable && !error.inUse && !error.pending) throw error;
    let folder;
    try {
      folder = storedFolder(history.environment(session), history.home, id);
    } catch {
      if (unavailable) return {};
      throw error;
    }
    if (folder !== undefined && folder !== session.cwd)
      throw problem(serverMessages.chat.historyProjectMismatch, 409);
    return {};
  }
}

/** None: a session's server and launch report its changes. */
export function watchRoots() {
  return [];
}

export function slashCommands(scan, env, cwd) {
  return discoverOpenCode(scan, { root: configRoot(env, env.HOME), cwd });
}
