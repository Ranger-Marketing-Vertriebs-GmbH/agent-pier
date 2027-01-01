import { envNames, mergeAuth, mergeConfig, mergeEnv } from "./home-merge.js";
import { isDoorUrl, modelEnvNames, modelSection, noProxyEnv } from "./model.js";
import { mixtureEnvOwned, mixtureHome } from "./mixture.js";
import {
  approvalMode,
  disabledToolsets,
  everyCommand,
  guardsEveryCommand,
  shellLevel,
  writeRootEnv,
  writeRoots,
} from "./tools.js";
import {
  guardDirectory,
  guardFiles,
  guardHookTimeoutS,
  guardPlugin,
} from "./guard-plugin.js";
import { memoryLimits } from "./memory.js";
import { builtInOffered, learningEntry, skillEntries } from "./skills.js";
import { mcpEntries, mcpEnvOwned } from "./mcp.js";
import {
  channelBotEnvNames,
  channelBotHome,
  keptBotParts,
  senderLockedToolsets,
} from "./telegram.js";
import { webDirectory, webEnvNames, webHome } from "./web.js";
import { imageHome } from "./images.js";
import { pdfHome, pdfKeyEnv } from "./pdf.js";
import { advancedEntries } from "./advanced.js";
import {
  teamDirectory,
  teamPlugin,
  teamPluginFiles,
  teamSkillFolder,
  teamTools,
} from "./team-plugin.js";

// One agent's Hermes home (its own HERMES_HOME, ADR 0006 decision 4) compiled from
// its desired state: config.yaml, .env, SOUL.md, the guard plugin, the team plugin
// (team-plugin.js) and the Deepgram plugin of its own Telegram bot (telegram.js),
// nothing else.
// Key names verified against Hermes v1.1.2 (hermes_cli/config_defaults.py unless
// named otherwise; docs/hermes-runtime.md lists them).

/**
 * Hermes's counterparts of the tools an agent of restricted users never holds on
 * OpenClaw (native-capabilities.js lockedTools): subagents (`delegation`, as
 * sessions_spawn) and other chats (`session_search`, as the sessions tools). Its
 * shell is off through its shell level already, and connector accounts
 * (`connections`) are off for every agent (tools.js disabledToolsets).
 */
export const userLockedToolsets = Object.freeze(["delegation", "session_search"]);

/**
 * Practical defaults (ADR 0006 decision 5): AgentPier turns off only what touches
 * credentials, sends data off the host without the owner's choice, changes the
 * installation, or rewrites the first turn.
 */
const practicalDefaults = [
  // Dangerous commands of invisible subagents reach the owner through the session's
  // approval queue of the messaging gateway (agent/subagents/config.py: gateway
  // sessions resolve approvals per session; approval/gate.py `_human_decision`); this
  // fallback for a child without one denies instead of approving.
  [["delegation", "subagent_auto_approve"], false],
  // Never search through third-party free tiers the owner did not choose.
  [["web", "keyless_fallback"], false],
  // Never borrow and refresh the host's Codex or Claude Code logins.
  [["auth", "adopt_external_logins"], false],
  // No profile-building offer appended to the first message.
  [["onboarding", "profile_build"], "off"],
  // AgentPier provisions and updates the installation: no update checks, plugin
  // update checks, plugins that update themselves (hermes_cli/plugins_cadence.py) or
  // packages installed from PyPI at run time.
  [["updates", "check"], false],
  [["plugins", "auto_update_check_hours"], 0],
  [["plugins", "auto_apply"], false],
  [["security", "allow_lazy_installs"], false],
  // PDFs never go to Firecrawl's hosted OCR (tools/builtin/files/extract.py, used with a
  // FIRECRAWL_API_KEY): AgentPier's pdf tool reads scanned pages with the model the
  // owner chose (pdf.js).
  [["file_tools", "hosted_ocr"], false],
  // An owner's question waits as long as AgentPier shows it (hermes-questions.js);
  // Hermes's own default gives up after 90 seconds
  // (approval/clarify_gateway.py resolve_clarify_timeout).
  [["agent", "clarify_timeout"], 3600],
  // Shared metrics stay off (they are off by default; a consent prompt would turn
  // them on). Hermes takes the "no" as answered only with the version of its offer
  // (hermes_cli/observability/shared_metrics_consent.py OFFER_VERSION); an unanswered
  // one would be asked again and could still join a feature test such as the offer to
  // repeat a finished task (hermes_cli/experiments.py).
  [["telemetry", "shared_metrics", "enabled"], false],
  [["telemetry", "shared_metrics", "send"], false],
  [["telemetry", "shared_metrics", "offer_version"], 2],
  // No extra model request guessing the owner's next message, which AgentPier never
  // shows (agent/prompt_suggestion.py).
  [["display", "prompt_suggestions"], false],
  // Hermes proposes no scheduled jobs of its own (cron/suggestions.py
  // suggestion_policy): routines are AgentPier's.
  [["cron", "proactive"], false],
  // A /goal stops after 20 turns, Hermes's limit before v1.0.8, instead of 250.
  [["goals", "max_turns"], 20],
];

