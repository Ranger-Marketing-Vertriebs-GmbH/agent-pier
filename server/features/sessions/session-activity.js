import { serverMessages } from "../../lib/i18n/de.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promisify, stripVTControlCharacters } from "node:util";
import { parseModelPicker } from "../models/model-parser.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { captureStyled, styledScreen } from "./styled-screen.js";
import { hookQuietMs, hookStaleMs, mergeActivity } from "./session-activity-merge.js";
const execute = promisify(execFile);
const labels = {
  working: serverMessages.sessions.activityWorking,
  idle: serverMessages.sessions.activityReady,
  waiting: serverMessages.sessions.activityWaiting,
  unknown: serverMessages.sessions.activityUnknown,
  stopped: serverMessages.sessions.activityStopped,
};
const result = (state, extra = {}) => ({
  state,
  label: extra.limit ? serverMessages.sessions.activityLimited : labels[state],
  ...extra,
});
/** Recognize only current native chrome near the composer, never transcript text. */
export function parseSessionActivity(tool, raw) {
  if (typeof raw !== "string" || raw.length > 256 * 1024) return result("unknown");
  const original = raw.replaceAll("\u00a0", " ").trimEnd().split("\n").slice(-45);
  const lines = original.map(stripVTControlCharacters);
  while (lines.length && !lines.at(-1).trim()) {
    lines.pop();
    original.pop();
  }
  const last = lines.at(-1)?.trim() || "";
  const tail = lines.slice(-8).join("\n");
  if (parseModelPicker(tool, original.join("\n"))) return result("waiting");
  const dialog = lines.slice(-20, -1);
  const choices = dialog.filter((line) => /^\s*[❯›>]?[ \t]*\d+\.\s+\S/.test(line));
  if (
    choices.length >= 2 &&
    dialog.some((line) => /^\s*[❯›>]\s*\d+\.\s+\S/.test(line)) &&
    dialog.some((line) =>
      /^(?:Do you|Would you|Trust |Permission|Approve|Select |Allow )/i.test(line.trim()),
    ) &&
    /(?:enter to confirm|enter to select|enter to continue)/i.test(last) &&
    /(?:esc to (?:cancel|deny|go back)|escape to cancel)/i.test(last)
  )
    return result("waiting");
  if (!isCodingCli(tool)) return result("unknown");
  const { state, ...extra } = cliDriver(tool).tui.activity({
    lines,
    original,
    last,
    tail,
  });
  return result(state, extra);
}
// Screens one tmux process captures at most, so its command line stays short.
const CAPTURE_BATCH = 64;

/**
 * The screens of a batched capture: the output between `marker:<i>` and
 * `marker:<i+1>`, each marker on a line of its own. Throws when one is missing.
 */
export function splitCaptures(output, marker, count) {
  const screens = [];
  let position = 0;
  for (let index = 0; index < count; index++) {
    const start = output.indexOf(`${marker}:${index}\n`, position);
    if (start < 0 || (start > 0 && output[start - 1] !== "\n"))
      throw new Error("Unexpected capture output");
    const from = start + `${marker}:${index}\n`.length;
    const end = output.indexOf(`${marker}:${index + 1}\n`, from);
    if (end < 0 || (end > from && output[end - 1] !== "\n"))
      throw new Error("Unexpected capture output");
    screens.push(output.slice(from, end));
    position = end;
  }
  return screens;
}

