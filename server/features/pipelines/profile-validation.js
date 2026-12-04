import { serverMessages } from "../../lib/i18n/de.js";
import { nameValue, problem } from "../../lib/storage.js";
import { resolveRoute, routeBaseUrl } from "../providers/endpoint-routing.js";
import {
  providerDefinition,
  validateProviderSelection,
} from "../providers/provider-definitions.js";
import { cliDefinition, codingCliIds, isCodingCli } from "../clis/catalog.js";
import { sessionToolList } from "../tools/session-tools.js";

export const PERMISSION_MODES = Object.freeze(
  Object.fromEntries(
    codingCliIds().map((id) => [id, cliDefinition(id).pipeline.permissionModes]),
  ),
);
/** The mode a profile or run saved with a mode its CLI no longer accepts runs with. */
export function currentPermissionMode(tool, mode) {
  if (!isCodingCli(tool)) return mode;
  const legacy = cliDefinition(tool).pipeline.legacyPermissionModes || {};
  return Object.hasOwn(legacy, mode) ? legacy[mode] : mode;
}

/**
 * Moves stored profiles off permission modes their CLI no longer accepts. Mutates
 * `profiles` and returns whether anything changed.
 */
export function migratePermissionModes(profiles) {
  let changed = false;
  for (const profile of profiles) {
    const permissions = profile?.config?.permissions;
    if (!permissions) continue;
    const mode = currentPermissionMode(profile.config.cliTool, permissions.mode);
    if (mode === permissions.mode) continue;
    permissions.mode = mode;
    changed = true;
  }
  return changed;
}
export const PROFILE_PHASES = [
  "refinement",
  "planning",
  "implementation",
  "review",
  "maintenance",
];

export function boundedText(value, message, max, { empty = true } = {}) {
  if (
    typeof value !== "string" ||
    value.length > max ||
    value.includes("\0") ||
    (!empty && !value.trim())
  )
    throw problem(message);
  return value;
}

/**
 * Freezes only what the profile's CLI uses: its protocol, the origin of its base URL and
 * the limits of the profile's models. Re-tests or edits elsewhere do not break a run.
 */
export function endpointSnapshot(endpoint, modelIds, tool) {
  const route = resolveRoute(endpoint, tool);
  const url = routeBaseUrl(endpoint, route);
  return {
    origins: url ? [new URL(url).origin] : [],
    protocols: route ? { [route.source]: true } : {},
    route,
    models: Object.fromEntries(
      modelIds.map((id) => {
        const model = endpoint.models.find((item) => item.modelId === id);
        return [
          id,
          { contextTokens: model.contextTokens, outputTokens: model.outputTokens },
        ];
      }),
    ),
  };
}

export function profileConnection(config, accounts) {
  if (config.providerConnectionId === undefined) return null;
  if (!accounts.providerConnections)
    throw problem(serverMessages.pipelineProfiles.connectionsUnavailable, 409);
  const connection = accounts.providerConnections.get(config.providerConnectionId);
  if (!connection.tools.includes(config.cliTool))
    throw problem(serverMessages.pipelineProfiles.connectionUnsupported);
  const gate =
    isCodingCli(config.cliTool) &&
    cliDefinition(config.cliTool).protocol === "responses" &&
    providerDefinition(connection.providerId).responsesGate;
  for (const modelId of config.models.available)
    validateProviderSelection(
      {
        id: connection.providerId,
        modelId,
        ...(gate ? { responsesAccess: connection.responsesAccess } : {}),
      },
      config.cliTool,
      accounts.providerCatalog,
      { endpoint: connection.endpoint },
    );
  return {
    id: connection.id,
    providerId: connection.providerId,
    ...(gate ? { responsesAccess: connection.responsesAccess } : {}),
    ...(connection.endpoint
      ? {
          endpoint: endpointSnapshot(
            connection.endpoint,
            config.models.available,
            config.cliTool,
          ),
        }
      : {}),
  };
}

