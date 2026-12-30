import { createReloadLifecycle } from "./session-reload-lifecycle.js";
import { nativeModelFor } from "./session-selection.js";
import { serverMessages } from "../lib/i18n/de.js";
import { randomUUID } from "node:crypto";
import { nameValue, problem } from "../lib/storage.js";
import {
  grantAttachmentAccess,
  discardAttachmentAccess,
} from "../features/sessions/attachment-access.js";
import { profileLocation } from "../features/cli-profiles/configuration.js";
import { cliDefinition, isCodingCli } from "../features/clis/catalog.js";
import { cliDriver } from "../features/clis/drivers.js";
import { addGrant } from "../features/nono/sandbox-grants.js";
import {
  markEarlierSessions,
  markSandboxed,
} from "../features/accounts/sandbox-marker.js";
import { sessionHolder } from "../features/providers/model-access.js";
import { prepareSessionSshAgent } from "../features/ssh/ssh-agent-launch.js";
import { talkAgentIds } from "../features/session-talk/live-topics.js";
import { createSshProjectBinding } from "../features/ssh/ssh-project-scope.js";
import { refusal } from "../features/devices/device-registry.js";
import { validToolAccess } from "../features/tools/session-tool-access.js";
import {
  checkedDeviceAccess,
  grantsAnything,
  setSessionDeviceAccess,
} from "../features/devices/session-device-access.js";

// The native session id AgentPier names at launch, so the chat binds to it from the
// start: its own (Claude Code's --session-id) or one derived from it (OpenCode's
// --session). Null for the shell and a CLI that names its sessions itself.
const pinnedSessionId = (tool, id) =>
  isCodingCli(tool) && cliDefinition(tool).sessionIdArgs
    ? (cliDriver(tool).binding.pinnedId?.(id) ?? id)
    : null;

