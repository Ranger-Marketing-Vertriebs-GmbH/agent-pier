// How OpenCode runs against a provider connection (see docs/coding-clis.md). Imports
// only leaf helpers: this module is on the import graph of drivers.js.
import path from "node:path";
import { serverMessages } from "../../../lib/i18n/de.js";
import { problem } from "../../../lib/storage.js";
import { endpointOpenCodeLaunch } from "../../providers/endpoint-launch.js";
import { modelRef, SCHEMA, writeProviderConfig } from "./config-format.js";
import { profileEnv } from "./profile.js";

export function environment(env, { directory, owner, key, description }) {
  Object.assign(env, profileEnv(directory, owner));
  if (key) env[description.auth.keyEnv] = key;
  return env;
}

/**
 * Both launches name the variable with the provider's key (`keyVariable`): OpenCode
 * reads it, the agent's shell does not get it (agent-shell.js).
 */
export function endpointLaunch(
  result,
  { description, secret, connectionName, metadata, endpoint },
) {
  result.keyVariable = description.auth.keyEnv;
  metadata.cliModelId = endpointOpenCodeLaunch(
    result,
    description,
    secret,
    connectionName,
    { endpoint },
  );
  return result;
}

export function catalogLaunch(result, { description, selection, model, metadata, env }) {
  result.keyVariable = description.auth.keyEnv;
  const cliModelId = `${selection.id}/${model.modelId}`;
  const context =
    model.routingContextTokens && model.contextTokens
      ? Math.min(model.routingContextTokens, model.contextTokens)
      : model.routingContextTokens || model.contextTokens;
  const limit = {
    ...(context ? { context } : {}),
    ...(model.outputTokens ? { output: model.outputTokens } : {}),
  };
  const file = path.join(env.XDG_CONFIG_HOME, "opencode/opencode.json");
  const config = {
    $schema: SCHEMA,
    model: modelRef(cliModelId),
    providers: {
      [selection.id]: {
        settings: {
          // Only a vault launch names a URL: the loopback model door. Otherwise OpenCode
          // uses its own provider URL, as before.
          ...(description.door ? { baseURL: description.endpoints.opencode } : {}),
          apiKey: `{env:${description.auth.keyEnv}}`,
        },
        models: {
          [model.modelId]: {
            name: model.label,
            ...(Object.keys(limit).length ? { limit } : {}),
          },
        },
      },
    },
  };
  try {
    writeProviderConfig(file, config);
  } catch {
    throw problem(serverMessages.providers.managedOpenCodeConfigInvalid, 409);
  }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  Object.assign(metadata, {
    cliModelId,
    assumedContextTokens: context,
    contextStatus: context ? "configured" : "native-catalog",
  });
  return result;
}
