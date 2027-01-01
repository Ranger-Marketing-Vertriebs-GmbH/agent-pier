import { serverMessages } from "../lib/i18n/de.js";
import {
  accountSwitchTargets,
  prepareAccountTransfer,
} from "./session-account-transfer.js";
import { cliDefinition, isCodingCli } from "../features/clis/catalog.js";
import { cliDriver } from "../features/clis/drivers.js";
import { resolveReloadModel } from "./session-reload-model.js";
import { resumeLaunch, validateReloadLaunch } from "./session-reload-launch.js";
import { currentModel } from "../features/models/model-parser.js";
import { parseSessionActivity } from "../features/sessions/session-activity.js";
import { problem } from "../lib/storage.js";
import { markSandboxed } from "../features/accounts/sandbox-marker.js";
import { addGrant } from "../features/nono/sandbox-grants.js";
import { prepareSessionSshAgent } from "../features/ssh/ssh-agent-launch.js";
import { sessionHolder } from "../features/providers/model-access.js";

export function createReloadLifecycle(services) {
  async function checkData(session, accountId, list = () => services.sessions.list()) {
    if (!isCodingCli(session.tool)) return;
    if (!cliDefinition(session.tool).capabilities.dataCopies) return;
    const { accounts } = services;
    const tool = services.tools().find((t) => t.id === session.tool && t.installed);
    if (!tool) return;
    const others = (await list()).some(
      (other) =>
        other.id !== session.id &&
        other.accountId === accountId &&
        other.status === "running",
    );
    await accounts.prepareData(accountId, tool.path, accounts.environment(accountId), {
      check: { others, running: session.status === "running" },
    });
  }
  async function prepareReload(session, nativeId, targetAccountId) {
    const { accounts, history, tools, models } = services;
    if (session.agentpierTools?.enabled || session.agentpierTools?.regranted)
      services.sessionMcp?.validate(
        services.sessionMcp.following(session.id, session.agentpierTools.selection),
      );
    // Before anything is stopped: whether the CLI's data could be taken over.
    await checkData(session, targetAccountId || session.accountId);
    const content = await history.readReloadContext(session, nativeId);
    const switching = targetAccountId && targetAccountId !== session.accountId;
    if (
      switching &&
      !accountSwitchTargets(services, session).some((a) => a.id === targetAccountId)
    )
      throw problem(serverMessages.sessionReload.providerAccountLocked, 409);
    const account = accounts.get(switching ? targetAccountId : session.accountId);
    if (account.tool !== session.tool)
      throw problem(serverMessages.common.profileChanged, 409);
    const live = session.status === "running" ? await models?.read(session.id) : null;
    if (live?.pending)
      throw problem(serverMessages.sessionReload.modelSelectionPending, 409);
    // The CLI's default is nobody's choice and may still change: the reload does not pin it.
    const defaultModel = live?.isDefault === true;
    const displayedModel = defaultModel ? undefined : live?.currentModel;
    // The CLI's own model list, when it names the models its picker displays.
    const pickerModels = isCodingCli(session.tool)
      ? cliDriver(session.tool).history.models
      : undefined;
    let listed;
    if (pickerModels && displayedModel) {
      listed = await pickerModels(history, session);
      if (session.provider?.label)
        listed = [
          ...(listed || []),
          {
            label: session.provider.label,
            modelId: session.provider.requestedModelId || session.provider.cliModelId,
          },
        ];
    }
    const launchModel = isCodingCli(session.tool)
      ? cliDriver(session.tool).history.launchModel
      : undefined;
    const { modelId, reasoningEffort, unresolved } = resolveReloadModel({
      tool: session.tool,
      displayedModel:
        launchModel && displayedModel
          ? launchModel(session, displayedModel)
          : displayedModel,
      models: listed,
      observedModel: defaultModel ? undefined : content.observability?.context?.modelId,
      fallbackModel:
        session.nativeModelId ||
        session.provider?.requestedModelId ||
        session.access?.providerModelId,
    });
    const binaries = Object.fromEntries(
      tools()
        .filter((tool) => tool.installed)
        .map((tool) => [tool.id, tool.path]),
    );
    await accounts.verifyEndpointTarget(account.id);
    let launch = await accounts.command(account.id, binaries, false, session.launchMode, {
      modelId,
      ownSshAgent: services.preferences?.get().sessionsUseOwnSshAgent !== false,
      modelHolder: sessionHolder(session.id),
      // The session's old CLI may still hold the data open: prepared once it ended.
      dataLater: true,
    });
    // A task profile session keeps the permission settings it was launched with;
    // records from before these were stored fall back to the launch mode alone.
    if (session.permissionArgs?.length) launch.args.push(...session.permissionArgs);
    if (reasoningEffort)
      launch.args.push("-c", `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`);
    if (session.provider) {
      const previous = session.provider.providerId || session.provider.id;
      const next = launch.provider?.providerId || launch.provider?.id;
      if (previous !== next)
        throw problem(serverMessages.sessionReload.providerChanged, 409);
    } else if (launch.provider)
      throw problem(serverMessages.sessionReload.accessModeChanged, 409);
    // The attachment directory exists already; the driver re-adds its grant
    // (OpenCode's account-wide config reference needs nothing).
    if (session.attachments?.directory && isCodingCli(session.tool))
      cliDriver(session.tool).grantDirectory(launch, session.attachments.directory, {
        reload: true,
      });
    // Same declaration as the first launch: a reloaded session re-runs the adapter
    // chain, so it would otherwise keep every adapter grant but lose its
    // attachments. Every CLI needs the sandbox grant regardless of its own settings.
    if (session.attachments?.directory)
      launch = addGrant(launch, {
        access: "allow",
        path: session.attachments.directory,
      });
    launch = resumeLaunch(account.tool, launch, nativeId);
    if (!session.provider && modelId) launch.nativeModelId = modelId;
    await validateReloadLaunch(launch, session.cwd);
    if (switching) {
      for (const other of await services.sessions.list()) {
        if (
          other.id === session.id ||
          other.accountId !== account.id ||
          other.status !== "running"
        )
          continue;
        const bound = await services.bindings.resolve(other);
        if (bound?.id === nativeId)
          throw problem(serverMessages.sessionReload.conversationAlreadyRunning, 409);
      }
    }
    const transfer = switching
      ? await prepareAccountTransfer(services, session, account, nativeId)
      : null;
    return {
      account,
      transfer,
      launch,
      nativeId,
      displayedModel,
      defaultModel,
      // The displayed name could not be mapped: what the reload launches instead
      // (null: the CLI's default), for the reload dialog.
      modelFallback: unresolved
        ? { displayed: String(unresolved).slice(0, 200), modelId: modelId || null }
        : null,
      recovery:
        session.reload?.state === "failed" &&
        (session.reload.replacementStarted === true || session.status === "stopped") &&
        session.reload.nativeId === nativeId,
    };
  }
  async function restartReload(session, plan) {
    // A reload or auto-resume starts the session again: not in a folder being deleted.
    services.deletionGuard?.refuse(session.cwd);
    if (session.memory?.projectId)
      services.deletionGuard?.refuseProject(session.memory.projectId);
    const {
      accounts,
      sessions,
      github,
      agentbus,
      memoryIntegration,
      bindings,
      requests,
      sshIntegration,
      sharedProfiles,
      providerConnections,
      nonoSandbox,
    } = services;
    const release = session.access?.providerConnectionId
      ? providerConnections.acquire(session.access.providerConnectionId)
      : () => {};
    try {
      return await sessions.replace(
        session.id,
        async (stored) => {
          const account = accounts.get(plan.account.id);
          if (account.tool !== session.tool)
            throw problem(serverMessages.common.profileChanged, 409);
          await accounts.prepareData(account.id, plan.launch.command, plan.launch.env, {
            explicit: true,
          });
          if (plan.transfer) await plan.transfer.commit();
          let launch = services.cliMcp
            ? await services.cliMcp.prepare({
                account,
                launch: plan.launch,
                // Login sessions are never reloaded (SessionReload.inspect); kept explicit.
                purpose: session.purpose,
              })
            : plan.launch;
          sharedProfiles?.prepare(account, launch);
          await requests.discard(session.id);
          await memoryIntegration.discard(session.id);
          await sshIntegration?.discard(session.id);
          const input = () => ({
            id: session.id,
            account,
            cwd: session.cwd,
            launch,
            replace: true,
          });
          launch = await github.prepare({
            ...input(),
            sandboxed: Boolean(session.sandbox?.profile),
          });
          launch = await agentbus.prepare({
            ...input(),
            enabled: session.agentbus?.enabled !== false,
          });
          launch = await memoryIntegration.prepare(input());
          if (sshIntegration)
            launch = await sshIntegration.prepare({
              ...input(),
              sandboxProfile: session.sandbox?.profile || null,
              // The assignment outlives the process, so a reloaded session is
              // re-prepared with the hosts still assigned to it. Hosts the
              // project owns are resolved during preparation, from the project
              // binding it creates there.
              sshAccessIds: services.sshSessions?.assigned(session) || [],
            });
          // Same id, same socket path, a new generation: the old one signs no more.
          launch = await prepareSessionSshAgent(services.sshAgents, {
            ...input(),
            purpose: session.purpose,
            pipeline: session.pipeline,
            // Read again here: the plan may be older than the owner's last change.
            ownSshAgent: services.preferences?.get().sessionsUseOwnSshAgent !== false,
          });
          // No longer eligible (or it failed): the previous listener goes with it.
          if (!launch.sshAgent && services.sshAgents?.launchDetails(session.id))
            await services.sshAgents.discard(session.id, { keepReason: true });
          // The same secrets file, variable and grant as the first launch: its
          // project's secrets and those assigned at launch that still exist.
          if (services.sessionSecrets)
            launch = await services.sessionSecrets.prepare({
              ...input(),
              purpose: session.purpose,
              headless: session.pipeline?.headless,
              secretIds: services.sessionSecrets.assigned(session),
            });
          if (services.sessionMcp)
            launch = await services.sessionMcp.prepare({
              ...input(),
              startedBy: session.startedBy,
              // Tools granted again after a revocation come back here.
              selection:
                session.agentpierTools?.enabled || session.agentpierTools?.regranted
                  ? session.agentpierTools.selection
                  : false,
            });
          // REA and Craft Anything as granted now, read under the manager lock: a
          // change since the last launch (PUT /sessions/:id/tool-access), even one
          // saved after the reload was requested, takes effect here.
          if (services.sessionTools)
            launch = services.sessionTools.prepare({
              ...input(),
              purpose: session.purpose,
              tools: (stored ?? session).toolAccess ?? [],
            });
          launch = await bindings.prepare(input());
          launch = await requests.prepare(input());
          // Last in the chain, same as the first launch: every grant has been
          // declared by now, and a reloaded confined session must come back
          // confined rather than silently running unsandboxed.
          launch = await nonoSandbox.prepare({
            id: session.id,
            launch,
            profile: session.sandbox?.profile || null,
            tool: session.tool,
            cwd: session.cwd,
          });
          if (session.sandbox?.profile) markSandboxed(accounts, account.id);
          return { ...launch, ...(plan.transfer ? { accountId: account.id } : {}) };
        },
        async (current, screen, listCurrent) => {
          // What nono would refuse must not cost the running CLI.
          if (current.sandbox?.profile)
            await nonoSandbox.check?.({
              id: current.id,
              profile: current.sandbox.profile,
              cwd: current.cwd,
              env: plan.launch.env,
              grants: plan.launch.sandboxGrants,
            });
          if (plan.transfer) {
            if (
              !accountSwitchTargets(services, current).some(
                (a) => a.id === plan.account.id,
              )
            )
              throw problem(serverMessages.sessionReload.accountUnavailable, 409);
            for (const other of await listCurrent()) {
              if (
                other.id === current.id ||
                other.accountId !== plan.account.id ||
                other.status !== "running"
              )
                continue;
              const bound = await bindings.resolve(other);
              if (bound?.id === plan.nativeId)
                throw problem(
                  serverMessages.sessionReload.conversationAlreadyRunning,
                  409,
                );
            }
            plan.transfer = await prepareAccountTransfer(
              services,
              current,
              accounts.get(plan.account.id),
              plan.nativeId,
            );
          }
          await checkData(current, plan.account.id, listCurrent);
          if (current.status !== "running") return;
          bindings.processCache?.clear();
          const bound = await bindings.resolve(current);
          if (!plan.recovery && bound?.id !== plan.nativeId)
            throw problem(
              serverMessages.sessionReload.conversationChangedBeforeReload,
              409,
            );
          const raw = await screen();
          const latestModel = services.models?.shown
            ? await services.models.shown(current, raw)
            : currentModel(session.tool, raw);
          if (
            (plan.displayedModel || plan.defaultModel) &&
            latestModel &&
            plan.displayedModel !== latestModel
          )
            throw problem(serverMessages.sessionReload.modelChangedBeforeReload, 409);
          // Recheck under the manager lock, after earlier queued input/model operations,
          // with the same combined reading (CLI report and terminal) that started it.
          if (
            session.reload?.interrupt !== true &&
            (requests.hasPending?.(session.id) ||
              (services.activity?.settle
                ? (await services.activity.settle(current, raw)).state
                : parseSessionActivity(session.tool, raw).state) !== "idle")
          )
            throw Object.assign(problem(serverMessages.sessionReload.notIdle, 409), {
              notIdle: true,
            });
        },
      );
    } finally {
      release();
    }
  }
  return { prepareReload, restartReload };
}
