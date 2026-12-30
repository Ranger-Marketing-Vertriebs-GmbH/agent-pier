// How a session launch hands OpenCode an extra MCP server or instruction: entries in the
// inline configuration OPENCODE_CONFIG_CONTENT, merged with what it already holds.
import { mcpEntries } from "../../extensions/mcp-section.js";
import { grantOpenCode } from "./attachments.js";
import { modelRef } from "./config-format.js";

// The guard every run of the CLI passes (AccountStore.prepareData).
export { prepareData, storedCredential } from "./data-copy.js";

/** The variable naming one more CA file OpenCode (Bun) trusts for HTTPS. */
export const extraCaVariable = "NODE_EXTRA_CA_CERTS";
/** The variables in which a launch names a CA of the operator's for OpenCode. */
export const ownCaVariables = ["NODE_EXTRA_CA_CERTS"];

const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);

/**
 * The launch's inline OpenCode configuration; throws when it, its `mcp` member or that
 * member's `servers` is not an object. Callers check it before they change anything,
 * with their own error.
 */
export function inlineConfig(env) {
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}");
  const objects = [config?.mcp, config?.mcp?.servers];
  if (
    !isRecord(config) ||
    objects.some((value) => value !== undefined && !isRecord(value))
  )
    throw Error("Invalid OpenCode configuration");
  return config;
}

/** The launch's model: OpenCode's terminal UI takes none as an argument. */
export function selectModel(launch, modelId) {
  const config = { ...inlineConfig(launch.env), model: modelRef(modelId) };
  launch.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
}

/**
 * Runs the agent's commands in `shell` (agent-shell.js). No permission rule goes with
 * it: the inline configuration is read last, so a rule here would override the user's
 * `deny` and the limits of OpenCode's own agents.
 */
export function selectShell(launch, shell) {
  const config = { ...inlineConfig(launch.env), shell };
  launch.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
}

/** A server with a `url` is a remote entry that sends its `bearer`. */
export function addMcpServer(
  launch,
  { name, command, args, env, url, bearer, toolTimeoutSec },
) {
  const config = inlineConfig(launch.env);
  config.mcp = {
    ...config.mcp,
    servers: {
      ...config.mcp?.servers,
      [name]: {
        ...(url
          ? // No OAuth discovery: a refused bearer is a failure, not a sign-in.
            {
              type: "remote",
              url,
              headers: { Authorization: `Bearer ${bearer}` },
              oauth: false,
            }
          : {
              type: "local",
              command: [command, ...args],
              ...(env ? { environment: env } : {}),
            }),
        disabled: false,
        // Listed to the model as `<server>_<tool>`. OpenCode's default ("Code Mode") names
        // the server alone, and the model has to search for its tools and write a script.
        codemode: false,
        // OpenCode bounds each tool call with the server's execution timeout.
        ...(toolTimeoutSec ? { timeout: { execution: toolTimeoutSec * 1000 } } : {}),
      },
    },
  };
  launch.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
}

/**
 * Gives the model the text of `file` as an instruction, beside the user's own: OpenCode
 * merges the `instructions` of its configurations. A change of the file reaches the model
 * with the next prompt, but only a file that exists when the server starts is followed.
 * `invalid()` builds the error for a configuration that is not valid.
 */
export function addInstructions(launch, file, { invalid }) {
  let config;
  try {
    config = inlineConfig(launch.env);
    if (config.instructions !== undefined && !Array.isArray(config.instructions))
      throw Error("Invalid instructions");
  } catch {
    throw invalid();
  }
  config.instructions = [...new Set([...(config.instructions || []), file])];
  launch.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
}

/**
 * Adds a session integration: its MCP `server`. OpenCode has no hooks for `events`; the
 * server's own instructions introduce it. `invalid()` builds the error for a
 * configuration that is not valid.
 */
export function addSessionHooks(launch, { server, invalid }) {
  try {
    inlineConfig(launch.env);
  } catch {
    throw invalid();
  }
  addMcpServer(launch, server);
}

/** Names of the MCP servers the inline configuration holds; throws when it is invalid. */
export function inlineMcpNames(env) {
  return Object.keys(mcpEntries("opencode", inlineConfig(env), "mcp"));
}

/**
 * Grants the chat attachments through the account's references entry (see
 * attachments.js), which covers every session of the account, then creates the
 * session `directory` with `ensure()`. `profile` is a function returning the profile
 * location, read only here. A reload finds the entry in place and changes nothing.
 */
export function grantDirectory(
  launch,
  directory,
  { reload, ensure, profile, accountDirectory },
) {
  if (reload) return true;
  return grantOpenCode(profile(), accountDirectory) && ensure();
}
