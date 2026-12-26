import { telegramSurfaces } from "./telegram-senders.js";

// Paths AgentPier owns. A later capability step moves a path out of this list
// together with its safety rule. `tools`, `browser` and `plugins` also carry what
// the agents' web capabilities need (openclaw-config/web-tools.js); that content
// comes from the profiles and detected availability, never from overrides. `mcp`
// (MCP servers can run host commands over stdio), `secrets` (credential providers) and
// `env` (variables for the Gateway and its tools) stay out of reach of overrides; the
// compiler owns `mcp` and removes any block it did not write. The channel surfaces
// (`channels`, `bindings`, `session`, `commands`, `approvals`, `accessGroups`) and the
// Deepgram key belong to the agents' own Telegram bots (openclaw-config/
// telegram-senders.js): an override could otherwise admit senders or route them.
export const lockedPaths = [
  "gateway",
  "update",
  "discovery",
  "telemetry",
  "diagnostics",
  "logging",
  "plugins",
  "tools",
  "cron",
  "channels",
  "browser",
  "memory",
  "skills.allowBundled",
  "skills.load",
  "skills.workshop",
  "agents.defaults.workspace",
  "agents.defaults.skills",
  "agents.defaults.maxConcurrent",
  // Retired since 2026.11.6, which refuses to start with it; removed at every compile.
  "agents.defaults.heartbeat",
  // The owner's PDF fallback or a placeholder (pdf-model-settings.js); compiled per start.
  "agents.defaults.pdfModel",
  "agents.entries",
  "agents.list",
  "mcp",
  "secrets",
  "env",
  ...telegramSurfaces,
  "models.providers.deepgram",
];

export function isLockedPath(target) {
  return lockedPaths.some(
    (locked) =>
      target === "" ||
      target === locked ||
      target.startsWith(`${locked}.`) ||
      locked.startsWith(`${target}.`),
  );
}

/**
 * Plugins OpenClaw must never install on its own, as `plugins.entries` (an entry
 * that only says `enabled: false` is OpenClaw's marker for a plugin switched off on
 * purpose; a `plugins.deny` item for a plugin that is not installed is reported as
 * a stale entry on every load).
 *
 * `codex`: after every start the Gateway converges its plugins in a child process
 * (`openclaw update plugins`), which installs `@openclaw/codex` from npm while an
 * agent names an `openai/…` model whose entry does not pin the `openclaw` agent
 * runtime yet. AgentPier pins it (model-accounts.js `agentRuntime`), but only with
 * the entry it writes after `agents.create` and `agents.update`; an install that
 * fell between them held the plugin lifecycle lease while it downloaded, and the
 * writes that followed stayed unanswered.
 */
export function withheldPlugins() {
  return { codex: { enabled: false } };
}

// Written on every start, not only into a fresh file.
export function hardenedDefaults() {
  return {
    channels: {},
    browser: { enabled: false },
    discovery: { mdns: { mode: "off" } },
    telemetry: { enabled: false },
    update: { checkOnStart: false, auto: { enabled: false } },
  };
}
