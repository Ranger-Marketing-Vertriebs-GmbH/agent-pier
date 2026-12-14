import { stageToolchainsInBackground } from "./features/mcp-packages/toolchain-provisioning.js";
import { unbindSessionTools } from "./application/craft-wiring.js";
import { assistantRoutes } from "./http/routes/assistants.js";
import { pinboardPageRoutes } from "./http/routes/pinboard-pages.js";
import { agentText } from "./lib/i18n/agent-text.js";
import { messageIdentity } from "./lib/i18n/message-identity.js";
import { projectGroupsRoutes } from "./http/routes/project-groups.js";
import { viewsRoutes } from "./http/routes/views.js";
import { modsRoutes } from "./http/routes/mods.js";
import { artifactsRoutes } from "./http/routes/artifacts.js";
import { previewsRoutes } from "./http/routes/previews.js";
import { fileTextRoutes } from "./http/routes/file-text.js";
import { startSessionTools } from "./application/session-tools-door-wiring.js";
import { SessionReload } from "./features/sessions/session-reload.js";
import { reloadChanged } from "./features/sessions/live-reload-topic.js";
import { SessionAutoResume } from "./features/sessions/session-auto-resume.js";
import { ReleaseFailureEvents } from "./application/release-events.js";
import { UpdateChecker } from "./application/update-checker.js";
import { secretsRoutes } from "./http/routes/secrets.js";
import { mailRoutes } from "./http/routes/mail.js";
import { sshRoutes } from "./http/routes/ssh.js";
import { sessionAgentAccessRoutes } from "./http/routes/session-agent-access.js";
import { sessionToolsRoutes } from "./http/routes/session-tools.js";
import { LoginStore } from "./features/login/login-store.js";
import { SetupCode } from "./features/login/setup-code.js";
import { UserStore } from "./features/users/user-store.js";
import { Identity } from "./features/users/identity.js";
import { OwnerPrivacy } from "./features/users/owner-privacy.js";
import { ownerContentGuard } from "./http/owner-content-guard.js";
import { loginRoutes, requireLogin } from "./http/login.js";
import { routeAccess } from "./http/route-access.js";
import { usersRoutes } from "./http/routes/users.js";
import { meAccountRoutes } from "./http/routes/me-account.js";
import { meAgentRoutes } from "./http/routes/me-agents.js";
import { meNotificationRoutes } from "./http/routes/me-notifications.js";
import { agencyRoutes } from "./http/routes/agency.js";
import { filesRoutes } from "./http/routes/files.js";
import { fileOperationsRoutes } from "./http/routes/file-operations.js";
import { fileExplorerRoutes } from "./http/routes/file-explorer.js";
import {
  fileTransferStreams,
  fileTransfersRoutes,
} from "./http/routes/file-transfers.js";
import { AccountAuthStatus } from "./features/accounts/auth-status.js";
import { createMcpServices } from "./application/mcp.js";
import {
  isMcpMachinePath,
  authorizeMcpTransport,
} from "./features/mcp/http-transport.js";
import { mcpAccessRoutes } from "./http/routes/mcp-access.js";
import { providerConnectionRoutes } from "./http/routes/provider-connections.js";
import { randomUUID } from "node:crypto";
import { OperationsEvents } from "./application/operations-events.js";
import { operationsRoutes } from "./http/routes/operations.js";
import { ReleaseSessionMigration } from "./features/operations/release-session-migration.js";
import { requestsRoutes } from "./http/routes/requests.js";
import { inboxRoutes } from "./http/routes/inbox.js";
import { notificationsRoutes } from "./http/routes/notifications.js";
import { remoteRoutes } from "./http/routes/remote.js";
import { settingsSummaryRoutes } from "./http/routes/settings-summary.js";
import { memoryRoutes } from "./http/routes/memory.js";
import { projectDeletionRoutes } from "./http/routes/project-deletion.js";
import { providerRoutes } from "./http/routes/providers.js";
import express from "express";
import compression from "compression";
import http from "node:http";
import { createServices } from "./application/services.js";
import { startRuntimes } from "./features/assistants/runtimes/runtime-wiring.js";
import { applyAgentsAfterProxyMove } from "./application/runtime-proxy-wiring.js";
import { confineRepositoryPrograms } from "./features/nono/sandboxed-repositories.js";
import { attachLive, liveWriteSignals } from "./application/live-wiring.js";
import { readStampHeader } from "./lib/read-stamp.js";
import { createSessionLifecycle } from "./application/session-lifecycle.js";
import { createPipelineServices } from "./application/pipelines.js";
import { cleanUpProjects } from "./application/project-cleanup.js";
import { ProjectDeletion } from "./application/project-deletion.js";
import { DeletionGuard } from "./features/projects/deletion-guard.js";
import { ticketProjectMoves } from "./features/tickets/project-moves.js";
import { ProjectDuplicates } from "./application/project-duplicates.js";
import { pipelineDefinitionRoutes } from "./http/routes/pipeline-definitions.js";
import { pipelineRunRoutes } from "./http/routes/pipeline-runs.js";
import { pipelineQueueRoutes } from "./http/routes/pipeline-queue.js";
import { auditHttp } from "./features/audit/audit-http.js";
import { auditRoutes } from "./http/routes/audit.js";
import { createApiRegistry } from "./http/api-registry.js";
import { healthRoutes } from "./http/routes/health.js";
import { createShutdown } from "./application/shutdown.js";
import { attachDeviceView, connectDevices } from "./application/device-wiring.js";
import { directoryResolver } from "./lib/directories.js";
import { detectTools } from "./features/accounts/account-store.js";
import { toolBinDirectories } from "./features/tools/tool-paths.js";
import { authorizeRequest, securityHeaders } from "./http/security.js";
import { hookEndpoint } from "./http/hook-endpoint.js";
import { bridgeEndpoint } from "./http/bridge-endpoint.js";
import { mcpOAuthCallbackRoutes } from "./http/routes/mcp-oauth.js";
import { mcpCliOAuthCallbackRoutes } from "./http/routes/mcp-cli-oauth.js";
import { createCodexMcpLogins } from "./application/codex-mcp-logins.js";
import { mcpServerRoutes } from "./http/routes/mcp-servers.js";
import { mcpCommandRoutes } from "./http/routes/mcp-commands.js";
import { mcpDirectoryRoutes } from "./http/routes/mcp-directory.js";
import { registerResponses } from "./http/responses.js";
import { buildHeader, buildIdentity } from "./http/build-identity.js";
import { attachTerminalWebSocket } from "./http/terminal-websocket.js";
import { admitSocket } from "./http/socket-access.js";
import { UserScope } from "./features/users/user-scope.js";
import { attachChatWebSocket } from "./http/chat-websocket.js";
import { attachAssistantChatWebSocket } from "./http/assistant-chat-websocket.js";
import { attachBrowserViews, mountBrowsers } from "./application/browser-wiring.js";
import { attachDictationWebSocket } from "./http/dictation-websocket.js";
import { dictationRoutes } from "./http/routes/dictation.js";
import { DictationService } from "./features/speech/dictation-service.js";
import { currentSpeech } from "./application/speech-wiring.js";
import { TalkSessions } from "./features/speech/talk-sessions.js";
import { SpeechOutput } from "./features/speech/speech-output.js";
import { workspaceRoutes } from "./http/routes/workspace.js";
import { accountsRoutes } from "./http/routes/accounts.js";
import { connectionsRoutes } from "./http/routes/connections.js";
import { sessionsRoutes } from "./http/routes/sessions.js";
import { reviewCommentRoutes } from "./http/routes/review-comments.js";
import { ReviewCommentStore } from "./features/changes/review-comment-store.js";
import { SessionChanges } from "./features/changes/session-changes.js";
import { sessionChangesRoutes } from "./http/routes/session-changes.js";
import { reviewChanged } from "./features/changes/live-topics.js";
import { repositoriesRoutes } from "./http/routes/repositories.js";
import { createAutopilot } from "./application/autopilot.js";
import { autopilotRoutes } from "./http/routes/autopilot.js";
import { ticketRoutes } from "./http/routes/tickets.js";
import { GithubTokenMonitor } from "./features/repositories/github-token-monitor.js";
import { SystemStatus } from "./features/system-status/system-status.js";
import { systemStatusRoutes } from "./http/routes/system-status.js";
import { StorageCleanup } from "./features/system-status/storage-cleanup.js";
import { storageCleanupRoutes } from "./http/routes/storage-cleanup.js";
import { extensionsRoutes } from "./http/routes/extensions.js";
import { pluginsRoutes } from "./http/routes/plugins.js";
import { chatRoutes } from "./http/routes/chat.js";
import { chatTaskRoutes } from "./http/routes/chat-tasks.js";
import { modelsRoutes } from "./http/routes/models.js";
import { toolsRoutes } from "./http/routes/tools.js";
import { reaRoutes } from "./http/routes/rea.js";
import { craftRoutes } from "./http/routes/craft-anything.js";
import { craftRebuildsRoutes } from "./http/routes/craft-rebuilds.js";
import { agentbusRoutes } from "./http/routes/agentbus.js";
import { wireVaultTokens } from "./application/vault-token-wiring.js";
import {
  detectNetworkAddresses,
  allowedNetworkHosts,
  networkUrls,
} from "./features/remote/network-access.js";

