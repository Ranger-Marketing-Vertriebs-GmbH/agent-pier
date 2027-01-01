import { blockingKinds } from "./push-preferences.js";

// What a push notification may say. The server sends data only (kind, link, names,
// preview, tag, count); the service worker words it in the owner's language
// (public/pwa-render.js). Nothing here ever carries a command, a path, a URL or a
// secret: text that looks like one is dropped, never shown in part.

/** The encrypted payload's plaintext JSON never exceeds this many bytes. */
export const payloadBudget = 1024;
export const previewLimit = 140;
const labelLimit = 60;

// Kinds whose preview level may show a short text: questions (a CLI's, a rebuild's and
// an agent's), the start of a reply, check-ins and team goals. Approvals never do (a
// rebuild's approval sends no preview).
// A rate-limited session previews the CLI's own limit message with its reset time.
const previewKinds = new Set([
  "question",
  "craft-question",
  "session-completed",
  "agent-checkin",
  "session-limited",
  // A session's message to its owner (session-messages.js).
  "session-message",
  // A mod's message to its owner (mod-host-api.js).
  "mod",
]);
const previewAllowed = (event) =>
  previewKinds.has(event.kind) ||
  (event.kind === "agent-approval" && ["team", "question"].includes(event.subject));

// Kinds that never group, though they have a source (pushSource, which presence uses).
const ungroupedKinds = new Set(["session-message", "mod"]);

