import { randomUUID } from "node:crypto";
import { sessionNotice } from "../../application/push-notices.js";
import { plain } from "./push-content.js";

// A coding session's message to its owner (the agentpier_session tool `notify`): one
// "session-message" push to the owner's devices that want it, at each device's detail
// level (push-content.js), opening the session's chat. Coding sessions are the owner's
// alone, so it never reaches a restricted user's devices, as with a CLI's approvals.

export const titleLimit = 80;
export const messageLimit = 300;
const minimumGapMs = 30_000;
const hourMs = 3_600_000;
const perHour = 20;
// The texts the model reads are English (docs/mcp.md, Tool texts).
const error = (code, status, message) =>
  Object.assign(new Error(message), { code, status });
const devices = (n) => `${n} device${n === 1 ? "" : "s"}`;
const notes = {
  "no-device":
    "Not sent: no device is registered for AgentPier notifications. Tell the user in the terminal.",
  off: 'Not sent: "Message from a session" is switched off, or in quiet hours, on every device. Tell the user in the terminal.',
  watching:
    "Not sent: the user has this session open in AgentPier right now and sees this call there.",
  mod: "Not sent: a mod suppressed this notification, so the owner was not notified. Tell the user in the terminal.",
  unavailable: "Not sent: notifications are unavailable right now.",
};

/**
 * Sends session messages, at most one per 30 seconds and 20 per hour for each session.
 * The limit is held in memory only: a restart of AgentPier resets it.
 */
export class SessionMessages {
  constructor({ notifications, sessions, now = Date.now }) {
    Object.assign(this, { notifications, sessions, now });
    // The times each session sent within the last hour.
    this.sent = new Map();
  }
  /** Title and message as plain single-line text, or null without a title left. */
  clean({ title, message = "" }) {
    const text = (value, limit) => [...plain(String(value))].slice(0, limit).join("");
    const cleaned = {
      title: text(title, titleLimit),
      message: text(message, messageLimit),
    };
    return cleaned.title ? cleaned : null;
  }
  recent(sessionId) {
    const now = this.now();
    const times = (this.sent.get(sessionId) || []).filter((at) => now - at < hourMs);
    if (times.length) this.sent.set(sessionId, times);
    else this.sent.delete(sessionId);
    return times;
  }
  /** The seconds a session waits before its next message, 0 when it may send now. */
  wait(sessionId) {
    const times = this.recent(sessionId);
    if (!times.length) return 0;
    const now = this.now();
    const gap = times.at(-1) + minimumGapMs - now;
    const hour = times.length >= perHour ? times[0] + hourMs - now : 0;
    return Math.max(0, Math.ceil(Math.max(gap, hour) / 1000));
  }
  /** Takes a slot of the session's budget now; returns its time for release(). */
  count(sessionId) {
    const at = this.now();
    const times = this.recent(sessionId);
    times.push(at);
    this.sent.set(sessionId, times);
    // Sessions that sent nothing for an hour leave the map on their next call.
    for (const [id] of this.sent) if (!this.recent(id).length) this.sent.delete(id);
    return at;
  }
  /** Gives back a slot taken at `at` by a call that sent nothing at all. */
  release(sessionId, at) {
    const times = this.sent.get(sessionId) || [];
    const index = times.lastIndexOf(at);
    if (index >= 0) times.splice(index, 1);
    if (!times.length) this.sent.delete(sessionId);
  }
  /** Sends one message of a running session; the result says what happened. */
  async send(sessionId, input) {
    const text = this.clean(input);
    if (!text) throw error("NOTIFY_INVALID", 400, "The title must contain visible text.");
    const wait = this.wait(sessionId);
    if (wait)
      throw error(
        "NOTIFY_RATE_LIMITED",
        429,
        `Too many notifications from this session: wait ${wait} seconds before the next one (at most one per 30 seconds and 20 per hour). Nothing was sent.`,
      );
    // The slot is taken before any wait, so calls sent side by side cannot all pass
    // the check. A session that cannot be read gives it back; an outcome that reached
    // no device (none registered, switched off, watching) keeps it.
    const slot = this.count(sessionId);
    let session;
    try {
      session = await this.sessions.get(sessionId);
    } catch (failure) {
      this.release(sessionId, slot);
      throw failure;
    }
    const outcome = await this.notifications?.notify({
      kind: "session-message",
      eventId: randomUUID(),
      ...sessionNotice(session),
      title: text.title,
      ...(text.message ? { preview: text.message } : {}),
    });
    if (outcome?.sent)
      return {
        status: "sent",
        devices: outcome.sent,
        note: `Sent to ${devices(outcome.sent)}.`,
      };
    if (outcome?.devices)
      return {
        status: "failed",
        devices: 0,
        note: `Not delivered: the push service refused it for ${devices(outcome.devices)}.`,
      };
    const reason = outcome?.reason || "unavailable";
    return { status: "not-sent", devices: 0, reason, note: notes[reason] };
  }
}
