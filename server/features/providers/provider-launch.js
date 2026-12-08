import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { cliDriver } from "../clis/drivers.js";
import { launchDescription } from "./launch-description.js";
import { endpointToolSearch } from "./endpoint-config.js";
import { providerEnvironment } from "./provider-environment.js";
import { vaultLaunchInputs } from "./vault-launch.js";
import {
  adapterBlock,
  createSessionToken,
  withLoopbackNoProxy,
} from "./adapter-launch.js";

export function prepareProviderLaunch(
  account,
  upstreamSecret,
  launch,
  {
    root,
    catalog,
    cliVersion,
    endpoint: upstreamEndpoint,
    connectionName,
    door = null,
  } = {},
) {
  if (!account.provider || account.kind !== "managed") return launch;
  // With a door the key stays in the vault: the CLI gets the loopback door URL and a
  // per-session access token in place of the upstream URL and key.
  const inputs = {
    description: launchDescription(account, { catalog, endpoint: upstreamEndpoint }),
    endpoint: upstreamEndpoint,
    secret: upstreamSecret,
  };
  const { description, endpoint, secret } = door
    ? vaultLaunchInputs(inputs, door)
    : inputs;
  const { selection, model } = description;
  if (
    description.auth.required &&
    (typeof secret?.apiKey !== "string" || !secret.apiKey.trim())
  )
    throw problem(serverMessages.providers.apiKeyRequiredForAccount, 409);
  const adapterRoute = description.route?.mode === "adapter";
  const token = adapterRoute ? createSessionToken() : null;
  const env = providerEnvironment(account, secret, launch.env, root, description, {
    adapterToken: token,
  });
  if (adapterRoute || door) withLoopbackNoProxy(env);
  const metadata = {
    ...model,
    id: selection.id,
    requestedModelId: selection.modelId,
    effectiveModelId: null,
    cliModelId: selection.modelId,
    assumedContextTokens: null,
    contextStatus: "native-catalog",
    modelChangeRequiresRestart: false,
  };
  const result = {
    ...launch,
    args: [...launch.args],
    env,
    provider: metadata,
    ...(door
      ? { openPorts: [...new Set([...(launch.openPorts ?? []), door.port])] }
      : {}),
    ...(adapterRoute
      ? {
          adapter: adapterBlock({
            tool: account.tool,
            description,
            endpoint,
            secret,
            token,
          }),
        }
      : {}),
  };
  const endpointKind = description.kind === "endpoint";
  if (endpointKind) metadata.route = description.route;
  const driver = cliDriver(account.tool).provider;
  const ctx = {
    account,
    description,
    endpoint,
    secret,
    connectionName,
    selection,
    model,
    metadata,
    env,
    cliVersion,
    adapterRoute,
    endpointKind,
    toolSearch:
      endpointKind && endpointToolSearch(endpoint, account.tool, description.route),
  };
  if (driver.launch) return driver.launch(result, ctx);
  if (endpointKind) {
    driver.endpointLaunch(result, ctx);
    Object.assign(metadata, {
      assumedContextTokens: model.contextTokens,
      contextStatus: "configured",
      contextSource: "endpoint",
      modelChangeRequiresRestart: true,
    });
    return result;
  }
  return driver.catalogLaunch(result, ctx);
}
