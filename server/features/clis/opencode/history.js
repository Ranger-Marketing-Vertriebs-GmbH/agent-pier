import { serverMessages } from "../../../lib/i18n/de.js";
import { storedFolder } from "./data-copy.js";
import { problem } from "../../../lib/storage.js";
import { providerId } from "../../chat/history-files.js";
import { observeOpenCode } from "../../chat/opencode-observability.js";
import { activeOpenCodeExport } from "../../chat/opencode-revert.js";
import {
  openCodeExport,
  readOpenCodePage,
  readOpenCodeSubagent,
} from "../../chat/opencode-history-api.js";
import { normalizeOpenCode } from "../../chat/opencode-rows.js";
import { discoverOpenCode } from "../../chat/slash-discovery-others.js";
import { configRoot } from "./profile.js";

// OpenCode history: from the session's own server while it runs, else from
// `opencode session export`. `history` is the ProviderHistory instance that knows the
// servers and runs and tracks the CLI calls.

export const normalize = normalizeOpenCode;
export const observe = observeOpenCode;

// Without `--standalone` a one-shot command starts OpenCode's background service.
const run = (history, session, args) =>
  history.opencode(session, ["--standalone", "session", ...args]);
const exported = async (history, session, id) =>
  openCodeExport(await run(history, session, ["export", id]), id);

/** The rows of a subagent whose parent is the session's own OpenCode session. */
export async function readSubagent(history, session, parentId, childId) {
  providerId(childId);
  history.environment(session);
  return readOpenCodeSubagent(history, session, { parentId, childId }, () =>
    exported(history, session, childId),
  );
}

export async function list(history, session) {
  const result = await run(history, session, ["list", "--format", "json"]);
  return (Array.isArray(result) ? result : [])
    .filter((entry) => entry?.directory === session.cwd)
    .map(({ id, title, updated }) => ({
      id,
      title: title || id,
      updatedAt: new Date(updated || Date.now()).toISOString(),
    }));
}

export async function read(history, session, id) {
  const content = activeOpenCodeExport(await exported(history, session, id));
  if (content.info.location.directory !== session.cwd)
    throw problem(serverMessages.chat.historyProjectMismatch, 409);
  return {
    ...normalizeOpenCode(content),
    observability: observeOpenCode(content),
    // Nothing to watch: only its server changes a session, and each export writes to
    // the database, which would lead to the next read.
    sources: [],
  };
}

/** The page over the session's server, or null when it comes from a full read. */
export async function readPage(history, session, id, state) {
  return readOpenCodePage(history, session, id, state, () =>
    exported(history, session, id),
  );
}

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
    const content =
      (await readPage(history, session, id, null)) ?? (await history.read(session, id));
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

/** None: a session's server and launch report its changes (see `read`). */
export function watchRoots() {
  return [];
}

export function slashCommands(scan, env, cwd) {
  return discoverOpenCode(scan, { root: configRoot(env, env.HOME), cwd });
}
