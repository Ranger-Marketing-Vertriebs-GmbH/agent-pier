import { serverMessages } from "../../lib/i18n/de.js";
import { messageIdentity } from "../../lib/i18n/message-identity.js";
import { problem } from "../../lib/storage.js";
import {
  CLI_CONFIG_CHANGED,
  CLI_CONFIG_LAYOUT,
  CLI_CONFIG_TOO_LARGE,
} from "../extensions/mcp-config.js";

const messages = serverMessages.mcpServers;
/** The code of a refused adoption of a find with environment references. */
export const ENV_REFERENCES = "MCP_CLI_FIND_ENV_REFERENCES";

/**
 * The stable reasons a CLI binding reports and the message the browser labels each
 * with (by `messageKey`). File problems hold for a whole CLI; the others for one server.
 */
const reasonMessages = {
  // The CLI's file: unreadable, above the read limit, kept changing, not editable in
  // place, not writable, or a store error or bug while preparing it.
  unreadable: messages.cliReasonUnreadable,
  "too-large": messages.cliReasonTooLarge,
  changed: messages.cliReasonChanged,
  layout: messages.cliReasonLayout,
  "write-failed": messages.cliReasonWriteFailed,
  failed: messages.cliReasonFailed,
  // One server: its connection type or cwd is unsupported by the CLI, its definition
  // cannot be written, the CLI holds its name twice, or its values are in the key
  // vault while AgentPier's MCP proxy does not listen or cannot reach the vault.
  transport: messages.cliTransportUnsupported,
  cwd: messages.cliCwdUnsupported,
  invalid: messages.cliReasonInvalid,
  duplicate: messages.cliReasonDuplicate,
  package: messages.cliReasonPackage,
  proxy: messages.cliReasonProxy,
  vault: messages.cliReasonVault,
  // A find AgentPier cannot take over.
  "unsupported-fields": messages.cliNotAdoptable,
  "env-references": messages.cliFindEnvReferences,
  "agentpier-proxy": messages.cliFindProxyEntry,
};
const statusMessages = {
  conflict: messages.cliStatusConflict,
  "name-taken": messages.cliStatusNameTaken,
};
const fileReasons = ["unreadable", "too-large", "changed", "layout", "write-failed"];

/** `{ messageKey }` for a status or reason; nothing for written and pending. */
export function reasonIdentity(key) {
  const message = reasonMessages[key] ?? statusMessages[key];
  return message ? messageIdentity(message) : {};
}

/** A binding status as responses show it: status, stable reason and message key. */
export function statusView(status) {
  return { ...status, ...reasonIdentity(status.reason ?? status.status) };
}

/** The file problem of a CLI's config behind `error`, or null for anything else. */
export function fileReason(error) {
  const reason =
    error?.cliReason ??
    (error?.code === CLI_CONFIG_CHANGED
      ? "changed"
      : error?.code === CLI_CONFIG_LAYOUT
        ? "layout"
        : error?.code === CLI_CONFIG_TOO_LARGE
          ? "too-large"
          : null);
  return fileReasons.includes(reason) ? reason : null;
}

/**
 * A file problem as a 409 with code `MCP_CLI_FILE_<REASON>` and a stable message (the
 * original can carry a path); null when `error` is not one.
 */
export function fileProblem(error) {
  const reason = fileReason(error);
  if (!reason) return null;
  return Object.assign(problem(reasonMessages[reason], 409), {
    code: `MCP_CLI_FILE_${reason.toUpperCase().replace("-", "_")}`,
  });
}

/**
 * Why a find could not be adopted, as `{ reason, error, messageKey }` with a stable
 * reason: `changed`, `not-adoptable`, `env-references`, `name-taken`, `invalid` (the
 * store refused the input, its own message kept), a file problem, or `failed` (logged
 * by code only).
 */
export function adoptFailure(error, warn) {
  const file = fileReason(error);
  let reason = file;
  let message = file === "changed" ? messages.cliFindChanged : reasonMessages[file];
  if (!file && error?.code === ENV_REFERENCES) {
    reason = "env-references";
    message = messages.cliFindEnvReferences;
  } else if (!file && Number.isInteger(error?.status) && error.status < 500) {
    message = error.message;
    reason =
      message === messages.cliFindChanged
        ? "changed"
        : [messages.cliNotAdoptable, messages.cliChangeNotAdoptable].includes(message)
          ? "not-adoptable"
          : message === messages.nameTaken
            ? "name-taken"
            : "invalid";
  }
  if (!reason) {
    const code =
      typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code)
        ? error.code
        : "ERROR";
    warn(`An MCP entry found in the CLIs could not be adopted (${code}).`);
    reason = "failed";
    message = messages.cliReasonFailed;
  }
  return { reason, error: message, ...messageIdentity(message) };
}

// Statuses of a binding that is, or is about to be, in effect.
const fine = new Set(["written", "pending"]);
/**
 * The first CLI binding of server `serverId` that is not in effect, as `{ cli,
 * status, reason, messageKey }`, or null; `inspect(cli)` is the reconciler's read-only
 * look at one CLI (CliMcpReconciler.inspect).
 */
export function cliTrouble({ servers, inspect }, serverId) {
  for (const cli of servers.targetsOf(serverId).clis) {
    const status = inspect(cli).statuses[serverId];
    if (status && !fine.has(status.status)) return { cli, ...statusView(status) };
  }
  return null;
}
