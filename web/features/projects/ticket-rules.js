// The label rules of a project as the Tickets tab shows them: their route, the tone of
// a rule's state, the text of its poll error and the body Pause, Resume and Edit send
// (server/features/tickets/rule-service.js).
import { githubLogin } from "../../../server/features/tickets/ticket.js";
import { ticketRulesCopy } from "../../lib/i18n/messages/ticket-rules.js";
import { ticketErrorCopy } from "../../lib/i18n/messages/tickets.js";

/** The rule route of a project, or of one of its rules. */
export function rulesPath(projectId, ruleId) {
  const base = `/tickets/projects/${encodeURIComponent(projectId)}/rules`;
  return ruleId ? `${base}/${encodeURIComponent(ruleId)}` : base;
}

/**
 * The state a rule's StatusChip shows: paused first, since a paused rule reads nothing
 * and its last error (still in the sub line) is not current; then an error.
 */
export const ruleState = (rule) =>
  rule?.paused ? "paused" : rule?.status?.error ? "failing" : "active";

const TONES = { paused: "warning", failing: "error", active: "neutral" };

/** The StatusChip tone of a rule's state. */
export const ruleTone = (rule) => TONES[ruleState(rule)];

const RULE_CODES = ["labelGone", "queueFull", "notConnected", "projectGone"];

/** A rule's own failure codes, else the source's; an unknown code reads "unavailable". */
export function ruleErrorText(code) {
  if (RULE_CODES.includes(code)) return ticketRulesCopy.errors[code];
  return (
    (Object.hasOwn(ticketErrorCopy, code) && ticketErrorCopy[code]) ||
    ticketErrorCopy.unavailable
  );
}

/**
 * The hint of a rule whose last pass read only the first page-capped open tickets of
 * its source (`status.capped`), or "": not an error, labelled tickets beyond the cap
 * are not seen.
 */
export function ruleCappedText(rule) {
  if (rule?.status?.capped !== true) return "";
  return rule.source === "plane"
    ? ticketRulesCopy.capped.plane
    : ticketRulesCopy.capped.github;
}

const ACTIONS_BOT = "github-actions[bot]";
const SHOWN_AUTHORS = 3;
const loginKey = (login) => login.toLowerCase();

/** The accounts a rule is limited to, for its row, or "" when it takes everyone's. */
export function ruleAuthorsText(rule) {
  const authors = rule?.authors ?? [];
  if (!authors.length) return "";
  return ticketRulesCopy.onlyBy(
    authors.slice(0, SHOWN_AUTHORS).join(", "),
    Math.max(0, authors.length - SHOWN_AUTHORS),
  );
}

/** The AddPicker candidate of a typed or listed login ("@" allowed), or null. */
export function authorCandidate(text, group) {
  const name = githubLogin(String(text ?? "").replace(/^@/, ""));
  return name ? { id: loginKey(name), name, ...(group ? { group } : {}) } : null;
}

/**
 * What "Only issues by" offers: GitHub's Actions bot, the repository's people, then the
 * creators of the open issues the Tickets tab read, each once. The group tells someone
 * of the repository from an outsider who merely opened an issue.
 */
export function authorCandidates(people, tickets, groups) {
  const out = new Map();
  const add = (login, group) => {
    const made = authorCandidate(login, group);
    if (made && !out.has(made.id)) out.set(made.id, made);
  };
  const sorted = (logins) =>
    [...logins].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  add(ACTIONS_BOT);
  for (const login of sorted(people ?? [])) add(login, groups.repository);
  const creators = (tickets ?? [])
    .filter((ticket) => ticket.source === "github" && ticket.author)
    .map((ticket) => ticket.author);
  for (const login of sorted(creators)) add(login, groups.issue);
  return [...out.values()];
}

/** The PUT body of `rule` with `patch` applied: the server replaces the whole rule. */
export function ruleBody(rule, patch = {}) {
  return {
    source: rule.source,
    label: rule.label,
    ...(rule.source === "github" ? { authors: rule.authors ?? [] } : {}),
    kind: rule.kind,
    paused: rule.paused === true,
    ...rule.options,
    ...patch,
  };
}

/**
 * The error of a rule file the server keeps off and read-only (`view.locked`): written
 * by a newer AgentPier version, or unreadable.
 */
export function lockedText(locked) {
  return locked?.code === "unsupportedVersion"
    ? ticketRulesCopy.locked.newerVersion
    : ticketRulesCopy.locked.unreadable;
}
