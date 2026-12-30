import { oneShot } from "./definition.js";

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);

/** See codex/pipeline.js. */
export function command({ args, mode, resumeNativeId, headless }) {
  let permissions = [];
  if (headless) args.push("--auto");
  else if (mode === "auto") {
    permissions = ["--auto"];
    args.push(...permissions);
  }
  if (resumeNativeId) args.push("--session", resumeNativeId);
  if (headless) return { args: oneShot.run(args), permissions };
  return { args, permissions };
}

export const sessionArgs = () => [];

export const promptArgs = (prompt) => ["--prompt", prompt];

/** Reading `opencode run --format json` events (2.7.0, tests/fixtures/opencode2). */
export const events = {
  nativeId: (event) => event.sessionID,
  failed: () => false,
  // Steps carry OpenCode's usage and completion; returns whether `event` was one.
  progress(state, event) {
    // A new OpenCode step after a final one means the turn continues.
    if (event.type === "step_start") delete state.result;
    else if (event.type === "background_wait") {
      // `run` waits for background work (a subagent) and then starts the parent
      // again. It repeats this event only when the number of jobs changes, so from
      // here on only the process's own exit ends the turn.
      state.background = true;
      delete state.result;
    } else if (event.type === "step_finish") {
      const { tokens, cost } = event.part ?? {};
      if (
        tokens &&
        (count(tokens.input) !== undefined || count(tokens.output) !== undefined)
      )
        state.usage = {
          ...state.usage,
          inputTokens: (state.usage?.inputTokens || 0) + (count(tokens.input) || 0),
          outputTokens: (state.usage?.outputTokens || 0) + (count(tokens.output) || 0),
        };
      // 0 for a model OpenCode has no price for.
      if (state.usage && Number.isFinite(cost) && cost > 0)
        state.usage = { ...state.usage, costUsd: (state.usage.costUsd || 0) + cost };
      if (event.part?.reason === "stop" && !state.background) state.result = "completed";
    } else return false;
    return true;
  },
  completed: () => false,
};
