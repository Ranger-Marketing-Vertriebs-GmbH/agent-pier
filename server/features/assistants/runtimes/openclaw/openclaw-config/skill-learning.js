import { asDesired } from "./desired-agents.js";
import { openClawDescriptor } from "../descriptor.js";
import { atLeast, isCliVersion } from "../../../../tools/cli-version-compare.js";

// "Learns its own skills" on OpenClaw (the runtime's docs/tools/self-learning.md and
// skill-workshop.md, verified for 2026.10.9). OpenClaw's review mode is Gateway-wide;
// what it has per agent is tool policy: an agent whose tools lack `skill_workshop` is
// never reviewed and saves no skill. So an agent that learns holds the tool, and the
// mode is "auto" while at least one agent does, else "off" as before the option
// existed. Learned skills live in the agent's own `workshop-skills/` and bypass the
// skill lists of its entry.
//
// Up to 2026.11.6 Skill Workshop is built in and its mode is
// `skills.workshop.autonomous.mode`. 2026.11.13 moves it into the bundled
// `skill-workshop` plugin: the mode is `plugins.entries.skill-workshop.config.
// autonomous.mode`, the plugin must be in AgentPier's restrictive `plugins.allow`,
// and `skills.workshop` keeps the Gateway from starting. A plugin policy without
// OpenClaw's migration marker (`meta.migrations.skillWorkshopPlugin`) counts as one
// written while the workshop was built in, which Doctor wants to migrate; so does a
// tool policy naming `skill_workshop` without `meta.migrations.skillLibraryToolSplit`,
// for which Doctor would add the new `skill_library` (personal-library authoring:
// create, share, transfer). AgentPier writes both markers: its policies are written
// for this layout, and learning agents get `skill_workshop` alone.

/** OpenClaw's plugin that carries Skill Workshop since 2026.11.13. */
export const workshopPlugin = "skill-workshop";
/** The first OpenClaw version whose Skill Workshop is a plugin. */
export const workshopPluginRuntime = "2026.11.13";
/** Whether `version` (none: the pinned runtime) runs Skill Workshop as a plugin. */
export const workshopIsPlugin = (version) =>
  !isCliVersion(version) || atLeast(version, workshopPluginRuntime);

/** OpenClaw's tool for every change of a learned skill. */
export const learningTool = "skill_workshop";

/**
 * Whether the agent (its desired state, or a stored record) learns on OpenClaw: its
 * own setting, never an agent of another runtime (whose agents learn by other means),
 * an archived agent, a task member, an agent of restricted users (`locked`) or one
 * whose bot for other people this Gateway runs (`senderFacing`: the review reads the
 * agent's other sessions, which are those people's chats), whatever its record says.
 */
export const learns = (agent, { senderFacing = false } = {}) => {
  const desired = asDesired(agent);
  return (
    desired.runtime === openClawDescriptor.id &&
    !senderFacing &&
    desired.eligible &&
    !desired.archived &&
    !desired.inherits &&
    !desired.locked &&
    desired.skills.learning === true
  );
};

/** The tools learning adds to the agent's entry, once native tools are ready. */
export const learningTools = (agent, { nativeReady, senderFacing = false } = {}) =>
  nativeReady && learns(agent, { senderFacing }) ? [learningTool] : [];

/**
 * Whether the host reviews at all: at least one of `agents` learns.
 * `senderFacing(agent)` names the agents whose bot for other people the Gateway runs.
 */
export const hostLearns = (agents = [], { senderFacing = () => false } = {}) =>
  agents.some((agent) => learns(agent, { senderFacing: !!senderFacing(agent) }));

/**
 * What an agent apply writes: the agent's own tools (learningTools) and whether the
 * host learns (`global`, undefined while native tools are not ready), from every
 * agent's record (`profiles`, else the agent's alone) and `senderFacing(agent)` as
 * for hostLearns.
 */
export function agentLearning(agent, { nativeReady, senderFacing, profiles } = {}) {
  const sender = senderFacing || (() => false);
  return {
    tools: learningTools(agent, { nativeReady, senderFacing: !!sender(agent) }),
    global: nativeReady
      ? hostLearns(profiles || [agent], { senderFacing: sender })
      : undefined,
  };
}

/** The Gateway-wide review mode for `wanted`. */
export const learningMode = (wanted) => (wanted ? "auto" : "off");

