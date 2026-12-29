import path from "node:path";
import { pidStart } from "../../../vendor/agentbus/core/proc.js";
import { sanitizeName } from "../../../vendor/agentbus/hooks/register.js";
import { cliDefinition, isCodingCli } from "../clis/catalog.js";
import { register, registerPeer, trustedPeers, unregister } from "./agentbus-runtime.js";

/** Whether only the host registers a session of `tool`: OpenCode has no hook for it. */
export const hostRegistered = (tool) =>
  isCodingCli(tool) && cliDefinition(tool).capabilities.hostRegistration;
// Where OpenCode names the conversation that calls an MCP tool, in the call's `_meta`.
const CALLER_META = "ai.opencode/sessionID";

/**
 * Registers running sessions that have not registered themselves.
 *
 * A hook-registered CLI joins the bus when its SessionStart or UserPromptSubmit hook
 * runs. Codex runs SessionStart with the first prompt, so a session that was started
 * or resumed and then left waiting stays unknown to its peers. When another session
 * lists peers or sends, the host registers such a session from its native binding:
 * the thread and the process the server itself found in the session's pane
 * (native-session-process.js), never a claim of the session. A binding that names no
 * process (a hook receipt, an unknown thread) registers nothing; the session then
 * joins with its next prompt as before.
 *
 * An OpenCode session has no hook at all. The host registers it, its own calls
 * included, from the session id and server process its launch reported
 * (requests/opencode-launch.js), and again when the terminal shows another
 * conversation: a peer is the conversation the user sees. A headless pipeline turn has
 * no such launch; its pane's process stands for it. Such a session is reachable only
 * while AgentPier can hand its server a prompt (`commands`, native-commands.js).
 */
