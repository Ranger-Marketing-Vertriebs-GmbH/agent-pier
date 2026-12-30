import { hostUnpackEnvironment } from "../../lib/unpack-folder.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { problem } from "../../lib/storage.js";
import { nativeCommand } from "./native-command.js";
import { cliDriver } from "../clis/drivers.js";
import { profileConnection } from "./profile-validation.js";

export function accountConfiguration(account) {
  return {
    id: account.id,
    tool: account.tool,
    kind: account.kind,
    ...(account.provider ? { provider: account.provider } : {}),
  };
}
export function validateFrozenAccount(profile, account) {
  if (
    account.id !== profile.config.accountId ||
    account.tool !== profile.config.cliTool ||
    (profile.accountSnapshot &&
      !isDeepStrictEqual(accountConfiguration(account), profile.accountSnapshot))
  )
    throw problem(serverMessages.pipelineProfiles.accountConfigurationChanged, 409);
}
export function profileAccess(profile, modelId = profile.config.models.default) {
  return {
    accountId: profile.config.accountId,
    ...(profile.config.providerConnectionId !== undefined
      ? {
          providerConnectionId: profile.config.providerConnectionId,
          providerModelId: modelId,
        }
      : {}),
  };
}
function narrowed(snapshot, modelId) {
  if (!snapshot?.endpoint) return snapshot;
  return {
    ...snapshot,
    endpoint: {
      ...snapshot.endpoint,
      models: Object.hasOwn(snapshot.endpoint.models, modelId)
        ? { [modelId]: snapshot.endpoint.models[modelId] }
        : {},
    },
  };
}
export function validateProfileLaunch(
  profile,
  account,
  accounts,
  modelId = profile.config.models.default,
) {
  if (profile.config.providerConnectionId === undefined)
    return validateFrozenAccount(profile, account);
  validateFrozenAccount(profile, accounts.get(profile.config.accountId));
  const connection = profileConnection(
    { ...profile.config, models: { available: [modelId] } },
    accounts,
  );
  const frozen = narrowed(profile.providerConnectionSnapshot, modelId);
  // Snapshots from before routes existed stored { [nativeProtocol]: true }; a route that
  // is still native yields the same value, so they are compared without the route.
  // An adapter route never matches: its source differs from the tool's native protocol,
  // so protocols or origins differ and the launch is refused.
  const legacy = frozen?.endpoint && !Object.hasOwn(frozen.endpoint, "route");
  const current = legacy
    ? {
        ...connection,
        endpoint: (({ route: _route, ...rest }) => rest)(connection.endpoint),
      }
    : connection;
  if (
    (profile.providerConnectionSnapshot && !isDeepStrictEqual(current, frozen)) ||
    account.internal?.kind !== "provider-connection" ||
    account.internal.sourceAccountId !== profile.config.accountId ||
    account.internal.connectionId !== connection.id ||
    account.tool !== profile.config.cliTool ||
    account.provider?.id !== connection.providerId ||
    account.provider?.modelId !== modelId
  )
    throw problem(serverMessages.pipelineProfiles.providerConfigurationChanged, 409);
}
const helpCache = new Map();
function claudeDefaultMode(command) {
  if (!helpCache.has(command)) {
    const help = spawnSync(command, ["--help"], {
      encoding: "utf8",
      timeout: 3000,
      maxBuffer: 128 * 1024,
      env: { PATH: process.env.PATH || "/usr/bin:/bin", ...hostUnpackEnvironment() },
    });
    if (help.status !== 0)
      throw problem(serverMessages.pipelineProfiles.claudePermissionModeUnverified, 409);
    const permission = help.stdout.slice(
      help.stdout.indexOf("--permission-mode"),
      help.stdout.indexOf("--permission-mode") + 700,
    );
    const mode = /"manual"/.test(permission)
      ? "manual"
      : /"default"/.test(permission)
        ? "default"
        : null;
    if (!mode)
      throw problem(serverMessages.pipelineProfiles.claudePermissionModeUnsupported, 409);
    helpCache.set(command, mode);
  }
  return helpCache.get(command);
}
export function profileCommand({
  profile,
  launch,
  sessionId,
  resumeNativeId,
  headless,
  prompt,
  useLaunchPermissions = false,
  turnEnv,
}) {
  const tool = profile.config.cliTool,
    mode = profile.config.permissions.mode;
  // Looked up after nativeCommand checked the tool and mode.
  const pipeline = () => cliDriver(tool).pipeline;
  const result =
    useLaunchPermissions && !headless
      ? {
          ...launch,
          args: [...launch.args, ...pipeline().sessionArgs(sessionId)],
        }
      : nativeCommand({
          tool,
          launch,
          sessionId,
          resumeNativeId,
          headless,
          mode,
          turnEnv,
          ...(!headless && tool === "claude" && mode === "default"
            ? { claudeDefault: claudeDefaultMode(launch.command) }
            : {}),
        });
  if (headless) return { ...result, initialInput: prompt, nativeObservation: true };
  if (prompt) result.args.push(...pipeline().promptArgs(prompt));
  return result;
}
