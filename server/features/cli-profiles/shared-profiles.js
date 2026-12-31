import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import {
  isRecord,
  profileLocation,
  readShared,
  applyShared,
  mergeShared,
  repaired,
  documents,
} from "./configuration.js";
import {
  importAssets,
  linkAssets,
  migrateSkillRecords,
  rebaseExtensions,
} from "./assets.js";
import { readJSON, writePrivate, problem } from "../../lib/storage.js";
import { safePath } from "../extensions/mcp-config.js";
import { nestedServers } from "../extensions/mcp-section.js";
import { fingerprint, synchronize } from "./synchronization.js";
import {
  baselineOf,
  baselineOutside,
  sameField,
  unusableSections,
  withoutEntries,
  withSections,
} from "./unusable-sections.js";
import { seedBundledSkills } from "./bundled-skills.js";
import { isCodingCli } from "../clis/catalog.js";
import { withoutForeignEntries } from "./foreign-entries.js";
import { cleanCopies } from "./first-sharing-copies.js";
import { SANDBOX_REFUSED } from "../nono/sandbox-refusal.js";
import { sandboxed } from "../accounts/sandbox-marker.js";
import { entryHashes, withEntry } from "./held-entries.js";
import { HeldExtensions } from "./held-extensions.js";

/**
 * `incoming` with AgentPier's own MCP entries (`owned`: `{ key, names }`) as the
 * canonical profile (`current`) holds them. They reach a managed account only from
 * the canonical profile; a differing copy there is a CLI's stale write (an exiting
 * Claude Code saving .claude.json), never the owner's edit to share.
 */
export function keepOwned(incoming, current, owned) {
  if (!owned?.names?.length || !owned.key) return incoming;
  const section = current[owned.key] || {};
  const theirs = incoming[owned.key];
  // A section of the wrong type holds no entry; made an empty one, it would count as
  // the removal of every server.
  if (theirs !== undefined && !isRecord(theirs)) return incoming;
  /** `entries` with the owned names as `canonical` holds them. */
  const ours = (entries, canonical) => {
    const kept = { ...entries };
    for (const name of owned.names)
      if (Object.hasOwn(canonical, name)) kept[name] = canonical[name];
      else delete kept[name];
    return kept;
  };
  const entries = ours(theirs, section);
  // OpenCode 2 keeps its servers one level deeper (extensions/mcp-section.js).
  const servers = owned.key === "mcp" ? nestedServers(theirs, "servers") : {};
  if (Object.keys(servers).length)
    entries.servers = ours(servers, nestedServers(section, "servers"));
  if (theirs === undefined && !Object.keys(entries).length) return incoming;
  return { ...incoming, [owned.key]: entries };
}

