import { ModelController } from "./model-controller.js";
import { OpenCodeModels } from "./opencode-models.js";

/** The model control: read from the screen, except where a CLI has a server for it. */
export function createModels({ sessions, bindings, serverState, tasks }) {
  const commands = tasks.nativeCommands;
  return new ModelController({
    sessions,
    apis: { opencode: new OpenCodeModels({ bindings, serverState, commands }) },
  });
}
