import fs from "node:fs";
import path from "node:path";
import {
  privateDirectory,
  privateFolder,
  readJSON,
  writePrivate,
} from "../../lib/storage.js";
import { cliDriver } from "../clis/drivers.js";
import { reportsAuthStatus } from "./auth-status.js";
import { forecast } from "./plan-forecast.js";

export const FIRST_ROUND_MS = 60_000;
/** From the end of one round to the start of the next. */
export const ROUND_INTERVAL_MS = 15 * 60_000;
export const MAX_PLAN_READS = 2;
const HISTORY_MS = 8 * 24 * 60 * 60_000;
const MAX_READINGS = 800;

const numberOrNull = (value) => value === null || Number.isFinite(value);
const validReading = (value) =>
  Number.isFinite(value?.at) &&
  Number.isFinite(value.usedPercent) &&
  numberOrNull(value.resetsAt);
const validLimit = (value) =>
  typeof value?.id === "string" &&
  ["session", "week", "other"].includes(value.kind) &&
  (value.model === null || typeof value.model === "string") &&
  numberOrNull(value.windowMinutes) &&
  Number.isFinite(value.usedPercent) &&
  numberOrNull(value.resetsAt);
const listOf = (value, valid) => (Array.isArray(value) ? value.filter(valid) : []);

/** The stored accounts; whatever cannot be read is left out, never an error. */
function loadHistory(file) {
  let stored = null;
  try {
    stored = readJSON(file, null);
  } catch {
    // A damaged history starts empty; the next round replaces it.
  }
  const entries = new Map();
  if (stored?.version !== 1) return entries;
  for (const [id, value] of Object.entries(stored.accounts || {})) {
    if (!Number.isFinite(value?.checkedAt)) continue;
    const readings = Object.entries(value.readings || {}).map(([limitId, list]) => [
      limitId,
      listOf(list, validReading),
    ]);
    entries.set(id, {
      state: "pending",
      checkedAt: value.checkedAt,
      limits: listOf(value.limits, validLimit),
      readings: new Map(readings),
    });
  }
  return entries;
}

