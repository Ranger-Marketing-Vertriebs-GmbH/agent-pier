import { assistantProblem } from "../assistant-validation.js";
import { hermesDescriptor } from "./hermes/descriptor.js";
import { hermesServices } from "./hermes/services.js";
import { openClawDescriptor } from "./openclaw/descriptor.js";
import { openClawServices } from "./openclaw/services.js";
import { runtimeIdOf } from "./runtime-descriptors.js";

// What runtimes bring to features AgentPier shares between them, beside the port of
// agent-runtime.js: bridge routes their own plugins call, how their agents' memory is
// dreamed over, images their agents create in a home of their own. Each runtime lists
// its parts in `<id>/services.js`; feature code asks here and names no runtime
// (docs/adr/0007-runtime-descriptor.md, decision 7). OpenClaw lists its dream format
// only: its tool hooks and its workspaces are the shared ones feature code knows.
//
// Read at each call, never when this module loads: a runtime's parts import feature
// modules that import this one.
const byRuntime = () => ({
  [openClawDescriptor.id]: openClawServices,
  [hermesDescriptor.id]: hermesServices,
});
const parts = () => Object.values(byRuntime());

/** The ids of the runtimes that list parts: each with a `<id>/services.js`. */
export const serviceRuntimes = () => Object.keys(byRuntime());
// The part `name` of the first runtime that brings one. Each of these exists once; a part
// several runtimes bring is chosen by the agent's runtime (dreamFormat).
const part = (name) => parts().find((services) => services[name])?.[name];

/**
 * The team bridge's routes runtimes answer themselves, by URL: `{ [url]: { answer(
 * bridge, input), closed } }`, `closed` being the answer of a closed bridge.
 */
export const runtimeToolRoutes = () =>
  Object.assign({}, ...parts().map((services) => services.toolRoutes));

/**
 * How the nightly dream (dreams/agent-dreams.js) reads, rewrites and guards `agent`'s
 * memory files on its runtime (dreams/dream-once.js `format`), or null when its runtime
 * brings no such format.
 */
export const dreamFormat = (agent) => byRuntime()[runtimeIdOf(agent)]?.dreams ?? null;

/**
 * Images an agent created in a home of its own: `keep(assistants, agent,
 * conversation, name)` copies one into the chat's file folder (refused as invalid
 * when no runtime keeps any), `dropExpired(folder, entry, now)` removes a copy past
 * its time and says whether it did, `migrate(attachments, assistantId)` moves what an
 * older AgentPier left and resolves with how many.
 */
export const generatedImages = Object.freeze({
  keep: async (...args) => {
    const images = part("generatedImages");
    if (!images) throw assistantProblem("invalid");
    return images.keep(...args);
  },
  dropExpired: async (...args) =>
    (await part("generatedImages")?.dropExpired(...args)) ?? false,
  migrate: async (...args) => (await part("generatedImages")?.migrate(...args)) ?? 0,
});