export async function createApplication(config) {
  const app = express();
  const server = http.createServer(app);
  // Start hooks run in order once the server listens, from a single listener: with
  // Node's own and listen()'s callback, one listener per hook passed the warning limit.
  const whenListening = [];
  server.once("listening", () => whenListening.forEach((start) => start()));
  const services = await createServices(config);
  // Before any session starts or resumes: REA and Craft Anything leave the CLI configs.
  await unbindSessionTools(services);
  // The server's own git runs a repository's filters in its session's sandbox.
  confineRepositoryPrograms(services.nonoSandbox, services.sessions.directory);
  // Managed Claude Code logins leave the keychain while no session of the account runs.
  whenListening.push(() => services.accounts.settleLogins().catch(() => {}));
  services.login = new LoginStore(config);
  services.users = new UserStore({
    dataDir: config.dataDir,
    ownerName: () => services.login.ownerName(),
  });
  // What the owner may read of his users' chats, files and browsers.
  services.ownerPrivacy = new OwnerPrivacy({
    users: services.users,
    assistants: () => services.assistants,
  });
  // A changed opt-in changes the owner's list; a withdrawn one closes his views.
  services.ownerPrivacy.on("changed", () => services.assistants?.changed());
  // Owner and user sessions; every request and socket asks it for its principal.
  services.identity = new Identity({ login: services.login, users: services.users });
  // Proves access to this computer when the owner is created over the plain network.
  services.setupCode = new SetupCode(config);
  // Live dictation uses the server's speech connection, with or without agents; talk
  // turns belong to agents' chats and end with them (speech-wiring.js).
  services.dictation = new DictationService({
    speech: () => currentSpeech(services),
    talk: () => (services.assistants ? services.talk : null),
    audit: services.audit,
    ...(config.dictationConnect ? { connect: config.dictationConnect } : {}),
  });
  // Talk mode: the owner's hands-free turns; a talk session's end stops its dictation.
  services.talk = new TalkSessions({ audit: services.audit });
  services.talk.on("ended", (holder) => services.dictation.endTalk(holder));
  // Agent replies read aloud with the voice of the speech settings.
  services.speechOutput = new SpeechOutput({
    voices: () => services.assistantSpeech?.voice || null,
    audit: services.audit,
    ...(config.speechFetch ? { fetchImpl: config.speechFetch } : {}),
  });
  services.tools = () =>
    detectTools(
      { ...process.env, HOME: config.home },
      true,
      toolBinDirectories(config.dataDir),
    );
  services.accountAuthStatus = new AccountAuthStatus({
    accounts: services.accounts,
    tools: () => services.tools(),
    home: config.home,
  });
  services.directory = directoryResolver(config.home);
  // Refuses new work in folders being deleted (ProjectDeletion).
  services.deletionGuard = new DeletionGuard(() => services.memory?.deletions);
  services.repositories.startGuard = (target) => services.deletionGuard.refuse(target);
  Object.assign(services, createSessionLifecycle(services));
  services.reload = new SessionReload({ services });
  services.reload.onChange = (id) => reloadChanged(services.live, id);
  await services.reload.initialize();
  services.autoResume = new SessionAutoResume({
    services,
    enabled: () => services.preferences.get().autoResumeInterrupted,
    onFailed: (session, interruption) =>
      services.operationsEvents?.resumeFailed(session, interruption),
  });
  services.reviewComments = new ReviewCommentStore({
    dataDir: config.dataDir,
    onChange: (scope) => reviewChanged(services.live, scope),
  });
  services.sessionChanges = new SessionChanges({ sessions: services.sessions });
  services.autopilot = createAutopilot(services);
  Object.assign(services, await createPipelineServices(services));
  services.projectRebind.definitions = services.pipelineDefinitions;
  services.projectRebind.runQueue = services.pipelineQueue;
  services.projectRebind.tickets = ticketProjectMoves({
    ticketStore: services.ticketStore,
    rules: services.ticketRuleStore,
    store: services.ticketSequenceStore,
    engine: services.ticketSequenceEngine,
    live: () => services.live,
  });
  services.projectDuplicates = new ProjectDuplicates(services);
  await services.projectDuplicates.resume();
  services.projectDeletion = new ProjectDeletion(services);
  // A failed one-off cleanup keeps no marker, so the next start retries it.
  // The cleanup handles no credentials, so its error code or message is safe to log.
  await cleanUpProjects(services).catch((error) =>
    console.error(
      `AgentPier could not clean up the project list; it retries next start: ${error?.code || error?.message || "unknown error"}`,
    ),
  );
  // Deletions an earlier start left unfinished continue in the background, so the
  // server starts without waiting for them; never throws.
  await services.projectDeletion.resume();
  services.operationsEvents = new OperationsEvents(services);
  // Failed release jobs notify the owner once (release-events.js).
  services.operationsEvents.releaseFailures = new ReleaseFailureEvents({
    dataDir: config.dataDir,
    notifications: services.notifications,
  });
  services.events.current = services.operationsEvents;
  await services.operationsEvents.poll();
  const instanceId = randomUUID();
  const network = config.network || { enabled: false, bind: "0.0.0.0", hosts: [] };
  const detected = detectNetworkAddresses();
  // Computed once per process; configuration changes apply after a restart.
  services.networkState = {
    bind: network.enabled ? network.bind : "127.0.0.1",
    detected,
    hosts: new Set(),
    urls: [],
    computed: false,
  };
  const effective = () => {
    const port = server.address()?.port || config.port;
    if (network.enabled && !services.networkState.computed && server.address()) {
      services.networkState.hosts = allowedNetworkHosts(network, port, detected);
      services.networkState.urls = networkUrls(network, port, detected);
      services.networkState.computed = true;
    }
    return { ...config, port, network, networkHosts: services.networkState.hosts };
  };
  whenListening.push(effective);
  services.effectiveConfig = effective;
  services.instanceId = instanceId;
  Object.assign(services, createMcpServices(services, effective));
  services.codexMcpLogins = createCodexMcpLogins(services, effective);
  // The session MCP, then the door its CLIs reach it and AgentBus and memory through.
  await startSessionTools(services);
  // Items MCP clients queued wait until their grants can be checked again.
  services.pipelineQueue.authorize = (item) => services.mcpTools.queuedStart(item);
  services.pipelineQueue.changed();
  // Runs after SessionMcp so assistant recovery can never delay it; failures stay isolated.
  await services.assistantFeature.connect();
  // HTTP tokens: reconciled and moved into the vault, or taken back in, before listening.
  await wireVaultTokens(services);
  services.releaseMigration = new ReleaseSessionMigration({
    services,
    operations: services.operations,
  });
  whenListening.push(() => services.releaseMigration.resumeAfterActivation());
  whenListening.push(() => services.mcpAccess.initialize());
  // The daily update check (update-checker.js); test fixtures switch it off.
  services.updateChecker = new UpdateChecker({
    releases: services.operations.releases,
    notifications: services.notifications,
  });
  services.githubTokenMonitor = new GithubTokenMonitor({
    repositories: services.repositories,
    notifications: services.notifications,
    onError: (error) =>
      console.error(
        `AgentPier could not check a GitHub token: ${error?.code || "unknown error"}`,
      ),
  });
  services.systemStatus = new SystemStatus({
    dataDir: config.dataDir,
    sessions: services.sessions,
    notifications: services.notifications,
    // The Gateway is a child of this server; its tree is reported on its own.
    gatewayPid: () => {
      const child = services.assistantRuntime?.child;
      return child?.exitCode === null ? child.pid : null;
    },
    ...config.systemStatus,
    onError: (error) =>
      console.error(
        `AgentPier could not read the system status: ${error?.code || "unknown error"}`,
      ),
  });
  services.storageCleanup = new StorageCleanup({
    dataDir: config.dataDir,
    services,
    audit: services.audit,
    ...config.storageCleanup,
    onError: (error) =>
      console.error(
        `AgentPier could not measure the storage cleanup: ${error?.code || "unknown error"}`,
      ),
  });
  whenListening.push(() => {
    services.githubTokenMonitor.start();
    // Resumes the saved ticket sequences and watches their pull requests every 60 s.
    services.ticketSequenceEngine.start();
    // Polls the label rules 30 s after start-up, then every 10 min (config.ticketRules).
    services.ticketRuleMonitor.start();
    if (config.updateCheck !== false) services.updateChecker.start();
    services.systemStatus.start();
    services.mods?.start(); // every enabled mod, unless AGENTPIER_MODS=off
    services.storageCleanup.start(); // finishes interrupted node_modules deletions
    // Binds the preview slots once AgentPier's own port and host checks are known.
    services.previews
      .start()
      .catch((error) =>
        console.error(
          `AgentPier could not start previews: ${error?.code || "unknown error"}`,
        ),
      );
  });
  whenListening.push(() => stageToolchainsInBackground({ dataDir: config.dataDir }));
  // Rebuilds interrupted by the last stop read paused, and what a crash left running
  // ends, without waiting for Craft Anything's start (it may update for minutes).
  whenListening.push(() => {
    Promise.resolve()
      .then(() => services.craftRebuilds?.restore())
      .catch((error) =>
        console.error(
          `AgentPier could not restore Craft Anything rebuilds: ${error?.code || "unknown error"}`,
        ),
      );
  });
  // Marks installs a restart interrupted as failed and prunes in the background.
  // REA's sweep and server-start update follow once the package records settled,
  // then Craft Anything's.
  whenListening.push(() => {
    let started;
    try {
      started = services.mcpPackages?.start();
    } catch (error) {
      console.error(
        `AgentPier could not start MCP packages: ${error?.code || "unknown error"}`,
      );
    }
    Promise.resolve(started)
      .catch(() => {})
      .then(() => services.rea?.start())
      .then(() => services.craft?.start())
      .catch((error) =>
        console.error(
          `AgentPier could not start the managed tools: ${error?.code || "unknown error"}`,
        ),
      );
  });
  whenListening.push(() => {
    const report = (error) =>
      console.error(
        `AgentPier could not resume interrupted sessions: ${error?.code || error?.message || "unknown error"}`,
      );
    services.sessions.onInterrupted = () => services.autoResume.notify().catch(report);
    services.autoResume.initialize().catch(report);
  });
  whenListening.push(() => services.assistantFeature.start());
  whenListening.push(() => applyAgentsAfterProxyMove(services));
  // Each runtime's own start (runtime-wiring.js): the pinned Hermes runtime is
  // installed or staged when the owner enabled Hermes.
  whenListening.push(() => startRuntimes(services));
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(buildHeader(buildIdentity(config.buildDocument)));
  app.use((req, res, next) => {
    if (!isMcpMachinePath(req.path)) return next();
    try {
      authorizeMcpTransport(req, effective());
    } catch (error) {
      return res
        .status(error.status || 403)
        .json({ error: agentText(error.message), ...messageIdentity(error.message) });
    }
    return services.mcpTransport.router(req, res, next);
  });
  // Agent hooks and device bridges: machine senders with their own secrets and checks.
  app.use(hookEndpoint(services, effective));
  app.use(bridgeEndpoint(services, effective));
  app.use((req, res, next) => {
    try {
      authorizeRequest(req, effective());
      next();
    } catch (error) {
      res
        .status(error.status || 403)
        .json({ error: error.message, ...messageIdentity(error.message) });
    }
  });
  app.use(
    "/auth",
    loginRoutes(services.identity, effective, {
      notifications: services.notifications,
      setupCode: services.setupCode,
      audit: services.audit,
      onError: services.onError,
    }),
  );
  // Every /api router goes through the registry, so the access tests see every route.
  // What a restricted user reaches of the agents; her routes and sockets ask it.
  services.userScope = new UserScope(services);
  const api = createApiRegistry(app, { barrier: services.mutationBarrier });
  services.apiRegistry = api;
  // Authenticated by its single-use OAuth state, not the session cookie.
  api.mount(mcpOAuthCallbackRoutes(services), { guarded: false, beforeLogin: true });
  api.mount(mcpCliOAuthCallbackRoutes(services), { guarded: false, beforeLogin: true });
  // Authenticated by a page grant for its owner session (a sandboxed frame sends no
  // cookie): the pinboard's HTML pages and their files.
  api.mount(pinboardPageRoutes(services), { guarded: false, beforeLogin: true });
  app.use("/api", requireLogin(services.identity, effective));
  // Deny by default: restricted users reach only their /api/me routes, the owner never.
  app.use("/api", routeAccess());
  // The owner reads users' private content only under their opt-in.
  app.use("/api", ownerContentGuard(services));
  // Slow mobile links benefit most; downloads stream raw bytes uncompressed.
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) =>
        !/^attachment/i.test(String(res.getHeader("Content-Disposition") || "")) &&
        compression.filter(req, res),
    }),
  );
  app.use(auditHttp(services.audit, { onError: services.onError }));
  // Writes signal the live topics whose sources announce no change of their own.
  app.use("/api", liveWriteSignals(services));
  // When each read began, so the browser keeps the later of a push and a REST answer.
  app.use("/api", readStampHeader({ instance: () => services.live?.instance }));
  api.mount(fileTransferStreams(services), { guarded: false });
  api.mount(fileTextRoutes(services), { guarded: false });
  app.use(
    "/api/sessions/:id/chat/attachments",
    express.json({ limit: "15mb", strict: true }),
  );
  app.use(
    "/api/accounts/:id/extensions/skills",
    express.json({ limit: "15mb", strict: true }),
  );
  // Chat input allows 32000 characters; multi-byte text exceeds the global limit.
  app.use("/api/sessions/:id/input", express.json({ limit: "256kb", strict: true }));
  // An agent message (or the queued one) holds 65,536 characters of any script.
  app.use(
    /^\/api\/(?:assistant-conversations|me\/conversations)\/[^/]+\/(?:messages|queued)$/,
    express.json({ limit: "256kb", strict: true }),
  );
  // A gate decision may carry a replacement spec of up to 64 KiB, escaped as JSON.
  app.use(
    /^\/api\/pipeline-runs\/[^/]+\/gate$/,
    express.json({ limit: "256kb", strict: true }),
  );
  // A 64 KiB order brief can occupy six times that size when JSON-escaped.
  app.use(
    /^\/api\/autopilot\/orders\/?$/,
    express.json({ limit: "512kb", strict: true }),
  );
  app.use(express.json({ limit: "64kb", strict: true }));
  const mount = (router) => api.mount(router);
  mount(artifactsRoutes(services));
  mount(previewsRoutes(services));
  connectDevices(services, { mount, whenListening });
  mountBrowsers(services, mount);
  mount(mcpAccessRoutes(services));
  mount(workspaceRoutes(services));
  mount(projectGroupsRoutes(services));
  for (const routes of [viewsRoutes, modsRoutes]) mount(routes(services));
  mount(fileExplorerRoutes(services));
  mount(fileOperationsRoutes(services));
  mount(fileTransfersRoutes(services));
  mount(filesRoutes(services));
  mount(accountsRoutes(services));
  mount(connectionsRoutes(services));
  mount(sessionsRoutes(services));
  mount(reviewCommentRoutes(services));
  mount(sessionChangesRoutes(services));
  mount(sshRoutes(services));
  mount(sessionAgentAccessRoutes(services));
  mount(sessionToolsRoutes(services));
  mount(secretsRoutes(services));
  mount(mailRoutes(services));
  mount(repositoriesRoutes(services));
  mount(autopilotRoutes(services));
  mount(ticketRoutes(services));
  mount(extensionsRoutes(services));
  mount(agencyRoutes(services));
  mount(pluginsRoutes(services));
  mount(chatRoutes(services));
  mount(chatTaskRoutes(services));
  mount(modelsRoutes(services));
  mount(toolsRoutes(services));
  mount(reaRoutes(services));
  mount(craftRoutes(services));
  mount(craftRebuildsRoutes(services));
  mount(agentbusRoutes(services));
  mount(providerRoutes(services));
  mount(providerConnectionRoutes(services));
  mount(mcpServerRoutes(services));
  mount(mcpCommandRoutes(services));
  mount(mcpDirectoryRoutes(services));
  mount(assistantRoutes(services));
  mount(memoryRoutes(services));
  mount(projectDeletionRoutes(services));
  mount(pipelineDefinitionRoutes(services));
  mount(pipelineRunRoutes(services));
  mount(pipelineQueueRoutes(services));
  mount(auditRoutes(services));
  mount(requestsRoutes(services));
  mount(inboxRoutes(services));
  mount(notificationsRoutes(services));
  mount(remoteRoutes(services));
  mount(settingsSummaryRoutes(services));
  mount(dictationRoutes(services));
  mount(systemStatusRoutes(services));
  mount(storageCleanupRoutes(services));
  mount(usersRoutes(services));
  mount(meAccountRoutes(services));
  mount(meAgentRoutes(services));
  mount(meNotificationRoutes(services));
  api.mount(operationsRoutes(services), { guarded: false });
  mount(healthRoutes(services));
  registerResponses(app);
  const admit = (principal, target) => admitSocket(services, principal, target);
  const wss = attachTerminalWebSocket(server, {
    sessions: services.sessions,
    login: services.identity,
    admit,
    effective,
  });
  const chatWss = attachChatWebSocket(server, {
    sync: services.chatSync,
    streams: services.chatStreams,
    login: services.identity,
    admit,
    effective,
  });
  services.chatWss = chatWss;
  // The agent chats' live feeds, while the agent feature runs.
  services.assistantChatWss = attachAssistantChatWebSocket(server, {
    assistants: () => services.assistants,
    login: services.identity,
    admit,
    effective,
  });
  // The owner's live views of the agents' and the sessions' browsers.
  attachBrowserViews(server, services, { admit, effective });
  services.dictationWss = attachDictationWebSocket(server, {
    dictation: () => services.dictation,
    login: services.identity,
    admit,
    effective,
  });
  // The live channel (/api/live): services.live and services.liveWss.
  attachLive(server, services, { admit, effective });
  attachDeviceView(server, services, { admit, effective });
  // Returning the services object itself keeps test seams such as restartService writable.
  return Object.assign(services, {
    app,
    server,
    close: createShutdown({ services, wss, server }),
  });
}