/** Settles like `promise`, or rejects as soon as `signal` aborts. */
async function unlessAborted(promise, signal) {
  signal.throwIfAborted();
  let abort;
  const aborted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Samples the plan limits of the signed-in Claude Code and Codex accounts by asking
 * their CLIs, whether or not a browser is open: the forecast needs the readings. They
 * stay in `plan-limits/history.json`, which backups leave out.
 */
export class AccountPlanLimits {
  constructor({
    accounts,
    authStatus,
    tools,
    dataDir,
    enabled = true,
    now = Date.now,
    timers = { setTimeout, clearTimeout },
  }) {
    Object.assign(this, { accounts, authStatus, tools, enabled, now, timers });
    this.folder = path.join(dataDir, "plan-limits");
    this.file = path.join(this.folder, "history.json");
    // Per account: { state, checkedAt, limits, readings: limit id -> readings }.
    this.entries = enabled ? loadHistory(this.file) : new Map();
    // The running read of each account; an aborted one changes nothing any more.
    this.reads = new Map();
    this.listeners = new Set();
    this.round = null;
    this.timer = null;
    this.started = false;
    this.closed = false;
    this.unsaved = false;
  }
  start() {
    if (!this.enabled || this.closed || this.started) return;
    this.started = true;
    this.schedule(FIRST_ROUND_MS);
  }
  schedule(delay) {
    if (!this.started || this.closed || this.timer) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, delay);
    this.timer?.unref?.();
  }
  /** Reads every account now; joins a round that is already running. Never rejects. */
  refresh() {
    if (!this.enabled || this.closed) return Promise.resolve();
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
    const ids = this.eligible().map(({ id }) => id);
    return this.read(ids.filter((id) => !this.round?.asked.has(id)));
  }
  /** Forgets the account and reads it, and only it, again. */
  reread(id) {
    this.forget(id);
    if (!this.started || this.closed) return;
    if (this.eligible().some((account) => account.id === id)) void this.read([id]);
  }
  /** Adds `ids` to the running round, or starts one. */
  read(ids) {
    const round = (this.round ??= { asked: new Set(), queue: [], promise: null });
    for (const id of ids) {
      round.asked.add(id);
      if (!round.queue.includes(id)) round.queue.push(id);
    }
    return (round.promise ??= this.run(round));
  }
  async run(round) {
    // Not within the caller, which may still be writing the account.
    await null;
    this.changed();
    try {
      this.emptyWorkFolder();
    } catch {
      // Without the folder no CLI starts, and every read fails.
    }
    const worker = async () => {
      while (round.queue.length && !this.closed) {
        await this.sample(round.queue.shift());
        if (!this.closed) this.changed();
      }
    };
    while (round.queue.length && !this.closed)
      await Promise.all(Array.from({ length: MAX_PLAN_READS }, worker));
    this.round = null;
    this.save();
    if (this.closed) return;
    this.schedule(ROUND_INTERVAL_MS);
    this.changed();
  }
  /** The folder the CLIs run in: always the same one, so none collects projects. */
  emptyWorkFolder() {
    this.workFolder = path.join(this.folder, "empty");
    privateDirectory(this.folder);
    fs.rmSync(this.workFolder, { recursive: true, force: true });
    privateFolder(this.workFolder);
  }
  eligible() {
    return this.accounts
      .list()
      .filter(
        (account) => reportsAuthStatus(account) && cliDriver(account.tool).planLimits,
      );
  }
  async sample(id) {
    const account = this.eligible().find((entry) => entry.id === id);
    const tool = this.tools().find(
      (entry) => entry.id === account?.tool && entry.installed,
    );
    if (!account || !tool) return;
    const controller = new AbortController();
    const { signal } = controller;
    this.reads.set(id, controller);
    let state;
    let limits = [];
    try {
      const auth = await unlessAborted(this.authStatus.get(id), signal);
      if (auth.state === "unauthenticated") state = "signedOut";
      else if (auth.state !== "authenticated") state = "stale";
      else {
        await this.accounts.settleLogin(id);
        limits = await cliDriver(account.tool).planLimits.read({
          command: tool.path,
          args: this.accounts.credentialArgs(id),
          env: this.accounts.environment(id),
          cwd: this.workFolder,
          signal,
          now: this.now(),
        });
        state = limits.length ? "ok" : "unreadable";
      }
    } catch {
      state = "stale";
    } finally {
      if (this.reads.get(id) === controller) this.reads.delete(id);
    }
    if (signal.aborted) return;
    this.record(id, state, limits);
  }
  record(id, state, limits) {
    const entry = this.entries.get(id) || {
      checkedAt: null,
      limits: [],
      readings: new Map(),
    };
    this.entries.set(id, entry);
    entry.state = state;
    if (state === "signedOut") {
      // The next sign-in may be another plan.
      entry.limits = [];
      entry.readings = new Map();
    }
    if (state === "ok") {
      const at = this.now();
      entry.checkedAt = at;
      entry.limits = limits;
      for (const { id: limitId, usedPercent, resetsAt } of limits)
        entry.readings.set(limitId, [
          ...(entry.readings.get(limitId) || []),
          { at, usedPercent, resetsAt },
        ]);
      for (const [limitId, readings] of entry.readings) {
        const kept = readings
          .filter((reading) => reading.at >= at - HISTORY_MS && reading.at <= at)
          .slice(-MAX_READINGS);
        if (kept.length) entry.readings.set(limitId, kept);
        else entry.readings.delete(limitId);
      }
    }
  }
  save() {
    const known = new Set(this.accounts.list().map(({ id }) => id));
    for (const id of this.entries.keys()) if (!known.has(id)) this.entries.delete(id);
    const accounts = [...this.entries]
      .filter(([, entry]) => entry.checkedAt !== null)
      .map(([id, { checkedAt, limits, readings }]) => [
        id,
        { checkedAt, limits, readings: Object.fromEntries(readings) },
      ]);
    try {
      writePrivate(this.file, { version: 1, accounts: Object.fromEntries(accounts) });
      this.unsaved = false;
    } catch (error) {
      // Once per streak: the next round tries again.
      if (!this.unsaved)
        console.error(
          `AgentPier could not save the plan limit readings: ${error?.code || "unknown error"}`,
        );
      this.unsaved = true;
    }
  }
  /** Drops the account's limits, readings and running read. */
  forget(id) {
    if (this.closed) return;
    this.reads.get(id)?.abort();
    if (this.entries.delete(id)) this.save();
    this.changed();
  }
  view() {
    const now = this.now();
    const installed = new Set(
      this.tools()
        .filter((tool) => tool.installed)
        .map((tool) => tool.id),
    );
    // A limit without a reset time has passed once its whole window has.
    const current = (limit, checkedAt) =>
      (limit.resetsAt ?? checkedAt + (limit.windowMinutes ?? Infinity) * 60_000) > now;
    const accounts = this.eligible().flatMap((account) => {
      const entry = this.entries.get(account.id);
      const state = entry?.state ?? "pending";
      if (!installed.has(account.tool)) return [];
      if (account.kind === "local" && state === "signedOut") return [];
      const limits = ["signedOut", "unreadable"].includes(state)
        ? []
        : (entry?.limits ?? []).filter((limit) => current(limit, entry.checkedAt));
      return [
        {
          id: account.id,
          name: account.name,
          // The browser names a local account in its own language (server-names.js).
          ...(account.nameKey
            ? { nameKey: account.nameKey, nameArgs: account.nameArgs }
            : {}),
          tool: account.tool,
          state,
          checkedAt: entry?.checkedAt ?? null,
          limits: limits.map((limit) => ({
            ...limit,
            forecast: forecast({
              limit,
              readings: entry.readings.get(limit.id) ?? [],
              now,
            }),
          })),
        },
      ];
    });
    return { refreshing: !!this.round, accounts };
  }
  /** Calls `listener` when a round starts or ends and after each account. */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  changed() {
    for (const listener of [...this.listeners]) listener();
  }
  /** Ends the running CLIs; settles once they are gone. */
  async close() {
    this.closed = true;
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
    for (const controller of this.reads.values()) controller.abort();
    await this.round?.promise;
  }
}
