import { backupMemoryFiles, localTime } from "../dreaming-backups.js";
import { dreamOnce } from "./dream-once.js";
import { dreamChatBudget, dreamChats } from "./dream-chats.js";
import { memoryEnabled } from "../native-capabilities.js";
import { NativeMemory } from "../native-memory.js";
import { hostReady, runtimeFor, traitOf } from "../runtimes/runtime-for.js";
import { dreamFormat } from "../runtimes/runtime-services.js";

/*
 * The agents' nightly dreams, once a night per agent at the owner's dreaming hour
 * (DreamingSettings): every non-archived agent with memory, users' own agents and
 * temporary members included, dreams over its chats (dream-chats.js) and, where its
 * runtime keeps any, its day notes since its last applied night, with one call on its
 * own model (dream-once.js), beside any turn it runs. Each night with something new
 * leaves one diary entry (dream-store.js). How a runtime's memory files are read,
 * rewritten and guarded is its dream format (runtime-services.js dreamFormat).
 *
 * An agent never dreams twice: while the shared host still sweeps memory itself
 * (DreamingService.hostDreams), its agents (trait `agentFiles.dreaming: "host"`) are
 * left to it, and the night counts as dreamed, also when the host is updated in it.
 */

const hourMs = 3600000;
const dayMs = 24 * hourMs;
// A night missed at its hour (AgentPier down, the host not ready) is caught up within
// this long after it.
const catchUpMs = 6 * hourMs;

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
// The wall clock of instant `ms` in `timeZone`, as if it were UTC.
function wall(ms, timeZone) {
  const t = localTime(new Date(ms), timeZone);
  return (
    Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute) +
    (((ms % 60000) + 60000) % 60000)
  );
}
// The first instant on local date `date` (UTC midnight of it) at or after `hour`: the
// hour itself, its first pass on a night the clock falls back, the jump on a night
// the clock springs over it.
function hourStart(date, hour, timeZone) {
  const target = date + hour * hourMs;
  const candidates = [target - 12 * hourMs, target + 12 * hourMs].map(
    (ms) => target - (wall(ms, timeZone) - ms),
  );
  const exact = candidates.filter((ms) => wall(ms, timeZone) === target);
  return exact.length ? Math.min(...exact) : Math.max(...candidates);
}

/**
 * The night `now` belongs to: the local date (YYYY-MM-DD) of the `hour` in
 * `timeZone` that `now` lies at most six hours after, or null outside those hours.
 */
export function dreamNight(now, { hour, timeZone }) {
  const t = localTime(now, timeZone);
  const today = Date.UTC(t.year, t.month - 1, t.day);
  for (const date of [today, today - dayMs]) {
    const start = hourStart(date, hour, timeZone);
    if (now.getTime() >= start && now.getTime() < start + catchUpMs) return isoDate(date);
  }
  return null;
}

const failed = {
  outcome: "failed",
  reason: "unavailable",
  file: null,
  counts: null,
  chars: null,
  summary: "",
};