export class SessionActivity {
  constructor({
    sessions,
    screen,
    cacheMs = 2500,
    concurrency = 3,
    now = Date.now,
    staleMs = 10000,
    // The CLI's own report (hooks, app-server, plugin) and AgentPier's open requests.
    hooks = () => null,
    pending = () => false,
    quietMs = hookQuietMs,
    hookStaleMs: reportStaleMs = hookStaleMs,
  } = {}) {
    this.sessions = sessions;
    Object.assign(this, { hooks, pending, quietMs, reportStaleMs });
    this.screens = new Map();
    // The report each session's terminal reading ended (see mergeActivity).
    this.ended = new Map();
    // Since when each running session is in its current state (`since`).
    this.states = new Map();
    // Each running session's last reading and when it was first observed.
    this.readings = new Map();
    this.cacheMs = cacheMs;
    this.now = now;
    this.staleMs = staleMs;
    this.limit = Math.max(1, Math.min(5, concurrency));
    this.active = 0;
    this.queue = [];
    this.cache = new Map();
    this.observations = new Map();
    // Screens asked for in the same turn are captured by one tmux process
    // (captureBatch); a given `screen` captures each on its own, in `limit` slots.
    this.batched = !screen;
    this.captures = [];
    this.screen = screen || ((session) => this.capture(session));
  }
  /** One tmux process for `args` (after the socket and config), with its stdout. */
  async tmux(args, { timeout = 1200, maxBuffer = 256 * 1024 } = {}) {
    const { sessions } = this;
    const { stdout } = await execute(
      sessions.tmuxPath,
      ["-u", "-S", sessions.socketPath, "-f", sessions.configPath, ...args],
      {
        timeout,
        maxBuffer,
        env: {
          PATH: process.env.PATH || "",
          HOME: process.env.HOME || "",
          LANG: "en_US.UTF-8",
        },
      },
    );
    return stdout;
  }
  /** The visible screen of one session, with its colours. */
  async captureOne(session) {
    const target = `${this.sessions.target(session.id)}:0.0`;
    return styledScreen(
      this.sessions,
      await this.tmux(captureStyled(this.sessions, target)),
    );
  }
  /** Queues a capture; all queued in this turn run together (flushCaptures). */
  capture(session) {
    return new Promise((resolve, reject) => {
      this.captures.push({ session, resolve, reject });
      if (this.captures.length === 1) setImmediate(() => this.flushCaptures());
    });
  }
  flushCaptures() {
    const queued = this.captures.splice(0);
    for (let start = 0; start < queued.length; start += CAPTURE_BATCH)
      this.captureBatch(queued.slice(start, start + CAPTURE_BATCH));
  }
  /**
   * Captures several screens with one tmux process: the captures run as one
   * command sequence, each after a marker line, and the output is split at the
   * markers, so each screen is exactly what its own capture prints. A failure (a
   * session ended meanwhile stops the sequence) captures each screen on its own.
   */
  async captureBatch(batch) {
    if (batch.length === 1) {
      const [{ session, resolve, reject }] = batch;
      return this.captureOne(session).then(resolve, reject);
    }
    const marker = `agentpier-capture-${randomUUID()}`;
    const args = [];
    batch.forEach(({ session }, index) =>
      args.push(
        ...(index ? [";"] : []),
        "display-message",
        "-p",
        `${marker}:${index}`,
        ";",
        ...captureStyled(this.sessions, `${this.sessions.target(session.id)}:0.0`),
      ),
    );
    args.push(";", "display-message", "-p", `${marker}:${batch.length}`);
    let screens;
    try {
      screens = splitCaptures(
        await this.tmux(args, {
          timeout: Math.min(5000, 1200 + 100 * batch.length),
          maxBuffer: 256 * 1024 * batch.length,
        }),
        marker,
        batch.length,
      );
    } catch {
      screens = null;
    }
    batch.forEach(({ session, resolve, reject }, index) => {
      if (screens) resolve(styledScreen(this.sessions, screens[index]));
      // On its own, as many at once as the slots allow.
      else this.slot(() => this.captureOne(session)).then(resolve, reject);
    });
  }
  async slot(fn) {
    if (this.active >= this.limit)
      await new Promise((resolve) => this.queue.push(resolve));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
  async read(value) {
    const session = typeof value === "string" ? await this.sessions.get(value) : value;
    if (session.status !== "running") {
      this.remove(session.id);
      return result("stopped");
    }
    if (session.tool === "shell" || session.purpose === "login") {
      this.remove(session.id);
      return result("unknown");
    }
    const key = JSON.stringify([
      session.id,
      session.tool,
      session.status,
      session.accountId,
      session.cwd,
    ]);
    const cached = this.cache.get(session.id);
    if (
      cached?.key === key &&
      (cached.pending || (!cached.stale && this.now() - cached.time < this.cacheMs))
    )
      return cached.promise;
    const entry = { key, time: this.now(), pending: true };
    // A batched capture bounds its tmux processes itself; the rest of the reading
    // (the CLI's report, AgentPier's requests) takes a slot like an unbatched one.
    const run = this.batched ? (fn) => fn() : (fn) => this.slot(fn);
    const slotted = this.batched ? (fn) => this.slot(fn) : (fn) => fn();
    entry.promise = run(async () => {
      let parsed;
      try {
        const raw = await this.screen(session);
        this.screenChanged(session.id, raw);
        parsed = parseSessionActivity(session.tool, raw);
      } catch {
        const kept = this.screens.get(session.id);
        if (kept) kept.raw = null;
        parsed = result("unknown");
      }
      const time = this.now();
      let state = parsed.state;
      if (parsed.evidence) {
        const previous = this.observations.get(key);
        const changed = previous && previous.evidence !== parsed.evidence;
        const changedAt = changed ? time : previous?.changedAt;
        const firstAt = previous?.firstAt ?? time;
        this.observations.set(key, {
          evidence: parsed.evidence,
          changedAt,
          firstAt,
        });
        if (
          (parsed.animated && changedAt === undefined) ||
          time - (changedAt ?? firstAt) > this.staleMs
        )
          state = "unknown";
      } else this.observations.delete(key);
      const merged = await slotted(() => this.combine(session, state, time));
      entry.pending = false;
      entry.time = time;
      const reading = result(merged.state, {
        ...merged,
        since: this.since(session.id, merged.state, time),
      });
      return { ...reading, observedAt: this.observed(session.id, reading, time) };
    });
    this.cache.set(session.id, entry);
    return entry.promise;
  }
  async enrich(sessions) {
    const live = new Set(sessions.map((session) => session.id));
    for (const id of this.cache.keys()) if (!live.has(id)) this.remove(id);
    return Promise.all(
      sessions.map(async (session) => ({
        ...session,
        activity: await this.read(session),
      })),
    );
  }
  async combine(session, pane, now) {
    let hook = null,
      pending = false;
    try {
      hook = await this.hooks(session);
      pending = !!(await this.pending(session.id));
    } catch {}
    const { ends, ...merged } = mergeActivity({
      pane,
      hook,
      pending,
      now,
      paneChangedAt: this.screens.get(session.id)?.changedAt,
      endedAt: this.ended.get(session.id),
      quietMs: this.quietMs,
      staleMs: this.reportStaleMs,
    });
    if (ends !== undefined) this.ended.set(session.id, ends);
    return merged;
  }
  /**
   * The same combined state for a screen the caller captured itself, without the
   * read cache: a reload's last check under the session lock must agree with the
   * state that let it start.
   */
  async settle(session, raw) {
    const pane = parseSessionActivity(session.tool, raw).state;
    const merged = await this.combine(session, pane, this.now());
    return result(merged.state, merged);
  }
  /**
   * When this reading was first observed: kept while each read finds the same one,
   * so an unchanged session leaves the workspace state unchanged too (the live
   * `state` topic pushes only changed rows). The browser compares it with the time of
   * a live report (web/features/chat/live-status.js): the newer change wins.
   */
  observed(id, reading, time) {
    const signature = JSON.stringify(reading);
    const previous = this.readings.get(id);
    if (previous?.signature === signature) return previous.observedAt;
    const observedAt = new Date(time).toISOString();
    this.readings.set(id, { signature, observedAt });
    return observedAt;
  }
  /** Remember when the screen last changed; a working CLI keeps animating it. */
  // Also keeps the pane itself, for lastScreen.
  screenChanged(id, raw) {
    const text = String(raw);
    const digest = createHash("sha1").update(text).digest("hex");
    const previous = this.screens.get(id);
    const changedAt = previous?.digest === digest ? previous.changedAt : this.now();
    this.screens.set(id, { digest, changedAt, raw: text });
  }
  /**
   * The pane the last reading of `id` captured, or null when that capture failed: a
   * reload's status reads its startup prompt from it (session-reload.js).
   */
  lastScreen(id) {
    return this.screens.get(id)?.raw ?? null;
  }
  /**
   * When `id` entered `state`: kept while the state holds, else now. A passing
   * `unknown` reading (a frozen screen, a failed capture) neither starts a new span
   * nor ends one: the span runs on until a different known state follows.
   */
  since(id, state, time) {
    const previous = this.states.get(id);
    if (previous && (state === "unknown" || previous.state === state))
      return previous.since;
    if (previous?.state === null) {
      // The first known state after an unknown start keeps that start.
      this.states.set(id, { state, since: previous.since });
      return previous.since;
    }
    const next = {
      state: state === "unknown" ? null : state,
      since: new Date(time).toISOString(),
    };
    this.states.set(id, next);
    return next.since;
  }
  /**
   * A report or request changed: the next read looks again instead of reusing. A
   * reading still in flight is shared, not started twice, but not reused after it.
   */
  invalidate(id) {
    const cached = this.cache.get(id);
    if (cached?.pending) cached.stale = true;
    else this.cache.delete(id);
  }
  /** The CLI's own report (hooks, bridge mod) without a screen capture, or null. */
  async reported(session) {
    try {
      return (await this.hooks(session)) ?? null;
    } catch {
      return null;
    }
  }
  remove(id) {
    this.cache.delete(id);
    this.states.delete(id);
    this.readings.delete(id);
    this.screens.delete(id);
    this.ended.delete(id);
    for (const key of this.observations.keys())
      if (JSON.parse(key)[0] === id) this.observations.delete(key);
  }
}
