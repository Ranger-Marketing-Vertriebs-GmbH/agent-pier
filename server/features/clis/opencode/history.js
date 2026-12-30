import { serverMessages } from "../../../lib/i18n/de.js";
import { storedFolder } from "./data-copy.js";
import { problem } from "../../../lib/storage.js";
import { providerId } from "../../chat/history-files.js";
import { observeOpenCode } from "../../chat/opencode-observability.js";
import {
  readOpenCodePage,
  readOpenCodeSubagent,
} from "../../chat/opencode-history-api.js";
import { normalizeOpenCode } from "../../chat/opencode-rows.js";
import { discoverOpenCode } from "../../chat/slash-discovery-others.js";
import { configRoot } from "./profile.js";
import { oneShot } from "./definition.js";

// OpenCode history, page by page over a server: the session's own while it runs, else
// one started for the read (read-server.js). `history` is the ProviderHistory instance
// that knows the servers and tracks what it started.

export const normalize = normalizeOpenCode;
export const observe = observeOpenCode;

/** The rows of a subagent whose parent is the session's own OpenCode session. */
export async function readSubagent(history, session, parentId, childId) {
  providerId(childId);
  history.environment(session);
  return readOpenCodeSubagent(history, session, { parentId, childId });
}

export async function list(history, session) {
  const result = await history.opencode(session, oneShot.sessionList);
  return (Array.isArray(result) ? result : [])
    .filter((entry) => entry?.directory === session.cwd)
    .map(({ id, title, updated }) => ({
      id,
      title: title || id,
      updatedAt: new Date(updated || Date.now()).toISOString(),
    }));
}

export const readPage = readOpenCodePage;

/**
 * What a launch takes for the observed `provider/model`: with a provider connection
 * the model's id in that connection, and nothing for another provider's model.
 */
function launchModel(session, modelId) {
  const own = session.provider?.cliModelId?.split("/")[0];
  if (!own || !modelId) return modelId;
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
    // The session being reloaded still runs OpenCode 1 on its data, which is copied
    // once it ended (session-reload-lifecycle.js): its database answers meanwhile.
    if (!error.inUse && !error.pending) throw error;
    let folder;
    try {
      folder = storedFolder(history.environment(session), history.home, id);
    } catch {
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
