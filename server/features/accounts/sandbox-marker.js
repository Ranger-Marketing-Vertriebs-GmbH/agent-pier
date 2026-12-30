import fs from "node:fs";
import path from "node:path";

/**
 * Whether a sandboxed session may have written an account's folder. Everything AgentPier
 * finds there afterwards may come from that session, or from a program it left running:
 * a link in it is not followed (clis/account-folder.js), and its extensions reach no
 * other account by themselves (cli-profiles/shared-profiles.js). The mark is part of the
 * account's record, which no session is granted, and stays for the account's lifetime:
 * nothing says when such a program is gone.
 */
export const sandboxed = (account) => Boolean(account?.sandboxedAt);

/**
 * The links in `folder` and the providers' folders in it, by relative path. What cannot
 * be read is not noted: a link there is refused later, with its name; `skipped` gets the
 * reason, which is only known now.
 */
function linksIn(folder, skipped, prefix = "", depth = 0) {
  const links = {};
  const attempt = (name, read) => {
    try {
      return read();
    } catch (error) {
      if (error.code !== "ENOENT") skipped(name, error.code);
    }
  };
  const entries =
    attempt(prefix || ".", () => fs.readdirSync(folder, { withFileTypes: true })) || [];
  for (const entry of entries) {
    const name = path.join(prefix, entry.name);
    const file = path.join(folder, entry.name);
    if (entry.isSymbolicLink()) {
      const target = attempt(name, () => fs.readlinkSync(file));
      if (target !== undefined) links[name] = target;
    } else if (
      entry.isDirectory() &&
      depth < 2 &&
      name.split(path.sep)[0] === "providers"
    )
      Object.assign(links, linksIn(file, skipped, name, depth + 1));
  }
  return links;
}

/**
 * Marks the managed account `id`, before the sandboxed CLI starts. The links in its
 * profile are still the owner's own (a cache moved to another disk): they are noted, and
 * stay in use for as long as they name the same place.
 */
export function markSandboxed(accounts, id, { trustLinks = true, log = console } = {}) {
  const account = accounts.accounts?.find((entry) => entry.id === id);
  if (!account || sandboxed(account)) return;
  const skipped = (name, code) =>
    log.warn(
      `Links in the profile of account ${id} were not noted before its first sandboxed session: ${name} cannot be read (${code}). Sessions that need one of them are refused.`,
    );
  const links = trustLinks ? linksIn(accounts.profile(id), skipped) : {};
  account.sandboxedAt = new Date().toISOString();
  if (Object.keys(links).length) account.ownLinks = links;
  accounts.save(() => {
    delete account.sandboxedAt;
    delete account.ownLinks;
  });
}

/**
 * Marks the accounts of the sandboxed `sessions` started before there was a mark: the one
 * each runs on and, after a switch, the one it was started on. A link found now may be
 * theirs.
 */
export function markEarlierSessions(accounts, sessions) {
  for (const session of sessions)
    if (session.sandbox?.profile)
      for (const id of [session.accountId, session.deliveryAccountId])
        markSandboxed(accounts, id, { trustLinks: false });
}
