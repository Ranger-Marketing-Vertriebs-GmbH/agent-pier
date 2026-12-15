// What mods add to the owner's ⌘K search: their search entries (group "pages", they open
// the mod's page) and their commands (group "actions", they run a function). Only the
// owner's search reads this; the restricted users' index never imports it.
import { modRegistry } from "./registry.js";
import { withTerms } from "../../app/search-entries.js";

const same = (value) => ({ de: String(value ?? ""), en: String(value ?? "") });

// One alias entry per word of either language (an entry matches in both languages).
function aliasEntries(aliases) {
  const words = [...(aliases?.de || []), ...(aliases?.en || [])];
  return [...new Set(words)].map(same);
}

// Runs a command after the dialog closed; a throw or rejection is recorded as the mod's
// failure and never reaches the search dialog.
function guardedRun(command, registry) {
  return () => {
    // Recording must not throw either: a command never breaks the dialog.
    const fail = (error) => {
      try {
        registry.fail(command.modId, `command ${command.id}`, error);
      } catch {
        // nothing left to report to
      }
    };
    try {
      return Promise.resolve(command.run()).catch(fail);
    } catch (error) {
      fail(error);
      return Promise.resolve();
    }
  };
}

/**
 * Index entries (with terms) of the registered mod search entries `items` and `commands`
 * (the stored shapes of registry.js). The path under a label is the mod's name.
 */
export function modSearchEntries(items = [], commands = [], registry = modRegistry) {
  return [
    ...items.map((item) => ({
      id: item.id,
      group: "pages",
      label: item.label,
      path: same(item.modName),
      aliases: aliasEntries(item.aliases),
      target: { route: { view: "mod-page", modId: item.modId, page: item.path } },
    })),
    ...commands.map((command) => ({
      id: command.id,
      group: "actions",
      label: command.label,
      path: same(command.modName),
      aliases: aliasEntries(command.aliases),
      target: { run: guardedRun(command, registry) },
    })),
  ].map(withTerms);
}

/** True for an entry that a mod added. */
export const isModEntry = (entry) => String(entry?.id).startsWith("mod:");

/**
 * Performs a chosen mod entry: closes the dialog first, then runs a command (no
 * navigation) or opens the mod page.
 */
export function chooseModEntry(entry, { close, navigate }) {
  close();
  if (entry.target.run) return entry.target.run();
  return navigate(entry.target.route);
}
