import { serverMessages } from "../../lib/i18n/de.js";
import { isIP } from "node:net";
import { ECDH } from "node:crypto";
import { problem } from "../../lib/storage.js";
import { CRAFT_QUESTION_KEY, REBUILD_ID } from "../craft/rebuild-questions.js";
export function pushId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(value))
    throw problem(serverMessages.notifications.invalidId);
  return value;
}
function key(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
    throw problem(serverMessages.notifications.invalidSubscriptionKey);
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== length || bytes.toString("base64url") !== value)
    throw problem(serverMessages.notifications.invalidSubscriptionKey);
  return bytes;
}
export function pushSubscription(input) {
  if (!input || typeof input.endpoint !== "string" || input.endpoint.length > 4096)
    throw problem(serverMessages.notifications.invalidSubscription);
  let url;
  try {
    url = new URL(input.endpoint);
  } catch {
    throw problem(serverMessages.notifications.invalidEndpoint);
  }
  const hostname = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    isIP(hostname.replace(/^\[|\]$/g, "")) ||
    !hostname.includes(".") ||
    hostname.endsWith(".") ||
    /\.(?:localhost|local|internal)$/.test(hostname) ||
    !/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)
  )
    throw problem(serverMessages.notifications.publicHttpsRequired);
  const publicKey = key(input.keys?.p256dh, 65);
  key(input.keys?.auth, 16);
  try {
    ECDH.convertKey(publicKey, "prime256v1", undefined, undefined, "uncompressed");
  } catch {
    throw problem(serverMessages.notifications.invalidPublicKey);
  }
  return {
    endpoint: url.href,
    keys: { p256dh: input.keys.p256dh, auth: input.keys.auth },
  };
}
/** Every kind the server sends; the service worker words each one. */
export const pushKinds = [
  "permission",
  "question",
  "session-ended",
  "session-completed",
  "session-waiting",
  "pipeline-gate",
  // A run ended: completed, or failed (a cancelled run notifies nobody).
  "pipeline-completed",
  "pipeline-failed",
  // An agent waits for approval: a shell or SSH command, an SFTP transfer, an email,
  // a coding task, a memory entry, a member permission or a team proposal.
  "agent-approval",
  "agent-checkin",
  // A routine or hook result in an agent's main chat.
  "agent-routine",
  // A reminder the owner (or a user) asked an agent for is due.
  "agent-reminder",
  // A hook went over its hourly limit: further events wake nobody this hour.
  "agent-hook-throttled",
  // An agent's memory could not be reviewed after a model switch (memory-reviews.js).
  "agent-memory-review-failed",
  // An agent's own Telegram bot still runs after the owner revoked it.
  "telegram-revocation",
  // A saved GitHub token was rejected, expired or expires soon.
  "github-token",
  // Free space on the data directory's volume fell below 10 %.
  "disk-space",
  // A session's CLI hit its rate limit or usage quota.
  "session-limited",
  // Resuming a session after its tmux server was lost failed.
  "session-resume-failed",
  // An update check found a newer release on the owner's channel.
  "update-available",
  // Staging, activating or rolling back a release failed.
  "update-failed",
  // A ticket sequence is parked and waits for the owner (needs-owner).
  "ticket-needs-owner",
  // A label rule cannot read its tickets; one notice per error kind until it clears.
  "ticket-rule-failed",
  // A pipeline schedule could not start its run; once until one starts again.
  "schedule-failed",
  // A Craft Anything rebuild asks a question or for an approval (rebuild-questions.js).
  "craft-question",
  // A coding session sent its owner a message with the notify tool (session-messages.js).
  "session-message",
  // A mod's message to its owner (mod-host-api.js).
  "mod",
  "test",
];
export const inboxItemTypes = ["question", "approval", "gate", "craft", "action", "team"];

/** A rebuild question's event and inbox id is `<rebuildId>:<questionId>`. */
function craftKey(value) {
  if (typeof value !== "string" || !CRAFT_QUESTION_KEY.test(value))
    throw problem(serverMessages.notifications.invalidId);
  return value;
}
const eventIdOf = (kind, value) =>
  kind === "craft-question" ? craftKey(value) : pushId(value);
