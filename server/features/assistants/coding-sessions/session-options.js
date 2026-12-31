import { readSandboxProfiles, refusedProfiles } from "../../nono/nono-profiles.js";
import { cliDefinition, cliName, codingCliIds } from "../../clis/catalog.js";

/** The coding CLIs an agent may start; never a shell. */
export const codingTools = codingCliIds().sort(); // alphabetical, as before
/** Their product names, as session names and approval texts show them. */
export const codingToolNames = Object.freeze(
  Object.fromEntries(codingCliIds().map((id) => [id, cliName(id)])),
);
const perCli = (read) =>
  Object.freeze(
    Object.fromEntries(codingCliIds().map((id) => [id, read(cliDefinition(id))])),
  );
/** Launch modes per CLI, as the session dialog offers them (the CLI definitions). */
export const launchModes = perCli((d) => Object.keys(d.launchModes));
/** What an agent's start uses for every option it leaves out. */
export const launchDefaults = Object.freeze({
  launchMode: perCli((d) => d.defaultLaunchMode),
  agentbus: true,
  agentpierTools: true,
});

const listed = (read) => {
  try {
    return read() || [];
  } catch {
    return [];
  }
};

// A connection's model ids: an endpoint's configured models, otherwise its catalog.
function models(s, connection) {
  if (connection.endpoint)
    return (connection.endpoint.models || [])
      .filter((m) => m.contextTokens)
      .map((m) => m.modelId);
  return [
    ...new Set(
      listed(() => s.providerCatalog?.list({ providerId: connection.providerId })).map(
        (m) => m.modelId,
      ),
    ),
  ];
}

// The nono profiles a session can start with; those nono refuses are left out.
async function sandboxProfiles(executable) {
  if (!executable) return [];
  const profiles = await readSandboxProfiles({ executable });
  const refused = await refusedProfiles({ executable, profiles });
  return profiles.filter((name) => !refused.includes(name));
}

/**
 * What the agent may choose from when it starts a session in this turn (`ctx`): its
 * projects with sessions on, the coding CLI accounts and launchable provider
 * connections, launch modes and defaults, secrets, SSH accesses and nono profiles.
 * Names and ids only, never a secret.
 */
export async function sessionOptions(w, ctx) {
  const s = w.s;
  const executable = listed(() => [s.nonoSandbox?.executable?.()].filter(Boolean))[0];
  return {
    projects: w.sessions.projects(ctx.assistantId, ctx).map(({ projectId, name }) => ({
      id: projectId,
      name,
      worktreeDefault: true,
    })),
    accounts: listed(() => s.accounts?.list())
      .filter((a) => !a.internal && codingTools.includes(a.tool))
      .map(({ id, name, tool }) => ({ id, name, tool })),
    connections: listed(() => s.providerConnections?.list())
      .filter(
        (c) => c.launchable && (c.tools || []).some((tool) => codingTools.includes(tool)),
      )
      .map((c) => ({
        id: c.id,
        name: c.name,
        tools: c.tools.filter((tool) => codingTools.includes(tool)),
        models: models(s, c),
      })),
    launchModes: structuredClone(launchModes),
    defaults: structuredClone(launchDefaults),
    secrets: listed(() => s.secrets?.list()).map(({ id, name }) => ({ id, name })),
    sshAccesses: listed(() => s.sshAccesses?.list()).map(({ id, name }) => ({
      id,
      name,
    })),
    sandboxProfiles: await sandboxProfiles(executable),
  };
}
