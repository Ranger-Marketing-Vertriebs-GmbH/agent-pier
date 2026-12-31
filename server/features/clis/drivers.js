// Node-only: the per-CLI behaviour that touches the file system. The catalog next
// to it stays browser-safe.
import { cliDefinition } from "./catalog.js";
import * as codex from "./codex/profile.js";
import * as claude from "./claude/profile.js";
import * as opencode from "./opencode/profile.js";
import * as codexSession from "./codex/session-config.js";
import * as claudeSession from "./claude/session-config.js";
import * as opencodeSession from "./opencode/session-config.js";
import * as codexRequests from "./codex/requests.js";
import * as claudeRequests from "./claude/requests.js";
import * as opencodeRequests from "./opencode/requests.js";
import * as codexHistory from "./codex/history.js";
import * as claudeHistory from "./claude/history.js";
import * as opencodeHistory from "./opencode/history.js";
import * as codexTui from "./codex/tui.js";
import * as claudeTui from "./claude/tui.js";
import * as opencodeTui from "./opencode/tui.js";
import * as codexPipeline from "./codex/pipeline.js";
import * as claudePipeline from "./claude/pipeline.js";
import * as opencodePipeline from "./opencode/pipeline.js";
import * as codexPlugins from "./codex/plugins.js";
import * as claudePlugins from "./claude/plugins.js";
import * as opencodePlugins from "./opencode/plugins.js";
import * as codexFiles from "./codex/profile-files.js";
import * as claudeFiles from "./claude/profile-files.js";
import * as opencodeFiles from "./opencode/profile-files.js";
import * as codexMcp from "./codex/mcp.js";
import * as claudeMcp from "./claude/mcp.js";
import * as opencodeMcp from "./opencode/mcp.js";
import * as codexProvider from "./codex/provider.js";
import * as claudeProvider from "./claude/provider.js";
import * as opencodeProvider from "./opencode/provider.js";
import * as codexTransfer from "./codex/transfer.js";
import * as claudeTransfer from "./claude/transfer.js";
import * as codexBinding from "./codex/binding.js";
import * as claudeBinding from "./claude/binding.js";
import * as opencodeBinding from "./opencode/binding.js";
import * as codexSandbox from "./codex/sandbox.js";
import * as claudeSandbox from "./claude/sandbox.js";
import * as opencodeSandbox from "./opencode/sandbox.js";
import * as claudeLoginStore from "./claude/login-store.js";
import * as codexPlanLimits from "./codex/plan-limits.js";
import * as claudePlanLimits from "./claude/plan-limits.js";

const profiles = { codex, claude, opencode };
const sessions = {
  codex: codexSession,
  claude: claudeSession,
  opencode: opencodeSession,
};
const requests = {
  codex: codexRequests,
  claude: claudeRequests,
  opencode: opencodeRequests,
};
const histories = {
  codex: codexHistory,
  claude: claudeHistory,
  opencode: opencodeHistory,
};
const tuis = { codex: codexTui, claude: claudeTui, opencode: opencodeTui };
const pipelines = {
  codex: codexPipeline,
  claude: claudePipeline,
  opencode: opencodePipeline,
};
const plugins = { codex: codexPlugins, claude: claudePlugins, opencode: opencodePlugins };
const profileFiles = { codex: codexFiles, claude: claudeFiles, opencode: opencodeFiles };
const mcps = { codex: codexMcp, claude: claudeMcp, opencode: opencodeMcp };
const providers = {
  codex: codexProvider,
  claude: claudeProvider,
  opencode: opencodeProvider,
};
const transfers = { codex: codexTransfer, claude: claudeTransfer };
const bindings = {
  codex: codexBinding,
  claude: claudeBinding,
  opencode: opencodeBinding,
};
// What a launch needs inside a nono sandbox.
const sandboxes = {
  codex: codexSandbox,
  claude: claudeSandbox,
  opencode: opencodeSandbox,
};
// Where a managed account keeps its login when the CLI would use the system keychain.
const loginStores = { claude: claudeLoginStore };
const planLimits = { codex: codexPlanLimits, claude: claudePlanLimits };
// Freezes copies of plain objects and arrays; regular expressions stay as they are. A
// member is therefore not the module's own export: later changes to that export do not
// reach the driver (no module changes its exports today).
const frozen = (value) => {
  if (Array.isArray(value)) return Object.freeze(value.map(frozen));
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, frozen(child)]),
      ),
    );
  return value;
};
const drivers = new Map();
/** The usual way to name a model; a CLI whose session part has its own overrides it. */
const modelArgument = (launch, modelId) => {
  launch.args.push("--model", modelId);
};

