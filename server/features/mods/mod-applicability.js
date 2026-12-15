// Which sessions and projects a mod is offered to: the one rule behind a mod's tools
// (`toolsFor`) and the events and filters delivered to it (mod-hooks.js).

/** The mod's own `appliesTo` (or the owner's override) names the session's CLI. */
export const appliesToCli = (record, cli) => {
  const applies = record.appliesTo ?? record.manifest.appliesTo;
  return applies === "all" || applies.includes(cli);
};

/** The owner selected all projects or this one. */
export const selectsProject = (record, projectId) =>
  record.projectIds === "all" || record.projectIds.includes(projectId);

export const matches = (record, cli, projectId) =>
  appliesToCli(record, cli) && selectsProject(record, projectId);
