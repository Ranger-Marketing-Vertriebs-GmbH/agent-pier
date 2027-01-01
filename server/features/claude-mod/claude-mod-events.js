import { maxReplyText } from "../requests/native-push.js";

// The reports of the `agentpier-bridge` mod (bridge-mod.js), checked before anything
// reads them. A batch is all or nothing: one malformed event refuses the request.
export const claudeModProtocol = 1;
export const maxModEvents = 256;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
/** A turn, tool or agent id as Claude Code names it. */
export const isLabel = (value) => typeof value === "string" && LABEL.test(value);
const count = (value, limit) => Number.isInteger(value) && value >= 0 && value <= limit;
// Tool and agent type names as Claude Code reports them (`Bash`, `mcp__x__y`, `Explore`).
const name = (value) =>
  typeof value === "string" && /^[^\0-\x1f\x7f]{0,120}$/.test(value) ? value : null;
// A submitted prompt's image file names, as the mod read them from its attachments.
const maxImages = 32;
const maxReason = 500;
// The kinds of task Claude Code's TaskStop reports it stopped.
const taskTypes = ["local_bash", "local_agent"];
const fileName = (value) =>
  typeof value === "string" && /^[^\0-\x1f\x7f/]{1,255}$/.test(value);
const images = (value) =>
  Array.isArray(value) && value.length <= maxImages && value.every(fileName);

function event(value) {
  const invalid = () => {
    throw Error("Invalid Claude mod event");
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const { type } = value;
  if (type === "hello")
    return {
      type,
      ...(typeof value.cli === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(value.cli)
        ? { cli: value.cli }
        : {}),
    };
  if (type === "turn.start") {
    if (!isLabel(value.turn)) invalid();
    return { type, turn: value.turn };
  }
  if (type === "text") {
    if (
      !isLabel(value.turn) ||
      !count(value.step, 10000) ||
      !count(value.block, 10000) ||
      !count(value.order, 10000) ||
      !count(value.from, maxReplyText) ||
      typeof value.text !== "string" ||
      value.text.includes("\0") ||
      value.from + value.text.length > maxReplyText
    )
      invalid();
    const { turn, step, block, order, from, text } = value;
    return { type, turn, step, block, order, from, text };
  }
  if (type === "phase") {
    if (!isLabel(value.turn) || value.phase !== "thinking") invalid();
    return { type, turn: value.turn, phase: value.phase };
  }
  // The model began a tool call in block `block` of step `step`; its input streams.
  if (type === "tool.prepare") {
    const tool = name(value.name);
    if (
      !isLabel(value.turn) ||
      !count(value.step, 10000) ||
      !count(value.block, 10000) ||
      !isLabel(value.id) ||
      tool === null
    )
      invalid();
    const { turn, step, block, id } = value;
    return { type, turn, step, block, id, name: tool };
  }
  if (type === "tool.start" || type === "agent.start") {
    const kind = name(type === "tool.start" ? value.name : value.kind);
    if (!isLabel(value.id) || kind === null) invalid();
    return type === "tool.start"
      ? { type, id: value.id, name: kind }
      : { type, id: value.id, kind };
  }
  if (type === "tool.end" || type === "agent.end") {
    if (!isLabel(value.id)) invalid();
    return { type, id: value.id };
  }
  if (type === "turn.complete") {
    if (!isLabel(value.turn) || typeof value.aborted !== "boolean") invalid();
    return {
      type,
      turn: value.turn,
      aborted: value.aborted,
      ...(count(value.durationMs, 7 * 24 * 3600 * 1000)
        ? { durationMs: value.durationMs }
        : {}),
      ...(count(value.usage?.input, 1e9) && count(value.usage?.output, 1e9)
        ? { usage: { input: value.usage.input, output: value.usage.output } }
        : {}),
    };
  }
  // A prompt that entered (or was queued) or that a hook dropped. Its `at` is the
  // mod's clock; the server dates the report itself.
  if (type === "prompt.accepted" || type === "prompt.dropped") {
    if (
      (value.at !== undefined && !count(value.at, Number.MAX_SAFE_INTEGER)) ||
      !images(value.images)
    )
      invalid();
    if (type === "prompt.accepted") {
      if (typeof value.queued !== "boolean") invalid();
      return { type, images: [...value.images], queued: value.queued };
    }
    if (
      value.reason !== undefined &&
      (typeof value.reason !== "string" || value.reason.length > maxReason)
    )
      invalid();
    return {
      type,
      images: [...value.images],
      ...(value.reason !== undefined ? { reason: value.reason } : {}),
    };
  }
  // The answer to a command of the long-poll (claude-mod-commands.js).
  if (type === "command.result") {
    if (
      !isLabel(value.id) ||
      typeof value.ok !== "boolean" ||
      (value.gone !== undefined && typeof value.gone !== "boolean") ||
      (value.reason !== undefined &&
        (typeof value.reason !== "string" || value.reason.length > maxReason)) ||
      (value.taskType !== undefined && !taskTypes.includes(value.taskType))
    )
      invalid();
    return {
      type,
      id: value.id,
      ok: value.ok,
      ...(value.reason !== undefined ? { reason: value.reason } : {}),
      ...(value.gone !== undefined ? { gone: value.gone } : {}),
      ...(value.taskType !== undefined ? { taskType: value.taskType } : {}),
    };
  }
  if (["compact.start", "compact.end", "session.end"].includes(type)) return { type };
  // A report this server does not know yet (a newer mod copy) is skipped.
  if (typeof type !== "string" || !/^[a-z][a-z.]{0,39}$/.test(type)) invalid();
  return null;
}

/** The validated events of one request body, or an error. */
export function claudeModEvents(body) {
  return claudeModReport(body).events;
}

/**
 * One request body, validated: its events and whether the mod copy reports prompts
 * (`prompts: true`; a copy launched before that report has no such field).
 */
export function claudeModReport(body) {
  if (
    !body ||
    typeof body !== "object" ||
    body.protocol !== claudeModProtocol ||
    (body.prompts !== undefined && typeof body.prompts !== "boolean") ||
    !Array.isArray(body.events) ||
    body.events.length > maxModEvents
  )
    throw Error("Invalid Claude mod report");
  return {
    events: body.events.map(event).filter(Boolean),
    prompts: body.prompts === true,
  };
}
