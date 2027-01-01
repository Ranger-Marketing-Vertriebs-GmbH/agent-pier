import {
  assistantProblem,
  recompiles,
  validateDefinition,
} from "./assistant-validation.js";
import { checkModel, createAgent } from "./agent-creation.js";
import { AgentGroups } from "./agent-groups.js";
import { AgentOrder, OWNER_ORDER } from "./agent-order.js";
import { listedAgents } from "./agent-lifecycle.js";
import { sendTurn } from "./conversation-turns.js";
import { AgentAttachments } from "./agent-attachments.js";
import { AgentShares } from "./agent-shares.js";
import { GeneratedImages } from "./generated-images.js";
import { RequestLedger } from "./request-ledger.js";
import { QueuedMessages } from "./queued-messages.js";
import * as queuedDispatch from "./queued-dispatch.js";
import { AssistantEvents } from "./assistant-events.js";
import { conversationHistory, conversationMessage } from "./conversations.js";
import { reconcileChats } from "./chat-reconcile.js";
import {
  acknowledgeAttempt,
  recoverAttempt,
  settleUserTurns,
} from "./attempt-recovery.js";
import { GatewayEventHub } from "./gateway-event-hub.js";
import { MemoryFlushes } from "./memory-flushes.js";
import { CompletionRuns } from "./completion-runs.js";
import { MemoryNotes } from "./memory-notes.js";
import { MemoryStepWrites } from "./memory-step.js";
import { watchCompactions } from "./compactions.js";
import { awaitWriteGuard, noteReadOnlyTurn, orderedTurn } from "./write-guard-wait.js";
import { memoryRequirement } from "./memory-rules.js";
import { assertWired } from "./service-wiring.js";
import { refuseLockedSettings } from "../users/user-agent-lock.js";
import { ownerApproval } from "../users/approval-audience.js";
import { ShellChanges, shellChange, withoutUnchanged } from "./shell-changes.js";
import { ExecAllowlist } from "./exec-allowlist.js";
import { AgentSkills } from "./agent-skills.js";
import { followLead } from "./member-follow.js";
import { assistantActivity } from "./assistant-activity.js";
import { temporaryMember } from "./team-presentation.js";
import { agentTurnPending, planSwitch, swapNow, switched } from "./model-switch.js";
import { ChatStreams } from "./chat-stream.js";
import { conversationFeeds } from "./conversation-feeds.js";
import { RunSteps } from "./run-steps.js";
import { guardStalledRuns } from "./run-stall-guard.js";
import {
  bindChatEvents,
  chatEventListener,
  runtimeStatusHandler,
} from "./gateway-wiring.js";
import { openMainConversation } from "./conversation-open.js";
import { AgentChats } from "./agent-chats.js";
import { LongChats } from "./long-chats.js";
import { withAdmission } from "./agent-admission.js";
import { chatCommand, isChatCommand } from "./chat-commands.js";
import { templateProblem, templateRecord } from "../agency/agency-templates.js";
import { auditProactivity, proactivityChange } from "./proactivity-changes.js";
import {
  agentHostSets,
  hostOf,
  runtimeAccepts,
  runtimeFor,
  runtimeForSession,
  withRuntime,
} from "./runtimes/runtime-for.js";
import { validateRuntimeOptions } from "./runtimes/runtime-options.js";
import { logoutAccount } from "./account-logout.js";
import { followOwnProcesses, refuseEveryCommand } from "./own-process-agents.js";
import { learningView } from "./skill-learning.js";
import { ChatSuggestions } from "./chat-suggestions.js";

