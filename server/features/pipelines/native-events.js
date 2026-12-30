import { cliDriver } from "../clis/drivers.js";
import { redactSecrets } from "../../lib/secret-redaction.js";

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const message = (value) => (typeof value === "string" ? value.slice(0, 2000) : undefined);
const identity = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(value)
    ? value
    : undefined;

export function reduceNativeEvent(tool, previous, event) {
  const state = { ...previous };
  if (!event || typeof event !== "object") return state;
  const events = cliDriver(tool).pipeline.events;
  const nativeId = identity(events.nativeId(event));
  if (nativeId) {
    if (state.nativeId && state.nativeId !== nativeId)
      return {
        ...state,
        result: "failed",
        error: "Native conversation identity changed during the turn.",
      };
    state.nativeId = nativeId;
  }
  if (state.result === "failed") return state;
  const failed =
    event.type === "error" || event.type === "turn.failed" || events.failed(event);
  if (failed) {
    state.result = "failed";
    // OpenCode names the provider's HTTP status `error.status`.
    const errorCode =
      event.error?.data?.statusCode ??
      event.error?.code ??
      event.error?.status ??
      event.api_error_status;
    if (typeof errorCode === "number" || typeof errorCode === "string")
      state.errorCode = errorCode;
    // Claude's failed result carries its text in `result`; its subtype may still
    // say "success", so it names the failure only when no text exists and never as
    // "success".
    const text =
      message(event.error?.data?.message) ||
      message(event.error?.message) ||
      message(event.message) ||
      message(event.errors?.join("; ")) ||
      message(typeof event.result === "string" ? event.result.trim() : undefined) ||
      (event.subtype !== "success" ? message(event.subtype) : undefined);
    state.error = text ? redactSecrets(text) : "The native CLI reported an error.";
    return state;
  }
  // OpenCode reports usage and completion per step, the others once per turn.
  if (events.progress(state, event)) {
    // The step changed `state`.
  } else if (events.completed(event)) {
    state.result = "completed";
    const usage = event.usage;
    if (
      usage &&
      (count(usage.input_tokens) !== undefined ||
        count(usage.output_tokens) !== undefined)
    )
      state.usage = {
        inputTokens: count(usage.input_tokens) || 0,
        outputTokens: count(usage.output_tokens) || 0,
        ...(typeof event.total_cost_usd === "number" &&
        Number.isFinite(event.total_cost_usd) &&
        event.total_cost_usd >= 0
          ? { costUsd: event.total_cost_usd }
          : {}),
      };
  }
  return state;
}