// What Hermes cannot take from the desired state yet, by reason id. `placed`: the
// assigned skills the home offers (skills.js); any other is named as `skills`.
// `mcp`: the compiled servers (mcp.js), null when the store was not read; a bound
// server left out is named as `mcp`, an OAuth one as `mcpOAuth`. `team`: the team
// plugin's files (team-plugin.js), without which team tools are named as `teams`;
// `browser`: whether the agent browses on AgentPier's Chromium, else a wish for the
// browser is named; `images`: whether it creates images (images.js), else a wish for
// them is named.
function unsupportedOf(agent, level, model, { placed, mcp, team, browser, images }) {
  return [
    ...(model?.unsupported ? [model.unsupported] : []),
    ...((agent.browser.wanted || agent.browser.borrowed) && !browser ? ["browser"] : []),
    ...((mcp ? mcp.skipped.length : agent.mcp.servers.length) ? ["mcp"] : []),
    ...(mcp?.oauth.length ? ["mcpOAuth"] : []),
    ...(agent.skills.assigned.some((name) => !placed.includes(name)) ? ["skills"] : []),
    // Images need a ChatGPT login AgentPier holds, its proxy and the guard.
    ...(agent.web.createImages && !images ? ["createImages"] : []),
    // AgentPier's own and team tools come with the team plugin and its bridge.
    ...(!team && teamTools(agent).length ? ["teams"] : []),
  ];
}

/**
 * The home of `agent` (a desiredAgent): `{ runtimeAgentId, files, remove, config,
 * env, unsupported }`. `files` maps paths inside the home to their text, config.yaml
 * and .env merged over `existing` (`{ "config.yaml", ".env" }` as found there);
 * `remove` names AgentPier's paths that must not stay; `config` (`[[path, value]]`)
 * and `env` (`{ owned, values }`) are what a writer merges again over the files it
 * finds. Without `agent.model` the model section and its secrets stay as they were,
 * without `agent.instructions` SOUL.md does. `workspace`: the agent's folder, where
 * its commands start; `strict`: runtime agent ids on every-command approval;
 * `bundledSkills`: the names the installation bundles, `catalogSkills`: `{ [name]:
 * folder }` of catalog skills it may offer (skills.js); `mcp`: the MCP store's inputs
 * (the desired state's host `mcp`), without which `mcp_servers` and its secrets in
 * .env stay as they are (mcp.js); `connection`: the team bridge's `{ url, token }`
 * for the team plugin (team-plugin.js); `browser`: `{ cdpUrl, allowPrivateNetwork }`
 * of the Chromium AgentPier runs for the agent (hermes-browser.js), or none; `web`:
 * `{ search, ddgs }` for its web search and fetch (web.js webHome), without which
 * the search backend and its key stay as they are; `modelProxy`: `{ url,
 * credentialFor(profileId) }` of AgentPier's model proxy for this agent, through
 * which a ChatGPT account is reached (model.js); `imageLogin`: the profile id of the
 * ChatGPT login AgentPier holds that the agent creates images with (images.js), or
 * none; `pdfFallback`: the owner's PDF fallback connection as an apply resolves it
 * (pdf.js), null without one, undefined when the apply does not name it;
 * `advanced`: `{ version, values }`, the installed Hermes version and the owner's
 * advanced settings for all agents (advanced.js), without which their keys stay as
 * they are. Pure: the same inputs yield the same home.
 */
