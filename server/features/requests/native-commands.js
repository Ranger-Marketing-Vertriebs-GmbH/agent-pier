import { randomUUID } from "node:crypto";
import { send as write } from "./wire.js";
import { taskStopError } from "../chat/task-control.js";
import { serverRuns } from "../clis/opencode/server-state.js";

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_REASON = 500;
const MAX_PENDING = 64;
const unsent = () => Object.assign(taskStopError.channelDown(), { unsent: true });

/**
 * Commands AgentPier sends to the owner of a session's native request channel
 * (native-channel.js), each answered with a result: `{ type: "command", id, name,
 * params }` out, `{ type: "command-result", id, ok, reason?, data? }` back. A socket
 * takes commands only once the broker authenticated it as the session's owner (its
 * hello named the session and carried the launch's token) and the hello offered
 * `commands: true`. Every process holding the launch token (the CLI's shells inherit
 * it) can say such a hello, so the first commands socket of a session keeps the
 * commands while it is open: a later one with another epoch is no commands socket,
 * and only a reconnect of the same channel (same epoch) or a newer launch (another
 * token) takes over. Once it closed, the next commands hello joins. The server makes every command id, and only the
 * socket a command went to settles it with a result for that id.
 * Held in memory: a closed socket or a timeout ends what it had pending. So is where
 * the OpenCode server of the session answers, with its password: only the commands
 * socket reports it, it goes when that socket closes or the launch is replaced, and
 * nothing but `serverState` hands it out.
 */
export class NativeCommands {
  /**
   * `onChange(sessionId)` hears that a session's command channel came up or went
   * down. `onTasks(sessionId, push)` hears the tasks the commands socket reports it
   * can stop (a `tasks` push, codex-tasks.js), and `onTasks(sessionId, null)` once that
   * socket closed. `onServer(sessionId)` hears that the session's OpenCode server
   * answers and takes commands. `onCut(sessionId, push)` keeps the text of a reply the
   * CLI gave up and does not record (a `stream-cut` push).
   */
  constructor({
    onChange = () => {},
    onTasks = () => {},
    onServer = () => {},
    onCut = () => {},
  } = {}) {
    this.onCut = onCut;
    this.onChange = onChange;
    this.onTasks = onTasks;
    this.onServer = onServer;
    // The commands socket of each session.
    this.sockets = new Map();
    // What each of them reported about its OpenCode server.
    this.servers = new Map();
    this.pending = new Map();
  }
  /** An authenticated owner socket said hello. */
  joined(socket, hello) {
    if (hello?.commands !== true || !socket.owner) return;
    const id = socket.owner.id;
    const current = this.sockets.get(id);
    if (
      current &&
      current !== socket &&
      !current.destroyed &&
      current.owner.epoch !== socket.owner.epoch &&
      // The broker checked both tokens against the launch file: this one is newer.
      current.owner.token === socket.owner.token
    )
      return;
    // What a replaced socket had pending fails once the broker closes it; what
    // another launch (another epoch) reported is not this one's.
    this.sockets.set(id, socket);
    if (current && current.owner.epoch !== socket.owner.epoch) {
      this.servers.delete(id);
      this.reportTasks(id, null);
    }
    if (!current) this.changed(id);
  }
  /** The socket closed: it takes no commands, and what it had pending fails. */
  left(socket) {
    for (const [key, entry] of this.pending)
      if (entry.socket === socket) this.settle(key, null, taskStopError.channelDown());
    const id = socket.owner?.id;
    if (this.sockets.get(id) !== socket) return;
    this.sockets.delete(id);
    this.servers.delete(id);
    this.reportTasks(id, null);
    this.changed(id);
  }
  /** The session's launch is over or replaced: its socket, if still open, is nobody's. */
  forget(sessionId) {
    const socket = this.sockets.get(sessionId);
    if (socket) this.left(socket);
  }
  /** A `tasks` push counts only from the session's commands socket. */
  tasks(socket, push) {
    const id = socket.owner?.id;
    if (id && this.sockets.get(id) === socket) this.reportTasks(id, push);
  }
  /** A `server` push counts only from the session's commands socket. */
  server(socket, { url, password, pid }) {
    const id = socket.owner?.id;
    if (!id || this.sockets.get(id) !== socket) return;
    this.servers.set(id, { url, password, pid });
    try {
      this.onServer(id);
    } catch {
      /* Advisory: whoever needs the session asks for its state. */
    }
  }
  /** `{ url, password, pid }` of the session's running OpenCode server, or null. */
  serverState(sessionId) {
    const state = this.servers.get(sessionId);
    return state && serverRuns(state) ? state : null;
  }
  reportTasks(sessionId, push) {
    try {
      this.onTasks(sessionId, push);
    } catch {
      /* Advisory: the next report replaces it. */
    }
  }
  /** A message of an authenticated socket; true when it was a command result. */
  receive(socket, message) {
    if (message?.type !== "command-result") return false;
    const entry = typeof message.id === "string" && this.pending.get(message.id);
    // Only the socket the command went to answers it.
    if (!entry || entry.socket !== socket) return true;
    this.settle(message.id, {
      ok: message.ok === true,
      ...(typeof message.reason === "string"
        ? { reason: message.reason.slice(0, MAX_REASON) }
        : {}),
      ...(message.data !== undefined ? { data: message.data } : {}),
    });
    return true;
  }
  connected(sessionId) {
    return this.sockets.has(sessionId);
  }
  /**
   * Send `{ name, params }` to the session's commands socket. Resolves the
   * owner's `{ ok, reason?, data? }`; rejects TASK_STOP_CHANNEL_DOWN without such a
   * socket or when it closes first, and TASK_STOP_TIMEOUT after `timeoutMs`. The error
   * is `unsent` when the command never left.
   */
  send(sessionId, { name, params } = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const socket = this.sockets.get(sessionId);
    if (!socket || socket.destroyed || this.pending.size >= MAX_PENDING)
      return Promise.reject(unsent());
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.settle(id, null, taskStopError.timeout()),
        timeoutMs,
      );
      timer.unref?.();
      this.pending.set(id, { socket, resolve, reject, timer });
      if (!write(socket, { type: "command", id, name, params: params ?? {} }))
        this.settle(id, null, unsent());
    });
  }
  settle(id, result, error) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve(result);
  }
  changed(sessionId) {
    try {
      this.onChange(sessionId);
    } catch {
      /* Advisory: the next chat read still asks connected(). */
    }
  }
}
