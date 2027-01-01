// The owner's side of ticket sequences: the queue view (REST and the tickets.queue
// topic), "start these tickets as a sequence", and the actions on a parked or waiting
// item. Retry, Mark done and Remove run inside the engine's lock of the queue, so they
// never interleave with a step; the engine steps the queue right after each of them.
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { TicketSourceError, refineNotFound } from "./http-json.js";
import { prVerdict } from "./pr-status.js";
import { ticketQueueChanged } from "./live-topics.js";
import { TicketSequenceStore } from "./sequence-store.js";
import { TicketSequenceEngine, codeOf } from "./sequence-engine.js";
import { repairDefaults } from "./sequence-fixes.js";
import { findSession, worktreeName } from "./sequence-start.js";
import { canonicalKey, sequenceInput } from "./ticket-start-input.js";
import { TicketWorktrees } from "./ticket-worktree.js";
import { authorAllowed, labelKey } from "./ticket.js";

const copy = serverMessages.tickets;
const REPAIR_CACHE_MS = 60_000;
const FRESH_ROUNDS = { failed: 0, lastSha: null, lastReview: null, lastActionAt: null };
// What Retry clears on every path: the park, the fix counters and the merge memory.
const RESET = {
  needsOwner: null,
  rounds: FRESH_ROUNDS,
  forgeFailingSince: null,
  armed: null,
  armedHead: null,
  refused: null,
  starting: false,
  watchSince: null,
};

/** An item as the browser sees it: no start options, folders or forge internals. */
export function publicItem(item) {
  const out = {
    id: item.id,
    source: item.source,
    key: item.key,
    title: item.title,
    url: item.url,
    kind: item.kind,
    origin: item.origin,
    state: item.state,
    addedAt: item.addedAt,
    options: {
      allowMerge: item.options.allowMerge,
      ...(item.options.pipeline?.pipelineId
        ? { pipelineId: item.options.pipeline.pipelineId }
        : {}),
    },
    rounds: { failed: item.rounds.failed },
  };
  for (const name of ["startedAt", "doneAt", "doneBy", "sessionId", "runId"])
    if (item[name] !== undefined) out[name] = item[name];
  if (item.worktree?.branch) out.branch = item.worktree.branch;
  if (item.pr) out.pr = { number: item.pr.number, url: item.pr.url };
  if (item.armed) out.armed = item.armed;
  if (item.repair?.sessionId) out.repair = { sessionId: item.repair.sessionId };
  if (item.needsOwner) out.needsOwner = { ...item.needsOwner };
  if (item.writeBack) out.writeBack = { ...item.writeBack };
  if (item.prUnchecked) out.prUnchecked = true;
  return out;
}

export class TicketSequenceService {
  constructor({ store, engine, tickets, sessions, worktrees, rules, now = Date.now }) {
    // `rules` is the TicketRuleStore: its pickups keep a ticket from starting twice.
    Object.assign(this, { store, engine, tickets, sessions, worktrees, rules, now });
    this.repairCache = new Map();
  }

  async view(projectId) {
    const project = this.tickets.resolveProject(projectId);
    const items = this.store.queue(project.id)?.items ?? [];
    const repair = await this.repairDefaults(project.path);
    return { queue: { items: items.map(publicItem) }, defaults: { repair } };
  }

  /**
   * The repair settings a new pipeline sequence would fall back to. Listing sessions
   * reads every stored session, and the topic reads the view after every saved change,
   * so the answer is kept for REPAIR_CACHE_MS per project folder.
   */
  async repairDefaults(projectPath) {
    const cached = this.repairCache.get(projectPath);
    if (cached && this.now() - cached.at < REPAIR_CACHE_MS) return cached.value;
    let value = null;
    try {
      value = await repairDefaults(this.sessions, projectPath);
    } catch {}
    this.repairCache.set(projectPath, { at: this.now(), value });
    return value;
  }

