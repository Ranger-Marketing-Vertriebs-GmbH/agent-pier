// The owner's ⌘K index: the built-in entries, the workspace's own (sessions, projects,
// runs, …) and what mods add. SearchDialog builds it from here, so tests cover the wiring.
import { buildSearchIndex } from "./search-entries.js";
import { workspaceEntries } from "../features/quick-open/workspace-entries.js";
import { modSearchEntries } from "../lib/mods/mod-search-entries.js";

/**
 * `built` is the argument of `buildSearchIndex`, `workspace` and `options` those of
 * `workspaceEntries`; `modItems` and `modCommands` are the registry's `search` and
 * `command` lists.
 */
export function ownerSearchIndex({
  built,
  workspace,
  options,
  modItems = [],
  modCommands = [],
}) {
  return [
    ...buildSearchIndex(built),
    ...workspaceEntries(workspace, options),
    ...modSearchEntries(modItems, modCommands),
  ];
}
