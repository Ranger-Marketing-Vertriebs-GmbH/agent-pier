import fs from "node:fs";
import { serverMessages } from "../../lib/i18n/de.js";
import { readJSON, problem } from "../../lib/storage.js";
import { sandboxed } from "../accounts/sandbox-marker.js";
import { applyShared, profileLocation, readShared } from "./configuration.js";
import { rebaseExtensions } from "./assets.js";
import { withoutForeignEntries } from "./foreign-entries.js";
import { compareProfiles, publicEntry, withTakenOver } from "./held-entries.js";

const LISTED = 200;

/**
 * The extensions that sandboxed sessions added or changed in their account and that no
 * other account gets by itself (held-entries.js), and the owner's decision on each.
 */
export class HeldExtensions {
  constructor(profiles) {
    this.profiles = profiles;
    this.accounts = profiles.accounts;
    this.listeners = new Set();
  }
  /** `listener()` runs when the state may have changed; returns how to stop. */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  changed() {
    for (const listener of this.listeners) listener();
  }
  /** `account`'s shared values against those of the shared profile at `source`. */
  compare(account, source) {
    const { dataDir } = this.accounts;
    const target = profileLocation(this.accounts, account.id);
    const state = readJSON(this.profiles.file, {})[account.id];
    return compareProfiles({
      account: withoutForeignEntries(
        rebaseExtensions(readShared(target), target, source),
        dataDir,
      ),
      // Another AgentPier instance's entries in the shared profile stay there.
      canonical: withoutForeignEntries(readShared(source), dataDir),
      profile: state?.profiles[target.root],
      owned: this.profiles.ownedMcp(account.tool),
      tool: account.tool,
    });
  }
  /** Every account of `id`'s CLI in which a sandboxed session has run. */
  list(id) {
    const source = profileLocation(this.accounts, this.profiles.resolve(id));
    const { tool } = source.account;
    const accounts = this.accounts.accounts
      .filter((item) => item.kind === "managed" && item.tool === tool && sandboxed(item))
      .map((account) => {
        const { id: accountId, name, sandboxedAt } = account;
        const row = { accountId, name, sandboxedAt, entries: [], total: 0 };
        try {
          const { root, boundary } = profileLocation(this.accounts, accountId);
          const folders = [boundary, fs.realpathSync(boundary)];
          row.folder = root;
          const { held } = this.compare(account, source);
          row.total = held.length;
          row.entries = held
            .slice(0, LISTED)
            .map((entry) => publicEntry(entry, tool, folders));
        } catch {
          // A session can leave a file that is no configuration, or a folder that is a link.
          row.unreadable = true;
        }
        return row;
      });
    return { tool, accounts };
  }
  /** The held entry the owner decided on, if it still is what the page showed. */
  find(id, { accountId, entryId, hash } = {}) {
    const canonicalId = this.profiles.resolve(id);
    if (this.profiles.busy.has(canonicalId))
      throw problem(serverMessages.accounts.waitForPluginOperation, 409);
    const source = profileLocation(this.accounts, canonicalId);
    const account = this.accounts.accounts.find(
      (item) => item.id === accountId && item.kind === "managed" && sandboxed(item),
    );
    if (!account || account.tool !== source.account.tool)
      throw problem(serverMessages.cliProfiles.heldAccountNotFound, 404);
    const entry = this.compare(account, source).held.find(
      (item) => item.hash === hash && publicEntry(item, account.tool).id === entryId,
    );
    if (!entry) throw problem(serverMessages.cliProfiles.heldEntryChanged, 409);
    return { account, source, entry };
  }
  /** Puts the entry into the shared profile; the other accounts get it as usual. */
  takeOver(id, choice) {
    const { account, source, entry } = this.find(id, choice);
    if (entry.blocked)
      throw problem(serverMessages.cliProfiles.sharedSectionInvalid, 409);
    applyShared(source, withTakenOver(readShared(source), entry, account.tool));
    // From now on the account holds a shared entry: its removal there reaches it too.
    this.profiles.share(account, source);
    return { account, kind: entry.kind };
  }
  /** Gives the account the shared profile's version of the entry back, or none. */
  discard(id, choice) {
    const { account, source, entry } = this.find(id, choice);
    this.profiles.share(account, source, { discard: entry.key });
    return { account, kind: entry.kind };
  }
}