  async add(projectId, input) {
    const checked = sequenceInput(input);
    const project = this.tickets.resolveProject(projectId);
    const { link: _link, ...accesses } = await this.tickets.accesses(project);
    if (!accesses.github) throw problem(copy.githubRequired, 409);
    const wanted = checked.tickets.map(({ source, key }) => {
      const access = accesses[source];
      if (!access) throw new TicketSourceError("notConnected");
      return { source, key: canonicalKey(source, key, access), access };
    });
    const refuse = () => {
      for (const { source, key } of wanted) {
        if (this.tickets.isStarting(project.id, source, key))
          throw problem(copy.alreadyStarting, 409);
        if (
          !checked.again &&
          (this.tickets.store.findStart(project.id, source, key) ||
            this.rules?.picked(project.id, source, key))
        )
          throw problem(copy.alreadyStarted, 409);
      }
    };
    refuse();
    const entries = [];
    for (const { source, key, access } of wanted) {
      const ticket = await this.tickets.sources[source]
        .get(access, key)
        .catch((error) => Promise.reject(refineNotFound(error, copy.ticketNotFound)));
      entries.push({
        source,
        key: ticket.key,
        title: ticket.title,
        url: ticket.url,
        kind: checked.kind,
        origin: { kind: "manual" },
        options: {
          allowMerge: checked.allowMerge,
          ...(checked.session ? { session: checked.session } : {}),
          ...(checked.pipeline ? { pipeline: checked.pipeline } : {}),
          ...(checked.repair ? { repair: checked.repair } : {}),
        },
      });
    }
    // Again right before the append, in the same tick: a manual start or a rule may
    // have taken a ticket while the tracker was read. The store refuses queued ones.
    refuse();
    this.store.append(project.id, project.path, entries);
    this.engine.nudge(project.id).catch((error) => this.engine.onError(error, "nudge"));
    return this.view(project.id);
  }

  /**
   * Appends the tickets a rule found, in the given order, inside the queue's lock. The
   * rule is read again there: a rule deleted, paused or moved to another label while
   * its source was read appends nothing for its old state, and the accounts it is
   * limited to now decide. An issue of anyone else leaves no pickup, so a wider rule
   * takes it later. A ticket that was picked, queued (done included), started or is
   * being started is skipped; a queued or started one gets a pickup, so it stays
   * skipped once its queue item or start record is pruned. Pickups are written only
   * after the append; when that write fails, the queue item itself keeps the next pass
   * from appending again, and that pass records the missing pickup.
   */
  async appendFromRule(project, ruleId, tickets, { signal } = {}) {
    const outcome = await this.engine.exclusive(project.id, async () => {
      // The monitor (its signal) or the engine closed while the lock was awaited.
      if (signal?.aborted || this.engine.closed) return { added: [], full: false };
      const rule = this.rules.rule(project.id, ruleId);
      if (!rule || rule.paused) return { added: [], full: false };
      const label = labelKey(rule.label);
      const fresh = [];
      const repaired = [];
      for (const ticket of tickets) {
        if (ticket?.source !== rule.source || typeof ticket.key !== "string") continue;
        if (!(ticket.labels ?? []).some((name) => labelKey(name) === label)) continue;
        if (!authorAllowed(rule.authors, ticket)) continue;
        if (fresh.some((other) => other.key === ticket.key)) continue;
        const { source, key } = ticket;
        if (this.rules.picked(project.id, source, key)) continue;
        // A queue item of any origin or a start record already holds the ticket: it
        // is recorded as picked, so it stays skipped after either record is pruned.
        const queued = this.store.find(project.id, source, key);
        if (queued) {
          repaired.push({
            source,
            key,
            ruleId: queued.origin.kind === "rule" ? queued.origin.ruleId : rule.id,
            itemId: queued.id,
            at: queued.addedAt,
          });
          continue;
        }
        const started = this.tickets.store.findStart(project.id, source, key);
        if (started) {
          // `itemId` names the start record here.
          repaired.push({
            source,
            key,
            ruleId: rule.id,
            itemId: started.id,
            at: started.startedAt,
          });
          continue;
        }
        if (this.tickets.isStarting(project.id, source, key)) continue;
        fresh.push(ticket);
      }
      const chosen = fresh.slice(0, this.store.freeSlots(project.id));
      const full = chosen.length < fresh.length;
      let items = [];
      if (chosen.length) {
        const queue = this.store.append(
          project.id,
          project.path,
          chosen.map((ticket) => ({
            source: ticket.source,
            key: ticket.key,
            title: ticket.title,
            url: ticket.url,
            kind: rule.kind,
            // The limit goes along: it is checked again whenever the ticket is read.
            origin: {
              kind: "rule",
              ruleId: rule.id,
              ...(rule.authors ? { authors: rule.authors } : {}),
            },
            options: rule.options,
          })),
        );
        // Appended items are active and last; pruning drops done items only.
        items = queue.items.slice(-chosen.length);
      }
      const at = this.now();
      const pickups = [
        ...repaired,
        ...items.map((item) => ({
          source: item.source,
          key: item.key,
          ruleId: rule.id,
          itemId: item.id,
          at,
        })),
      ];
      try {
        this.rules.addPickups(project.id, pickups);
      } catch (error) {
        this.engine.onError(error, "rule-pickups");
      }
      return { added: items.map((item) => item.key), full };
    });
    // The lock already steps the queue after the append; this coalesces into it.
    if (outcome.added.length)
      this.engine.nudge(project.id).catch((error) => this.engine.onError(error, "nudge"));
    return outcome;
  }