/**
 * The driver of one coding CLI; docs/coding-clis.md describes every member.
 * definition: the browser-safe record from `<id>/definition.js`.
 * profileEnv(root): variables isolating one account under `root`.
 * readEnvironment?(env, dataDir): `env` for a run AgentPier makes by itself outside a
 *   sandbox, so that nothing a sandboxed session wrote runs there (OpenCode).
 * storedCredential?(env, home): whether the account's data holds a credential its status
 *   command may leave out (OpenCode).
 * configRoot(env, home): where the CLI keeps its config for `env`.
 * dataRoot(env, home): where it keeps its data (history, databases).
 * parseAuthStatus(stdout, exitCode, stderr): { signedIn, state }.
 * credentials: null, or (Codex) { seedProfile(root, { apiKey, providerSelected }),
 *   storeApiKey(root, apiKey, { providerSelected }), removeApiKey(root), args(),
 *   pin(launch, profileDir) }: a managed account's credential stores.
 * loginStore: null, or (Claude Code) how a managed account keeps its login in its own
 *   folder instead of the macOS keychain (see `claude/login-store.js`):
 *   { supported(platform), shim: { name, source }, serviceName(configDir),
 *   marked(root), environment(env, shimDirectory), settle(root, { busy, run, user }):
 *   "file" | "keychain", forget(root, { run, user }), localHidden(home, env),
 *   managedHidden(root) }.
 * planLimits: null (OpenCode), or { planLogin(stdout, stderr), read({ command, args, env,
 *   cwd, signal, now }) }: whether the status output of a signed-in account names a login
 *   with a plan, and that plan's limits as [{ id, kind: "session" | "week" | "other",
 *   model, windowMinutes, usedPercent, resetsAt }] (see `<id>/plan-limits.js`).
 * sandboxLaunch?(launch): the launch (or a promise of it) with what the CLI needs inside a nono sandbox
 *   (Codex's CA file on macOS, Claude Code's socket folder, and for every CLI the
 *   folders a managed account links to the CLI's own profile).
 * grantDirectory(launch, directory, { reload, ensure, profile, accountDirectory }):
 *   grants the chat attachment folder (Claude settings, Codex --add-dir or OpenCode's
 *   profile reference); returns whether it did.
 * addMcpServer(launch, { name, command, args, env? } or { name, url, bearer },
 *   claude?): adds a stdio or HTTP MCP server to the launch's own `args`/`env`
 *   (Claude Code also needs `{ pluginFolder, manifest, write }`).
 * selectModel(launch, modelId): names the model of a plain account's launch: `--model`,
 *   or OpenCode's inline configuration.
 * extraCaVariable: the environment variable naming one more CA file the CLI trusts for
 *   HTTPS (the session tools door hands it its certificate there).
 * ownCaVariables: the variables in which a launch names a CA of the operator's for the
 *   CLI; one already set keeps the session tools door's stdio relays.
 * prepareData?(env, command, { home, versions, boundary }): what must happen before the
 *   binary `command` touches the data `env` names (OpenCode copies OpenCode 1 data
 *   once); throws when it failed. AccountStore.prepareData calls it for every run.
 * runtimeInterpreter?(command, env): the Node interpreter behind an installed JavaScript
 *   entrypoint (Claude Code), or null; absent for CLIs that run natively.
 * inlineMcpNames(env): the MCP server names the launch environment already holds
 *   inline (OpenCode's OPENCODE_CONFIG_CONTENT, throws when invalid; others `[]`).
 * addSessionHooks(launch, { name, script, events, server, pluginFolder, manifest, write,
 *   invalid, quote }): adds a session integration's hooks
 *   (`events: { [event]: timeoutSeconds }`, each running `script` with the event) and its
 *   MCP `server`: Codex `-c hooks.<event>=` overrides with the managed hook `name`, a
 *   Claude Code plugin from `pluginFolder()`, or for OpenCode the server alone.
 * addPluginFolder?(launch, { folder, manifest, write }): makes `folder` a plugin of the
 *   launch and returns it (Claude Code), so addReminder has a plugin to write into.
 * addReminder?(launch, { name, script, folder, invalid }): adds a start hook (Codex hook
 *   `name` running `script`, or a SessionStart hook in the Claude plugin `folder`);
 *   absent for a CLI without hooks, whose model reads the MCP servers' instructions.
 * addInstructions?(launch, file, { invalid }): gives the model the text of `file`, which
 *   the CLI follows (OpenCode, instead of a start hook).
 * prepareRequests({ broker, id, file, folder, args, env, grants }, launch): starts the
 *   CLI's approval relay in the launch's own request `folder` (it holds the launch
 *   `file`), changing `args`, `env` and `grants` in place; may return the
 *   launch that replaces `{ ...launch, args, env }` (Codex's wrapper).
 * requests: { launchRecord?(env): extra fields of the launch file (Claude Code's hook
 *   version, dispatcher and trust file); launchEnvironment?(broker): variables the
 *   launch names before that file is written (Claude Code's hook dispatcher),
 *   prepareHeadless?({ folder, env }, launch): what a pipeline turn needs of it,
 *   changing `env` in place (OpenCode's agent shell),
 *   wrapsEveryLaunch: a task-profile launch goes through prepareRequests too and pins
 *   its session id, as the CLI must not run without its wrapper (OpenCode) }.
 * defaultAllowed?(tool, { agentBus }): whether AgentPier allows a request for `tool`
 *   itself (requests/cli-approval-defaults.js);
 * shellToolName: the tool whose requests carry a shell command line;
 *   formerShellToolName?: its name in approvals remembered before (OpenCode).
 * startupDialogs: { [presentation]: answer(broker, entry, choice) } for the startup
 *   dialogs AgentPier answers in the terminal itself.
 * history: reads the CLI's own chat history. `history` in each call is the
 *   ProviderHistory that owns the shared state (clients, caches, running jobs).
 *   list(history, session), read?(history, session, id) (not OpenCode),
 *   readPage(history, session, id, state): the native page or null for a page over
 *   a full read, readReloadContext(history, session, id), watchRoots(env, home, cwd):
 *   folders to watch while a chat has no known sources, slashCommands(scan, env,
 *   cwd): discovers custom commands, transcriptFiles(home): the transcript walk
 *   plan of a CLI with `capabilities.transcriptCleanup`, models?(history, session):
 *   the models its picker can display (Codex), launchModel?(session, shown): what a
 *   launch takes for the model shown, null for none (OpenCode), readSubagent?(history, session,
 *   parentId, taskId): the normalized transcript of one of the session thread's own
 *   subagents (the task sheet). normalize and observe take what the
 *   CLI's own reader produced, so their arguments differ: Codex normalize(thread) and
 *   observe(thread, records), Claude Code normalize(records) and observe(records),
 *   OpenCode normalize(exported) and observe(exported).
 * tui: reads the CLI's terminal screen (see `<id>/tui.js`).
 *   activity({ lines, original, last, tail }): { state, evidence?, animated? } for
 *   the composer region once shared dialog checks found nothing to answer.
 *   composer({ raw, lines, row, line, plain, pane }): { state, text } of the draft.
 *   modelPicker (absent for a CLI whose models come from its server, OpenCode):
 *   openKeys (steps of { keys } | { type } | { pauseMs }),
 *   parse(raw): the native picker or null, current(raw): the model it shows,
 *   promptReady(raw): whether the picker may be opened, unsupported(raw): a picker
 *   AgentPier must not drive, resolveDisplayed?(displayed, { observed, fallback,
 *   models, identifier, unavailable }): the reload model behind a displayed name.
 *   limitWarning({ raw, pane, styled, lines }): visible native limit warnings.
 *   queuedInputs({ raw, styled, lines, row, pane, hashes }): `hashes(values, pane,
 *   limit?)` of the inputs the CLI shows as queued (`row` is the cursor row).
 *   promptState?({ raw, pane }): the native prompt box, { state: "empty" | "draft",
 *   rows } or { state: "dialog" | "unknown" }; undefined reads as unknown.
 *   promptProof?(rows, text): whether the draft rows show `text` in a form other
 *   than its lines (Codex joins wrapped rows).
 *   shownPrompt?(raw, pane): `{ agent, model, title }` the screen names below a prompt
 *   box, also one promptState cannot read, or null without one, and the terminal's title
 *   the conversation. With an `agent` and a `title` no other conversation has, the open
 *   conversation's server can take a message instead (sessions/direct-prompt.js).
 *   blockingScreen?(raw, { cwd, started, session }): a screen that holds chat input as
 *   a pending request (Codex hook review, Claude Code startup dialogs, among them the
 *   trust of the session record's chat attachment folder).
 *   localCommands?: names of the slash commands the CLI runs locally, without a native
 *   submit event (bash-mode `!` input also sends none); delivery confirms them by screen.
 *   images: { pathText(file): the paste of one image path, wait?(manager, session,
 *   count, { timeoutMs, exact }): the chips wait (default waitForNativeImages),
 *   draft?(composer, message, { text }), chipsOnly?(raw, pane, count): the chip
 *   drafts of a CLI with `capabilities.imagePaste` }.
 * pipeline: a pipeline turn's command line and events (see `<id>/pipeline.js`).
 *   command({ args, mode, sessionId, resumeNativeId, headless, claudeDefault }):
 *   { args, permissions }, sessionArgs(sessionId), promptArgs(prompt), and
 *   events: nativeId(event), failed(event), progress(state, event), completed(event).
 * plugins: plugin management (see `<id>/plugins.js`). inventory(store, ctx,
 *   selected), selection(action, input), actionArgs(action, selection),
 *   configFolders, catalogFiles, catalogInstall, cliList (CLIs listing plugins with
 *   `plugin list`), removeFromConfig(ctx, id, recheck) (OpenCode's config-file
 *   plugins).
 * profileFiles: { roots, credentials, backupAllowlist, configFiles, sharedDocuments,
 *   extensions, assetDirectories, nativeFolder, agents } (see `codex/profile-files.js`).
 * mcp: the CLI's native MCP entry (see `<id>/mcp.js`). toNative(entry): the native
 *   entry of a central server; fromNative(entry, shape): the central fields of a native
 *   entry, with the parse helpers `shape = { stdio, remote, extra, strings,
 *   unsupported, record, fail }` passed in; timeouts: { [nativeKey]: { field, scale } }
 *   in read and write order, or { members } of that form for a key that holds an object; remoteSseAsHttp: its `remote` cannot tell SSE from HTTP;
 *   keepsOAuthScope: its native form has no OAuth scope.
 * provider: running against a provider connection (see `<id>/provider.js`).
 *   environment(env, { directory, key, description, adapterRoute, adapterToken }): the
 *   launch environment with the provider variables, `env` itself. launch(result, ctx)
 *   configures the whole launch (Claude Code); otherwise endpointLaunch(result, ctx) and
 *   catalogLaunch(result, ctx) do, for an endpoint and a catalog provider. `ctx` is
 *   { account, description, endpoint, secret, connectionName, selection, model,
 *   metadata, env, cliVersion, adapterRoute, endpointKind }; each returns `result`.
 * binding: the native session binding (see `<id>/binding.js`). idOptional: a hook may
 *   record a launch before the CLI names its session. addHooks(launch, { id,
 *   directory, script, cliVersion, isCliVersion, ensureDir, write, quote, fail }):
 *   adds the hooks running `script --record`; what it returns joins the launch record
 *   (OpenCode's `providerSessionId`). pinnedId?(id): the native id for the definition's
 *   `sessionIdArgs` when it is not AgentPier's own (OpenCode). resolve?(binding,
 *   session, { forInput, launch, receipt, resolveProcess }): the thread of the running
 *   process (Codex) or of the launch record (OpenCode), or null for the receipt.
 *   reportedActivity?(binding, session, activity): the activity report corrected from
 *   the transcript (Claude Code). hookActivity?(payload): the activity a hook payload
 *   reports, or null (Claude Code).
 * transfer: moving a session between accounts; null unless the definition has
 *   `capabilities.accountTransfer` (see `<id>/transfer.js`). `fail(key)` builds the
 *   session transfer problem named `key`. locate({ history, session, id, fail }):
 *   { file, historyMode }, safePath(relative, file, id), destination(entry),
 *   companions(relative, id): extra optional paths to copy, and
 *   validator({ session, id, historyMode, file, fail }): { record(record), finish() }.
 *   copyOf?({ history, session, id, source }): whether the CLI goes on in `id` as its
 *   copy of `source`, null while that is not known yet (Claude Code).
 */