const pick = (value, keys) => Object.fromEntries(keys.map((k) => [k, value[k]]));
export class AssistantService {
  constructor({
    store,
    models,
    runtime,
    config,
    login,
    accounts,
    audit,
    now = Date.now,
    // createGatewaySession options (a clock for tests); team members use them too.
    sessionCreate,
  }) {
    Object.assign(this, { store, models, runtime, config, login, accounts, audit, now });
    this.sessionCreate = sessionCreate;
    this.shellChanges = new ShellChanges(this, { now });
    config.onApplied = (id) => this.shellChanges.applied(id);
    // Its routines record a changed model account too (native-routines.js).
    config.onReapplied = (id) => {
      followLead(this, id);
      this.routines?.adoptAccounts(store.getAssistant(id)).catch(() => {});
    };
    this.allowlist = new ExecAllowlist(this);
    this.skills = new AgentSkills({ store, runtime });
    this.sessionFailures = new Map();
    this.ledger = new RequestLedger(store.db);
    this.queued = new QueuedMessages(store.db, now);
    this.attachments = new AgentAttachments({ store, models, config });
    // Copies a restart left half-written are removed before any quota counts them.
    void this.attachments.videos.sweepAll().catch(() => {});
    // Files agents hand the owner; the graph adds the Telegram channels.
    this.shares = new AgentShares({ assistants: this });
    this.generatedImages = new GeneratedImages(this);
    this.markOutstandingUnknown();
    // The previous process's Gateway can no longer confirm a lost send.
    this.ledger.forgetUnconfirmed();
    this.events = new AssistantEvents();
    this.agentGroups = new AgentGroups(store);
    // Each person's own order of her agent list (agent-order.js).
    this.agentOrder = new AgentOrder(store);
    this.chatStreams = new ChatStreams();
    // What each running turn is doing, for its chat (run-steps.js).
    this.runSteps = new RunSteps({ now: () => this.now() });
    this.suggestions = new ChatSuggestions(this);
    // The open chats' live feeds (conversation-feeds.js).
    this.feeds = conversationFeeds(this);
    // Several chats per agent, each its own native session (agent-chats.js).
    this.chats = new AgentChats(this);
    // A long chat's hint: summarise now, or hide it (long-chats.js).
    this.longChats = new LongChats(this);
    this.gatewayEvents = new GatewayEventHub();
    // A skill folder changed (one may now shadow an assigned skill), or a Gateway
    // started from a compile that could not ask it: re-apply agents with skills.
    const reapplySkills = () =>
      this.skills.changed(() => this.admit(() => this.skills.reapply(this.config)));
    this.gatewayEvents.on("skills.changed", reapplySkills);
    // The write guard admits OpenClaw's memory flush of an owner run (team-bridge.js).
    this.memoryFlushes = new MemoryFlushes({ now });
    this.memoryNotes = new MemoryNotes(store.db, now);
    // A memory step saved only what the write guard admitted (memory-step.js).
    this.memoryStepWrites = new MemoryStepWrites();
    this.gatewayEvents.on("agent", (payload) => this.memoryFlushes.observe(payload));
    // OpenClaw's run after a background command keeps a work goal waiting.
    this.completionRuns = new CompletionRuns({ now });
    this.gatewayEvents.on("agent", (payload) => this.completionRuns.observe(payload));
    // The chat says when a run summarises its conversation (compactions.js).
    this.compactions = watchCompactions(this, { now });
    this.gatewayEvents.onReady(reapplySkills);
    this.locks = new Map();
    this.closed = false;
    this.onStatus = runtimeStatusHandler(this);
    this.unsubscribeStatus = hostOf(runtime).subscribe(this.onStatus);
    // Hermes agents' own sets: their status, and their run events once each.
    const chat = chatEventListener(this);
    this.unfollowOwn = followOwnProcesses(this, (e) => {
      chat(e);
      this.gatewayEvents.deliver(e);
    });
    this.bindGateway();
    this.poll = setInterval(() => this.pollReconcile(), 2000);
    this.poll.unref();
  }
  pollReconcile() {
    this.shellChanges.retry().catch(() => {});
    // Shared files past their 90 days go (at most hourly, agent-share-store.js).
    if (!this.maintenance && !this.recovering)
      this.attachments.shared.sweep().catch(() => {});
    queuedDispatch.pollQueued(this);
    // A turn silent for long while it waits for the model ends (run-stall-guard.js).
    void guardStalledRuns(this);
    const now = this.now();
    if (
      this.ledger.unresolved().length ||
      [...this.sessionFailures.values()].some((f) => f.retryAt <= now)
    )
      this.reconcile({ full: false }).catch(() => {});
  }
  markOutstandingUnknown() {
    for (const attempt of this.ledger.pending()) {
      if (["pending", "accepted", "running"].includes(attempt.state))
        this.ledger.transition(attempt.id, "uncertain");
    }
  }
  bindGateway() {
    this.memoryFlushes.clear();
    this.completionRuns.clear();
    this.compactions?.clear();
    this.bindEvents();
    this.gatewayEvents.bind(runtimeFor(null, this.runtime).events);
  }
  bindEvents() {
    bindChatEvents(this);
  }
  list() {
    assertWired(this);
    // The agents page shows the ChatGPT model lists; stale ones load in the background.
    this.accounts?.ensureModels?.();
    const teamData = this.teams?.list();
    // A user's own agent says whether the owner may read its content (her opt-in), so
    // his settings show it read-only or explain why not (owner-privacy.js).
    // The owner's list: users' chats show only under their opt-in, and only from its
    // since (owner-privacy.js); agents the Gateway refused say so, and their chats.
    // One being deleted is listed apart, as a pending delete (agent-lifecycle.js).
    const live = listedAgents(this.store);
    const { assistants, conversations } = withAdmission(this, {
      assistants: live.assistants
        .map((a) => this.withMcp(a))
        .map((a) =>
          a.userAccess?.mode === "own"
            ? { ...a, ownerReads: this.privacy?.agentContent?.(a) ?? true }
            : a,
        ),
      conversations: live.conversations
        .map((c) => (this.privacy?.view ? this.privacy.view(c) : c))
        .filter(Boolean),
    });
    return {
      ...(teamData && {
        ...pick(teamData, ["teams", "members", "requests", "groups", "policies"]),
        teamSettings: teamData.settings,
      }),
      assistants,
      conversations,
      deletions: live.deletions,
      agentGroups: this.agentGroups.list(),
      agentOrder: this.agentOrder.of(OWNER_ORDER),
      models: this.models.listCapabilities(),
      activity: assistantActivity({
        assistants,
        conversations,
        latest: this.ledger.latestByConversation(),
        // A user's approvals are hers: they never count in the owner's activity.
        awaiting:
          this.workflows?.store?.awaitingCounts(Date.now(), (action) =>
            ownerApproval(action, this.store),
          ) ?? {},
        asking: this.questions?.ownerAsking(),
        teams: teamData?.teams ?? [],
        members: teamData?.members ?? [],
      }),
    };
  }
  create(body, options) {
    return createAgent(this, body, options);
  }
  async templateOrigin(template) {
    if (
      !template ||
      typeof template !== "object" ||
      Array.isArray(template) ||
      Object.keys(template).some((k) => !["id", "revision"].includes(k)) ||
      typeof template.revision !== "string"
    )
      throw assistantProblem("invalid");
    if (!this.templates) throw templateProblem("templateUnavailable", 503);
    const t = await this.templates.template(template);
    if (t.scan.verdict === "block") throw templateProblem("templateBlocked", 422);
    return templateRecord(t);
  }
  /** The profile with its bound MCP server ids and its runtime (runtime-for.js). */
  withMcp(profile) {
    const decorated = learningView(
      withRuntime(this.shellChanges.decorate(profile), this.runtime),
      { senderFacing: !!this.telegramSenders?.connected(profile.id) },
    );
    // Its own Telegram bot serves other people: options locked for it say so.
    if (this.telegramSenders?.connected(profile.id)) decorated.ownChannelBot = true;
    // The badge while the agent's own browser runs (agent-browsers.js).
    if (this.browsers?.isRunning(profile.id)) decorated.browserRunning = true;
    return this.mcp ? this.mcp.decorate(decorated) : decorated;
  }
  /** The decorated profile, flagged `pending` while the Gateway lags behind. */
  withPending(profile, pending) {
    const decorated = this.withMcp(profile);
    return pending ? { ...decorated, pending: true } : decorated;
  }
  /**
   * `confirmed` is the owner's consent to restart the Gateway when the change needs
   * global web tool sections the running Gateway was not started with. `mcpServers`
   * (server ids) replaces the agent's MCP bindings; adding a stdio server needs
   * `confirmStdio: true`. `outcome.stdioAdded` reports whether the change bound a new
   * stdio server. Raising the `shell` level needs `confirmShell: true`, to "review" also
   * `confirmReview: true`, to "full" also `confirmFull: true`; lowering needs none and
   * applies even while the agent works
   * (shell-changes.js).
   */
  // `queue: false` (a user's own switch) refuses a change that needs a restart.
  async update(id, input, revision, { confirmed, outcome = {}, queue = true } = {}) {
    const { freshChats: _fresh, ...given } = input || {};
    const { mcpServers, confirmStdio, followLead, ...rest } = given;
    const { confirmShell, confirmReview, confirmFull, ...body } = rest;
    const binds = mcpServers !== undefined;
    let shell = null,
      patch = body;
    const restart = await this.admit(async () => {
      const changes = validateDefinition(body, true);
      if (binds && !this.mcp) throw assistantProblem("invalid");
      const current = this.store.getAssistant(id);
      if (current.revision !== revision) throw assistantProblem("conflict", 409);
      refuseLockedSettings(current, changes);
      refuseEveryCommand(this.runtime, current, changes, this.accounts);
      // A form sends every field; only the ones that differ are a change, so an
      // unchanged name or model never holds back lowering the shell level.
      patch = withoutUnchanged(body, changes, current);
      // Options of the agent's runtime, checked by that runtime against the model it
      // will run on (runtimes/runtime-options.js).
      if ("runtimeOptions" in patch)
        patch = {
          ...patch,
          runtimeOptions: validateRuntimeOptions(
            { ...current, ...(changes.model && { model: changes.model }) },
            changes.runtimeOptions,
            // An agent with its own bot for other people keeps no memory wiki.
            { models: this.models, senderFacing: !!this.telegramSenders?.connected(id) },
          ),
        };
      // A temporary member follows its lead's model until it is given one: picking
      // one, even the lead's current one, makes it its own; `followLead` undoes that.
      if (
        followLead !== undefined &&
        (followLead !== true || !temporaryMember(current) || "model" in body)
      )
        throw assistantProblem("invalid");
      if (changes.model && temporaryMember(current) && !current.ownModel)
        patch = { ...patch, model: changes.model };
      // Refuses an ineligible agent or a missing confirmation before any change.
      shell = shellChange(current, patch, { confirmShell, confirmReview, confirmFull });
      // People on the agent's own Telegram bot must never reach host commands.
      if (shell?.raised && this.telegramSenders?.connected(id))
        throw assistantProblem("telegramSendersShell", 409);
      // Only lowering the shell level: it must stop new commands at once, so a
      // running turn does not hold it back.
      const lowersOnly =
        shell &&
        !shell.raised &&
        !binds &&
        Object.keys(patch).every((k) => k === "shell");
      const member = this.teams?.store.find(id);
      // A working member, or any turn of the agent under way (model-switch.js).
      const active =
        !lowersOnly &&
        ((member?.kind === "member" && this.teams.store.activeMember(member)) ||
          agentTurnPending(this, id));
      if (active) throw assistantProblem("active", 409);
      if (patch.model) await checkModel(this.models, patch.model);
      // Check-ins need memory, and so does a permanent agent while dreaming is on;
      // refused before any change. Check-ins run in the main chat, which the job
      // opens when the agent has none yet.
      const dreaming = this.dreaming?.holds(current);
      const memoryKey = memoryRequirement(current, patch, { dreaming });
      if (memoryKey) throw assistantProblem(memoryKey, 409);
      const plan = planSwitch(this, current, { ...current, ...patch }, input);
      // Refuses ineligible agents and unconfirmed stdio servers before any change.
      if (binds)
        outcome.stdioAdded = this.mcp.checkBindings(current, mcpServers, confirmStdio);
      // Bundled and catalog skills the Gateway reports; refused before any change.
      if (patch.skills) await this.skills.check(current, changes.skills);
      // A change of what a used capability compiles (web-tools-changes.js), or runtime
      // options that need a plugin the running Gateway did not load.
      const webRestart =
        (!!patch.capabilities || "browserVisible" in patch) &&
        !!this.webTools?.differs({ profiles: this.webTools.profilesWith(id, patch) });
      const optionsRestart =
        "runtimeOptions" in patch &&
        !!this.webTools?.optionsDiffer(this.webTools.profilesWith(id, patch), current);
      const restart = webRestart || optionsRestart;
      const disableReminders =
        !!current.capabilities?.reminders && patch.capabilities?.reminders === false;
      // In the app it is saved now and the restart waits until nothing is busy
      // (pending-restart.js); otherwise nothing changes without the confirmation.
      const queued = restart && queue && !!this.webTools.pending;
      if (restart && !queued) {
        this.webTools.confirm(
          confirmed,
          webRestart ? undefined : "runtimeOptionsRestartRequired",
        );
        // Reminders are switched off inside the restart, once no blocker can refuse.
        return { restart, disableReminders, plan };
      }
      if (disableReminders) await this.reminders?.disable(id);
      const record = this.store.updateAssistant(id, patch, revision, { followLead });
      auditProactivity(this.audit, id, proactivityChange(current, patch));
      const swapped = await swapNow(this, plan);
      let pending = false;
      if (binds) {
        this.mcp.setBindings(id, mcpServers);
        // Patches the Gateway's MCP sections and re-applies agents whose globs changed.
        // The save is stored: a failed live apply stays pending instead of an error.
        pending = await this.mcp.applySaved();
      }
      // Saved first, so a request arriving now is denied (exec-approvals.js). A
      // failed live apply stays pending and is retried; never reported as live.
      if (shell) pending = (await this.shellChanges.settle(id, shell)) || pending;
      else if (recompiles(patch) && runtimeAccepts(this.runtime, current))
        await this.config.apply(id);
      pending = (await this.syncHeartbeat(id, patch)) || pending;
      if (queued) this.webTools.queue(webRestart ? "webTools" : "runtimeOptions");
      this.changed();
      return { record, pending, plan, swapped };
    });
    let { plan, swapped } = restart;
    if (!restart.restart)
      return switched(
        this,
        plan,
        swapped,
        this.withPending(restart.record, restart.pending),
      );
    // Maintenance drains the admission lock, so the restart runs outside admit() and
    // the decision above may be stale by now. A save that slipped in between fails
    // the revision check in updateAssistant after the restart, which is harmless:
    // the Gateway then simply runs with the current state.
    // The restarted Gateway compiles the new bindings at its start.
    const before = this.store.getAssistant(id);
    const record = await this.webTools.restart(
      () => {
        const saved = this.store.updateAssistant(id, patch, revision, { followLead });
        auditProactivity(this.audit, id, proactivityChange(before, patch));
        if (binds) this.mcp.setBindings(id, mcpServers);
        return saved;
      },
      {
        beforeChange: restart.disableReminders
          ? () => this.reminders?.disable(id)
          : undefined,
      },
    );
    // The restarted Gateway's ready reconciles check-ins; this save repeats it.
    await this.admit(() => this.syncHeartbeat(id, patch)).catch(() => {});
    swapped = await swapNow(this, plan, { admit: true });
    if (!shell) {
      if (runtimeAccepts(this.runtime, before)) await this.config.apply(id);
      return switched(this, plan, swapped, this.withMcp(record));
    }
    // The restarted Gateway compiled the level; the apply confirms it.
    const settled = await this.shellChanges.settle(id, shell);
    return switched(this, plan, swapped, this.withPending(record, settled));
  }
  /**
   * Converges the agent's check-in job after a saved heartbeat or capability change
   * (memory decides its tools; switching reminders off pauses all its jobs). True
   * when it could not run now; the next Gateway ready repeats it.
   */
  async syncHeartbeat(id, patch) {
    const heartbeats = this.reminders?.heartbeats;
    if (!heartbeats || !(patch.heartbeat || patch.capabilities)) return false;
    try {
      await heartbeats.sync(id);
      return false;
    } catch {
      return true;
    }
  }
  admit(operation) {
    // A maintenance window may hold admission while its stop drains turns whose tool
    // calls would wait here for it (offline-commands.js): refused at once instead.
    if (this.offlineCommands?.windowOpen)
      return Promise.reject(assistantProblem("unavailable", 503));
    return this.serialize("admission", () => {
      if (this.closed || this.recovering || this.maintenance)
        throw assistantProblem("unavailable", 503);
      return operation();
    });
  }
  logoutAccount(accounts, id) {
    return logoutAccount(this, accounts, id);
  }
  // Refuses while the runtime of `agent` takes no changes (runtime-for.js runtimeAccepts).
  requireReady(agent = null) {
    if (this.closed || this.recovering || !runtimeAccepts(this.runtime, agent))
      throw assistantProblem("unavailable", 503);
  }
  /**
   * Announces a change to the list (`change` event). A change of one conversation
   * names it, so only that chat's live feed reads its history again; without one,
   * every live feed does.
   */
  // `feeds: false`: only agent actions changed, whose writes already re-read the
  // feeds of their agents (AssistantWorkflows.written).
  changed({ conversationId, feeds = true } = {}) {
    if (feeds && conversationId) this.feeds?.invalidate(conversationId);
    else if (feeds) this.feeds?.invalidateAll();
    // Names the changed chat for listeners that follow one chat; the lists (the
    // owner's agent.list, a user's me.* topics) read again on the `change` below,
    // which names a chat-only change so agent-level listeners can skip it.
    if (conversationId) this.events.emit("conversation", conversationId);
    const chat = conversationId ? { conversationId } : {};
    this.events.publish({ type: "change", ...chat });
  }
  serialize(key, operation) {
    const job = (this.locks.get(key) || Promise.resolve())
      .catch(() => {})
      .then(operation);
    this.locks.set(key, job);
    job
      .finally(() => {
        if (this.locks.get(key) === job) this.locks.delete(key);
      })
      .catch(() => {});
    return job;
  }
  /** The person's main chat with the agent: the owner's, or with `userId` a user's. */
  openConversation(assistantId, { userId = null } = {}) {
    assertWired(this);
    return this.admit(() => this.mainConversation(assistantId, { userId }));
  }
  /**
   * The agent's main chat of one person (conversation-open.js), created on first use.
   * Telegram pairing, reminders, routines and check-ins all use it. Callers hold
   * admission (openConversation takes it). `turn: false` opens it for scheduled
   * work only, which need not wait for a member's team task to end.
   */
  mainConversation(assistantId, { turn = true, userId = null } = {}) {
    return openMainConversation(this, assistantId, { turn, userId });
  }
  send(conversationId, input, trustedContext = { kind: "owner" }) {
    assertWired(this);
    // `/new` and `/name` are AgentPier's own (chat-commands.js).
    if (isChatCommand(input, trustedContext))
      return chatCommand(this, conversationId, input, trustedContext);
    return orderedTurn(
      this,
      conversationId,
      () => awaitWriteGuard(this, conversationId, input, trustedContext),
      () =>
        this.admit(() => sendTurn(this, conversationId, input, trustedContext)).then(
          ({ readOnly, ...result }) => {
            noteReadOnlyTurn(this, conversationId, trustedContext, {
              readOnly,
              ...result,
            });
            return result;
          },
        ),
    );
  }
  /** The owner's message for when the agent is done (queued-dispatch.js). */
  queue(conversationId, input, origin = null) {
    assertWired(this);
    return queuedDispatch.queueMessage(this, conversationId, input, origin);
  }
  takeBackQueued(conversationId) {
    return queuedDispatch.takeBackQueued(this, conversationId);
  }
  history(id, options) {
    return conversationHistory(this, id, options);
  }
  /** One message read on its own, beyond the history page's 8000 characters. */
  message(id, messageId, options) {
    return conversationMessage(this, id, messageId, options);
  }
  async cancel(id) {
    const attempt = this.ledger.getAttempt(id);
    const conversation = this.store.getConversation(
      this.ledger.getRequest(attempt.requestId).conversationId,
    );
    this.requireReady(this.store.getAssistant(conversation.assistantId));
    await runtimeForSession(conversation.runtimeSessionKey, this.runtime).sessions.abort({
      key: conversation.runtimeSessionKey,
      runId: attempt.runtimeRunId || attempt.id,
    });
    await this.reconcile();
    return this.ledger.getAttempt(id);
  }
  /** Lets an uncertain or interrupted attempt be delivered again (attempt-recovery.js). */
  recover(id, input) {
    return recoverAttempt(this, id, input);
  }
  /** Settles users' unknown turns before the owner's maintenance (attempt-recovery.js). */
  settleUserTurns() {
    return settleUserTurns(this);
  }
  /** A user's review of her own unknown turn, without a Gateway restart. */
  acknowledge(id, input) {
    return acknowledgeAttempt(this, id, input);
  }
  /** Reconciles the chats with the Gateway (chat-reconcile.js). */
  reconcile(options) {
    return reconcileChats(this, options);
  }
  async close() {
    this.closed = true;
    clearInterval(this.poll);
    this.pendingRestart?.close();
    clearTimeout(this.skills.timer);
    this.longChats.close();
    this.liveView?.close();
    this.browsers?.close();
    this.unsubscribe?.();
    this.chatStreams.clear();
    this.feeds.close();
    this.gatewayEvents.unsubscribe?.();
    this.unsubscribeStatus();
    this.unfollowOwn();
    await this.workflows?.close();
    await this.teams?.close();
    await this.login?.close();
    await this.runtime.close();
    for (const hosts of agentHostSets(this.runtime)) await hosts.close();
    await this.reminders?.close();
    await Promise.allSettled([...this.locks.values(), this.reconciling].filter(Boolean));
    this.markOutstandingUnknown();
    this.events.close();
    this.store.close();
  }
}
