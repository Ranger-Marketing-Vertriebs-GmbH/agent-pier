import { isDeepStrictEqual } from "node:util";
import { shellTools } from "../../../native-capabilities.js";
import {
  agentEntry,
  fallbackRefs,
  loopProtection,
  modelDefaultKeys,
  modelDefaults,
} from "./agent-entry.js";
import {
  learningAllow,
  learningApplied,
  learningModeChange,
  learningModePatch,
} from "./skill-learning.js";
import { wikiAllow, wikiApplied } from "./memory-wiki.js";

/**
 * The global tools.allow with exec and process present exactly when `wanted`, or
 * null when it already is (or the shell state is not managed: `wanted` undefined).
 */
export function shellAllow(allow = [], wanted) {
  if (wanted === undefined) return null;
  const has = shellTools.every((tool) => allow.includes(tool));
  const none = !shellTools.some((tool) => allow.includes(tool));
  if (wanted ? has : none) return null;
  return [
    ...allow.filter((tool) => !shellTools.includes(tool)),
    ...(wanted ? shellTools : []),
  ];
}

/**
 * The `config.patch` of the desired agent's model connection (`desired.model`) and
 * of its fallback models' connections (`desired.optionConnections`, those that
 * resolved): their provider entries, written before the agent's own entry; null
 * without a provider, or when the configuration as written (`config`, config.get's
 * sourceConfig) already holds exactly these entries. OpenClaw reloads after every write, an unchanged one
 * too, and the next write (an
 * agents.create) must not race that reload (live-patch.js configWrite). A value
 * config.get redacts never equals, so such an entry is written again.
 */
export function providerPatch({ model, optionConnections = [] } = {}, config = {}) {
  const providers = {};
  for (const { providerId, provider } of [model || {}, ...optionConnections]) {
    if (!provider || !providerId) continue;
    // As the patch carries it: JSON leaves out the keys whose value is undefined.
    const written = JSON.parse(JSON.stringify(provider));
    if (!isDeepStrictEqual(config?.models?.providers?.[providerId], written))
      providers[providerId] = provider;
  }
  return Object.keys(providers).length ? { patch: { models: { providers } } } : null;
}

/**
 * The live `config.patch` of one agent's entry over the running configuration
 * `config` (AssistantConfig.applyOnce): the paths of its desired state `desired`
 * (agent-desired-state.js) as agentEntry compiles them for what the runtime offers
 * now, the host's concurrency and the global shell tools. `state()`, read inside the
 * build as the write runs: agentEntry's options, plus `managed` (the team or native
 * tools are wired, so the entry's tools, skills and memory belong to AgentPier),
 * `hostCapacity` (a function: the host's member slots, when wired), `shellGlobal`
 * (whether some agent has shell, undefined while that is not managed) and
 * `learningGlobal` (whether some agent learns its own skills, likewise: the global
 * tool and the Gateway-wide review mode, skill-learning.js) and `wikiGlobal` (whether
 * some agent keeps a memory wiki, likewise: the wiki's global tools, memory-wiki.js).
 */