export class AgentBusHostRegistration {
  constructor(broker) {
    this.broker = broker;
    // One lookup per session launch at a time; a failed one rests before the next.
    this.attempts = new Map();
    this.wait = 4000;
    this.retryAfter = 10000;
  }
  /** The other sessions of `ctx`'s project that run with AgentBus and have no peer. */
  missing(ctx, sessions, peers) {
    const result = [];
    for (const session of sessions) {
      if (session.id === ctx.launch.id || session.status !== "running") continue;
      try {
        const target = this.broker.access.record(session.id);
        if (target.h !== ctx.h || !this.broker.access.matches(session, target)) continue;
        if (
          !peers.some(
            (peer) =>
              peer.alive &&
              peer.agentpierSessionId === session.id &&
              peer.brokerGeneration === target.record.generation,
          )
        )
          result.push({ session, target });
      } catch {
        /* A session without current access is not part of the bus. */
      }
    }
    return result;
  }
  /** Whether a message to `session` can wake it. */
  reachable(session) {
    return (
      !hostRegistered(session.tool) ||
      this.broker.bus.commands?.connected(session.id) === true
    );
  }
  /**
   * The conversation a tool call names, null when an OpenCode call names none, or
   * undefined where the call says nothing about the peer: another CLI, or a headless
   * turn, whose process is the peer.
   */
  caller(ctx, params) {
    if (!hostRegistered(ctx.launch.tool) || ctx.session.pipeline?.headless) return;
    const native = params._meta?.[CALLER_META];
    return typeof native === "string" ? native : null;
  }
  /** Peer addresses of the `missing` sessions that join with their next prompt. */
  waiting(ctx, sessions, peers) {
    return this.names(ctx, sessions, peers, false);
  }
  /** Those of the `missing` sessions the host has no connection to. */
  unreachable(ctx, sessions, peers) {
    return this.names(ctx, sessions, peers, true);
  }
  names(ctx, sessions, peers, byHost) {
    return this.missing(ctx, sessions, peers)
      .filter(({ session }) => hostRegistered(session.tool) === byHost)
      .map(
        ({ session, target }) =>
          `${session.tool}:${sanitizeName(
            `${path.basename(target.launch.cwd)}-${session.id.slice(-6)}`,
          )}`,
      );
  }
  /**
   * Registers what the host can register: the caller, when only the host does, and
   * with `others` the project's other sessions.
   */
  async run(ctx, sessions, peers, { others = true } = {}) {
    const own = sessions.filter(({ id }) => id === ctx.launch.id);
    const missing = others
      ? this.missing(ctx, sessions, peers).filter(
          ({ session }) => !hostRegistered(session.tool),
        )
      : [];
    await Promise.all([
      this.settle(missing.slice(0, 8)),
      this.refresh(others ? sessions : own, ctx.h),
    ]);
  }
  /**
   * Brings the host-registered ones of `sessions`, in the project folder `home` when it
   * is given, to the conversation they show now.
   */
  async refresh(sessions, home) {
    const entries = [];
    for (const session of sessions) {
      if (session.status !== "running" || !hostRegistered(session.tool)) continue;
      try {
        const target = this.broker.access.record(session.id);
        if (home && target.h !== home) continue;
        if (this.broker.access.matches(session, target))
          entries.push({ session, target });
      } catch {
        /* A session without current access is not part of the bus. */
      }
    }
    await this.settle(entries);
  }
  /**
   * Registers one session whose server just answered. A lookup that began before may
   * have missed it, so this waits for that one and looks again.
   */
  async join(session) {
    const target = this.broker.access.record(session.id);
    if (!this.broker.access.matches(session, target)) return;
    const known = this.attempts.get(session.id);
    if (known?.pending) await known.promise;
    await this.attempt({ session, target });
  }
  /** Attempts every entry, waiting at most `wait` ms for the lookups. */
  async settle(entries) {
    if (!entries.length || !this.broker.bus.bindings?.resolve) return;
    const tasks = entries.map((entry) => this.attempt(entry));
    let timer;
    await Promise.race([
      Promise.all(tasks),
      new Promise((resolve) => {
        timer = setTimeout(resolve, this.wait);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
  }
  attempt({ session, target }) {
    const generation = target.record.generation;
    const known = this.attempts.get(session.id);
    if (
      known?.generation === generation &&
      (known.pending ||
        // Where a launch reported its server is known without a search.
        (!hostRegistered(session.tool) && Date.now() - known.time < this.retryAfter))
    )
      return known.promise;
    const entry = { generation, pending: true, time: Date.now() };
    entry.promise = this.register(session, generation)
      .catch(() => false)
      .then((registered) => {
        entry.pending = false;
        entry.time = Date.now();
        if (registered && this.attempts.get(session.id) === entry)
          this.attempts.delete(session.id);
      });
    this.attempts.set(session.id, entry);
    return entry.promise;
  }
  async register(session, generation) {
    const bound =
      session.pipeline?.headless && hostRegistered(session.tool)
        ? await this.headless(session)
        : await this.broker.bus.bindings.resolve(session, { forInput: true });
    if (
      this.broker.closed ||
      typeof bound?.id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(bound.id) ||
      !Number.isSafeInteger(bound.pid) ||
      bound.pid <= 1
    )
      return false;
    const current = this.broker.access.record(session.id);
    if (current.record.generation !== generation) return false;
    if (hostRegistered(session.tool) && this.follows(current, session.id, bound))
      return true;
    const start = pidStart(bound.pid);
    const row = await this.broker.bus.sessions.get(session.id);
    if (
      !start ||
      this.broker.closed ||
      // Read again: the session may have ended or been replaced meanwhile.
      this.broker.access.record(session.id).record.generation !== generation ||
      !this.broker.access.matches(row, current)
    )
      return false;
    const peer = registerPeer(current, bound.id, { pid: bound.pid });
    if (peer.pidStart !== start) {
      unregister(current.h, peer.key);
      return false;
    }
    register(current.h, { ...peer, brokerGeneration: generation, hostRegistered: true });
    return true;
  }
  /** Whether the session's peer is `bound` already; peers of other conversations go. */
  follows({ h, record }, id, bound) {
    let found = false;
    for (const peer of trustedPeers(h)) {
      if (peer.agentpierSessionId !== id) continue;
      if (
        peer.alive &&
        peer.brokerGeneration === record.generation &&
        peer.nativeSessionId === bound.id &&
        peer.pid === bound.pid
      )
        found = true;
      else unregister(h, peer.key);
    }
    return found;
  }
  /** The peer of a headless turn: its pane's process, which lives as long as the turn. */
  async headless({ id }) {
    const { sessions } = this.broker.bus;
    const pid = await sessions.tmux([
      "display-message",
      "-p",
      "-t",
      `${sessions.target(id)}:0.0`,
      "#{pane_pid}",
    ]);
    return { id, pid: Number(String(pid).trim()) };
  }
  /**
   * A hook's own registration wins: should the process it proved differ from the one
   * the host registered, the host's entry goes, so it cannot refuse the session.
   */
  yield(ctx, pid) {
    for (const peer of trustedPeers(ctx.h))
      if (
        peer.hostRegistered &&
        peer.agentpierSessionId === ctx.launch.id &&
        peer.pid !== pid
      )
        unregister(ctx.h, peer.key);
  }
  async drain() {
    await Promise.all([...this.attempts.values()].map((entry) => entry.promise));
  }
}
