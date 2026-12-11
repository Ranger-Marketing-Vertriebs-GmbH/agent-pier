// The session's tool to notify its owner (agentpier_session): `notify`, served by
// SessionMessages (notifications/session-messages.js). Like the agent talk tools it is
// offered to every session context whatever its grant's scopes, and never to an OAuth
// client.
import { z } from "zod";
import { messageLimit, titleLimit } from "../notifications/session-messages.js";

export const notifyTools = {
  notify: {
    description:
      "Send the user a push notification on their AgentPier devices: a short title and an optional short message, plain text. Use it only when the user asked to be notified, or to tell them that a long task they are waiting for has finished or is blocked; not for routine progress. At most one per 30 seconds and 20 per hour. The result says whether it was sent.",
    schema: z.strictObject({
      title: z.string().min(1).max(titleLimit),
      message: z.string().max(messageLimit).optional(),
    }),
    readOnly: false,
    // Sends a notice; nothing is overwritten or removed.
    destructive: false,
  },
};

/** For every session context; never for an OAuth client. */
export function notifyToolEntries(_grant, context) {
  return context?.sessionId ? Object.entries(notifyTools) : [];
}

const notifyError = (code, status, message) =>
  Object.assign(new Error(message), { code, status });

export async function callNotifyTool(services, messages, name, input, context) {
  const unavailable = () =>
    notifyError(
      "NOTIFY_UNAVAILABLE",
      403,
      "AgentPier access revoked or session unavailable.",
    );
  // The capability is checked on every call: a revoked session notifies no more.
  if (!context?.sessionId || !services.sessionMcp?.grantFor(context.sessionId))
    throw unavailable();
  const parsed = notifyTools[name].schema.safeParse(input);
  if (!parsed.success)
    throw notifyError(
      "NOTIFY_INVALID",
      400,
      `Invalid notify arguments: title (1-${titleLimit} characters) and an optional message (up to ${messageLimit}).`,
    );
  try {
    (context.revalidateSession ?? context.revalidate)?.();
  } catch {
    throw unavailable();
  }
  return messages.send(context.sessionId, parsed.data);
}
