import path from "node:path";
import { pidStart } from "../../../vendor/agentbus/core/proc.js";
import { sanitizeName } from "../../../vendor/agentbus/hooks/register.js";
import { cliDefinition, isCodingCli } from "../clis/catalog.js";
import { register, registerPeer, trustedPeers, unregister } from "./agentbus-runtime.js";

const pluginBridge = (id) =>
  isCodingCli(id) && cliDefinition(id).capabilities.pluginBridge;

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
  /** Peer addresses of the sessions `missing` returns, as peers_list names them. */
  waiting(ctx, sessions, peers) {
    return this.missing(ctx, sessions, peers).map(
      ({ session, target }) =>
        `${session.tool}:${sanitizeName(
          `${path.basename(target.launch.cwd)}-${session.id.slice(-6)}`,
        )}`,
    );
  }
  /** Registers what can be registered, waiting at most `wait` ms for the lookups. */
  async run(ctx, sessions, peers) {
    if (!this.broker.bus.bindings?.resolve) return;
    const tasks = this.missing(ctx, sessions, peers)
      .filter(({ session }) => !pluginBridge(session.tool))
      .slice(0, 8)
      .map((entry) => this.attempt(entry));
    if (!tasks.length) return;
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
      (known.pending || Date.now() - known.time < this.retryAfter)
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
    const bound = await this.broker.bus.bindings.resolve(session, { forInput: true });
    if (
      this.broker.closed ||
      typeof bound?.id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(bound.id) ||
      !Number.isSafeInteger(bound.pid) ||
      bound.pid <= 1
    )
      return false;
    const start = pidStart(bound.pid);
    const current = this.broker.access.record(session.id);
    const row = await this.broker.bus.sessions.get(session.id);
    if (
      !start ||
      this.broker.closed ||
      current.record.generation !== generation ||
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
