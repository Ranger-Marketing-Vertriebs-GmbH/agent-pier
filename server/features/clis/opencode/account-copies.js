// The OpenCode 1 data copies of the accounts (clis/opencode/data-copy.js) as the owner
// sees and deletes them, one list per account the UI shows. A provider profile
// AgentPier generated has no entry of its own: its copies are listed with the account
// it was generated from, else with the local profile.
import path from "node:path";
import { serverMessages } from "../../../lib/i18n/de.js";
import { problem } from "../../../lib/storage.js";
import { messageIdentity } from "../../../lib/i18n/message-identity.js";
import { safePath } from "../../plugins/plugin-schema.js";
import { copyProblem, dataDirectory, deleteCopy, listCopies } from "./data-copy.js";

const LOCAL = "local-opencode";

/** The account's OpenCode data folder; null when a link leads out of its profile. */
function dataFolder(accounts, account) {
  // As the guard derives it: the server's own XDG_DATA_HOME reaches no launch.
  if (account.kind === "local")
    return dataDirectory(accounts.environment(account.id), accounts.home);
  const root = accounts.profile(account.id);
  const folder = path.join(root, "data", "opencode");
  try {
    safePath(path.join(path.dirname(folder), "x"), root);
  } catch {
    return null;
  }
  return folder;
}

/** The accounts whose copies are listed with account `id`, with their data folders. */
function foldersOf(accounts, id) {
  const account = accounts.find(id);
  const shown = new Set(accounts.list().map((entry) => entry.id));
  const generated = accounts.accounts.filter((entry) => {
    if (!entry.internal || entry.tool !== "opencode") return false;
    const source = entry.internal.sourceAccountId;
    return id === (shown.has(source) ? source : LOCAL);
  });
  return [account, ...generated]
    .filter((entry) => entry.tool === "opencode")
    .flatMap((entry) => {
      const folder = dataFolder(accounts, entry);
      if (!folder) return [];
      // A local account's folder is the user's own, wherever links put it.
      const boundary = entry.kind === "local" ? undefined : accounts.profile(entry.id);
      return [{ entry, folder, boundary, own: entry.id === id }];
    });
}

/** The copies listed with account `id`, each with the id that names it there. */
function copiesOf(accounts, id) {
  return foldersOf(accounts, id)
    .flatMap(({ entry, folder, boundary, own }) =>
      listCopies(folder).map((copy) => ({
        id: own ? copy.name : `${entry.id}~${copy.name}`,
        folder,
        boundary,
        name: copy.name,
        ...(own ? {} : { account: entry.name }),
        createdAt: copy.createdAt,
        bytes: copy.bytes,
      })),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The first remembered failure among the folders listed with `id`. */
function problemOf(accounts, id) {
  for (const { entry, folder, own } of foldersOf(accounts, id)) {
    const failure = copyProblem(folder);
    if (failure)
      return {
        message: failure.message,
        ...messageIdentity(failure.message),
        ...(own ? {} : { account: entry.name }),
      };
  }
}

/**
 * What GET /api/accounts/:id/opencode-copies answers, no path and no content, and why
 * the last copy failed.
 */
export function openCodeCopies(accounts, id) {
  const failure = problemOf(accounts, id);
  return {
    ...(failure ? { problem: failure } : {}),
    copies: copiesOf(accounts, id).map(
      ({ folder: _folder, boundary: _boundary, name: _name, ...copy }) => copy,
    ),
  };
}

export async function deleteOpenCodeCopy(accounts, id, copyId) {
  const found = copiesOf(accounts, id).find((copy) => copy.id === copyId);
  if (!found) throw problem(serverMessages.accounts.openCodeDataCopyNotFound, 404);
  await deleteCopy(found.folder, found.name, { boundary: found.boundary });
}