export function agentPatch(config, desired, state) {
  const {
    managed,
    hostCapacity,
    shellGlobal,
    learningGlobal,
    wikiGlobal,
    ...entryOptions
  } = state();
  const agentRuntime = desired.model?.agentRuntime;
  const agents = config.agents;
  const arrayKey = Array.isArray(agents.entries) ? "entries" : "list";
  // Live writes keep the managed paths even before the Gateway reports readiness.
  const configure = (entry = {}) =>
    agentEntry(entry, desired, { ...entryOptions, agentRuntime });
  const keyed = agents.entries && !Array.isArray(agents.entries);
  const keyedEntry = () => {
    const current = agents.entries[desired.runtimeAgentId];
    const next = configure(current);
    // A merge patch keeps omitted keys: null removes a lowered level's
    // override and keys the new level does not set (strictInlineEval).
    const before = current?.tools?.exec;
    if (managed && before && typeof before === "object")
      next.tools = {
        ...next.tools,
        exec: next.tools.exec
          ? {
              ...Object.fromEntries(Object.keys(before).map((key) => [key, null])),
              ...next.tools.exec,
            }
          : null,
      };
    // A merge patch keeps an omitted list: null removes the last skill, and the
    // hard lock's deny of an agent that is no user agent any more.
    if (managed && Array.isArray(current?.skills) && !next.skills) next.skills = null;
    if (managed && Array.isArray(current?.tools?.deny) && !next.tools?.deny)
      next.tools = { ...next.tools, deny: null };
    // Likewise loop protection that is off now (never written as `false`).
    if (managed && current?.tools?.loopDetection && !next.tools?.loopDetection)
      next.tools = { ...next.tools, loopDetection: null };
    // A string model (agents.create, agents.update) is replaced whole by the object.
    // Likewise a thinking level or fast mode the agent no longer sets.
    for (const key of modelDefaultKeys)
      if (managed && current && key in current && !(key in next)) next[key] = null;
    return next;
  };
  const patch = keyed
    ? { entries: { [desired.runtimeAgentId]: keyedEntry() } }
    : {
        [arrayKey]: (agents[arrayKey] || []).map((a) =>
          a.id === desired.runtimeAgentId ? configure(a) : a,
        ),
      };
  if (hostCapacity) patch.defaults = { maxConcurrent: hostCapacity() + 8 };
  // OpenClaw refuses to drop array items unless their exact path is named:
  // removing or changing the exec override drops pathPrepend entries.
  const replacePaths = keyed
    ? [
        `agents.entries.${desired.runtimeAgentId}.tools.allow`,
        `agents.entries.${desired.runtimeAgentId}.tools.exec.pathPrepend`,
      ]
    : [`agents.${arrayKey}`];
  // A shorter or removed skill list drops array items as well.
  if (keyed && Array.isArray(agents.entries[desired.runtimeAgentId]?.skills))
    replacePaths.push(`agents.entries.${desired.runtimeAgentId}.skills`);
  if (keyed && Array.isArray(agents.entries[desired.runtimeAgentId]?.tools?.deny))
    replacePaths.push(`agents.entries.${desired.runtimeAgentId}.tools.deny`);
  // A shorter or reordered fallback list drops array items too.
  if (keyed && Array.isArray(agents.entries[desired.runtimeAgentId]?.model?.fallbacks))
    replacePaths.push(`agents.entries.${desired.runtimeAgentId}.model.fallbacks`);
  const shellGlobalAllow = shellAllow(config.tools?.allow, shellGlobal);
  const learningGlobalAllow =
    learningAllow(shellGlobalAllow ?? config.tools?.allow, learningGlobal) ??
    shellGlobalAllow;
  const globalAllow =
    wikiAllow(learningGlobalAllow ?? config.tools?.allow, wikiGlobal) ??
    learningGlobalAllow;
  if (globalAllow) replacePaths.push("tools.allow");
  const mode = learningModeChange(config, learningGlobal);
  return {
    patch: {
      agents: patch,
      ...(globalAllow && { tools: { allow: globalAllow } }),
      ...(mode && learningModePatch(config, mode)),
    },
    replacePaths,
  };
}

/**
 * Whether the running configuration `config` holds anything else for the desired
 * agent than its apply wrote (`expected`): its tools (`tools`), exec override and
 * skills, its loop protection and its thinking level and fast mode while `managed`,
 * the global shell
 * tools while `shellGlobal` is managed, the
 * learning tool and review mode while `learningGlobal` is, the wiki's global tools
 * while `wikiGlobal` is, its
 * memory search while `memory` is (a boolean), and the agent runtime and model of
 * its model connection with its fallback models while `managed`, when it names one.
 * True means the apply did not take.
 */
export function agentDrift(config, desired, expected) {
  const { managed, tools: allowed, exec, skills, shellGlobal, memory } = expected;
  if (!learningApplied(config, expected.learningGlobal)) return true;
  if (!wikiApplied(config, expected.wikiGlobal)) return true;
  const { runtimeAgentId, model: connection } = desired;
  const agentRuntime = connection?.agentRuntime;
  const entries = config?.agents?.entries;
  const entry = Array.isArray(entries)
    ? entries.find((a) => a.id === runtimeAgentId)
    : entries?.[runtimeAgentId];
  const legacy = config?.agents?.list?.find((a) => a.id === runtimeAgentId);
  const own = entry || legacy;
  if (managed && !isDeepStrictEqual(own?.tools?.allow, allowed)) return true;
  // OpenClaw's merge keeps existing keys first: compare regardless of key order.
  if (managed && !isDeepStrictEqual(own?.tools?.exec ?? null, exec ?? null)) return true;
  if (managed && !isDeepStrictEqual(own?.skills ?? [], skills)) return true;
  // Loop protection: on as its entry compiles it, else no key at all.
  const loop = own?.tools?.loopDetection;
  if (
    managed &&
    !isDeepStrictEqual(
      loop ?? null,
      loopProtection(desired, own) ? { enabled: true } : null,
    )
  )
    return true;
  // How its model works (agent-entry.js modelDefaults), absent when unset.
  const defaults = modelDefaults(desired);
  if (managed && modelDefaultKeys.some((key) => own?.[key] !== defaults[key]))
    return true;
  if (shellGlobal !== undefined && shellAllow(config?.tools?.allow, shellGlobal) !== null)
    return true;
  if (memory !== undefined && own?.memory?.search?.enabled !== memory) return true;
  if (
    agentRuntime &&
    own?.models?.[agentRuntime.model]?.agentRuntime?.id !== agentRuntime.id
  )
    return true;
  if (!connection) return false;
  const model = own?.model;
  if ((typeof model === "string" ? model : model?.primary) !== connection.ref)
    return true;
  return managed && !isDeepStrictEqual(model?.fallbacks ?? [], fallbackRefs(desired));
}