export class AgentDreams {
  constructor({ settings, assistants, store, clock = () => new Date(), keep = 7 }) {
    Object.assign(this, { settings, assistants, store, clock, keep });
    // Hears each recorded night (the memory page's live topic).
    this.onChange = () => {};
    this.running = false;
  }
  get memory() {
    return this.assistants.nativeMemory ?? new NativeMemory(this.assistants);
  }
  /**
   * The agents to dream now: dreaming is on, `now` is in a night none of them dreamed
   * yet, and each has memory, is not archived or being deleted, is not left to its
   * host, and its host is ready. One whose host is not ready stays due for a later
   * minute.
   */
  due(now) {
    return this.waiting(now).filter(
      (agent) => !this.leftToHost(agent) && this.ready(agent),
    );
  }
  // The agents that have not dreamed in the night `now` lies in, whoever dreams for them.
  waiting(now) {
    const { enabled, hour, timeZone } = this.settings.get();
    if (!enabled || !this.assistants.runtime?.paths) return [];
    const night = dreamNight(now, { hour, timeZone });
    if (!night) return [];
    return this.assistants.store
      .listAssistants()
      .filter(
        (agent) =>
          dreamFormat(agent) &&
          !agent.archivedAt &&
          !agent.deletingAt &&
          memoryEnabled(agent) &&
          this.store.night(agent.id) !== night,
      );
  }
  /** Whether the shared host itself dreams for `agent` now; unknown counts as yes. */
  leftToHost(agent) {
    return (
      traitOf(agent, "agentFiles", "dreaming") === "host" &&
      (this.assistants.dreaming?.hostDreams() ?? true)
    );
  }
  ready(agent) {
    try {
      return hostReady(this.assistants.runtime, agent);
    } catch {
      return false;
    }
  }
  /**
   * Dreams every due agent, one after another, outside admission; a tick while one
   * runs returns at once. The recorded entries.
   */
  async tick(now = this.clock()) {
    if (this.running) return [];
    this.running = true;
    try {
      // The host's sweep is these agents' dream of the night.
      const { hour, timeZone } = this.settings.get();
      for (const agent of this.waiting(now))
        if (this.leftToHost(agent))
          this.store.markNight(agent.id, dreamNight(now, { hour, timeZone }));
      const entries = [];
      const done = new Set();
      // Read again before each agent: one archived meanwhile is left out.
      for (;;) {
        const agent = this.due(now).find((a) => !done.has(a.id));
        if (!agent) return entries;
        done.add(agent.id);
        const entry = await this.dream(agent, now);
        if (entry) entries.push(entry);
      }
    } finally {
      this.running = false;
    }
  }
  /**
   * One night of `agent`: its diary entry, or null when no chat and no day note is new.
   * The night is marked first, so a crash never repeats it. The cursors move only on an
   * applied night; a first night that applied nothing keeps the start of its window, so
   * the next one reads the same chats and notes again.
   */
  async dream(agent, now) {
    const { hour, timeZone } = this.settings.get();
    const night =
      dreamNight(now, { hour, timeZone }) ?? isoDate(wall(now.getTime(), timeZone));
    this.store.markNight(agent.id, night);
    const format = dreamFormat(agent);
    const cursor = this.store.cursor(agent.id);
    const dayAgo = now.getTime() - dayMs;
    const since = cursor ?? dayAgo;
    const noteSince = this.store.noteCursor(agent.id) ?? dayAgo;
    const budget = format.budget?.({
      contextTokens: this.contextTokens(agent),
      misses: this.misses(agent.id),
    });
    let result;
    let chats = { chats: [], until: null };
    let notes = { notes: [], until: null };
    try {
      const runtime = runtimeFor(agent, this.assistants.runtime);
      chats = await dreamChats({
        store: this.assistants.store,
        sessions: runtime.sessions,
        // The turns AgentPier submitted stay out (dream-chats.js personTurns).
        ledger: this.assistants.ledger,
        contextOf: (id) => this.assistants.teams?.store?.context(id) ?? null,
        assistantId: agent.id,
        since,
        budget: budget?.chats ?? dreamChatBudget,
        overhead: budget?.overhead ?? 0,
      });
      if (format.notes)
        notes = await this.assistants.admit(() =>
          format.notes({
            root: this.memory.root(agent.id),
            since: noteSince,
            budget: budget.notes,
          }),
        );
      if (!chats.chats.length && !notes.notes.length) {
        if (format.notes) this.windowFrom(agent.id, since, notes.until || noteSince);
        return null;
      }
      await this.assistants.admit(() => this.memory.prepare(agent.id));
      const once = () =>
        dreamOnce({
          format,
          files: runtime.agentFiles,
          sessions: runtime.sessions,
          agentId: agent.runtimeAgentId,
          chats: chats.chats,
          notes: notes.notes,
          budget,
          admit: (fn) => this.assistants.admit(fn),
          backup: (contents) =>
            backupMemoryFiles(this.assistants.runtime.paths, agent, contents, {
              keep: this.keep,
              now: this.clock(),
            }),
        });
      // A chat wrote a file meanwhile: once more against it, then the next night.
      result = await once();
      if (result.outcome === "conflict") result = await once();
      if (result.outcome === "conflict") result = { ...result, outcome: "postponed" };
    } catch (error) {
      // Codes only: never memory or chat text.
      console.warn(
        `${format.product} dream failed:`,
        error?.code || error?.key || "UNAVAILABLE",
      );
      result = failed;
    }
    const applied = result.outcome === "applied";
    this.windowFrom(
      agent.id,
      (applied && chats.until) || since,
      format.notes && ((applied && notes.until) || noteSince),
    );
    const { outcome, reason, file, counts, chars, summary } = result;
    const entry = {
      // When this agent's night ended; the night itself is the tick's.
      at: this.clock().toISOString(),
      night,
      outcome,
      reason,
      file,
      counts,
      chars,
      summary,
    };
    this.store.append(agent.id, entry);
    try {
      this.onChange(agent.id);
    } catch {
      /* A listener's failure never undoes the night. */
    }
    return entry;
  }
  // The next night reads from `chats` on and, for an agent with day notes, from `notes`.
  windowFrom(id, chats, notes) {
    if (this.store.cursor(id) !== chats) this.store.applied(id, chats);
    if (notes && this.store.noteCursor(id) !== notes) this.store.notesApplied(id, notes);
  }
  // The agent's nights in a row, up to now, whose answer could not be had or used.
  misses(id) {
    const { entries } = this.store.diary(id);
    const end = entries.findIndex((e) => !["failed", "discarded"].includes(e.outcome));
    return end < 0 ? entries.length : end;
  }
  // The context window of the agent's own model where its connection states it (an
  // endpoint, local models above all), else null.
  contextTokens({ model }) {
    try {
      return (
        this.assistants.models
          .listCapabilities()
          .find((connection) => connection.id === model?.connectionId)
          ?.models?.find((m) => m.modelId === model.modelId)?.contextTokens ?? null
      );
    } catch {
      return null;
    }
  }
}