export function validateProfile(body, accounts) {
  const name = nameValue(body?.name);
  const description = boundedText(
    body.description ?? "",
    serverMessages.pipelineProfiles.invalidProfileDescription,
    2000,
  );
  if (typeof body.enabled !== "boolean")
    throw problem(serverMessages.pipelineProfiles.enabledBoolean);
  const config = body.config;
  if (!config || !Object.hasOwn(PERMISSION_MODES, config.cliTool))
    throw problem(serverMessages.pipelineProfiles.invalidCli);
  const account = accounts.get(config.accountId);
  if (account.internal) throw problem(serverMessages.accounts.notFound, 404);
  if (account.tool !== config.cliTool || account.tool === "shell")
    throw problem(serverMessages.pipelineProfiles.accountCliMismatch);
  const available = config.models?.available;
  if (!Array.isArray(available) || available.length < 1 || available.length > 100)
    throw problem(serverMessages.pipelineProfiles.modelCount);
  const models = [
    ...new Set(
      available.map((model) =>
        boundedText(model, serverMessages.pipelineProfiles.invalidModel, 200),
      ),
    ),
  ];
  if (!models.includes(config.models.default))
    throw problem(serverMessages.pipelineProfiles.defaultModelUnavailable);
  const connection = profileConnection(config, accounts);
  const mode = config.permissions?.mode;
  if (!PERMISSION_MODES[config.cliTool].includes(mode))
    throw problem(serverMessages.pipelineProfiles.invalidPermissionMode(config.cliTool));
  if (typeof config.run?.autonomous !== "boolean")
    throw problem(serverMessages.pipelineProfiles.autonomousBoolean);
  if (
    config.run.earlierVerdicts !== undefined &&
    typeof config.run.earlierVerdicts !== "boolean"
  )
    throw problem(serverMessages.pipelineProfiles.earlierVerdictsBoolean);
  const role = boundedText(
    config.prompts?.role ?? "",
    serverMessages.pipelineProfiles.invalidRolePrompt,
    16000,
  );
  const kickoff = boundedText(
    config.prompts?.kickoff ?? "",
    serverMessages.pipelineProfiles.invalidKickoffPrompt,
    32000,
    {
      empty: !config.run.autonomous,
    },
  );
  // REA and Craft Anything for the profile's sessions; none unless named.
  const toolAccess = sessionToolList(config.toolAccess);
  if (!toolAccess) throw problem(serverMessages.pipelineProfiles.invalidToolAccess);
  const rawParams = config.prompts?.params ?? [];
  if (!Array.isArray(rawParams) || rawParams.length > 30)
    throw problem(serverMessages.pipelineProfiles.parameterLimit);
  const keys = new Set();
  const params = rawParams.map((param) => {
    if (
      typeof param?.key !== "string" ||
      !/^[A-Za-z0-9_]{1,64}$/.test(param.key) ||
      keys.has(param.key) ||
      ["__proto__", "constructor", "prototype"].includes(param.key)
    )
      throw problem(serverMessages.pipelineProfiles.invalidParameter);
    keys.add(param.key);
    if (typeof param.required !== "boolean")
      throw problem(serverMessages.pipelineProfiles.parameterRequiredBoolean);
    return {
      key: param.key,
      label: boundedText(
        param.label,
        serverMessages.pipelineProfiles.invalidParameterLabel,
        100,
        { empty: false },
      ),
      required: param.required,
    };
  });
  return {
    name,
    description,
    enabled: body.enabled,
    phaseKey: PROFILE_PHASES.includes(body.phaseKey) ? body.phaseKey : null,
    config: {
      accountId: account.id,
      ...(connection ? { providerConnectionId: connection.id } : {}),
      cliTool: account.tool,
      models: { available: models, default: config.models.default },
      prompts: { role, kickoff, params },
      permissions: { mode },
      run: {
        autonomous: config.run.autonomous,
        // Only a stage that decides on the whole run reads the earlier verdicts.
        ...(config.run.earlierVerdicts === true ? { earlierVerdicts: true } : {}),
      },
      ...(toolAccess.length ? { toolAccess } : {}),
    },
  };
}

// `kickoff: false` leaves the kickoff out: an autonomous profile started as a session
// of its own has no stage or task for its pipeline kickoff (native-driver.js).
export function renderProfilePrompt(
  profile,
  values = {},
  model,
  { kickoff: withKickoff = true } = {},
) {
  const config = profile.config;
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw problem(serverMessages.pipelineProfiles.invalidParameters);
  const params = config.prompts.params;
  const keys = new Set(params.map((param) => param.key));
  for (const key of Object.keys(values)) {
    if (!keys.has(key))
      throw problem(serverMessages.pipelineProfiles.unknownParameter(key));
    boundedText(
      values[key],
      serverMessages.pipelineProfiles.invalidParameterValue,
      16000,
    );
  }
  for (const param of params)
    if (param.required && !values[param.key]?.trim())
      throw problem(serverMessages.pipelineProfiles.parameterRequired(param.label));
  if (model !== undefined && !config.models.available.includes(model))
    throw problem(serverMessages.pipelineProfiles.modelUnavailable);
  const kickoff = config.prompts.kickoff.replace(
    /\{\{([A-Za-z0-9_]+)\}\}/g,
    (match, key) => (keys.has(key) ? (values[key] ?? "") : match),
  );
  return boundedText(
    [config.prompts.role, withKickoff ? kickoff : ""].filter(Boolean).join("\n\n"),
    serverMessages.pipelineProfiles.invalidRenderedPrompt,
    64000,
  );
}

export function validateVerification(body) {
  if (!Array.isArray(body?.steps) || body.steps.length > 20)
    throw problem(serverMessages.pipelineProfiles.verificationStepLimit);
  let timeout = 0;
  const steps = body.steps.map((step) => {
    if (
      !Number.isInteger(step?.timeoutMs) ||
      step.timeoutMs < 1000 ||
      step.timeoutMs > 7200000
    )
      throw problem(serverMessages.pipelineProfiles.verificationTimeoutRange);
    timeout += step.timeoutMs;
    if (typeof step.blocking !== "boolean")
      throw problem(serverMessages.pipelineProfiles.verificationBlockingBoolean);
    return {
      name: boundedText(
        step.name,
        serverMessages.pipelineProfiles.invalidVerificationStepName,
        100,
        { empty: false },
      ),
      command: boundedText(
        step.command,
        serverMessages.pipelineProfiles.invalidVerificationCommand,
        8000,
        { empty: false },
      ),
      timeoutMs: step.timeoutMs,
      blocking: step.blocking,
    };
  });
  if (timeout > 7200000)
    throw problem(serverMessages.pipelineProfiles.verificationTotalTimeout);
  return steps;
}
