const object = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const string = (value) => (typeof value === "string" ? value : "");

/** The end of a turn that failed; the reply before it usually has the same error. */
export const endsRefused = (message) =>
  message?.type === "idle" && message.outcome === "failed";

/**
 * The error OpenCode stored on a reply, or on the end of a turn that got none: a
 * provider's refusal, an auth failure, a context overflow. Shown as a failed reply with
 * the `provider-error` notice; a turn the owner stopped stays quiet.
 */
export function openCodeErrorMessage(message) {
  if (message?.type !== "assistant" && !endsRefused(message)) return null;
  const error = object(message.error);
  if (!string(error.type) || error.type === "aborted") return null;
  const time = message.time?.completed ?? message.time?.created;
  return {
    id: `opencode-error:${string(message.id)}`,
    role: "assistant",
    text: string(error.message) || error.type,
    status: "failed",
    notice: "provider-error",
    ...(typeof time === "string" || typeof time === "number" ? { timestamp: time } : {}),
  };
}