const sensitivePatterns = [
  // URLs and mail addresses.
  /\b[a-z][a-z0-9+.-]*:\/\/\S/i,
  /\bwww\.\S/i,
  /\bmailto:/i,
  /[\w.+-]+@[\w-]+\.[\w.-]+/,
  // Absolute, home, relative and Windows paths, and file paths with folders.
  /(?:^|[\s"'`([{=:,])(?:~|\.{1,2})?\/[\w.@-]/,
  /\b[A-Za-z]:\\/,
  /\b[\w.-]+\/[\w.-]+\/[\w.-]/,
  /\b[\w-]+\/[\w-]+\.[a-z0-9]{1,5}\b/i,
  // Command lines: prompts, chains, pipes, flags and common programs.
  /^[$#>]\s?[\w./-]/,
  /&&|\|\||\s\|\s|`/,
  /(?:^|\s)--?[a-z][\w-]*(?:=|\s|$)/i,
  /\b(?:sudo|rm|curl|wget|chmod|chown|ssh|scp|rsync|git|npm|npx|pnpm|yarn|pip3?|brew|docker|kubectl|bash|zsh|python3?|mkdir|cargo)\s+[\w./~"'-]/,
  // Secrets: known token prefixes, assignments, keys and long opaque strings.
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|ghr|github_pat|glpat|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{6,}/,
  /\b(?:password|passwort|passwd|secret|token|api[_-]?key|bearer|authorization|credential)s?\b\s*[:=]/i,
  /-----BEGIN/,
  /\beyJ[\w-]{8,}\./,
  /[A-Za-z0-9+/_=-]{32,}/,
  /\b[A-Z][A-Z0-9_]{2,}=\S/,
];

/** Whether a text looks like a command, a path, a URL or a secret. */
export function looksSensitive(text) {
  return sensitivePatterns.some((pattern) => pattern.test(text));
}

const clip = (text, limit) => {
  const characters = [...text];
  return characters.length <= limit
    ? text
    : `${characters
        .slice(0, limit - 1)
        .join("")
        .trimEnd()}…`;
};

// Control and formatting characters (bidi overrides, zero-width marks) never reach
// a lock screen.
export const plain = (text) =>
  text
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A name for the lock screen (session, agent, run, project), or null. */
export function safeLabel(value, limit = labelLimit) {
  if (typeof value !== "string") return null;
  const text = plain(value);
  if (!text || looksSensitive(text)) return null;
  return clip(text, limit);
}

/** At most 140 characters of a question, reply, check-in or team goal, or null. */
export function safePreview(value) {
  if (typeof value !== "string") return null;
  const text = plain(
    value
      // Code never shows: fenced blocks and inline code go entirely.
      .replace(/```[\s\S]*?(?:```|$)/g, " ")
      .replace(/~~~[\s\S]*?(?:~~~|$)/g, " ")
      .replace(/`[^`\n]*`/g, " ")
      // Markdown decoration: headings, quotes, list marks, emphasis, link targets.
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|\*|_)(?=\S)([^*_\n]+?)\1/g, "$2"),
  );
  if (!text || looksSensitive(text)) return null;
  return clip(text, previewLimit);
}

// A CLI tool's name ("Bash", "Edit", "mcp__github__create_issue"): an identifier only,
// never a command or its arguments.
const toolNamePattern = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
export const safeToolName = (value) =>
  typeof value === "string" && toolNamePattern.test(value) && !looksSensitive(value)
    ? value
    : null;

const segment = (value) => encodeURIComponent(value);

/** The inbox address of the item an event waits as, or null. */
export const pushItem = (event) =>
  event.inbox ? `/inbox/${segment(event.inbox.type)}/${segment(event.inbox.id)}` : null;

/**
 * The page a tap opens: the exact session chat, agent chat or pipeline run, where a
 * waiting question, approval, gate or team proposal shows its own card (as the inbox's
 * "open in context" does). Only an item without such a place opens its inbox address.
 */
export function pushLink(event) {
  // A rebuild's question shows on its rebuild, answered there or in the inbox.
  if (event.rebuildId) return `/craft/${segment(event.rebuildId)}`;
  if (event.inbox && !event.sessionId && !event.runId && !event.conversationId)
    return pushItem(event);
  if (event.kind === "github-token") return "/connections?section=github";
  if (event.kind === "disk-space") return "/";
  if (event.kind === "update-available" || event.kind === "update-failed")
    return "/settings/updates";
  if (event.kind === "ticket-needs-owner" || event.kind === "ticket-rule-failed")
    return `/projects/${segment(event.projectId)}?tab=tickets`;
  if (event.kind === "schedule-failed")
    return `/pipelines/schedules/${segment(event.projectId)}`;
  if (event.kind === "test") return "/settings/notifications";
  // The payload's `modId` leads on to the mod itself (public/pwa-render.js target). The
  // link stays the Mods page, the only one the workers of 2.24.0-rc.9 to rc.12 accept.
  if (event.kind === "mod") return "/mods";
  if (event.kind === "agent-memory-review-failed")
    return `/agents/${segment(event.assistantId)}/settings?tab=capabilities&page=memory`;
  if (event.kind === "telegram-revocation")
    return event.assistantId
      ? `/agents/${segment(event.assistantId)}/settings`
      : "/agents";
  if (event.runId) return `/pipelines/runs/${segment(event.runId)}`;
  if (event.sessionId) return `/sessions/${segment(event.sessionId)}/chat`;
  if (event.assistantId && event.conversationId)
    return `/agents/${segment(event.assistantId)}/chats/${segment(event.conversationId)}`;
  return "/agents";
}

/**
 * Where an event comes from: one session, rebuild, agent chat, agent, run, project's
 * ticket sequences or label rules, a pipeline schedule, or null. Agents
 * hold several chats, so an event of one chat is its chat's, not the whole agent's.
 */
export function pushSource(event) {
  // A newer update notice replaces the older one.
  if (event.kind === "update-available" || event.kind === "update-failed")
    return "updates";
  // A project's newer "ticket needs you" notice replaces its older one. Label rule
  // failures group apart, so they never replace a sequence that waits for the owner.
  if (event.kind === "ticket-needs-owner") return `tickets:${event.projectId}`;
  // Per project and ticket source, so GitHub and Plane rule failures never replace
  // each other on a device.
  if (event.kind === "ticket-rule-failed")
    return `ticket-rules:${event.projectId}${event.ticketSource ? `:${event.ticketSource}` : ""}`;
  if (event.kind === "schedule-failed") return `schedule:${event.scheduleId}`;
  if (event.sessionId) return `session:${event.sessionId}`;
  if (event.rebuildId) return `craft:${event.rebuildId}`;
  if (event.runId) return `run:${event.runId}`;
  if (event.assistantId && event.conversationId && event.kind !== "telegram-revocation")
    return `chat:${event.conversationId}`;
  if (event.assistantId && event.kind !== "telegram-revocation")
    return `agent:${event.assistantId}`;
  return null;
}

const bytes = (payload) => Buffer.byteLength(JSON.stringify(payload), "utf8");

/**
 * The payload for one device: the event filtered to the device's detail level, its
 * grouping tag, and the inbox count. Optional text is shed (preview first) until the
 * payload fits the budget.
 */
export function buildPayload(event, preferences, { count } = {}) {
  const source = pushSource(event);
  // A session's message never replaces a notice of its session (a waiting approval
  // among them), nor one message the next: each has its own tag and no group.
  const grouped = Boolean(
    preferences.grouping && source && !ungroupedKinds.has(event.kind),
  );
  const payload = {
    v: 2,
    kind: event.kind,
    eventId: event.eventId,
    link: pushLink(event),
    tag: grouped ? source : event.eventId,
  };
  if (event.modId) payload.modId = event.modId;
  // The inbox item Allow and Deny decide, and that opens when a decision fails.
  const item = pushItem(event);
  if (item) payload.item = item;
  // A replacement that still waits for the owner alerts again; others replace quietly.
  if (grouped && blockingKinds.has(event.kind)) payload.renotify = true;
  if (Number.isSafeInteger(count) && count >= 0) payload.count = Math.min(count, 999);
  // Allow and Deny reveal nothing about the item, so every level may offer them.
  if (event.decide) {
    payload.decide = event.decide;
    payload.revision = event.revision;
  }
  if (preferences.level !== "type") {
    if (event.subject) payload.subject = event.subject;
    for (const key of ["label", "tool", "project", "stage"]) {
      const value = safeLabel(event[key]);
      if (value) payload[key] = value;
    }
    // A CLI approval names the tool that asks (never its input).
    const toolName = event.kind === "permission" && safeToolName(event.toolName);
    if (toolName) payload.toolName = toolName;
    // A session message's title stands beside the session's name.
    const title =
      (event.kind === "session-message" || event.kind === "mod") &&
      safeLabel(event.title, 80);
    if (title) payload.title = title;
  }
  if (preferences.level === "preview" && previewAllowed(event)) {
    const preview = safePreview(event.preview);
    if (preview) payload.preview = preview;
  }
  for (const key of [
    "preview",
    "stage",
    "project",
    "tool",
    "toolName",
    "title",
    "label",
  ]) {
    if (bytes(payload) <= payloadBudget) break;
    delete payload[key];
  }
  if (bytes(payload) > payloadBudget) throw Error("Push payload exceeds its budget.");
  return payload;
}