export function createSessionLifecycle(services) {
  const {
    config,
    accounts,
    providerAccess,
    providerConnections,
    sessions,
    preferences,
    tools,
    directory,
    github,
    agentbus,
    bindings,
    memoryIntegration,
    requests,
    chat,
    sharedProfiles,
    sshSessions,
    nonoSandbox,
  } = services;
  const reservations = new Map();
  const accountLaunches = new Map();
  const accountMutations = new Set();
  function acquireAccount(id) {
    if (accountMutations.has(id))
      throw problem(serverMessages.common.profileChanged, 409);
    const key = Symbol();
    accountLaunches.set(key, id);
    return () => accountLaunches.delete(key);
  }
  async function withAccountUsage(id, operation) {
    const release = acquireAccount(id);
    try {
      return await operation();
    } finally {
      release();
    }
  }
  async function mutateAccount(id, operation) {
    if (accountMutations.has(id))
      throw problem(serverMessages.common.profileChanged, 409);
    accountMutations.add(id);
    try {
      return await operation();
    } finally {
      accountMutations.delete(id);
    }
  }
  // A session start refused while the account's sign-in session is open: the web
  // names it and offers to stop it (code SESSION_LOGIN_OPEN, its `sessionId`).
  const loginOpen = (session) =>
    Object.assign(
      problem(serverMessages.sessions.loginSessionOpen(session.name || session.id), 409),
      { code: "SESSION_LOGIN_OPEN", sessionId: session.id },
    );
  let reservationQueue = Promise.resolve();
  const reserve = (account, login) => {
    const operation = reservationQueue.then(async () => {
      const running = (await sessions.list()).filter(
        (session) => session.status === "running",
      );
      if (running.length + reservations.size >= 30)
        throw problem(serverMessages.sessions.sessionLimitReached, 409);
      // A sign-in session holds the account alone (its CLI rewrites the login).
      const signIn = running.find(
        (session) => session.accountId === account.id && session.purpose === "login",
      );
      if (!login && signIn) throw loginOpen(signIn);
      if (
        running.some((session) => session.accountId === account.id && login) ||
        [...reservations.values()].some(
          (item) => item.accountId === account.id && (login || item.login),
        )
      )
        throw problem(
          login
            ? serverMessages.sessions.stopBeforeLogin
            : serverMessages.sessions.loginStarting,
          409,
        );
      const key = Symbol();
      reservations.set(key, { accountId: account.id, login });
      return () => reservations.delete(key);
    });
    reservationQueue = operation.catch(() => {});
    return operation;
  };
  const runningFor = async (id) =>
    (await sessions.list()).some(
      (session) => session.accountId === id && session.status === "running",
    );
  const activeFor = async (id) => {
    if ([...accountLaunches.values()].includes(id)) return true;
    const running = await runningFor(id);
    return running || [...accountLaunches.values()].includes(id);
  };
  async function launch(body, login = false, trusted = {}) {
    services.deletionGuard?.refuse(body.cwd);
    if (body.agentbus !== undefined && typeof body.agentbus !== "boolean")
      throw problem(serverMessages.sessions.invalidAgentBusSelection);
    const sshIds = sshSessions?.validate(body.sshAccessIds);
    const secretIds = services.sessionSecrets?.validate(body.secretIds);
    if (login && sshIds?.length)
      throw problem(serverMessages.ssh.loginSessionsUnsupported);
    if (login && secretIds?.length)
      throw problem(serverMessages.secrets.loginSessionsUnsupported);
    // Agents a coding session may talk to; never a sign-in session or a pipeline step.
    const agentIds = services.sessionAgentGrants
      ? talkAgentIds(services, body.agentAccessIds)
      : [];
    if (agentIds.length && (login || trusted.pipeline))
      throw problem(serverMessages.sessions.agentAccessCodingOnly);
    // Android devices a coding session may use (`{ devices: [{ deviceId, manage }],
    // create }`); never a sign-in session or a pipeline step.
    const deviceAccess =
      services.sessionDeviceGrants && body.deviceAccess !== undefined
        ? checkedDeviceAccess(services, body.deviceAccess)
        : null;
    if (grantsAnything(deviceAccess) && (login || trusted.pipeline))
      throw refusal("DEVICE_SESSION_INELIGIBLE");
    // Browsers a coding session may use (`{ browserIds }`); never a sign-in session or a
    // pipeline step. Without the grants service (not wired yet) nothing is recorded.
    const browserIds =
      services.sessionBrowserGrants && body.browserAccess !== undefined
        ? services.sessionBrowserGrants.validate(body.browserAccess).browserIds
        : [];
    if (browserIds.length && (login || trusted.pipeline))
      throw refusal("BROWSER_SESSION_INELIGIBLE");
    if (body.nonoProfile !== undefined && typeof body.nonoProfile !== "string")
      throw problem(serverMessages.sessions.invalidSandboxProfile);
    if (body.nonoProfile && login)
      throw problem(serverMessages.sessions.sandboxNotForLogin);
    if (body.nonoProfile && trusted.pipeline)
      throw problem(serverMessages.sessions.sandboxNotForPipeline);
    if (body.agentpierTools && (login || trusted.pipeline))
      throw problem(serverMessages.sessions.toolsStandaloneOnly);
    // REA and Craft Anything, only when granted (session-tool-access.js); a pipeline
    // stage takes its task profile's grant.
    const toolAccess = validToolAccess(body.toolAccess);
    if (toolAccess.length && login)
      throw problem(serverMessages.sessions.toolAccessIneligible, 409);
    if (trusted.startedBy && (login || trusted.pipeline))
      throw problem(serverMessages.sessions.invalidOptions);
    if (trusted.ticket && (login || trusted.pipeline))
      throw problem(serverMessages.sessions.invalidOptions);
    services.sessionMcp?.validate(body.agentpierTools);
    const resolved = providerAccess.resolve(body, { login });
    // Claim usage synchronously before the first asynchronous launch preparation.
    const releaseAccount = acquireAccount(resolved.account.id);
    let release = () => {};
    try {
      if (resolved.selection)
        release = providerConnections.acquire(resolved.selection.providerConnectionId);
      const unreserve = await reserve(resolved.account, login);
      try {
        return await launchResolved(body, login, trusted, resolved, {
          sshIds,
          secretIds,
          agentIds,
          deviceAccess,
          browserIds,
          toolAccess,
        });
      } finally {
        unreserve();
      }
    } finally {
      release();
      releaseAccount();
    }
  }
  async function launchResolved(body, login, trusted, resolved, access) {
    const id = trusted.id || randomUUID();
    try {
      return await launchSession(id, body, login, trusted, resolved, access);
    } catch (error) {
      // A model door token issued for a session that did not come to exist goes too.
      const stored = await sessions.list().catch(() => []);
      if (!stored.some((session) => session.id === id))
        await services.modelAccess?.revoke(sessionHolder(id)).catch(() => {});
      throw error;
    }
  }
  async function launchSession(
    id,
    body,
    login,
    trusted,
    { account, selection },
    { sshIds, secretIds, agentIds, deviceAccess, browserIds, toolAccess },
  ) {
    const nativeModelId = nativeModelFor(body, account, { login });
    trusted.validateAccount?.(account);
    if (agentIds.length && !isCodingCli(account.tool))
      throw problem(serverMessages.sessions.agentAccessCodingOnly);
    if (grantsAnything(deviceAccess) && !isCodingCli(account.tool))
      throw refusal("DEVICE_SESSION_INELIGIBLE");
    if (browserIds.length && !isCodingCli(account.tool))
      throw refusal("BROWSER_SESSION_INELIGIBLE");
    if (toolAccess.length && !isCodingCli(account.tool))
      throw problem(serverMessages.sessions.toolAccessIneligible, 409);
    const cwd = await directory(
      body.cwd || (login ? config.home : preferences.get().defaultCwd),
    );
    // The folder the session starts in, after the default and `~` are resolved.
    services.deletionGuard?.refuse(cwd);
    // A name AgentPier makes up carries its message key, so the browser shows it in
    // its own language (web/lib/server-names.js); a name the owner typed has none.
    const nameMessage =
      !body.name && login ? { key: "sessions.loginName", args: [account.name] } : null;
    const name = nameValue(
      body.name ||
        (nameMessage ? serverMessages.sessions.loginName(account.name) : account.name),
    );
    const binaries = Object.fromEntries(
      tools()
        .filter((t) => t.installed)
        .map((t) => [t.id, t.path]),
    );
    await accounts.verifyEndpointTarget(account.id);
    // Read once per launch; sessions already running keep the environment they have.
    const ownSshAgent = preferences.get().sessionsUseOwnSshAgent !== false;
    let launch = await accounts.command(account.id, binaries, login, body.launchMode, {
      modelId: trusted.modelId ?? nativeModelId,
      ownSshAgent,
      modelHolder: login ? null : sessionHolder(id),
    });
    // A managed account whose login is still in the keychain, with nothing in this
    // launch signing it in otherwise, would start signed out in a sandbox: refused
    // with what to do instead. Asked after `command`, which moved the login of an
    // idle account into its folder, and with the launch's own environment. A local
    // account is never refused; the dialog only notes it (docs/sandbox.md).
    if (body.nonoProfile && accounts.hiddenLogin?.(account.id, launch.env) === "pending")
      throw problem(serverMessages.sessions.sandboxLoginPending, 409);
    if ((await sessions.list()).filter((s) => s.status === "running").length >= 30)
      throw problem(serverMessages.sessions.sessionLimitReached, 409);
    if (login && (await runningFor(account.id)))
      throw problem(serverMessages.sessions.stopBeforeLogin, 409);
    // Central MCP servers go into the CLI's canonical profile first, so the shared
    // profile projection below carries them into a managed account in this launch.
    if (!login && services.cliMcp)
      launch = await services.cliMcp.prepare({ account, launch });
    if (!login) sharedProfiles?.prepare(account, launch);
    const pinnedId = login ? null : pinnedSessionId(account.tool, id);
    // A launch AgentPier prepares itself; a pipeline or task-profile launch brings its
    // own arguments, but an interactive one may still need the CLI's wrapper.
    const wrapped =
      !trusted.transformLaunch ||
      (!trusted.pipeline?.headless &&
        isCodingCli(account.tool) &&
        cliDriver(account.tool).requests.wrapsEveryLaunch);
    if (pinnedId && wrapped)
      launch.args.push(...cliDefinition(account.tool).sessionIdArgs(pinnedId));
    const attachments =
      login || account.tool === "shell" || trusted.pipeline?.headless
        ? null
        : grantAttachmentAccess({
            tool: account.tool,
            dataDir: config.dataDir,
            accountId: account.id,
            sessionId: id,
            launch,
            // Read only by a CLI that grants through its profile (OpenCode).
            profile: () => profileLocation(accounts, account.id),
          });
    // grantAttachmentAccess returns the attachment record, not a launch, and is the
    // last step that edits launch.args in place, so the grant is declared here.
    if (attachments)
      launch = addGrant(launch, { access: "allow", path: attachments.directory });
    let busLaunch, session;
    try {
      const gitLaunch = await github.prepare({
        id,
        account,
        cwd,
        launch,
        purpose: login ? "login" : undefined,
        sandboxed: Boolean(body.nonoProfile),
      });
      busLaunch =
        account.tool === "shell"
          ? { ...gitLaunch, agentbus: { enabled: false } }
          : await agentbus.prepare({
              id,
              account,
              cwd,
              launch: gitLaunch,
              enabled: body.agentbus !== false,
              purpose: login ? "login" : undefined,
            });
      const memoryLaunch = await memoryIntegration.prepare({
        id,
        account,
        cwd,
        launch: busLaunch,
        purpose: login ? "login" : undefined,
      });
      const sshLaunch = services.sshIntegration
        ? await services.sshIntegration.prepare({
            id,
            account,
            cwd,
            launch: memoryLaunch,
            purpose: login ? "login" : undefined,
            pipeline: trusted.pipeline,
            headless: trusted.pipeline?.headless,
            sandboxProfile: body.nonoProfile || null,
            sshAccessIds: sshIds,
          })
        : memoryLaunch;
      // The session's own SSH agent, after the SSH tools it depends on (launch.sshTools).
      const agentLaunch = await prepareSessionSshAgent(services.sshAgents, {
        id,
        account,
        cwd,
        launch: sshLaunch,
        purpose: login ? "login" : undefined,
        pipeline: trusted.pipeline,
        ownSshAgent,
      });
      // The session's secrets file, outside the checkout; the launch names its path.
      const secretLaunch = services.sessionSecrets
        ? await services.sessionSecrets.prepare({
            id,
            account,
            cwd,
            launch: agentLaunch,
            purpose: login ? "login" : undefined,
            headless: trusted.pipeline?.headless,
            secretIds,
          })
        : agentLaunch;
      const mcpLaunch = services.sessionMcp
        ? await services.sessionMcp.prepare({
            id,
            account,
            cwd,
            launch: secretLaunch,
            purpose: login ? "login" : undefined,
            pipeline: trusted.pipeline,
            startedBy: trusted.startedBy,
            autopilot: trusted.autopilot,
            selection: body.agentpierTools,
          })
        : secretLaunch;
      const toolLaunch = services.sessionTools
        ? services.sessionTools.prepare({
            id,
            account,
            launch: mcpLaunch,
            purpose: login ? "login" : undefined,
            tools: toolAccess,
          })
        : mcpLaunch;
      const prepared = await bindings.prepare({
        id,
        account,
        cwd,
        launch: toolLaunch,
        purpose: login ? "login" : undefined,
      });
      const transformed = trusted.transformLaunch
        ? await trusted.transformLaunch({ id, account, cwd, launch: prepared })
        : prepared;
      const headless = Boolean(trusted.pipeline?.headless);
      const composed =
        wrapped || headless
          ? await requests.prepare({
              id,
              account,
              cwd,
              launch: transformed,
              purpose: login ? "login" : undefined,
              headless,
            })
          : transformed;
      // Last in the chain: every grant has been declared by now, and the launch
      // the session manager stores must not carry them. A rejection here still
      // unwinds through the adapter cleanup below.
      const finalLaunch = await nonoSandbox.prepare({
        id,
        launch: composed,
        profile: body.nonoProfile || null,
        tool: account.tool,
        cwd,
      });
      // Before its CLI runs: from now on the account's folder may hold what it wrote.
      if (body.nonoProfile) markSandboxed(accounts, account.id);
      session = await sessions.create({
        id,
        name,
        tool: account.tool,
        accountId: account.id,
        cwd,
        ...finalLaunch,
        sandbox: {
          profile: body.nonoProfile || null,
          pinned: finalLaunch.sandboxPinned,
        },
        ...(nativeModelId ? { nativeModelId } : {}),
        ...(selection ? { access: selection } : {}),
        ...(attachments ? { attachments } : {}),
        ...(trusted.pipeline ? { pipeline: trusted.pipeline } : {}),
        ...(trusted.startedBy ? { startedBy: trusted.startedBy } : {}),
        ...(trusted.ticket ? { ticket: trusted.ticket } : {}),
        ...(login ? { purpose: "login" } : {}),
        ...(nameMessage ? { nameMessage } : {}),
      });
      if (body.sshAccessIds?.length) await sshSessions.set(session, body.sshAccessIds);
      if (agentIds.length) services.sessionAgentGrants.set(session, agentIds);
      if (grantsAnything(deviceAccess))
        setSessionDeviceAccess(services, session, deviceAccess);
      // The project the session started in decides which browsers it inherits: the
      // binding the SSH tools made, else one of the launch folder; none when unavailable.
      if (
        services.sessionBrowserGrants &&
        !login &&
        !trusted.pipeline &&
        isCodingCli(account.tool)
      ) {
        const projectBinding =
          agentLaunch.sshTools?.project ??
          (await createSshProjectBinding(cwd).catch(() => null));
        services.sessionBrowserGrants.record(session, {
          browserIds,
          projectBinding,
          // Only an owner launch inherits its project's browsers; an agent's or
          // Autopilot's session needs an explicit grant.
          inherit: !trusted.startedBy && !trusted.autopilot,
        });
      }
      // The agent's files catch up with the assignments and any change during the launch.
      await services.sshAgents?.sync(session).catch(() => {});
      // A secret change while the launch ran reached no file yet; this catches it up.
      await services.sessionSecrets?.sync(session).catch(() => {});
    } catch (error) {
      services.sessionMcp?.discard(id);
      services.sessionTools?.discard(id);
      sshSessions?.discard(id);
      services.sessionAgentGrants?.discard(id);
      services.sessionDeviceGrants?.discard(id);
      services.sessionBrowserGrants?.discard(id);
      services.sessionSecrets?.discard(id);
      nonoSandbox.discard?.(id);
      await services.sshAgents?.discard(id).catch(() => {});
      if (session) {
        await sessions.stop(id).catch(() => {});
        await sessions.remove(id).catch(() => {});
      }
      await services.sshIntegration?.discard(id);
      await requests.discard(id).catch(() => {});
      try {
        await memoryIntegration.discard(id);
      } catch {}
      await bindings.discard(id);
      await github.discard(id).catch(() => {});
      await agentbus.discard?.({
        id,
        projectId: busLaunch?.agentbus?.projectId,
      });
      try {
        discardAttachmentAccess(attachments);
      } catch {}
      throw error;
    }
    // Any other launch names its session itself, by AgentPier's own id or not at all.
    if (pinnedId && (wrapped || pinnedId === id))
      chat.initialize(session, pinnedId, "automatic");
    return session;
  }
  /** What the stored sessions leave to be done before anything new starts. */
  async function restoreSessions() {
    markEarlierSessions(accounts, await sessions.list());
    await services.reload.initialize();
  }
  return {
    launch,
    restoreSessions,
    activeFor,
    mutateAccount,
    withAccountUsage,
    ...createReloadLifecycle(services),
  };
}
