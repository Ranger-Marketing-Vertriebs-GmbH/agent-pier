import { isDeepStrictEqual } from "node:util";

/**
 * The last OpenClaw AgentPier runs that dreams: the rollback target, whose memory-core
 * sweeps every agent and dreams by default, so a start there always compiles the
 * section. OpenClaw removed dreaming in 2026.12.21: a later runtime ignores the section
 * and its Doctor asks to remove it, so none is compiled, and AgentPier dreams for its
 * agents (dreams/agent-dreams.js). Goes with that target.
 */
const lastDreamingRuntime = "2026.12.18";
/** Whether OpenClaw `version` still runs the nightly sweep. */
export const dreams = (version) => version === lastDreamingRuntime;

/**
 * memory-core's `dreaming` config for the owner's setting. On, the nightly sweep runs
 * at `hour` in `timeZone` for every agent in the runtime, with every phase at
 * memory-core's defaults (deep included). No `model` key: dreaming uses each agent's
 * own model.
 */
export function dreamingSection({ enabled, hour, timeZone } = {}) {
  if (!enabled) return { enabled: false };
  return {
    enabled: true,
    frequency: `0 ${hour} * * *`,
    timezone: timeZone,
    storage: { mode: "separate" },
  };
}

const dreamingPath = "plugins.entries.memory-core.config.dreaming";
/**
 * The live `config.patch` that gives the running configuration `config` the
 * dreaming section of `wanted` (the owner's setting), or null when it holds it.
 */
export function dreamingPatch(config, wanted) {
  const section = dreamingSection(wanted);
  return isDeepStrictEqual(
    config.plugins?.entries?.["memory-core"]?.config?.dreaming,
    section,
  )
    ? null
    : {
        patch: {
          plugins: { entries: { "memory-core": { config: { dreaming: section } } } },
        },
        replacePaths: [dreamingPath],
      };
}