export const approvalSubjects = [
  "exec",
  "ssh",
  "coding",
  "codingSession",
  "memory",
  "grant",
  "hook",
  "sshAccess",
  "team",
  "sftp",
  "mail",
  // A question an agent asks while its turn waits (agent-questions.js).
  "question",
];

// Kinds about one agent; a notice opens its chat when it names one.
const agentKinds = [
  "agent-checkin",
  "agent-routine",
  "agent-reminder",
  "agent-hook-throttled",
  "agent-memory-review-failed",
  "agent-approval",
];

// Kinds about one project's tickets; a notice opens its Tickets tab.
const ticketKinds = ["ticket-needs-owner", "ticket-rule-failed"];

// Kinds about no session, run or agent.
const idlessKinds = [
  "test",
  "github-token",
  "disk-space",
  "update-available",
  "update-failed",
  "mod",
];

const modIdPattern = /^[a-z][a-z0-9-]{1,30}$/;

/** The identifiers of an event; any other field of the input is dropped. */
export function pushPayload(input) {
  if (!pushKinds.includes(input?.kind)) throw problem("Invalid notification kind.");
  const payload = { kind: input.kind, eventId: eventIdOf(input.kind, input.eventId) };
  if (input.kind === "craft-question") {
    if (typeof input.rebuildId !== "string" || !REBUILD_ID.test(input.rebuildId))
      throw problem(serverMessages.notifications.invalidId);
    payload.rebuildId = input.rebuildId;
  } else if (input.kind === "telegram-revocation") {
    if (input.assistantId !== undefined) payload.assistantId = pushId(input.assistantId);
  } else if (ticketKinds.includes(input.kind)) {
    payload.projectId = pushId(input.projectId);
    // A label rule failure names its ticket source, so each source groups apart.
    if (input.kind === "ticket-rule-failed" && input.ticketSource !== undefined) {
      if (!["github", "plane"].includes(input.ticketSource))
        throw problem("Invalid notification kind.");
      payload.ticketSource = input.ticketSource;
    }
  } else if (input.kind === "schedule-failed") {
    payload.projectId = pushId(input.projectId);
    payload.scheduleId = pushId(input.scheduleId);
  } else if (input.kind.startsWith("pipeline-")) payload.runId = pushId(input.runId);
  else if (agentKinds.includes(input.kind)) {
    payload.assistantId = pushId(input.assistantId);
    // The chat it was written to; the notice opens it.
    if (input.conversationId !== undefined)
      payload.conversationId = pushId(input.conversationId);
  } else if (!idlessKinds.includes(input.kind))
    payload.sessionId = pushId(input.sessionId);
  // The mod it is about, so a tap opens that mod. `docs` is the documentation's address.
  if (input.kind === "mod" && modIdPattern.test(input.modId) && input.modId !== "docs")
    payload.modId = input.modId;
  return payload;
}

const textLimits = {
  label: 200,
  // A session message's title (session-messages.js), shown beside the session's name.
  title: 200,
  tool: 40,
  toolName: 64,
  project: 200,
  stage: 200,
  preview: 4000,
};
/** What Allow and Deny a push may offer (push-decisions.js decideMode). */
export const decideModes = ["both", "deny"];

/**
 * An emitter's event: its identifiers, plus the names and the preview text a device
 * may see at a higher detail level (push-content.js filters and redacts them per
 * device), the inbox item it waits as, and whether Telegram delivered it as well.
 */