export function compileHome(
  agent,
  {
    workspace,
    strict = [],
    existing = {},
    bundledSkills,
    catalogSkills,
    mcp,
    connection,
    browser,
    web,
    modelProxy,
    imageLogin,
    pdfFallback,
    advanced,
  } = {},
) {
  const level = shellLevel(agent, strict);
  const servers = mcp === undefined ? null : mcpEntries(agent, mcp, { workspace });
  // The browser needs the agent's own setting, AgentPier's Chromium and the guard,
  // which starts that Chromium and pins every call to it.
  // A temporary member's browser is the one its lead granted (`borrowed`).
  const browsing = !!(
    (agent.browser.wanted || agent.browser.borrowed) &&
    browser?.cdpUrl &&
    connection
  );
  // Built-in skills (shopping) need the browser, so they come with the team plugin.
  const builtIn = builtInOffered(agent, browsing);
  const model = agent.model ? modelSection(agent.model, { modelProxy }) : null;
  // Mixture of Agents over that model while the apply knows it (mixture.js).
  const mixture = model
    ? mixtureHome(agent, model.section, existing["config.yaml"])
    : null;
  // The team plugin's guard, which image creation and the pdf tool ask at each call.
  const guarded = !!(connection?.url && connection?.token);
  // Image creation through the proxy, every call checked by the team plugin's guard.
  const imagePart = imageHome(agent, {
    model,
    modelProxy,
    imageLogin,
    guarded,
  });
  const images = !!imagePart && !imagePart.unsupported;
  // AgentPier's pdf tool; the fallback only while the apply names it (pdfFallback).
  const pdf = pdfHome(agent, {
    model,
    pdf: pdfFallback,
    modelProxy,
    workspace,
    guarded,
  });
  const pdfKnown = !!model && pdfFallback !== undefined;
  const team = teamPluginFiles(agent, {
    connection,
    browser: browsing,
    skills: builtIn,
    images,
    pdf: pdf?.settings,
  });
  // Routine runs on an asking level ask the owner through the team bridge, which the
  // team plugin's bridge.json names (guard-plugin.js); Hermes's cron gate then lets
  // through only what the guard let through (`approvals.cron_mode: approve`).
  const cronAsks = !!team && ["approval", everyCommand].includes(level);
  // browser_exec runs the agent's Python on the host (tools/browser_use_cli.py): on an
  // asking level the guard asks before it as Hermes asks before execute_code.
  const browserAsks = browsing && ["approval", everyCommand].includes(level);
  const guard = guardsEveryCommand(level) || cronAsks || browserAsks;
  const skills = skillEntries(agent, {
    bundled: bundledSkills,
    catalog: catalogSkills,
    builtIn: Object.fromEntries(builtIn.map((name) => [name, teamSkillFolder(name)])),
  });
  // The agent's own bot, when the desired state knows it (an apply, not a bare start).
  const bot = agent.channelBot !== undefined ? channelBotHome(agent) : null;
  // An unknown bot keeps its lock and speech plugin as the home has them.
  const kept = bot ? null : keptBotParts(existing["config.yaml"]);
  const botPlugin = bot ? bot.plugin : kept.plugin;
  // Web search and fetch (web.js); the search backend while the apply names `web`.
  const webPart = webHome(agent, web);
  const toolsets = [
    ...disabledToolsets(agent, level, { browser: browsing, images }),
    ...(bot ? (bot.senders ? senderLockedToolsets : []) : kept.senders),
    ...(agent.locked ? userLockedToolsets : []),
    ...(webPart?.toolsets || []),
  ];
  const plugins = [
    ...(guard ? [guardPlugin] : []),
    ...(team ? [teamPlugin] : []),
    ...(botPlugin ? [botPlugin] : []),
    ...(webPart ? [webPart.plugin] : []),
  ];
  const config = [
    ...(model ? [[["model"], mixture.section], ...mixture.config] : []),
    // The named providers the model needs (model.js), after the mixture's removals,
    // unless the mixture's aggregator took the name over.
    ...(model?.providers && mixture.section?.provider !== "moa"
      ? Object.entries(model.providers).map(([name, entry]) => [
          ["providers", name],
          entry,
        ])
      : []),
    [["agent", "disabled_toolsets"], [...new Set(toolsets)].sort()],
    ...(model
      ? [[["agent", "image_input_mode"], model.images ? "native" : undefined]]
      : []),
    [["terminal", "backend"], "local"],
    ...(workspace ? [[["terminal", "cwd"], workspace]] : []),
    [["approvals", "mode"], approvalMode(level)],
    // Hermes's own default `deny` without the guard's question (approval/gate.py).
    [["approvals", "cron_mode"], cronAsks ? "approve" : undefined],
    // Hermes's Tool Search would put plugin tools behind its tool_search bridge
    // (tools/deferral.py is_deferrable_tool_name); the team tools stay at hand, as
    // OpenClaw offers them, and the instructions name them directly.
    ...(team && teamTools(agent).length
      ? [[["tools", "tool_search", "enabled"], "off"]]
      : []),
    // Hermes's browser (`browser_exec`, `browser_cdp`) on AgentPier's Chromium: a CDP
    // URL never launches a browser of Hermes's own (tools/browser_use_cli.py
    // _resolve_backend_cdp). Hermes refuses the private and loopback addresses it finds
    // written in a call unless the owner's browser network setting allows them
    // (tools/browser_url_policy.py); AgentPier's navigation guard on that Chromium
    // holds every page to the setting (browser-navigation-guard.js). Cloud metadata
    // addresses stay blocked either way.
    ...(browsing
      ? [
          [["browser", "cdp_url"], browser.cdpUrl],
          [["browser", "allow_private_urls"], browser.allowPrivateNetwork === true],
        ]
      : []),
    [["memory", "memory_enabled"], agent.memory],
    [["memory", "user_profile_enabled"], agent.memory],
    // Hermes's defaults, written so the limit AgentPier checks edits against holds.
    [["memory", "memory_char_limit"], memoryLimits["MEMORY.md"]],
    [["memory", "user_char_limit"], memoryLimits["USER.md"]],
    [["plugins", "enabled"], plugins],
    // The guard's question waits for the owner (hermes_cli/plugins.py, at most 600 s).
    [["plugins", "hook_callback_timeout"], cronAsks ? guardHookTimeoutS : undefined],
    ...skills.entries,
    learningEntry(agent),
    ...(servers
      ? [
          [
            ["mcp_servers"],
            Object.keys(servers.servers).length ? servers.servers : undefined,
          ],
        ]
      : []),
    ...(bot ? bot.config : []),
    ...(webPart?.config || []),
    [["image_gen", "provider"], images ? "openai-codex" : undefined],
    ...advancedEntries(advanced),
    ...practicalDefaults,
  ];
  const writeLimit = writeRoots(agent, workspace);
  // A model, mixture, PDF, search, bot or speech URL that is the loopback model or
  // service door (vault mode): loopback stays outside a proxy the .env sets (model.js
  // noProxyEnv).
  const door = [
    ...config
      .filter(([at]) => at[0] === "model" || at[0] === "providers")
      .map(([, value]) => value?.base_url),
    pdf?.settings.fallback?.url,
    webPart?.searchUrl,
    ...(bot?.doorUrls || []),
  ].some(isDoorUrl);
  const noProxy = noProxyEnv(existing[".env"], door);
  // .env names a part of the home owns only while the desired state knows that part:
  // the model's key names while the model is known, the MCP names while the store is,
  // the bot's while its settings are.
  const env = {
    owned: [
      ...(model ? [...modelEnvNames, mixtureEnvOwned] : []),
      ...(servers ? [mcpEnvOwned] : []),
      ...(bot ? channelBotEnvNames : []),
      // The web key names while the apply names the web settings, so a key the
      // agent no longer uses goes.
      ...(web && typeof web === "object" ? webEnvNames : []),
      // The Codex URL of an image row (images.js) while the model is unknown.
      ...(images && imagePart.env ? Object.keys(imagePart.env) : []),
      // The PDF fallback's key while the model and the fallback are known.
      ...(pdfKnown ? [pdfKeyEnv] : []),
      ...noProxy.owned,
      // The write limit of an agent of restricted users, until it is none (tools.js).
      ...(writeLimit || envNames(existing[".env"]).has(writeRootEnv)
        ? [writeRootEnv]
        : []),
    ],
    values: {
      ...model?.env,
      ...mixture?.env,
      ...servers?.env,
      ...bot?.env,
      ...webPart?.env.values,
      ...(images && imagePart.env),
      ...(pdfKnown && pdf?.env),
      ...(writeLimit && { [writeRootEnv]: writeLimit }),
      ...noProxy.values,
    },
  };
  // The proxy's pool row: the ChatGPT model's, else the image login's (images.js).
  const authKnown = !!model || (images && !!imagePart.auth);
  const authRow = model?.auth || (images && imagePart.auth) || null;
  const files = {
    "config.yaml": mergeConfig(existing["config.yaml"], config),
    ...(env.owned.length && {
      ".env": mergeEnv(existing[".env"], env.owned, env.values),
    }),
    // The model proxy's pool row while the model is known (model.js `auth`).
    ...(authKnown &&
      mergeAuth(existing["auth.json"], authRow) !== undefined && {
        "auth.json": mergeAuth(existing["auth.json"], authRow),
      }),
    ...(agent.instructions !== undefined && { "SOUL.md": String(agent.instructions) }),
    ...(guard &&
      guardFiles({ everyCommand: guardsEveryCommand(level), cronAsks, browserAsks })),
    ...bot?.files,
    ...webPart?.files,
    ...team,
  };
  return Object.freeze({
    runtimeAgentId: agent.runtimeAgentId,
    files: Object.freeze(files),
    remove: Object.freeze([
      ...(guard ? [] : [guardDirectory]),
      ...(team ? [] : [teamDirectory]),
      ...(bot?.remove || []),
      ...(webPart ? [] : [webDirectory]),
    ]),
    config: Object.freeze(config),
    env: Object.freeze(env),
    // Whether Hermes takes the agent's images natively (`image_input_mode: native`):
    // only then does a turn carry them (hermes-inline-images.js).
    nativeImages: model?.images === true,
    // The auth.json pool row a writer merges again (null: AgentPier's row goes).
    auth: authKnown ? authRow : undefined,
    unsupported: Object.freeze(
      unsupportedOf(agent, level, model, {
        placed: skills.placed,
        mcp: servers,
        team,
        browser: browsing,
        images,
      }).concat(webPart?.unsupported || [], mixture?.unsupported || []),
    ),
  });
}
