/**
 * The `agentpierTools` a launch sends: off, all tools (`true`), or all tools plus
 * `mods:author`, which "all" never includes and the owner selects on its own.
 */
export function launchToolsSelection(enabled, modsAuthor) {
  if (!enabled) return false;
  return modsAuthor ? { allResources: true, scopes: ["mods:author"] } : true;
}