export function pushEvent(input) {
  const event = pushPayload(input);
  for (const [key, limit] of Object.entries(textLimits))
    if (typeof input[key] === "string" && input[key].trim())
      event[key] = input[key].slice(0, limit);
  if (input.kind === "agent-approval") {
    if (!approvalSubjects.includes(input.subject))
      throw problem("Invalid notification kind.");
    event.subject = input.subject;
  }
  if (input.inbox !== undefined) {
    if (!inboxItemTypes.includes(input.inbox?.type))
      throw problem("Invalid notification kind.");
    event.inbox = {
      type: input.inbox.type,
      id:
        input.inbox.type === "craft" ? craftKey(input.inbox.id) : pushId(input.inbox.id),
    };
  }
  if (input.telegram === true) event.telegram = true;
  // Allow and Deny name the exact inbox item and its revision.
  if (
    decideModes.includes(input.decide) &&
    ["approval", "action"].includes(event.inbox?.type) &&
    Number.isSafeInteger(input.revision) &&
    input.revision >= 0
  ) {
    event.decide = input.decide;
    event.revision = input.revision;
  }
  return event;
}

/**
 * What a mod's `notification.beforeSend` filter may answer: an object whose `title` and
 * `preview`, where present, are strings within the limits of an emitter's own
 * (pushEvent); other keys are ignored. The text is merged onto `current`, so a part the
 * answer does not name (and every other key, `kind` among them) stays as it was; an
 * empty `title` leaves the title as it was, an empty `preview` removes the preview. Returns the merged value, or null when the
 * answer is not accepted.
 */
export function acceptedNoticeText(candidate, current = {}) {
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
    return null;
  const merged = { ...current };
  for (const key of ["title", "preview"]) {
    if (!Object.hasOwn(candidate, key)) continue;
    const text = candidate[key];
    if (typeof text !== "string" || text.length > textLimits[key]) return null;
    // An empty title is no title of the mod's: the next mod still sees the current one.
    if (key === "title" && !text) continue;
    merged[key] = text;
  }
  return merged;
}

// A rebuild question's inbox address encodes its ":" (push-content.js pushItem).
const craftItem =
  /inbox\/craft\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}%3A[A-Za-z0-9][A-Za-z0-9_.-]{0,79}/;
const linkPattern =
  /^\/(?:|inbox(?:\/(?:question|approval|gate|action|team)\/[A-Za-z0-9_-]{1,120})?|craft\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|sessions\/[A-Za-z0-9_-]{1,120}\/chat|pipelines\/(?:runs|schedules)\/[A-Za-z0-9_-]{1,120}|agents(?:\/[A-Za-z0-9_-]{1,120}\/(?:settings(?:\?tab=capabilities&page=memory)?|chats\/[A-Za-z0-9_-]{1,120}))?|projects\/[A-Za-z0-9_-]{1,120}\?tab=tickets|connections\?section=github|mods|settings\/(?:github|notifications|updates))$/;

const itemPattern = new RegExp(
  `^/(?:inbox/(?:question|approval|gate|action|team)/[A-Za-z0-9_-]{1,120}|${craftItem.source})$`,
);

const messageKeys = [
  "v",
  "kind",
  "eventId",
  "link",
  "modId",
  "item",
  "tag",
  "renotify",
  "count",
  "subject",
  "label",
  "title",
  "tool",
  "toolName",
  "project",
  "stage",
  "preview",
  "decide",
  "revision",
];

/**
 * A payload built for one device (push-content.js), checked again before sending:
 * only its known fields leave the host, within the 1 KB budget.
 */
export function pushMessage(input) {
  const payload = {};
  for (const key of messageKeys)
    if (input?.[key] !== undefined) payload[key] = input[key];
  if (!pushKinds.includes(payload?.kind) || payload.v !== 2)
    throw problem("Invalid notification kind.");
  eventIdOf(payload.kind, payload.eventId);
  if (
    payload.decide !== undefined &&
    (!decideModes.includes(payload.decide) ||
      !Number.isSafeInteger(payload.revision) ||
      !/^\/inbox\/(?:approval|action)\//.test(payload.item || ""))
  )
    throw problem("Invalid notification kind.");
  if (typeof payload.link !== "string" || !linkPattern.test(payload.link))
    throw problem("Invalid notification kind.");
  if (payload.modId !== undefined && !modIdPattern.test(payload.modId))
    throw problem("Invalid notification kind.");
  if (payload.item !== undefined && !itemPattern.test(payload.item))
    throw problem("Invalid notification kind.");
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, "utf8") > 1024) throw problem("Invalid notification kind.");
  return text;
}