  /** Whether a sequence item names the run (Return to stage refuses it then). */
  watchesRun(runId) {
    return this.store.watchingRun(runId);
  }

  /** A pipeline run changed (PipelineEngine onChange). */
  runChanged(run) {
    this.engine.runChanged(run);
  }

  /** Runs `action(project, item)` on one item inside the queue's lock. */
  async withItem(projectId, itemId, action) {
    const project = this.tickets.resolveProject(projectId);
    await this.engine.exclusive(project.id, async () => {
      const item = this.store
        .queue(project.id)
        ?.items.find((entry) => entry.id === itemId);
      if (!item) throw problem(copy.itemNotFound, 404);
      await action(project, item);
    });
    return this.view(project.id);
  }

  /**
   * A parked item tries again with fresh fix counters: an open (or merged) pull request
   * is watched again; otherwise the ticket starts afresh.
   */
  retry(projectId, itemId) {
    return this.withItem(projectId, itemId, async (project, item) => {
      if (item.state !== "needs-owner") throw problem(copy.itemBusy, 409);
      // A run that still works or waits (sent back to a stage, say) is not replaced.
      const run = item.runId ? await this.engine.readRun(item.runId) : null;
      if (run && !["completed", "failed", "cancelled"].includes(run.status))
        throw problem(copy.itemRunActive, 409);
      let next = item;
      // The ticket's session still runs without a PR: it is watched again (its start
      // resumed: the task goes out under the same delivery id), never launched twice.
      if (!item.pr && item.kind === "session" && (await this.liveSession(item))) {
        this.store.patch(project.id, item.id, {
          ...RESET,
          state: "running",
          starting: true,
          watchSince: this.now(),
        });
        return;
      }
      if (item.pr) {
        // An unreadable PR is watched again: the engine's forge clock bounds the wait.
        const snapshot = await this.readPr(project, item).catch(() => null);
        if (!snapshot || prVerdict(snapshot).status !== "closed") {
          this.store.patch(project.id, item.id, { ...RESET, state: "awaiting-merge" });
          return;
        }
        // A PR closed unmerged: the next attempt starts on a new branch from the
        // freshly fetched default branch, in a new folder; the old one stays.
        const { worktree: _old, ...rest } = item;
        next = { ...rest, attempt: (item.attempt ?? 1) + 1 };
      }
      const worktree =
        next.kind === "session" ? await this.leftover(project, next) : null;
      this.store.patch(project.id, item.id, {
        ...RESET,
        ...(next.attempt ? { attempt: next.attempt } : {}),
        state: "waiting",
        sessionId: null,
        runId: null,
        startedAt: null,
        pr: null,
        repair: null,
        worktree,
      });
    });
  }

  async liveSession(item) {
    if (!item.sessionId) return null;
    return findSession(this.engine, item);
  }

  /**
   * The folder an earlier attempt left in `.worktrees/` (AgentPier never removes one):
   * kept for the new session when it is that attempt's clean worktree on its branch,
   * refused otherwise, so nothing the owner may still need is reused or overwritten.
   */
  async leftover(project, item) {
    const found = await this.worktrees.inspect({
      projectPath: this.store.queue(project.id)?.repoPath ?? project.path,
      name: worktreeName(item),
    });
    if (!found.exists) return null;
    if (
      found.worktree &&
      found.clean &&
      item.worktree?.cwd === found.cwd &&
      item.worktree.branch &&
      found.branch === item.worktree.branch
    )
      return item.worktree;
    throw problem(copy.worktreeLeftover, 409);
  }

  /**
   * The owner finished the ticket elsewhere: the queue moves on, the tracker stays. A
   * pull request AgentPier may have armed is disarmed first, since nobody watches it
   * afterwards (it must not merge past a later "changes requested"). When GitHub cannot
   * be read, only `force` (the owner confirmed) goes on; the item then records that its
   * PR may still be armed.
   */
  markDone(projectId, itemId, { force = false } = {}) {
    return this.withItem(projectId, itemId, async (project, item) => {
      if (item.state === "running" || item.state === "done")
        throw problem(copy.itemBusy, 409);
      const unchecked = await this.disarmOrForce(project, item, force);
      this.store.patch(project.id, item.id, {
        state: "done",
        doneBy: "owner",
        doneAt: this.now(),
        starting: false,
        ...(unchecked ? { prUnchecked: true } : {}),
      });
    });
  }