// Preserve original mixed files before modifying only extension fields; a copy taken
// earlier stays.
function keepOriginals(target) {
  for (const doc of documents(target)) {
    safePath(doc.file, target.boundary);
    const backup = doc.file + ".before-sharing";
    if (fs.existsSync(doc.file) && !fs.existsSync(backup)) {
      safePath(backup, target.boundary);
      fs.copyFileSync(doc.file, backup, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(backup, 0o600);
    }
  }
}

export class SharedCliProfiles {
  /** `ownedMcp(tool)`: AgentPier's MCP entries in the CLI, `{ key, names }` or null. */
  constructor({ accounts, ownedMcp = () => null }) {
    this.accounts = accounts;
    this.ownedMcp = ownedMcp;
    this.busy = new Set();
    this.held = new HeldExtensions(this);
    this.file = path.join(accounts.dataDir, "shared-cli-profiles.json");
  }
  resolve(id) {
    const account = this.accounts.get(id);
    if (!isCodingCli(account.tool))
      throw problem(serverMessages.cliProfiles.shellNoExtensions, 409);
    return `local-${account.tool}`;
  }
  summary(id) {
    const canonicalId = this.resolve(id);
    const state = readJSON(this.file, {});
    return {
      accountId: canonicalId,
      tool: this.accounts.get(canonicalId).tool,
      shared: true,
      conflicts: Object.entries(state)
        .filter(([key]) =>
          this.accounts.accounts.some(
            (account) => account.id === key && `local-${account.tool}` === canonicalId,
          ),
        )
        .flatMap(([accountId, value]) =>
          (value.conflicts || []).map((file) => ({ accountId, file })),
        ),
    };
  }
  /**
   * Where the managed `account` keeps its profile. A folder AgentPier refuses there
   * (clis/account-folder.js) concerns that account alone: null, unless `required`.
   */
  location(account, required) {
    try {
      return profileLocation(this.accounts, account.id);
    } catch (error) {
      if (required || error.code !== SANDBOX_REFUSED) throw error;
      console.warn(`An account was left out of the shared extensions: ${error.message}`);
      return null;
    }
  }
  /**
   * Imports each managed account of `id`'s CLI into the canonical profile (first
   * sharing), or reconciles the ones imported before; `sharedOnly` skips the accounts
   * never imported (`project`: first sharing waits for a launch, an extension change
   * or an explicit import). Nothing is read from an account in which a sandboxed session
   * has run: its changes wait for the owner (held-extensions.js).
   */
  migrate(id, { allowBusy = false, sharedOnly = false } = {}) {
    if (!allowBusy && this.busy.has(this.resolve(id)))
      throw problem(serverMessages.accounts.waitForPluginOperation, 409);
    const canonicalId = this.resolve(id),
      target = profileLocation(this.accounts, canonicalId);
    const state = readJSON(this.file, {});
    const { tool } = target.account;
    const owned = this.ownedMcp(tool);
    let empty = {};
    for (const account of this.accounts.accounts.filter(
      (account) =>
        account.tool === target.account.tool &&
        account.kind === "managed" &&
        !sandboxed(account) &&
        (!sharedOnly || state[account.id]),
    )) {
      const source = this.location(account, account.id === id);
      if (!source) continue;
      const conflicts = [];
      const shared = readShared(target),
        own = withoutForeignEntries(
          rebaseExtensions(readShared(source), source, target),
          this.accounts.dataDir,
          shared,
        );
      // What one side has in the wrong type neither deletes nor hides the other's. The
      // account's copies of AgentPier's own entries (`keepOwned`) never stand in.
      const malformed = unusableSections(own, tool);
      const usable = keepOwned(withSections(own, malformed), shared, owned);
      const without = withoutEntries(unusableSections(shared, tool), usable, malformed);
      empty = { ...withSections({}, without.empty, usable), ...empty };
      const mended = withSections(repaired(shared, usable, tool), without.none, shared);
      const theirs = keepOwned(repaired(own, mended, tool), mended, owned);
      // The sections neither side can use stay out of this account's round.
      const skipped = [...without.none, ...unusableSections(theirs, tool)];
      const current = withSections(mended, skipped),
        incoming = withSections(theirs, skipped);
      const write = (values) =>
        applyShared(target, withSections(values, skipped, shared));
      const saved = (state[account.id] ||= { profiles: {}, conflicts: [] });
      const previous = saved.profiles[source.root];
      if (previous) {
        const baseline = previous.baseline;
        if (baseline) {
          const last = baselineOutside(baseline, skipped);
          write(synchronize(current, incoming, last, conflicts));
          // Without a section the account says nothing about the entries it once had.
          const kept = skipped.filter((path) => sameField(malformed, path));
          previous.baseline = { ...baselineOf(baseline, kept), ...fingerprint(incoming) };
          saved.conflicts = [...new Set([...saved.conflicts, ...conflicts])];
          writePrivate(this.file, state);
        }
        continue;
      }
      for (const [key, value] of Object.entries(incoming)) {
        if (current[key] && value && typeof value === "object")
          for (const [name, entry] of Object.entries(value))
            if (
              Object.hasOwn(current[key], name) &&
              JSON.stringify(current[key][name]) !== JSON.stringify(entry)
            )
              conflicts.push(`${key}.${name}`);
      }
      const copiedSkills = importAssets(source, target, conflicts);
      write(mergeShared(current, incoming));
      migrateSkillRecords(this.accounts.dataDir, source, target, copiedSkills);
      // `sharedAt: null`: not yet written by `share` (an entry from before
      // AGENTPIER-542 has no `sharedAt` at all).
      saved.profiles[source.root] = {
        importedAt: new Date().toISOString(),
        conflicts,
        baseline: fingerprint(incoming),
        sharedAt: null,
      };
      saved.conflicts = [...new Set([...saved.conflicts, ...conflicts])];
      writePrivate(this.file, state);
    }
    if (Object.keys(empty).length) {
      const shared = readShared(target);
      const broken = unusableSections(shared, tool);
      const { empty: last } = withoutEntries(broken, empty);
      if (last.length) applyShared(target, withSections(shared, last, empty));
    }
    this.held.changed();
    return this.summary(id);
  }
  /**
   * Carries the canonical profile of `tool` to every managed account that shares it
   * already, as that account's next session start would (`prepare`), so that a
   * dormant account keeps no entry AgentPier replaced (an MCP header value that moved
   * into the key vault). It takes the first-sharing copy only for an account not yet
   * written (`share`), never for one shared before AGENTPIER-542, whose files may hold
   * the old header values. Answers the ids of the accounts that failed; never throws.
   */
  project(tool) {
    const state = readJSON(this.file, {});
    const shared = this.accounts.accounts.filter(
      (account) =>
        account.tool === tool && account.kind === "managed" && state[account.id],
    );
    if (!shared.length) return [];
    try {
      this.migrate(this.resolve(shared[0].id), { sharedOnly: true });
    } catch {
      return shared.map((account) => account.id);
    }
    const source = profileLocation(this.accounts, this.resolve(shared[0].id));
    const failed = [];
    for (const account of shared)
      try {
        this.share(account, source);
      } catch {
        failed.push(account.id);
      }
    return failed;
  }
  /**
   * Removes MCP header `values` that just moved into the key vault from the
   * first-sharing copies of every managed coding CLI account (first-sharing-copies.js,
   * AGENTPIER-542); a profile that cannot be located is skipped with a warning. Never
   * throws.
   */
  cleanCopies(values, { log = console } = {}) {
    const locations = [];
    for (const account of this.accounts.accounts)
      if (account.kind === "managed" && isCodingCli(account.tool))
        try {
          const target = profileLocation(this.accounts, account.id);
          const files = documents(target).map((doc) => doc.file);
          locations.push({ boundary: target.boundary, files });
        } catch {
          log.warn("A first-sharing copy could not be cleaned (PROFILE).");
        }
    cleanCopies(locations, values, log);
  }
  prepare(account, launch) {
    if (account.tool === "shell") return launch;
    this.migrate(account.id);
    const source = profileLocation(this.accounts, this.resolve(account.id));
    seedBundledSkills(this.accounts.dataDir, source);
    if (account.kind !== "managed") return launch;
    this.share(account, source, { start: true });
    return launch;
  }
  /**
   * Writes the canonical profile `source` into the managed `account`'s profile. The
   * first write (by a session start or a projection) keeps each original mixed file as
   * a private `.before-sharing` copy; later writes take none, so a file AgentPier
   * created itself, with MCP entries and their header values of that time, is never
   * copied (AGENTPIER-542). An account shared before that change (no `sharedAt`) may
   * hold such a file already: only a session start (`start`) copies it, as before,
   * never a projection, which runs when header values move. An account in which a
   * sandboxed session has run keeps its held entries, except the one of key `discard`.
   */
  share(account, source, { start = false, discard = null } = {}) {
    const target = profileLocation(this.accounts, account.id);
    const before = readJSON(this.file, {})[account.id]?.profiles[target.root];
    // An account never imported (sandboxed) was never written either.
    const shared = before ? before.sharedAt : null;
    if (shared === null || (shared === undefined && start)) keepOriginals(target);
    // Another AgentPier instance's entries in the canonical profile stay there.
    const canonical = withoutForeignEntries(readShared(source), this.accounts.dataDir);
    const { held, conflicts } = sandboxed(account)
      ? this.held.compare(account, source)
      : { held: [], conflicts: [] };
    const kept = held.filter((entry) => entry.key !== discard);
    const values = sandboxed(account)
      ? kept.reduce(withEntry, canonical)
      : withSections(
          canonical,
          unusableSections(canonical, account.tool),
          readShared(target),
        );
    applyShared(target, values);
    linkAssets(source, target);
    const state = readJSON(this.file, {});
    const saved = (state[account.id] ||= { profiles: {}, conflicts: [] });
    const profile = (saved.profiles[target.root] ||= { conflicts: [] });
    saved.conflicts = [...new Set([...saved.conflicts, ...conflicts])];
    const result = readShared(target);
    const skipped = unusableSections(result, account.tool);
    profile.baseline = {
      ...baselineOf(before?.baseline, skipped),
      ...fingerprint(withSections(result, skipped)),
    };
    profile.written = entryHashes(canonical);
    profile.sharedAt ??= new Date().toISOString();
    writePrivate(this.file, state);
    this.held.changed();
  }
}