/** The review mode `config` names, in either layout. */
export const writtenMode = (config) =>
  config?.plugins?.entries?.[workshopPlugin]?.config?.autonomous?.mode ??
  config?.skills?.workshop?.autonomous?.mode;

/**
 * The config.patch that sets the review mode `mode` in the layout of the running
 * `config`: the built-in one while it names `skills.workshop`, else the plugin's.
 */
export const learningModePatch = (config, mode) =>
  config?.skills?.workshop
    ? { skills: { workshop: { autonomous: { mode } } } }
    : {
        plugins: { entries: { [workshopPlugin]: { config: { autonomous: { mode } } } } },
      };

/**
 * The global tools.allow with the learning tool present exactly when `wanted`, or
 * null when it already is (or learning is not managed: `wanted` undefined).
 */
export function learningAllow(allow = [], wanted) {
  if (wanted === undefined || allow.includes(learningTool) === wanted) return null;
  return [
    ...allow.filter((tool) => tool !== learningTool),
    ...(wanted ? [learningTool] : []),
  ];
}

/**
 * The review mode a live apply must write into `config` for `wanted`, or null: "auto"
 * unless it is there, "off" only over a written "auto". A running Gateway AgentPier
 * started with native tools always names its mode (applyLearning).
 */
export function learningModeChange(config, wanted) {
  if (wanted === undefined) return null;
  const current = writtenMode(config);
  if (wanted ? current === "auto" : current !== "auto") return null;
  return learningMode(wanted);
}

/** Whether `config` holds the review mode and the global tool for `wanted`. */
export const learningApplied = (config, wanted) =>
  learningAllow(config?.tools?.allow, wanted) === null &&
  learningModeChange(config, wanted) === null;

/**
 * Marks `config`'s plugin and tool policies as written for the Skill Workshop plugin
 * of `version` (see above), and drops the built-in layout it refuses. A start writes
 * this whenever it compiles the team plugin, learning or not.
 */
export function stampWorkshopLayout(config, version) {
  if (!workshopIsPlugin(version)) return;
  if (config.skills) {
    const { workshop: _workshop, ...skills } = config.skills;
    config.skills = skills;
  }
  config.meta = {
    ...config.meta,
    migrations: {
      ...config.meta?.migrations,
      skillWorkshopPlugin: true,
      skillLibraryToolSplit: true,
    },
  };
}

/**
 * Moves a configuration compiled for the built-in Skill Workshop (2026.11.6) into the
 * plugin layout of `version`, keeping its review mode, before that version's Doctor
 * reads it: 2026.11.13 finds `skills.workshop` invalid, and a Doctor that cannot read
 * its configuration runs on default directories (AGENTPIER-487). Returns whether it
 * changed `config`.
 */
export function migrateWorkshopLayout(config, version) {
  if (!workshopIsPlugin(version) || !config?.skills?.workshop) return false;
  const mode = config.skills.workshop.autonomous?.mode;
  stampWorkshopLayout(config, version);
  const plugins =
    config.plugins && typeof config.plugins === "object" ? config.plugins : {};
  if (
    Array.isArray(plugins.allow) &&
    plugins.allow.length &&
    !plugins.allow.includes(workshopPlugin)
  )
    plugins.allow = [...plugins.allow, workshopPlugin];
  if (mode !== undefined)
    plugins.entries = {
      ...plugins.entries,
      [workshopPlugin]: { enabled: true, config: { autonomous: { mode } } },
    };
  config.plugins = plugins;
  return true;
}

/**
 * A start's configuration with the mode and the global tool for its agents, in the
 * Skill Workshop layout of `version` (none: the pinned runtime).
 */
export function applyLearning(config, wanted, version) {
  const mode = learningMode(wanted);
  if (workshopIsPlugin(version)) {
    stampWorkshopLayout(config, version);
    if (!config.plugins.allow.includes(workshopPlugin))
      config.plugins.allow.push(workshopPlugin);
    config.plugins.entries[workshopPlugin] = {
      enabled: true,
      config: { autonomous: { mode } },
    };
  } else
    config.skills = {
      ...config.skills,
      workshop: { ...config.skills?.workshop, autonomous: { mode } },
    };
  const allow = learningAllow(config.tools.allow, wanted);
  if (allow) config.tools.allow = allow;
}