  /**
   * Removes an item; an armed pull request is disarmed (or, with `force`, left as it may
   * be when GitHub cannot be read). A running item may go too: its session or run stays,
   * and nobody watches or merges its pull request afterwards.
   */
  async remove(projectId, itemId, { force = false } = {}) {
    let unchecked = null;
    const view = await this.withItem(projectId, itemId, async (project, item) => {
      if (await this.disarmOrForce(project, item, force))
        unchecked = { key: item.key, pr: { number: item.pr.number, url: item.pr.url } };
      this.store.remove(project.id, item.id);
    });
    return unchecked ? { ...view, unchecked } : view;
  }

  /**
   * Disarms a PR AgentPier may have armed. True when GitHub could not be read or
   * refused and the owner confirmed to go on; without `force` that refuses the action.
   */
  async disarmOrForce(project, item, force) {
    if (!this.mayBeArmed(item)) return false;
    try {
      await this.disarm(project, item);
      return false;
    } catch (error) {
      if (!force) throw problem(copy.prUnreadable, 409);
      this.engine.onError(error, "owner-disarm");
      return true;
    }
  }

  /**
   * A parked or watched item whose PR AgentPier may merge. The engine saves
   * `armed`/`armedHead` only after the arm call, so an unrecorded arm is possible and
   * GitHub is read.
   */
  mayBeArmed(item) {
    const watched = item.state === "needs-owner" || item.state === "awaiting-merge";
    return watched && !!item.pr && item.options.allowMerge;
  }

  /** Turns GitHub's auto-merge off or takes the PR out of the merge queue. */
  async disarm(project, item) {
    const snapshot = await this.readPr(project, item);
    if (snapshot.state !== "OPEN") return;
    const { github } = await this.tickets.accesses(project);
    if (snapshot.inMergeQueue) await this.engine.forge.dequeue(github, snapshot);
    if (snapshot.autoMerge) await this.engine.forge.disableAutoMerge(github, snapshot);
  }

  async readPr(project, item) {
    const { github } = await this.tickets.accesses(project);
    if (!github) throw problem(copy.githubRequired, 409);
    try {
      return await this.engine.forge.readPullRequest(
        github,
        item.pr.number,
        this.engine.signal(),
      );
    } catch (error) {
      this.engine.onError(error, "owner-read-pr");
      throw error instanceof TicketSourceError
        ? error
        : new TicketSourceError(
            codeOf(error) === "notFound" ? "notFound" : "unavailable",
          );
    }
  }
}

/**
 * The sequence store, worktrees, engine and service of the application. The run queue,
 * pipelines and launch bind late: they exist only after createServices returns.
 */
export function createTicketSequenceServices(services, { tickets, rules }) {
  const { config } = services;
  const ticketSequenceStore = new TicketSequenceStore({
    dataDir: config.dataDir,
    log: (line) => console.error(`AgentPier ${line}`),
    onChange: (projectId) => ticketQueueChanged(services.live, projectId),
  });
  const ticketWorktrees = new TicketWorktrees({
    dataDir: config.dataDir,
    github: services.github,
    startGuard: (cwd) => services.deletionGuard?.refuse(cwd),
  });
  const sessions = {
    list: (...args) => services.sessions.list(...args),
    stop: (...args) => services.sessions.stop(...args),
  };
  const ticketSequenceEngine = new TicketSequenceEngine({
    store: ticketSequenceStore,
    tickets,
    worktrees: ticketWorktrees,
    launch: (...args) => services.launch(...args),
    chatDelivery: services.chatDelivery,
    sessions,
    activity: services.activity,
    runQueue: {
      add: (...args) => services.pipelineQueue.add(...args),
      find: (...args) => services.pipelineQueue.find(...args),
    },
    pipelines: { get: (...args) => services.pipelines.get(...args) },
    notifications: services.notifications,
    live: () => services.live,
    ...config.ticketSequences,
  });
  const ticketSequences = new TicketSequenceService({
    store: ticketSequenceStore,
    engine: ticketSequenceEngine,
    tickets,
    sessions,
    worktrees: ticketWorktrees,
    rules,
  });
  return { ticketSequenceStore, ticketWorktrees, ticketSequenceEngine, ticketSequences };
}
