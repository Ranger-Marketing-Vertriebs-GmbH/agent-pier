import { ChannelOutbox } from "./channel-outbox.js";
import { TelegramOutbox } from "./telegram-outbox.js";
import { TelegramTeamActions } from "./telegram-team-actions.js";
import { TelegramFeedback } from "./telegram-feedback.js";
import { TelegramDelivery } from "./telegram-delivery.js";
import { TelegramFollowUps } from "./telegram-follow-ups.js";
import { SpeechService } from "../speech/speech-service.js";
import { ChannelLedger, reviewStates } from "./channel-ledger.js";
import { TelegramIngress } from "./telegram-ingress.js";
import { ChannelStore, channelLanguage } from "./channel-store.js";
import { TelegramClient, channelError, telegramApiRoot } from "./telegram-client.js";
import { assistantProblem } from "../assistants/assistant-validation.js";
import { telegramMessages } from "./telegram-messages.js";
import { NativeTelegramStore } from "./native-telegram-store.js";
import { leadRequestWork } from "./telegram-lead-requests.js";
// The vault access for a bot token's ref; a vault that cannot serve it (no forwarder)
// is an unavailable Telegram, without the cause's socket path.
function vaultAccess(tokens, ref) {
  try {
    return tokens.access(ref);
  } catch {
    throw channelError("TELEGRAM_UNAVAILABLE");
  }
}
export class ChannelService {
  constructor({
    dataDir,
    assistants,
    speech,
    // Where bot tokens live (token-backend.js); the store's file backend by default.
    tokens,
    apiRoot = telegramApiRoot,
    // A bot token, or `{ ref }` for one in the vault (ChannelStore#secret).
    clientFactory = (credential) =>
      new TelegramClient(
        typeof credential === "string"
          ? { token: credential, apiRoot }
          : { access: vaultAccess(this.store.tokens, credential.ref), apiRoot },
      ),
    now = Date.now,
    maxVoiceSeconds = 600,
  }) {
    Object.assign(this, { assistants, speech, clientFactory, now });
    this.store = new ChannelStore({ dataDir, tokens, apiRoot });
    // The agents' own bots for other people (telegram-senders.js) share this database,
    // so a bot id serves either the owner's AgentPier bot or one agent, never both.
    this.nativeBots = new NativeTelegramStore({
      db: this.store.db,
      root: this.store.root,
      tokens: () => this.store.tokens,
      apiRoot,
    });
    this.ledger = new ChannelLedger(this.store.db, { maxVoiceSeconds });
    this.outbox = new ChannelOutbox(this.store.db, {
      link: (channelId, path) => this.link(channelId, path),
    });
    // Every write the channel list shows reaches `onChange(assistantId)` (its live
    // topics), with the agent of the written channel when it is known.
    this.onChange = null;
    this.store.onWrite =
      this.ledger.onWrite =
      this.outbox.onWrite =
        (channelId) => this.written(channelId);
    this.teamOutbox = new TelegramOutbox(this);
    this.teamActions = new TelegramTeamActions(this);
    this.speechService = new SpeechService({ connections: speech });
    this.ingress = new TelegramIngress(this);
    this.delivery = new TelegramDelivery(this);
    // Replies of runs AgentPier did not start, for the paired chat (telegram-follow-ups.js).
    this.followUps = new TelegramFollowUps(this);
    assistants.gatewayEvents?.on("agent", (payload) => {
      if (!this.closed) this.followUps.observe(payload);
    });
    this.feedback = new TelegramFeedback(this);
    this.feedbackWorkers = new Map();
    this.pollers = new Map();
    this.workers = new Map();
    this.validated = new Map();
    this.queue = Promise.resolve();
    this.closed = false;
  }
  serialize(operation) {
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        if (this.closed) throw assistantProblem("unavailable", 503);
        this.mutating = true;
        try {
          return await operation();
        } finally {
          this.mutating = false;
        }
      });
    this.queue = task;
    return task;
  }
  // Absolute AgentPier link for a notice, or null without a configured address.
  link(channelId, path) {
    const channel = this.store.get(channelId);
    return channel.appUrl
      ? {
          url: `${channel.appUrl}${path}`,
          label: telegramMessages(channel).telegramOpenInAgentPier,
        }
      : null;
  }
  chatPath(channel) {
    return `/agents/${encodeURIComponent(channel.assistantId)}/chats/${encodeURIComponent(channel.conversationId)}`;
  }
  /**
   * One durable notice per key to the paired chat, linking to the channel's
   * conversation. An existing notice is reused, so a later language or address
   * change can never conflict with the stored fingerprint.
   */
  notice(channel, { key, kind, text }) {
    return (
      this.outbox.all(channel.id).find((e) => e.key === key) ||
      this.outbox.enqueue({
        key,
        source: { channelId: channel.id, chatId: channel.chatId, userId: channel.userId },
        kind,
        text,
        path: this.chatPath(channel),
        localized: true,
      })
    );
  }
  /**
   * Whether a message of the paired chat replied to an agent's escalated session
   * prompt (coding-sessions/session-escalations.js): such a reply is answered or
   * refused there and never reaches the model.
   */
  async escalationReply(channel, message) {
    const sessions = this.assistants.workflows?.sessions;
    if (!sessions || !Number.isSafeInteger(message?.reply_to_message?.message_id))
      return false;
    return (await sessions.answerEscalationText(channel, message)) === true;
  }
  /**
   * The agent's check-ins send to its paired chat as an extra: pairing, re-pairing,
   * disabling and disconnecting move or stop that extra at once, never the job
   * (native-heartbeats.js). Not awaited: it takes the assistants' admission, which a
   * channel operation may hold.
   */
  channelChanged(id) {
    const { heartbeats, routines } = this.assistants.reminders || {};
    if (!heartbeats && !routines) return;
    const { assistantId } = this.store.get(id);
    this.heartbeatSync = Promise.resolve()
      .then(() => heartbeats?.resync(assistantId))
      .catch(() => {});
    // Routines commit into the agent's main chat; a resync keeps their jobs on it.
    this.routineSync = Promise.resolve()
      .then(() => routines?.resync(assistantId))
      .catch(() => {});
  }
  /**
   * Something the channel list shows changed, of `channelId` when known; a failing
   * listener is logged.
   */
  written(channelId) {
    let assistantId;
    try {
      if (channelId) assistantId = this.store.record(channelId).assistantId;
    } catch {
      // A deleted or unknown channel: every agent's topics read again.
    }
    try {
      this.onChange?.(assistantId);
    } catch {
      console.error("AgentPier could not report a Telegram channel change.");
    }
  }
  list() {
    return {
      channels: this.store.list().map((c) => ({
        ...c,
        // Where its bot token is kept (StorageMark), in vault mode only.
        ...this.store.tokenStorage(c.id),
        notificationDiagnostic: this.teamOutbox.diagnostic(c.id),
        inputs: this.ledger.public(c.id),
        notifications: this.outbox.public(c.id),
      })),
    };
  }
  /** Hands an entered bot token to the token backend: its ref, or null to keep it. */
  putToken(token) {
    return this.store.tokens.put(this.store.telegramBinding(), token);
  }
  /** Removes a token from the vault, best effort: a leftover record is harmless. */
  async dropToken(ref) {
    if (!ref) return;
    try {
      await this.store.tokens.remove(ref);
    } catch {
      // The reconciliation removes records no channel names.
    }
  }
  /** The bot a token belongs to, as Telegram names it. */
  identify(token) {
    return this.clientFactory(token).identity();
  }
  /**
   * Refuses a bot that another channel or an agent's bot for other people already
   * uses (409), so a replacement is checked before the old bot is forgotten.
   */
  requireFreeBot(botId, exceptId) {
    if (this.nativeBots.usesBot(botId)) throw assistantProblem("telegramBotInUse", 409);
    if (this.store.list().some((c) => c.botId === String(botId) && c.id !== exceptId))
      throw assistantProblem("conflict", 409);
  }
  /** A bot for the agent's main chat: the owner's, or with `userId` that user's own. */
  create(input, { userId = null } = {}) {
    return this.serialize(async () => {
      if (
        !input ||
        Object.keys(input).some(
          (k) => !["assistantId", "token", "appUrl", "language"].includes(k),
        )
      )
        throw assistantProblem("invalid");
      channelLanguage(input.language);
      this.assistants.store.getAssistant(input.assistantId);
      const identity = await this.clientFactory(input.token).identity();
      if (this.nativeBots.usesBot(identity.id))
        throw assistantProblem("telegramBotInUse", 409);
      const conversation = await this.assistants.openConversation(input.assistantId, {
        userId,
      });
      const vaultRef = await this.putToken(input.token);
      let channel;
      try {
        channel = this.store.create({
          assistantId: input.assistantId,
          conversationId: conversation.id,
          botId: identity.id,
          username: identity.username,
          token: input.token,
          vaultRef,
          appUrl: input.appUrl ?? null,
          language: input.language,
        });
      } catch (error) {
        await this.dropToken(vaultRef);
        throw error;
      }
      this.assistants.changed();
      this.channelChanged(channel.id);
      return channel;
    });
  }
  update(id, input) {
    return this.serialize(async () => {
      const { revision, ...patch } = input || {};
      // The AgentPier address and notice language only affect notices enqueued
      // later, so changing them must not abort in-flight deliveries.
      const keys = Object.keys(patch);
      if (!keys.length || !keys.every((k) => ["appUrl", "language"].includes(k)))
        await this.stopChannel(id);
      let result;
      if (Object.keys(patch).length === 1 && typeof patch.token === "string") {
        const current = this.store.requireRevision(id, revision);
        const identity = await this.clientFactory(patch.token).identity();
        if (String(identity.id) !== current.botId)
          throw assistantProblem("conflict", 409);
        const old = this.store.marker(id);
        const vaultRef = await this.putToken(patch.token);
        try {
          result = this.store.rotate(id, patch.token, revision, { vaultRef });
        } catch (error) {
          await this.dropToken(vaultRef);
          throw error;
        }
        await this.dropToken(old);
      } else result = this.store.update(id, patch, revision);
      this.assistants.changed();
      this.channelChanged(id);
      return result;
    });
  }
  pair(id, revision, appUrl, language) {
    return this.serialize(async () => {
      await this.stopChannel(id);
      if (
        this.ledger.active(id).length ||
        this.outbox.pending(id).length ||
        this.hasTeamWork(id)
      )
        throw assistantProblem("active", 409);
      const result = this.store.pairing(id, revision, appUrl, language);
      this.assistants.changed();
      this.channelChanged(id);
      return result;
    });
  }
  disconnect(id, revision) {
    return this.serialize(async () => {
      await this.stopChannel(id);
      if (this.outbox.pending(id).length || this.hasTeamWork(id))
        throw assistantProblem("active", 409);
      const old = this.store.marker(id);
      const result = this.store.disconnect(id, revision);
      await this.dropToken(old);
      this.assistants.changed();
      this.channelChanged(id);
      return result;
    });
  }
  /**
   * Removes a user's channel for good when she is deleted or leaves the agent
   * (user-release.js). Its check-ins and routines move back to the plain chat.
   */
  forget(id) {
    return this.serialize(async () => {
      const { assistantId } = this.store.get(id);
      await this.stopChannel(id);
      const old = this.store.marker(id);
      this.store.remove(id);
      await this.dropToken(old);
      this.assistants.changed();
      const { heartbeats, routines } = this.assistants.reminders || {};
      this.heartbeatSync = Promise.resolve()
        .then(() => heartbeats?.resync(assistantId))
        .catch(() => {});
      this.routineSync = Promise.resolve()
        .then(() => routines?.resync(assistantId))
        .catch(() => {});
    });
  }
  recoverInput(channelId, inputId, action) {
    return this.serialize(async () => {
      await this.stopChannel(channelId);
      const entry = this.ledger.get(inputId);
      if (entry.channelId !== channelId) throw assistantProblem("notFound", 404);
      if (action === "retry" && entry.state === "transcription_failed")
        this.ledger.patch(inputId, { state: "voice_pending", diagnostic: null });
      else if (action === "retry" && entry.state === "delivery_failed" && entry.parts)
        this.ledger.patch(inputId, {
          state: "outbound",
          diagnostic: null,
          nextDeliveryAt: 0,
        });
      else if (
        action === "review" &&
        [
          "delivery_uncertain",
          "delivery_failed",
          "transcription_failed",
          "reply_unavailable",
          "model_reviewed",
          "model_uncertain",
        ].includes(entry.state)
      ) {
        if (
          entry.state === "model_uncertain" &&
          !this.assistants.ledger.getAttempt(entry.attemptId).reviewedAt
        )
          throw assistantProblem("active", 409);
        this.ledger.patch(inputId, { state: "reviewed" });
      } else throw assistantProblem("invalid");
      this.assistants.changed();
      return this.ledger.public(channelId);
    });
  }
  /**
   * Closes an open input for a runtime update the owner confirmed
   * (runtime-update-resolution.js); nothing is sent or handed to the agent again. An
   * input the review action accepts goes through it ("Acknowledge without resending");
   * any other open input is closed as reviewed with RUNTIME_UPDATE_CLOSED. An input
   * whose agent turn is still unresolved stays open. Returns whether it closed.
   */
  async closeForUpdate(channelId, inputId) {
    const entry = this.ledger.get(inputId);
    if (entry.channelId !== channelId) throw assistantProblem("notFound", 404);
    if (!this.ledger.active(channelId).some((e) => e.id === inputId)) return true;
    const attempt = entry.attemptId
      ? this.assistants.ledger.getAttempt(entry.attemptId)
      : null;
    const settled =
      !attempt ||
      ["completed", "failed", "cancelled"].includes(attempt.state) ||
      attempt.reviewedAt;
    if (!settled) return false;
    if (
      reviewStates.includes(entry.state) ||
      (entry.state === "model_uncertain" && attempt?.reviewedAt)
    ) {
      await this.recoverInput(channelId, inputId, "review");
      return true;
    }
    return this.serialize(async () => {
      await this.stopChannel(channelId);
      const current = this.ledger.get(inputId);
      if (current.state !== entry.state) return false;
      this.ledger.patch(inputId, {
        state: "reviewed",
        diagnostic: "RUNTIME_UPDATE_CLOSED",
      });
      this.assistants.changed({ conversationId: current.conversationId });
      return true;
    });
  }
  /** Closes a pending notice for a runtime update, like closeForUpdate: never sent. */
  async closeNoticeForUpdate(channelId, id) {
    const entry = this.outbox.get(id);
    if (entry.channelId !== channelId) throw assistantProblem("notFound", 404);
    if (["delivered", "reviewed"].includes(entry.state)) return true;
    if (["delivery_uncertain", "delivery_failed"].includes(entry.state)) {
      await this.recoverNotification(channelId, id, "review");
      return true;
    }
    return this.serialize(async () => {
      await this.stopChannel(channelId);
      this.outbox.transition(id, entry.state, {
        state: "reviewed",
        diagnostic: "RUNTIME_UPDATE_CLOSED",
      });
      this.assistants.changed();
      return true;
    });
  }
  hasTeamWork(id) {
    return (
      leadRequestWork(this.teamOutbox, id) ||
      this.assistants.teams?.store
        .list()
        .some(
          (t) =>
            t.origin?.channelId === id &&
            (!["completed", "failed", "cancelled", "declined"].includes(t.phase) ||
              (t.resultBatch && !this.teamOutbox.transferred(`result:${t.id}`))),
        ) ||
      false
    );
  }
  recoverNotification(channelId, id, action) {
    return this.serialize(async () => {
      await this.stopChannel(channelId);
      const entry = this.outbox.get(id);
      if (entry.channelId !== channelId) throw assistantProblem("notFound", 404);
      if (
        action === "review" &&
        ["delivery_uncertain", "delivery_failed"].includes(entry.state)
      )
        this.outbox.transition(id, entry.state, { state: "reviewed" });
      else if (
        action === "retry" &&
        entry.state === "delivery_failed" &&
        entry.diagnostic !== "CHANNEL_DESTINATION_CHANGED"
      )
        this.outbox.transition(id, entry.state, {
          state: "outbound",
          diagnostic: null,
          nextDeliveryAt: 0,
        });
      else throw assistantProblem("invalid");
      this.assistants.changed();
      return this.outbox.public(channelId);
    });
  }
  async stopChannel(id) {
    this.pollers.get(id)?.controller.abort();
    this.workers.get(id)?.controller.abort();
    this.feedbackWorkers.get(id)?.controller.abort();
    await Promise.allSettled(
      [
        this.pollers.get(id)?.task,
        this.workers.get(id)?.task,
        this.feedbackWorkers.get(id)?.task,
      ].filter(Boolean),
    );
    this.validated.delete(id);
  }
  start() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
    this.tick();
  }
  tick() {
    if (this.closed || this.mutating || this.paused || this.assistants.maintenance)
      return;
    const records = this.store.list();
    const offset = (this.cursor || 0) % Math.max(records.length, 1);
    this.cursor = offset + 1;
    for (const channel of [...records.slice(offset), ...records.slice(0, offset)]) {
      const token = this.store.secret(channel.id);
      if (!token || (!channel.enabled && !(channel.pairingExpiresAt > Date.now())))
        continue;
      // What the validation remembers: the token, or the ref of one in the vault.
      const validates = typeof token === "string" ? token : token.ref;
      if (
        !this.pollers.has(channel.id) &&
        this.pollers.size < 8 &&
        !(channel.pollAfter > Date.now())
      ) {
        const controller = new AbortController();
        const task = (async () => {
          if (this.validated.get(channel.id) !== validates) {
            try {
              await this.clientFactory(token).identity(controller.signal);
            } catch (error) {
              if (!controller.signal.aborted && !this.closed)
                this.ingress.failed(channel.id, error);
              return;
            }
            if (controller.signal.aborted || this.closed) return;
            this.validated.set(channel.id, validates);
          }
          await this.ingress.poll(channel.id, controller.signal);
        })()
          .catch(() => {})
          .finally(() => this.pollers.delete(channel.id));
        this.pollers.set(channel.id, { controller, task });
      }
      if (!this.feedbackWorkers.has(channel.id) && this.feedbackWorkers.size < 8) {
        const controller = new AbortController();
        const task = this.feedback
          .process(channel.id, controller.signal)
          .catch(() => {})
          .finally(() => this.feedbackWorkers.delete(channel.id));
        this.feedbackWorkers.set(channel.id, { controller, task });
      }
      if (!this.workers.has(channel.id) && this.workers.size < 4) {
        const controller = new AbortController();
        const task = this.process(channel.id, controller.signal)
          .catch(() => {})
          .finally(() => this.workers.delete(channel.id));
        this.workers.set(channel.id, { controller, task });
      }
    }
  }
  async process(id, signal) {
    // Team notifications are shared by every channel; a broken team record must
    // not keep this channel's own inbox and outbox from moving.
    if (!signal.aborted) await this.teamOutbox.transfer();
    if (!signal.aborted) this.delivery.announceReview(id);
    if (!signal.aborted) await this.followUps.process(id, signal);
    if (!signal.aborted) await this.teamOutbox.process(id, signal);
    if (!signal.aborted) await this.speechService.process(this, id, signal);
    if (!signal.aborted) await this.ingress.dispatch(id, signal);
    if (!signal.aborted) await this.delivery.process(id, signal);
  }
  async pause() {
    this.paused = true;
    const workers = [
      ...this.pollers.values(),
      ...this.workers.values(),
      ...this.feedbackWorkers.values(),
    ];
    for (const worker of workers) worker.controller.abort();
    await Promise.allSettled(workers.map((w) => w.task));
    await this.queue.catch(() => {});
  }
  resume() {
    this.paused = false;
    this.start();
    this.tick();
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const worker of [
      ...this.pollers.values(),
      ...this.workers.values(),
      ...this.feedbackWorkers.values(),
    ])
      worker.controller.abort();
    await Promise.allSettled(
      [
        ...this.pollers.values(),
        ...this.workers.values(),
        ...this.feedbackWorkers.values(),
      ].map((w) => w.task),
    );
    await this.queue.catch(() => {});
    // The speech connection is the server's or the graph's, which closes it.
    this.store.close();
  }
}
