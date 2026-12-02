// OpenClaw 2026.11.2 sends its runtime context (interrupted inputs, the time zone) as
// a user message of its own after the turn's text ("OpenClaw runtime context:"). The
// scripted model servers decide by the turn's own text, so they skip it. When a
// turn's system prompt sections changed (a tool such as `write` became available),
// 2026.11.13 also sends the replaced sections as a user message of its own ("System
// prompt update. The sections below replace ..."); 2026.11.6 appended them to the
// turn's text.
const contextStarts = [
  "OpenClaw runtime context:",
  "System prompt update. The sections below replace",
];
const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => part?.text || "").join("")
      : "";

/** Whether a model message is OpenClaw's own context, not a turn's text. */
export const runtimeContext = (message) =>
  message?.role === "user" &&
  contextStarts.some((start) => textOf(message.content).startsWith(start));

/** The index of the newest user message that is a turn's own text, or -1. */
export const lastUserIndex = (messages = []) =>
  messages.findLastIndex((m) => m.role === "user" && !runtimeContext(m));

/** The newest user message that is a turn's own text. */
export const lastUser = (messages = []) => messages[lastUserIndex(messages)];
