// The managed tools a session gets only by an explicit grant (AGENTPIER-521): REA and
// Craft Anything. Their MCP rows are bound to no CLI; a session, task profile or reload
// names the ones it wants (`toolAccess`), and the launch attaches just those
// (session-tool-access.js). Shared with the web app: no Node imports here.

/** The managed tool ids a grant may name, in the order the dialogs list them. */
export const SESSION_TOOLS = Object.freeze(["rea", "craft-anything"]);

/** Whether managed row marker `managed` (`{ tool }`) belongs to a granted-only tool. */
export const sessionOnlyTool = (managed) => SESSION_TOOLS.includes(managed?.tool);

/**
 * The granted tools in `value` (undefined: none) in canonical order, or null when
 * `value` is no list of known ids.
 */
export function sessionToolList(value) {
  if (value === undefined || value === null) return [];
  if (
    !Array.isArray(value) ||
    value.length > SESSION_TOOLS.length * 2 ||
    value.some((id) => !SESSION_TOOLS.includes(id))
  )
    return null;
  return SESSION_TOOLS.filter((id) => value.includes(id));
}
