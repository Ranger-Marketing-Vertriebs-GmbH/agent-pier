import { optionConnections } from "./runtimes/runtime-options.js";
import { ownProcess } from "./runtimes/runtime-for.js";
import { agentHolder } from "../providers/model-access.js";

/**
 * How the leases of `agent` resolve (assistant-models.js resolve): an agent on a
 * process set of its own calls the model door with its own access token (holder
 * `model:agent:<id>`), every other with the shared runtime's.
 */
export const ownProcessModels = (agent) =>
  ownProcess(agent) ? { holder: agentHolder(agent.id) } : {};

/**
 * How a check of a model chosen for `agent` (its record, or the input it is created
 * from) resolves: for an agent on a process set of its own it grants nothing, since
 * its apply sets its grants exactly; any other as its runtime's compile does.
 */
export const modelCheck = (agent) => (ownProcess(agent) ? { holder: null } : {});

/**
 * The model connections the runtime options of `agent` name
 * (runtimes/runtime-options.js), each resolved by `models` (assistant-models.js) as
 * the agent's own model connection is: `{ connectionId, modelId, ref, providerId,
 * provider, display }`, a ChatGPT login with its `chatgpt` too and a lease through the
 * model door with its door credential `name`, or `{ connectionId, modelId,
 * unavailable }` (the refusal's key) for one that cannot serve now. The runtime's
 * compiler decides what it can use. Each lease is released at once: the apply holds
 * the provider it read. `lead`: the record of the lead a temporary member follows,
 * whose options it takes over (runtime-options.js); the leases resolve for the model
 * door holder of `agent` (ownProcessModels). Never fails.
 */
export async function resolveOptionConnections(models, agent, lead = null) {
  const resolved = [];
  for (const { connectionId, modelId } of optionConnections(agent, lead)) {
    let lease;
    try {
      lease = await models.resolve({ connectionId, modelId }, ownProcessModels(agent));
      resolved.push({
        connectionId,
        modelId,
        ref: lease.modelRef,
        providerId: lease.providerId,
        provider: lease.provider,
        display: lease.display,
        ...(lease.chatgpt && { chatgpt: lease.chatgpt }),
        ...(lease.name && { name: lease.name }),
      });
    } catch (error) {
      resolved.push({ connectionId, modelId, unavailable: error?.key || "provider" });
    } finally {
      lease?.release?.();
    }
  }
  return resolved;
}
