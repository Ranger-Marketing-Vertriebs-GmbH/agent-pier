import { createHash, randomUUID } from "node:crypto";
import { finalizeObservability } from "./chat-observability.js";
import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { privateDirectory, readJSON, writePrivate, problem } from "../../lib/storage.js";
import { providerId } from "./provider-history.js";
import { MAX_OBSERVED_CHILDREN } from "./codex-child-usage.js";
import { cliDefinition, isCodingCli } from "../clis/catalog.js";

const LIVE_HISTORY_TIMEOUT = 1500;

export class ChatStore {
  constructor({
    dataDir,
    sessions,
    history,
    bindings,
    events,
    liveHistoryTimeout = LIVE_HISTORY_TIMEOUT,
    maxCursorBytes = 64 * 1024 * 1024,
    maxCursorEntries = 512,
  }) {
    this.directory = privateDirectory(path.join(dataDir, "chat"));
    this.sessions = sessions;
    // (session, snapshot) => snapshot, set by the task control; see read().
    this.overlay = null;
    // (session, messages) => messages, set by the answer control; see older().
    this.overlayRows = (_session, messages) => messages;
    this.history = history;
    this.bindings = bindings;
    this.events = events;
    this.liveHistoryTimeout = liveHistoryTimeout;
    this.cache = new Map();
    this.inflight = new Map();
    this.epochs = new Map();
    this.generations = new Map();
    this.cursors = new Map();
    this.cursorBytes = 0;
    this.lastKnownTotals = new Map();
    // The transcript files the last fresh read used ({paths, readAt}); server-only.
    this.sources = new Map();
    // Claude shell output files by session and shell id; server-only, never persisted.
    this.shellFiles = new Map();
    this.maxCursorBytes = maxCursorBytes;
    this.maxCursorEntries = Math.max(1, maxCursorEntries);
    this.history.onIndexed = (event) => this.indexed(event);
  }
  async indexed({ session, id: nativeId, replaced }) {
    const current = await this.sessions.get(session.id).catch(() => null);
    const binding = readJSON(this.file(session.id), null);
    if (
      !current ||
      current.accountId !== session.accountId ||
      current.tool !== session.tool ||
      current.cwd !== session.cwd ||
      binding?.providerSessionId !== nativeId ||
      binding.accountId !== session.accountId
    )
      return;
    if (replaced) this.reset(session.id);
    else this.invalidate(session.id);
    this.events?.publish(session.id, replaced ? "binding-changed" : "history-indexed", {
      providerSessionId: nativeId,
    });
  }
  file(id, suffix = "binding") {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id))
      throw problem(serverMessages.common.invalidSessionId);
    return path.join(this.directory, `${id}.${suffix}.json`);
  }
  invalidate(id) {
    this.cache.delete(id);
    // Reads opened before a source change only see bytes up to their open size.
    this.epochs.set(id, (this.epochs.get(id) || 0) + 1);
  }
  epoch(id) {
    return this.epochs.get(id) || 0;
  }
  /** What the chat's source probe watches (chat-source-probe.js), or null. */
  sourceState(id, session) {
    const state = this.sources.get(id);
    if (
      session &&
      state?.scope !== JSON.stringify([session.accountId, session.tool, session.cwd])
    )
      return null;
    return state || null;
  }
  /** Whether a provider read of session `id` is still running or queued. */
  reading(id) {
    for (const key of this.inflight.keys()) if (JSON.parse(key)[0] === id) return true;
    return false;
  }
  reset(id) {
    this.invalidate(id);
    this.sources.delete(id);
    this.lastKnownTotals.delete(id);
    this.generations.set(id, randomUUID());
    fs.rmSync(this.file(id, "snapshot"), { force: true });
    for (const [key, entry] of this.cursors) if (entry.id === id) this.discardCursor(key);
  }
  /** A page without whole-history totals keeps the last ones of the same conversation. */
  lastTotals(session, nativeId, totals) {
    if (totals) return totals;
    const remembered = this.lastKnownTotals.get(session.id);
    if (remembered?.nativeId === nativeId) return remembered.totals;
    const stored = readJSON(this.file(session.id, "snapshot"), null);
    const found =
      stored?.providerSessionId === nativeId &&
      stored.scope?.accountId === session.accountId &&
      stored.scope?.tool === session.tool
        ? stored.observability?.totals || null
        : null;
    // Remembered even when empty, so later snapshots skip the disk read.
    this.lastKnownTotals.set(session.id, { nativeId, totals: found });
    return found;
  }
  page(session, nativeId, state) {
    return this.history.readPage
      ? this.history.readPage(session, nativeId, state)
      : this.history.read(session, nativeId);
  }
  discardCursor(cursor) {
    const entry = this.cursors.get(cursor);
    if (!entry) return;
    this.cursorBytes -= entry.bytes;
    this.cursors.delete(cursor);
  }
  /** Cursors are evicted least recently used, so an active paging chain survives. */
  touchCursor(cursor, entry) {
    this.cursors.delete(cursor);
    this.cursors.set(cursor, entry);
    return cursor;
  }
  cursor(session, nativeId, state) {
    if (!state) return null;
    const generation = this.generations.get(session.id);
    const serialized = JSON.stringify([
      session.id,
      session.accountId,
      session.tool,
      nativeId,
      generation,
      state,
    ]);
    const signature = createHash("sha256").update(serialized).digest("hex");
    for (const [cursor, entry] of this.cursors)
      if (entry.signature === signature) return this.touchCursor(cursor, entry);
    const bytes = Buffer.byteLength(serialized) + 256;
    if (bytes > this.maxCursorBytes)
      throw problem(serverMessages.chat.historyTooLarge, 413);
    while (
      this.cursors.size >= this.maxCursorEntries ||
      this.cursorBytes + bytes > this.maxCursorBytes
    )
      this.discardCursor(this.cursors.keys().next().value);
    const cursor = randomUUID();
    this.cursors.set(cursor, {
      id: session.id,
      accountId: session.accountId,
      tool: session.tool,
      nativeId,
      generation,
      state,
      signature,
      bytes,
    });
    this.cursorBytes += bytes;
    return cursor;
  }
  async current(session, nativeId, generation) {
    const latest = await this.sessions.get(session.id);
    const binding = readJSON(this.file(session.id), null);
    if (
      latest.accountId !== session.accountId ||
      latest.tool !== session.tool ||
      binding?.providerSessionId !== nativeId ||
      binding.accountId !== session.accountId ||
      this.generations.get(session.id) !== generation
    )
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
  }
  async currentNative(session, nativeId, generation) {
    await this.current(session, nativeId, generation);
    const native = await this.bindings?.resolve(session);
    await this.current(session, nativeId, generation);
    const binding = readJSON(this.file(session.id), null);
    const authoritative =
      session.nativeBinding?.enabled ||
      native?.source === "native-process" ||
      binding?.source === "automatic";
    if (authoritative && native && native.id !== nativeId) {
      this.reset(session.id);
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    }
  }
  async older(id, cursor) {
    const entry = typeof cursor === "string" ? this.cursors.get(cursor) : null;
    if (!entry || entry.id !== id)
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    this.touchCursor(cursor, entry);
    const session = { ...(await this.sessions.get(id)) };
    if (session.accountId !== entry.accountId || session.tool !== entry.tool)
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    await this.currentNative(session, entry.nativeId, entry.generation);
    const content = await this.page(session, entry.nativeId, entry.state);
    await this.currentNative(session, entry.nativeId, entry.generation);
    return {
      providerSessionId: entry.nativeId,
      messages: this.overlayRows(session, content.messages),
      history: {
        cursor: this.cursor(session, entry.nativeId, content.next),
        generation: entry.generation,
      },
    };
  }
  /**
   * Server-internal walk over older pages starting at a client cursor. It pages
   * through the internal state directly, so it neither registers new cursors
   * nor refreshes the recency of existing ones, and never resets the binding.
   */
  async *olderPages(id, cursor, maxPages) {
    const entry = typeof cursor === "string" ? this.cursors.get(cursor) : null;
    if (!entry || entry.id !== id) return;
    const session = { ...(await this.sessions.get(id)) };
    if (session.accountId !== entry.accountId || session.tool !== entry.tool) return;
    let state = entry.state;
    for (let page = 0; page < maxPages && state; page += 1) {
      await this.current(session, entry.nativeId, entry.generation);
      const content = await this.page(session, entry.nativeId, state);
      await this.current(session, entry.nativeId, entry.generation);
      yield { providerSessionId: entry.nativeId, messages: content.messages || [] };
      state = content.next;
    }
  }
  initialize(session, nativeId, source = "manual") {
    this.reset(session.id);
    if (nativeId)
      writePrivate(this.file(session.id), {
        providerSessionId: providerId(nativeId),
        accountId: session.accountId,
        tool: session.tool,
        source,
      });
    if (nativeId)
      this.events?.publish(session.id, "binding-changed", {
        providerSessionId: nativeId,
      });
  }
  async assertManualBinding(session) {
    const native = await this.bindings?.resolve(session);
    if (session.nativeBinding?.enabled || native?.source === "native-process")
      throw problem(serverMessages.chat.linkUnavailable, 409);
  }
  async bind(id, nativeId) {
    const session = { ...(await this.sessions.get(id)) };
    const initialGeneration = this.generations.get(id);
    providerId(nativeId);
    if (session.tool === "shell" || session.purpose === "login")
      throw problem(serverMessages.chat.linkUnavailable, 409);
    await this.assertManualBinding(session);
    const choices = await this.history.list(session);
    if (!choices.some((choice) => choice.id === nativeId))
      throw problem(serverMessages.chat.historySelectionRequired);
    const generation = initialGeneration;
    const content = await this.page(session, nativeId);
    await this.assertManualBinding(await this.sessions.get(id));
    const latest = await this.sessions.get(id);
    if (
      this.generations.get(id) !== generation ||
      latest.accountId !== session.accountId ||
      latest.tool !== session.tool
    )
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    this.initialize(session, nativeId);
    this.cache.delete(id);
    return this.snapshot(session, nativeId, content);
  }
  snapshot(
    session,
    nativeId,
    content,
    manualBindingSupported = true,
    { persist = true } = {},
  ) {
    this.rememberShellFiles(session.id, content.observability?.shells);
    const observability = finalizeObservability(
      {
        ...content.observability,
        totals: this.lastTotals(session, nativeId, content.observability?.totals),
      },
      session,
    );
    if (observability.totals)
      this.lastKnownTotals.set(session.id, { nativeId, totals: observability.totals });
    const result = {
      availability: "ready",
      manualBindingSupported,
      providerSessionId: nativeId,
      messages: content.messages,
      history: {
        cursor: this.cursor(session, nativeId, content.next),
        indexing: Boolean(content.indexing),
        generation: this.generations.get(session.id),
      },
      tasks: content.tasks,
      observability,
    };
    if (persist)
      writePrivate(this.file(session.id, "snapshot"), {
        ...result,
        scope: { accountId: session.accountId, tool: session.tool },
      });
    return result;
  }
  rememberShellFiles(id, shells) {
    if (!Array.isArray(shells)) return;
    const files = new Map(this.shellFiles.get(id));
    const listed = new Set(shells.map((shell) => shell?.id));
    for (const key of files.keys()) if (!listed.has(key)) files.delete(key);
    for (const shell of shells)
      if (typeof shell?.outputFile === "string") files.set(shell.id, shell.outputFile);
    this.shellFiles.set(id, files);
  }
  /** The raw output path the CLI reported for a listed shell, or null. */
  shellOutputFile(sessionId, shellId) {
    return this.shellFiles.get(sessionId)?.get(shellId) ?? null;
  }
  async choices(id) {
    const session = await this.sessions.get(id);
    if (session.tool === "shell" || session.purpose === "login")
      throw problem(serverMessages.chat.historyUnavailable, 409);
    return this.history.list(session);
  }
  /** The snapshot with the task overlay (stops, flags, notes) applied outside the cache. */
  async read(id) {
    const snapshot = await this.readSnapshot(id);
    return this.overlay ? this.overlay(await this.sessions.get(id), snapshot) : snapshot;
  }
  async readSnapshot(id) {
    const epoch = this.epoch(id);
    const session = { ...(await this.sessions.get(id)) };
    if (!this.generations.has(id)) this.generations.set(id, randomUUID());
    const initialGeneration = this.generations.get(id);
    if (session.purpose === "login")
      return {
        availability: "unsupported",
        manualBindingSupported: false,
        messages: [],
        tasks: [],
        notice: serverMessages.chat.loginInTerminal,
      };
    if (session.tool === "shell")
      return {
        availability: "unsupported",
        manualBindingSupported: false,
        messages: [],
        tasks: [],
        notice: serverMessages.chat.shellInTerminal,
      };
    let binding = readJSON(this.file(id), null);
    const native = await this.bindings?.resolve(session);
    const manualBindingSupported =
      !session.nativeBinding?.enabled && native?.source !== "native-process";
    const latest = await this.sessions.get(id);
    if (
      this.generations.get(id) !== initialGeneration ||
      latest.accountId !== session.accountId ||
      latest.tool !== session.tool
    )
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    if (native && native.id === null && session.nativeBinding?.enabled)
      return {
        availability: "waiting",
        manualBindingSupported,
        observability: finalizeObservability(null, session),
        providerSessionId: null,
        messages: [],
        tasks: [],
        notice: serverMessages.chat.startNativeConversation,
      };
    if (
      native?.id &&
      (!binding ||
        native.source === "native-process" ||
        binding.source === "automatic" ||
        session.nativeBinding?.enabled)
    ) {
      if (
        binding?.providerSessionId !== native.id ||
        binding.accountId !== session.accountId ||
        binding.tool !== session.tool
      ) {
        this.initialize(session, native.id, "automatic");
        this.cache.delete(id);
        binding = readJSON(this.file(id), null);
      }
    }
    if (!binding && session.nativeBinding?.enabled)
      return {
        availability: "waiting",
        manualBindingSupported,
        observability: finalizeObservability(null, session),
        providerSessionId: null,
        messages: [],
        tasks: [],
        notice:
          isCodingCli(session.tool) && cliDefinition(session.tool).capabilities.hookTrust
            ? serverMessages.chat.codexBindingPending
            : serverMessages.chat.nativeBindingPending,
      };
    if (!binding)
      return {
        availability: "unbound",
        manualBindingSupported,
        providerSessionId: null,
        messages: [],
        tasks: [],
      };
    if (binding.accountId !== session.accountId || binding.tool !== session.tool)
      throw problem(serverMessages.chat.linkedAccountMismatch);
    const stored = readJSON(this.file(id, "snapshot"), null);
    const { scope, ...saved } = stored || {};
    const hasSaved =
      saved.providerSessionId === binding.providerSessionId &&
      (!scope || (scope.accountId === session.accountId && scope.tool === session.tool));
    const stale = () => ({
      ...saved,
      manualBindingSupported,
      messages: (saved.messages || []).slice(-50),
      history: {
        cursor:
          this.cursors.has(saved.history?.cursor) &&
          saved.history?.generation === this.generations.get(id)
            ? saved.history.cursor
            : null,
        generation: this.generations.get(id),
      },
      observability: finalizeObservability(saved.observability, session, {
        stale: true,
      }),
      notice: serverMessages.chat.savedHistoryNotice,
    });
    const cached = this.cache.get(id);
    if (cached && Date.now() - cached.time < 1000)
      return { ...(await cached.promise), manualBindingSupported };
    const generation = this.generations.get(id);
    const job = this.liveRead({
      id,
      epoch,
      session,
      nativeId: binding.providerSessionId,
      generation,
      manualBindingSupported,
    });
    const live = job.promise;
    // An indexing placeholder (no page yet) must not hide a saved transcript.
    const indexingStale = () => {
      const saved = stale();
      return { ...saved, history: { ...saved.history, indexing: true } };
    };
    const settle = (result) =>
      result && job.placeholder && hasSaved ? indexingStale() : result;
    const promise = (async () => {
      try {
        if (hasSaved && session.status === "running") {
          let timer;
          const timeout = new Promise((resolve) => {
            timer = setTimeout(() => {
              job.timedOut = true;
              resolve(null);
            }, this.liveHistoryTimeout);
          });
          try {
            const result = settle(await Promise.race([live, timeout]));
            await this.current(session, binding.providerSessionId, generation);
            return result || stale();
          } finally {
            clearTimeout(timer);
          }
        }
        return settle(await live);
      } catch (error) {
        await this.current(session, binding.providerSessionId, generation);
        if (hasSaved) return stale();
        if (error.status === 404)
          return {
            availability: "waiting",
            manualBindingSupported,
            observability: finalizeObservability(null, session),
            providerSessionId: binding.providerSessionId,
            messages: [],
            tasks: [],
            notice: serverMessages.chat.emptyHistoryNotice,
          };
        throw error;
      }
    })();
    if (this.epoch(id) === epoch) this.cache.set(id, { time: Date.now(), promise });
    try {
      return { ...(await promise), manualBindingSupported };
    } catch (error) {
      if (this.cache.get(id)?.promise === promise) this.cache.delete(id);
      throw error;
    }
  }
  /**
   * Single flight per session: at most one provider read runs and one follow-up
   * waits. A source change while a read runs queues the follow-up instead of a
   * parallel read; the follow-up samples the source epoch when it starts.
   */
  liveRead({ id, epoch, session, nativeId, generation, manualBindingSupported }) {
    const key = JSON.stringify([
      id,
      session.accountId,
      session.tool,
      nativeId,
      generation,
    ]);
    let slot = this.inflight.get(key);
    if (!slot) this.inflight.set(key, (slot = { running: null, queued: null }));
    if (slot.running && slot.running.epoch >= epoch) return slot.running;
    if (slot.queued) return slot.queued;
    const job = { timedOut: false, placeholder: false };
    const start = async () => {
      slot.queued = slot.queued === job ? null : slot.queued;
      slot.running = job;
      job.epoch = this.epoch(id);
      const readAt = Date.now();
      const { sources, ...content } = await this.page(session, nativeId);
      await this.current(session, nativeId, generation);
      job.placeholder = Boolean(content.indexing && !content.messages?.length);
      // Only the newest source state may replace the saved snapshot and cache.
      const fresh = this.epoch(id) === job.epoch;
      if (fresh && Array.isArray(sources))
        this.sources.set(id, {
          // Codex: parent rollout, state DB/WAL and recently active descendants.
          paths: [...new Set(sources)].slice(0, 3 + MAX_OBSERVED_CHILDREN),
          readAt,
          scope: JSON.stringify([session.accountId, session.tool, session.cwd]),
        });
      const result = this.snapshot(session, nativeId, content, manualBindingSupported, {
        persist: fresh && !job.placeholder,
      });
      if (!fresh || job.placeholder) return result;
      this.cache.set(id, { time: Date.now(), promise: Promise.resolve(result) });
      if (job.timedOut)
        this.events?.publish(id, "snapshot-changed", { providerSessionId: nativeId });
      return result;
    };
    const previous = slot.running?.promise;
    job.promise = (previous ? previous.catch(() => {}).then(start) : start()).finally(
      () => {
        if (slot.running === job) slot.running = null;
        if (!slot.running && !slot.queued && this.inflight.get(key) === slot)
          this.inflight.delete(key);
      },
    );
    if (previous) slot.queued = job;
    return job;
  }
  remove(id) {
    this.reset(id);
    this.sources.delete(id);
    this.shellFiles.delete(id);
    this.epochs.delete(id);
    for (const suffix of ["binding", "snapshot"])
      fs.rmSync(this.file(id, suffix), { force: true });
    this.cache.delete(id);
  }
}