export function cliDriver(id) {
  const definition = cliDefinition(id);
  if (!drivers.has(id)) {
    const profile = profiles[id];
    // One deep freeze over every member: no caller can change another's driver.
    const members = frozen({
      profileEnv: profile.profileEnv,
      hostEnvironment: profile.hostEnvironment,
      readEnvironment: profile.readEnvironment,
      storedCredential: sessions[id].storedCredential,
      configRoot: profile.configRoot,
      dataRoot: profile.dataRoot,
      addMcpServer: sessions[id].addMcpServer,
      selectModel: sessions[id].selectModel ?? modelArgument,
      extraCaVariable: sessions[id].extraCaVariable,
      ownCaVariables: sessions[id].ownCaVariables,
      addSessionHooks: sessions[id].addSessionHooks,
      addPluginFolder: sessions[id].addPluginFolder,
      addReminder: sessions[id].addReminder,
      addInstructions: sessions[id].addInstructions,
      runtimeInterpreter: sessions[id].runtimeInterpreter,
      inlineMcpNames: sessions[id].inlineMcpNames,
      grantDirectory: sessions[id].grantDirectory,
      prepareData: sessions[id].prepareData,
      sandboxLaunch: sandboxes[id]?.sandboxLaunch,
      // Folders outside the session's own that its CLI binds sockets in.
      socketDirectories: sandboxes[id]?.socketDirectories,
      loginStore: loginStores[id] ? { ...loginStores[id] } : null,
      planLimits: planLimits[id]
        ? { planLogin: planLimits[id].planLogin, read: planLimits[id].read }
        : null,
      prepareRequests: requests[id].prepareRequests,
      defaultAllowed: requests[id].defaultAllowed,
      shellToolName: requests[id].shellToolName,
      formerShellToolName: requests[id].formerShellToolName,
      requests: {
        launchRecord: requests[id].launchRecord,
        launchEnvironment: requests[id].launchEnvironment,
        prepareHeadless: requests[id].prepareHeadless,
        wrapsEveryLaunch: requests[id].wrapsEveryLaunch === true,
      },
      startupDialogs: { ...requests[id].startupDialogs },
      history: {
        list: histories[id].list,
        read: histories[id].read,
        readPage: histories[id].readPage,
        readReloadContext: histories[id].readReloadContext,
        readSubagent: histories[id].readSubagent,
        normalize: histories[id].normalize,
        observe: histories[id].observe,
        watchRoots: histories[id].watchRoots,
        slashCommands: histories[id].slashCommands,
        transcriptFiles: histories[id].transcriptFiles,
        models: histories[id].models,
        launchModel: histories[id].launchModel,
      },
      tui: {
        activity: tuis[id].activity,
        composer: tuis[id].composer,
        limitWarning: tuis[id].limitWarning,
        queuedInputs: tuis[id].queuedInputs,
        promptState: tuis[id].promptState,
        promptProof: tuis[id].promptProof,
        shownPrompt: tuis[id].shownPrompt,
        blockingScreen: tuis[id].blockingScreen,
        switchStep: tuis[id].switchStep,
        answeredBySwitch: tuis[id].answeredBySwitch,
        localCommands: tuis[id].localCommands,
        images: { ...tuis[id].images },
        modelPicker: { ...tuis[id].modelPicker },
      },
      pipeline: {
        command: pipelines[id].command,
        sessionArgs: pipelines[id].sessionArgs,
        promptArgs: pipelines[id].promptArgs,
        events: { ...pipelines[id].events },
      },
      plugins: { ...plugins[id] },
      profileFiles: { ...profileFiles[id] },
      mcp: {
        toNative: mcps[id].toNative,
        fromNative: mcps[id].fromNative,
        timeouts: mcps[id].timeouts,
        remoteSseAsHttp: mcps[id].remoteSseAsHttp,
        keepsOAuthScope: mcps[id].keepsOAuthScope,
      },
      provider: { ...providers[id] },
      binding: {
        idOptional: bindings[id].idOptional,
        addHooks: bindings[id].addHooks,
        pinnedId: bindings[id].pinnedId,
        resolve: bindings[id].resolve,
        reportedActivity: bindings[id].reportedActivity,
        hookActivity: bindings[id].hookActivity,
        runtime: bindings[id].runtime,
      },
      credentials: profile.credentials ? { ...profile.credentials } : null,
      transfer: definition.capabilities.accountTransfer ? { ...transfers[id] } : null,
      parseAuthStatus(stdout, exitCode, stderr = "") {
        const state = profile.parseAuthStatus(stdout, stderr, exitCode);
        return { signedIn: state === "authenticated", state };
      },
    });
    // The definition is the catalog's own frozen record, kept by identity.
    drivers.set(id, Object.freeze({ definition, ...members }));
  }
  return drivers.get(id);
}
