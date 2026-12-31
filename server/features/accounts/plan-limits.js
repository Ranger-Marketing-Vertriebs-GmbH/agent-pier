import fs from "node:fs";
import path from "node:path";
import {
  privateDirectory,
  privateFolder,
  readJSON,
  writePrivate,
} from "../../lib/storage.js";
import { cliName } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { cliVersions } from "../tools/cli-version.js";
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

/**
 * Drops from `entry` what is older than eight days, whether or not its account can
 * still be read, and all but the newest readings of each limit.
 */
function trim(entry, now) {
  const oldest = now - HISTORY_MS;
  if (entry.checkedAt !== null && entry.checkedAt < oldest) {
    entry.checkedAt = null;
    entry.limits = [];
  }
  for (const [limitId, readings] of entry.readings) {
    const kept = readings
      .filter((reading) => reading.at >= oldest && reading.at <= now)
      .slice(-MAX_READINGS);
    if (kept.length) entry.readings.set(limitId, kept);
    else entry.readings.delete(limitId);
  }
}

/** When `limit` ends: without a reset time, once its whole window has passed. */
const expiry = (limit, checkedAt) =>
  limit.resetsAt ?? checkedAt + (limit.windowMinutes ?? Infinity) * 60_000;

/** The stored accounts; whatever cannot be read is left out, never an error. */
function loadHistory(file, now) {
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
    const entry = {
      state: "pending",
      checkedAt: value.checkedAt,
      limits: listOf(value.limits, validLimit),
      readings: new Map(readings),
    };
    trim(entry, now);
    if (entry.checkedAt !== null) entries.set(id, entry);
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
 * their CLIs, whether or not a browser is open: the forecast needs the readings. Only a
 * login with a plan is asked and shown, not one with a key of its own. The readings
 * stay in `plan-limits/history.json`, which backups leave out.
 */
export class AccountPlanLimits {
  constructor({
    accounts,
    authStatus,
    tools,
    dataDir,
    // Whether a sign-in session of the account is open: it holds the account alone.
    signingIn = async () => false,
    enabled = true,
    versions = cliVersions,
    now = Date.now,
    timers = { setTimeout, clearTimeout },
  }) {
    Object.assign(this, { accounts, authStatus, tools, signingIn, enabled });
    Object.assign(this, { versions, now, timers });
    this.folder = path.join(dataDir, "plan-limits");
    this.file = path.join(this.folder, "history.json");
    // Per account: { state, checkedAt, limits, readings: limit id -> readings }.
    this.entries = enabled ? loadHistory(this.file, now()) : new Map();
    // The latest read of each account: { controller, probe, done }; an aborted one
    // changes nothing any more.
    this.reads = new Map();
    // Accounts in exclusive use: { count, missed }.
    this.holds = new Map();
    // Accounts not to be asked by this CLI again, which used up their plan: { path, version }.
    this.blocked = new Map();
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
    return this.read(this.askable().filter((id) => !this.round?.asked.has(id)));
  }
  /** Forgets the account and reads it, and only it, again. */
  reread(id) {
    this.forget(id);
    if (!this.started || this.closed) return;
    if (this.askable().includes(id)) void this.read([id]);
  }
  /**
   * Runs `operation` while no read of the account runs or starts: a running one is
   * aborted and its CLI gone first, because it may still store a refreshed login. A
   * read this prevented follows afterwards, if the account is still there.
   */
  async exclusive(id, operation) {
    const hold = this.holds.get(id) ?? { count: 0, missed: false };
    hold.count += 1;
    this.holds.set(id, hold);
    try {
      const read = this.reads.get(id);
      if (read) {
        hold.missed = true;
        read.controller.abort();
        await read.done;
        // The sign-in probe is shared, so it is not aborted; its own timeout ends it for certain (status-command.js).
        await read.probe?.catch(() => {});
      }
      return await operation();
    } finally {
      hold.count -= 1;
      if (!hold.count) {
        this.holds.delete(id);
        if (hold.missed && !this.closed && this.askable().includes(id))
          void this.read([id]);
      }
    }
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
    const worker = async () => {
      while (round.queue.length && !this.closed) {
        await this.sample(round.queue.shift());
        this.changed();
      }
    };
    try {
      this.changed();
      try {
        this.emptyWorkFolder();
      } catch {
        // Without the folder no CLI starts, and every read fails.
      }
      while (round.queue.length && !this.closed)
        await Promise.all(Array.from({ length: MAX_PLAN_READS }, worker));
    } catch (error) {
      console.error(
        `AgentPier could not finish reading plan limits: ${error?.code || "unknown error"}`,
      );
    } finally {
      this.round = null;
      this.schedule(ROUND_INTERVAL_MS);
    }
    this.save();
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
  /** The ids of the accounts to ask; none while they cannot be listed. */
  askable() {
    try {
      return this.eligible().map(({ id }) => id);
    } catch {
      return [];
    }
  }
  async sample(id) {
    const hold = this.holds.get(id);
    if (hold) {
      hold.missed = true;
      return;
    }
    const read = { controller: new AbortController(), probe: null };
    // One CLI per account: an aborted read ends first.
    const previous = this.reads.get(id)?.done;
    this.reads.set(id, read);
    read.done = this.ask(id, read, previous).finally(() => {
      if (this.reads.get(id) === read) this.reads.delete(id);
    });
    await read.done;
  }
  /** One read of the account; every failure is a `stale` one. */
  async ask(id, read, previous) {
    const { signal } = read.controller;
    let state;
    let limits = [];
    let tool;
    try {
      await previous;
      const account = this.eligible().find((entry) => entry.id === id);
      tool = this.tools().find((entry) => entry.id === account?.tool && entry.installed);
      // An open sign-in session: its end reads the account.
      if (!account || !tool || (await this.signingIn(id))) return;
      signal.throwIfAborted();
      read.probe = this.authStatus.login(id);
      const auth = await unlessAborted(read.probe, signal);
      if (auth.state === "unauthenticated") state = "signedOut";
      else if (auth.state !== "authenticated") state = "stale";
      else if (!auth.plan) state = "noPlan";
      else if (await this.isBlocked(id, tool)) state = "stale";
      else {
        await this.accounts.settleLogin(id);
        limits = await cliDriver(account.tool).planLimits.read({
          command: tool.path,
          args: this.accounts.credentialArgs(id),
          env: await this.accounts.runEnvironment(id, tool.path),
          cwd: this.workFolder,
          signal,
          now: this.now(),
        });
        state = limits.length ? "ok" : "unreadable";
      }
    } catch (error) {
      state = "stale";
      if (error?.usedPlan) await this.block(id, tool);
    }
    if (!signal.aborted) this.record(id, state, limits);
  }
  /** Asking must never use up a plan: not again until a restart or with another CLI. */
  async block(id, { id: cli, path: command }) {
    const blocked = { path: command, version: null };
    this.blocked.set(id, blocked);
    console.error(
      `AgentPier no longer reads the plan limits of an account: ${cliName(cli)} took a model turn to answer.`,
    );
    blocked.version = await this.versions.read(command);
  }
  async isBlocked(id, { path: command }) {
    const blocked = this.blocked.get(id);
    if (!blocked) return false;
    if (blocked.path === command) {
      // An unknown version is not another one.
      const version = await this.versions.read(command);
      if (!version || !blocked.version || version === blocked.version) return true;
    }
    this.blocked.delete(id);
    return false;
  }
  record(id, state, limits) {
    const entry = this.entries.get(id) || {
      checkedAt: null,
      limits: [],
      readings: new Map(),
    };
    this.entries.set(id, entry);
    // A failed check says nothing new about a login without a plan.
    if (state === "stale" && entry.state === "noPlan") return;
    entry.state = state;
    if (state === "signedOut" || state === "noPlan") {
      // The next sign-in may be another plan.
      entry.limits = [];
      entry.readings = new Map();
    }
    if (state === "noPlan") entry.checkedAt = null;
    if (state === "ok") {
      const at = this.now();
      entry.checkedAt = at;
      entry.limits = limits;
      for (const { id: limitId, usedPercent, resetsAt } of limits)
        entry.readings.set(limitId, [
          ...(entry.readings.get(limitId) || []),
          { at, usedPercent, resetsAt },
        ]);
    }
  }
  save() {
    try {
      const now = this.now();
      const known = new Set(this.accounts.list().map(({ id }) => id));
      for (const [id, entry] of this.entries)
        if (known.has(id)) trim(entry, now);
        else this.entries.delete(id);
      const accounts = [...this.entries]
        .filter(([, entry]) => entry.checkedAt !== null)
        .map(([id, { checkedAt, limits, readings }]) => [
          id,
          { checkedAt, limits, readings: Object.fromEntries(readings) },
        ]);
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
    this.reads.get(id)?.controller.abort();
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
    const accounts = this.eligible().flatMap((account) => {
      const entry = this.entries.get(account.id);
      const state = entry?.state ?? "pending";
      if (!installed.has(account.tool) || state === "noPlan") return [];
      if (account.kind === "local" && state === "signedOut") return [];
      const limits = (entry?.limits ?? []).filter(
        (limit) => expiry(limit, entry.checkedAt) > now,
      );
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
  /** The time until `view()` drops its next limit, or null when none will end. */
  nextExpiryIn() {
    const now = this.now();
    const next = Math.min(
      ...[...this.entries.values()]
        .flatMap(({ limits, checkedAt }) =>
          limits.map((limit) => expiry(limit, checkedAt)),
        )
        .filter((at) => at > now),
    );
    return Number.isFinite(next) ? next - now : null;
  }
  /** Calls `listener` when a round starts or ends and after each account. */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** Tells the listeners that the view changed, here or in the account itself. */
  changed() {
    if (this.closed) return;
    for (const listener of [...this.listeners])
      try {
        listener();
      } catch {
        // A failing listener ends no round.
      }
  }
  /** Ends the running CLIs; settles once they are gone. */
  async close() {
    this.closed = true;
    if (this.timer) this.timers.clearTimeout(this.timer);
    this.timer = null;
    for (const { controller } of this.reads.values()) controller.abort();
    await this.round?.promise;
  }
}
