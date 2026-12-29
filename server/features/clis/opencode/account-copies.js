// The OpenCode 1 data copies of the accounts (clis/opencode/data-copy.js) as the owner
// sees and deletes them, one list per account the UI shows. A provider profile
// AgentPier generated has no entry of its own: its copies are listed with the account
// it was generated from, else with the local profile.
import path from "node:path";
import { serverMessages } from "../../../lib/i18n/de.js";
import { problem } from "../../../lib/storage.js";
import { safePath } from "../../plugins/plugin-schema.js";
import { deleteCopy, listCopies } from "./data-copy.js";
import { dataRoot } from "./profile.js";

const LOCAL = "local-opencode";

/** The account's OpenCode data folder; null when a link leads out of its profile. */
function dataFolder(accounts, account) {
  if (account.kind === "local")
    return path.resolve(
      dataRoot(
        { XDG_DATA_HOME: process.env.XDG_DATA_HOME, HOME: accounts.home },
        accounts.home,
      ),
    );
  const root = accounts.profile(account.id);
  const folder = path.join(root, "data", "opencode");
  try {
    safePath(path.join(path.dirname(folder), "x"), root);
  } catch {
    return null;
  }
  return folder;
}

/** The copies listed with account `id`, each with the id that names it there. */
function copiesOf(accounts, id) {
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
      const own = entry.id === id;
      return listCopies(folder).map((copy) => ({
        id: own ? copy.name : `${entry.id}~${copy.name}`,
        folder,
        name: copy.name,
        ...(own ? {} : { account: entry.name }),
        createdAt: copy.createdAt,
        bytes: copy.bytes,
      }));
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** What GET /api/accounts/:id/opencode-copies answers: no path, no content. */
export function openCodeCopies(accounts, id) {
  return {
    copies: copiesOf(accounts, id).map(
      ({ folder: _folder, name: _name, ...copy }) => copy,
    ),
  };
}

export async function deleteOpenCodeCopy(accounts, id, copyId) {
  const found = copiesOf(accounts, id).find((copy) => copy.id === copyId);
  if (!found) throw problem(serverMessages.accounts.openCodeDataCopyNotFound, 404);
  await deleteCopy(found.folder, found.name);
}
