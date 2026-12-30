import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { privateDirectory, privateFolder } from "../../lib/storage.js";
import { sandboxed } from "../accounts/sandbox-marker.js";
import { sandboxRefusal } from "../nono/sandbox-refusal.js";

/**
 * What `accountFolder` needs to know of the managed `account` with the profile `base`.
 * Only a sandboxed session gains anything by a link in that folder, any other can write
 * what the link names itself. In an account that never had one a link is therefore the
 * owner's (a cache moved to another disk) and is used; later only the links it had
 * before the first one are (accounts/sandbox-marker.js).
 */
export const accountOwner = (account, base) => ({
  base,
  name: account.name,
  links: sandboxed(account) ? (account.ownLinks ?? {}) : true,
});

/** What the link `folder` names, or null for anything else. */
function linkTarget(folder) {
  try {
    return fs.readlinkSync(folder);
  } catch {
    return null;
  }
}

/**
 * The folder `name` below `root`, which is an account's profile or lies in it,
 * created when missing. The account's sessions may write the profile: a folder one of
 * them replaced by a link, on the way there too, is refused, so neither its mode nor a
 * file AgentPier keeps in it is changed behind that link.
 */
export function accountFolder(root, name, owner = {}) {
  const { base = root, name: account = path.basename(base), links = {} } = owner;
  const target = path.join(root, name);
  const refused = (message) => () => sandboxRefusal(message(account, name), 409);
  const { folderReplaced, folderUnusable } = serverMessages.accounts;
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  let folder = base;
  for (const step of path.relative(base, target).split(path.sep)) {
    folder = path.join(folder, step);
    const link = linkTarget(folder);
    if (link !== null && links === true) return privateDirectory(target);
    // Used as it is: a session could still swap the link before a change of its mode.
    if (link !== null && links[path.relative(base, folder)] === link) continue;
    privateFolder(folder, refused(link === null ? folderUnusable : folderReplaced));
  }
  return target;
}
