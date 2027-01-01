// Fixed texts AgentPier waits for on a CLI's screen or in its answers, each with the parser that needs
// it. The CLI canary searches every release's binary for them; a unit test fails once
// a text leaves the matching code there. No text is listed that the CLI may lose without
// harm, or that is so general that it stays in a binary whose screen changed. A text is listed only when the binaries of minVersion and
// of the release current at listing time both hold it, on Linux and macOS: many others
// ("esc to interrupt", "Press enter to confirm") are assembled at run time.
const claudeTui = "server/features/clis/claude/tui.js";
const claudeStartup = "server/features/requests/claude-startup-prompts.js";
const claudeTrust = "server/features/requests/claude-folder-trust.js";
const claudeComposer = "server/features/sessions/claude-composer.js";
const claudeLimits = "server/features/clis/claude/limit-notices.js";
const claudePlan = "server/features/clis/claude/plan-limits.js";
const codexTui = "server/features/clis/codex/tui.js";
const codexHooks = "server/features/requests/codex-hook-trust.js";
const codexBrowser = "server/features/requests/codex-hook-browser.js";
const codexModel = "server/features/requests/codex-model-question.js";
const codexPlan = "server/features/clis/codex/plan-limits.js";
const openCodeTui = "server/features/clis/opencode/tui.js";

const of = (parser, ...texts) => texts.map((text) => ({ text, parser }));

export const terminalTexts = {
  claude: [
    // Model picker and the model a session names.
    ...of(claudeTui, "Select model", "More models", "Set model to"),
    // Queued prompts and the footer of the live prompt.
    ...of(claudeTui, "to send now"),
    ...of(claudeComposer, "Press up to edit queued messages", "? for shortcuts"),
    // Startup dialogs AgentPier answers.
    ...of(claudeTrust, "Yes, I trust this folder"),
    ...of(
      claudeStartup,
      "Choose the text style that looks best with your terminal",
      "Detected a custom API key in your environment",
      "Select login method:",
      "Make auto mode your default permission mode?",
    ),
    ...of("server/features/requests/claude-added-folder.js", "Adding a new directory:"),
    ...of(
      "server/features/requests/claude-account-dialogs.js",
      "This session belongs to another account",
      "Copy this session to",
    ),
    // Usage limit notices, and the hook and the error of a turn that ended on one. What
    // the provider's server words itself is in no binary.
    ...of(
      claudeLimits,
      "used your included",
      "re close to your",
      "ve hit your",
      "ve reached your",
    ),
    ...of("server/features/sessions/native-session-activity.js", "StopFailure"),
    ...of("server/features/chat/limit-notice.js", "billing_error"),
    // What `/usage` says to an account with a subscription. Its rows are assembled.
    ...of(claudePlan, "You are currently using your subscription"),
    // The transcript row that ends an interrupted turn.
    ...of("server/features/sessions/claude-interrupt.js", "[Request interrupted by user"),
  ],
  codex: [
    // `codex login status` of an account that has plan limits.
    ...of(codexPlan, "Logged in using ChatGPT", "account/rateLimits/read"),
    // The error of a turn that ended on a usage limit, live and in the rollout.
    ...of(
      "server/features/requests/codex-activity.js",
      "usageLimitExceeded",
      "usage_limit_exceeded",
    ),
    // The envelope of an answer to a question Codex asked without waiting.
    ...of(
      "server/features/clis/codex/question-reply.js",
      "<send_user_message_question_reply>",
      "request_user_input_async",
    ),
    ...of(codexTui, "Reasoning Level for", "Advanced Reasoning"),
    ...of(
      codexTui,
      "Messages to be submitted after next tool call",
      "Queued follow-up inputs",
      "Waiting for background terminal",
      "Heads up, you have less than",
      "Run /status for a breakdown.",
    ),
    ...of(
      codexHooks,
      "Hooks need review",
      "Hooks can run outside the sandbox",
      "Trust all and continue",
      "Continue without trusting",
    ),
    ...of(
      codexBrowser,
      "Lifecycle hooks from config and enabled plugins.",
      "Turn hooks on or off. Your changes are saved automatically.",
    ),
    // The question whether to leave an older model.
    ...of(codexModel, "Try new model", "Use existing model"),
  ],
  opencode: of(openCodeTui, "Permission required", "Allow once", "Ask anything…"),
};
