import { operationsCopy as copy } from "../../lib/i18n/messages/operations.js";

/** One entry of a restore report's `credentialsNeedingLogin`, as the owner reads it. */
export function needsLoginLabel(entry) {
  if (typeof entry !== "string") return entry;
  if (entry.startsWith("user:")) return copy.needsUserPassword(entry.slice(5));
  if (entry.startsWith("mcp:")) return copy.needsMcpServerValues(entry.slice(4));
  // `ticket-source:<id>:<name>`; an id without a name stays as it is.
  const ticketSource = /^ticket-source:[^:]+:(.+)$/.exec(entry);
  if (ticketSource) return copy.needsTicketSourceKey(ticketSource[1]);
  if (entry.startsWith("mcp-address:"))
    return copy.needsMcpServerAddress(entry.slice("mcp-address:".length));
  return entry;
}

/** A restore report value as the owner reads it: lists joined, yes or no for flags. */
export function reportValue(key, value) {
  if (Array.isArray(value))
    return value
      .map((item) => (key === "credentialsNeedingLogin" ? needsLoginLabel(item) : item))
      .join(", ");
  if (typeof value === "boolean") return value ? copy.yes : copy.no;
  return String(value);
}

// The report rows a finished restore shows, in this order.
const REPORT_KEYS = [
  "credentialsRestored",
  "credentialsNeedingLogin",
  "importedSessions",
  "importedRuns",
  "changedFilesLeftOut",
];

/**
 * The `[key, value]` rows of a restore report worth showing: a missing value and an
 * empty list (nobody needs to sign in again) leave their row out.
 */
export function reportRows(result) {
  return REPORT_KEYS.filter((key) => {
    const value = result?.[key];
    return (
      value !== undefined && value !== null && !(Array.isArray(value) && !value.length)
    );
  }).map((key) => [key, result[key]]);
}

// The kinds of `secretsElsewhere`, in the order the summary lists them.
const ELSEWHERE_KINDS = [
  "mailAccounts",
  "sftpHosts",
  "providerConnections",
  "accounts",
  "githubConnections",
  "telegramChannels",
  "agentBots",
  "braveKey",
  "mcpHeaders",
];

/**
 * The `[label, text]` rows of a restore report's `secretsElsewhere`: one per kind that
 * names entries, then the kinds that could not be checked. None for an empty or
 * missing field.
 */
export function elsewhereRows(result) {
  const value = result?.secretsElsewhere;
  if (!value || typeof value !== "object") return [];
  const names = (kind) =>
    Array.isArray(value[kind])
      ? value[kind].filter((name) => typeof name === "string")
      : [];
  const rows = ELSEWHERE_KINDS.filter((kind) => names(kind).length).map((kind) => [
    copy.elsewhere[kind],
    (kind === "mailAccounts" ? copy.elsewhereMail : copy.elsewhereVault)(
      names(kind).join(", "),
    ),
  ]);
  const unchecked = names("unchecked").filter((kind) => ELSEWHERE_KINDS.includes(kind));
  if (unchecked.length)
    rows.push([
      copy.elsewhere.unchecked,
      unchecked.map((kind) => copy.elsewhere[kind]).join(", "),
    ]);
  return rows;
}
