import { agentText } from "../../lib/i18n/agent-text.js";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { LocalRpcBroker } from "../../lib/local-rpc-broker.js";
import { AgentBusAccess } from "./agentbus-access.js";
import {
  AgentBusHostRegistration,
  hostRegistered,
} from "./agentbus-host-registration.js";
import { AgentBusOpenCodePrompts } from "./agentbus-opencode-prompts.js";
import {
  SEND_BUDGET,
  refusalLogLine,
  sendBudgetRefusal,
} from "./agentbus-send-budget.js";
import { resolveAgentBusProcess } from "./agentbus-process.js";
import { permissionClass } from "./agentbus-permission-class.js";
import {
  registerPeer,
  trustedPeers,
  trustedNudge,
  register,
  unregister,
} from "./agentbus-runtime.js";
import { toolsFor } from "../../../vendor/agentbus/agentpier/runtime.js";
import { agentBusServerName } from "./agentbus-names.js";
import { resolvePeer } from "../../../vendor/agentbus/core/peers.js";
import { createMessage } from "../../../vendor/agentbus/core/message.js";
import {
  agentBusIntro as intro,
  englishTool,
  formatMessages,
  formatPeers,
  nudgeText,
  toolReplies,
} from "./agentbus-tool-text.js";
// CLIs whose queued wake stands for the whole unread batch. An OpenCode session gets one
// per message: its turn may end without a read, and the next message must wake it again.
const batchWake = (tool) => tool === "codex";
// Wakes that run at once, and those that wait for one of them to end.
const MAX_WAKES = 32;
const MAX_WAITING_WAKES = 256;

class PublicError extends Error {
  constructor(code, message, peers) {
    super(message);
    this.public = { code, message };
    if (peers) {
      const clean = (value) =>
        String(value)
          .replace(/[^A-Za-z0-9_.:-]/g, "_")
          .slice(0, 240);
      this.public.peers = peers.slice(0, 10).map((peer) => ({
        key: clean(peer.key),
        name: clean(peer.name),
        runtime: clean(peer.runtime),
      }));
    }
  }
}
function interrupted(promise, signal) {
  if (signal.aborted) return Promise.reject(Error("Wake cancelled."));
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(Error("Wake cancelled."));
    };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}
function samePeer(a, b) {
  return (
    a.key === b.key &&
    a.pid === b.pid &&
    a.pidStart === b.pidStart &&
    a.nativeSessionId === b.nativeSessionId &&
    a.brokerGeneration === b.brokerGeneration
  );
}
function nativeId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(value))
    throw new PublicError(
      "INVALID_NATIVE_SESSION",
      "Supply the exact native session identity from the session adapter.",
    );
  return value;
}
function fields(value, allowed) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new PublicError(
      "INVALID_ARGUMENTS",
      "Use only the fields declared by this AgentBus operation.",
    );
}
export class AgentBusBroker {
  constructor(bus) {
    this.bus = bus;
    this.access = new AgentBusAccess(bus);
    this.hostRegistration = new AgentBusHostRegistration(this);
    this.openCode = new AgentBusOpenCodePrompts(this);
    this.wakes = new Map();
    this.waitingWakes = [];
    // Injectable for tests; send budgets use the stored message timestamps.
    this.now = Date.now;
    this.sendBudget = SEND_BUDGET;
    this.log = (line) => console.warn(line);
    // Keep successful queued hints until their unread batch is fully drained.
    this.queuedNotices = new Map();
    this.transport = new LocalRpcBroker({
      root: bus.root,
      name: "agentbus",
      maxResponse: 1048576,
      timeout: 30000,
      respond: (...args) => this.respond(...args),
    });
    this.ready = this.transport.ready;
  }
  async authorize(credential) {
    if (this.closed) throw Error("AgentBus unavailable.");
    const ctx = await this.access.authorize(credential);
    if (this.closed) throw Error("AgentBus unavailable.");
    return ctx;
  }
  async peers(ctx, sessions) {
    if (this.closed) throw Error("AgentBus unavailable.");
    return trustedPeers(ctx.h).filter((peer) => {
      try {
        const target = this.access.record(peer.agentpierSessionId);
        const row = sessions.find(({ id }) => id === peer.agentpierSessionId);
        return (
          peer.alive &&
          target.h === ctx.h &&
          peer.brokerGeneration === target.record.generation &&
          this.access.matches(row, target) &&
          (row.id === ctx.launch.id || this.hostRegistration.reachable(row))
        );
      } catch {
        return false;
      }
    });
  }
  /**
   * The caller's own peer. `native` is the conversation the call names; undefined skips
   * the check, null (an OpenCode call that names none) never matches.
   */
  self(ctx, peers, native) {
    const hits = peers.filter((peer) => peer.agentpierSessionId === ctx.launch.id);
    if (hits.length !== 1)
      throw new PublicError(
        "NOT_REGISTERED",
        hostRegistered(ctx.launch.tool)
          ? "AgentPier has no connection to this session yet. Try again in a few seconds; if that does not help, ask the user to reload the session."
          : "The native session is not registered. Review the session hooks or reload the session before trying again.",
      );
    if (native !== undefined && hits[0].nativeSessionId !== native)
      throw new PublicError(
        "NOT_REGISTERED",
        "AgentBus belongs to the conversation open in this session's terminal, not to a subagent or another conversation. Leave this call to that conversation.",
      );
    return hits[0];
  }
  async register(credential, params) {
    fields(params, ["nativeSessionId", "pid", "event"]);
    nativeId(params.nativeSessionId);
    const before = await this.authorize(credential);
    const proof = await resolveAgentBusProcess({
      session: before.session,
      launch: before.launch,
      claimedPid: params.pid,
      sessions: this.bus.sessions,
    });
    const ctx = await this.authorize(credential);
    if (ctx.record.generation !== before.record.generation)
      throw Error("AgentBus registration expired.");
    this.hostRegistration.yield(ctx, proof.pid);
    const peer = registerPeer(ctx, params.nativeSessionId, { pid: proof.pid });
    if (peer.pidStart !== proof.pidStart) {
      unregister(ctx.h, peer.key);
      throw Error("AgentBus process changed.");
    }
    register(ctx.h, { ...peer, brokerGeneration: ctx.record.generation });
    return { ctx, peer };
  }
  async remove(credential, params) {
    nativeId(params.nativeSessionId);
    const ctx = await this.authorize(credential);
    for (const peer of trustedPeers(ctx.h))
      if (
        peer.agentpierSessionId === ctx.launch.id &&
        peer.nativeSessionId === params.nativeSessionId
      )
        unregister(ctx.h, peer.key);
  }
  scheduleWake(ctx, target, from, message) {
    if (this.closed) return;
    if (this.wakes.size >= MAX_WAKES) {
      if (this.waitingWakes.length < MAX_WAITING_WAKES)
        this.waitingWakes.push([ctx, target, from, message]);
      else this.wakeFailed(ctx, target, "too many wakes wait");
      return;
    }
    const noticeId = target.agentpierSessionId;
    const previous = this.queuedNotices.get(noticeId);
    if (previous && samePeer(previous.target, target)) return;
    const controller = new AbortController();
    const notice = { target, controller };
    if (batchWake(target.runtime)) {
      previous?.controller.abort();
      this.queuedNotices.set(noticeId, notice);
    }
    let delivered = false;
    const timer = setTimeout(() => controller.abort("timeout"), 20000);
    timer.unref();
    const task = Promise.resolve()
      .then(async () => {
        delivered = await this.wake(ctx, target, from, message, controller.signal);
        return "not taken";
      })
      // Delivery is durable; an advisory wake may fail.
      .catch((error) => error?.code || error?.name || "error")
      .then((reason) => {
        // Cancelled: the inbox was read, a newer wake took over or the session ended.
        const expired = controller.signal.reason === "timeout";
        if (!delivered && (expired || !controller.signal.aborted))
          this.wakeFailed(ctx, target, expired ? "timeout" : reason);
      })
      .finally(() => {
        clearTimeout(timer);
        this.wakes.delete(task);
        if (!delivered && this.queuedNotices.get(noticeId) === notice)
          this.queuedNotices.delete(noticeId);
        // One that finds a wake for its session queued starts none: go on to the next.
        while (this.waitingWakes.length && this.wakes.size < MAX_WAKES)
          this.scheduleWake(...this.waitingWakes.shift());
      });
    this.wakes.set(task, controller);
  }
  /** Logs a wake that did not reach its session, unless nothing is unread any more. */
  wakeFailed(ctx, target, reason) {
    if (this.closed) return;
    try {
      if (!this.bus.queue(ctx.h).summary(target.key).count) return;
    } catch {
      // The queue cannot say: the line is written.
    }
    this.log(
      `AgentBus: session ${target.agentpierSessionId} could not be woken for a message (${reason}). The message stays unread in its inbox.`,
    );
  }
  async drainWakes() {
    while (this.wakes.size) await Promise.all([...this.wakes.keys()]);
  }
  async wake(ctx, target, from, message, signal) {
    if (this.closed || signal.aborted) return false;
    const record = this.access.record(target.agentpierSessionId);
    if (record.record.generation !== target.brokerGeneration) return false;
    const count = this.bus.queue(ctx.h).summary(target.key).count;
    if (!count) return false;
    const text = nudgeText(count, from.name, message.id);
    if (batchWake(target.runtime) || hostRegistered(target.runtime)) {
      const session = await interrupted(
        this.bus.sessions.get(target.agentpierSessionId),
        signal,
      );
      if (this.closed || signal.aborted) return false;
      const binding = await interrupted(
        this.bus.bindings?.resolve(session, { forInput: true }),
        signal,
      );
      if (this.closed || signal.aborted) return false;
      if (binding?.id !== target.nativeSessionId) return false;
      const current = this.access.record(target.agentpierSessionId);
      if (this.closed || current.record.generation !== target.brokerGeneration)
        return false;
    }
    let fromMode;
    if (target.runtime === "claude") {
      // A mismatched or bypass-vs-missing class makes Claude Code hold the wake.
      const sender = await interrupted(
        Promise.resolve()
          .then(() => this.bus.sessions.get(from.agentpierSessionId))
          .catch(() => null),
        signal,
      );
      if (this.closed || signal.aborted) return false;
      fromMode = permissionClass(sender);
    }
    if (!trustedPeers(ctx.h).some((peer) => peer.alive && samePeer(peer, target)))
      return false;
    if (!this.bus.queue(ctx.h).summary(target.key).count) return false;
    if (hostRegistered(target.runtime))
      return interrupted(this.openCode.wake(target, message, text), signal);
    // What the wake runs or reads comes from the server's own copy of the launch.
    const { launch } = this.access.record(target.agentpierSessionId);
    return trustedNudge(ctx.h, launch, target, text, from.name, {
      signal,
      fromMode,
      exec: (command, args, options) =>
        new Promise((resolve, reject) => {
          execFile(
            command,
            args,
            { ...options, timeout: 15000, signal },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
          );
        }),
    });
  }
  async call(credential, name, args = {}, signal, native) {
    const allowed = {
      peers_list: [],
      peer_send: ["to", "text", "replyTo"],
      inbox_read: ["messageId"],
    }[name];
    if (!allowed)
      throw new PublicError(
        "UNKNOWN_TOOL",
        "Use peers_list, peer_send or inbox_read. Check tools/list for their schemas.",
      );
    fields(args, allowed);
    const before = await this.authorize(credential);
    const sessions = await this.bus.sessions.list();
    // Reading the inbox needs no other peer; listing and sending look for them.
    const others = name !== "inbox_read";
    const known = await this.peers(before, sessions);
    await this.hostRegistration.run(before, sessions, known, { others });
    const candidates = await this.peers(before, sessions);
    const ctx = await this.authorize(credential);
    if (ctx.record.generation !== before.record.generation)
      throw Error("AgentBus access expired.");
    if (signal?.aborted) throw Error("AgentBus request cancelled.");
    const peers = trustedPeers(ctx.h).filter(
      (peer) => peer.alive && candidates.some((candidate) => samePeer(peer, candidate)),
    );
    const self = this.self(ctx, peers, native);
    if (name === "peers_list")
      return formatPeers(
        peers.filter((peer) => peer.key !== self.key),
        this.hostRegistration.waiting(ctx, sessions, peers),
        this.hostRegistration.unreachable(ctx, sessions, peers),
      );
    const queue = this.bus.queue(ctx.h);
    if (name === "peer_send") {
      if (typeof args.to !== "string" || !args.to || args.to.length > 240)
        throw new PublicError(
          "INVALID_RECIPIENT",
          "Supply a peer key or name from peers_list as to.",
        );
      if (
        args.replyTo !== undefined &&
        (typeof args.replyTo !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9_-]{0,239}$/.test(args.replyTo))
      )
        throw new PublicError(
          "INVALID_REPLY_TO",
          "Use a message ID returned by inbox_read as replyTo, or omit replyTo.",
        );
      if (typeof args.text !== "string" || !args.text.trim())
        throw new PublicError("EMPTY_TEXT", "Supply a non-empty message string as text.");
      if (Buffer.byteLength(args.text) > 16384)
        throw new PublicError(
          "TEXT_TOO_LARGE",
          "Shorten text to at most 16 KiB of UTF-8 before sending.",
        );
      let target;
      try {
        target = resolvePeer(peers, args.to);
      } catch (error) {
        if (error.code === "UNKNOWN_PEER")
          throw new PublicError(
            "UNKNOWN_PEER",
            `No reachable peer matches ${JSON.stringify(args.to)}. Use peers_list and send to an exact peer key.`,
            peers.filter((peer) => peer.key !== self.key),
          );
        if (error.code === "AMBIGUOUS")
          throw new PublicError(
            "AMBIGUOUS_PEER",
            `Several peers match ${JSON.stringify(args.to)}. Choose an exact peer key from these candidates or peers_list.`,
            error.candidates,
          );
        throw error;
      }
      if (target.key === self.key)
        throw new PublicError(
          "SELF_SEND",
          "Choose another peer from peers_list; sending to this session is not supported.",
        );
      const active = this.access.record(target.agentpierSessionId);
      if (active.record.generation !== target.brokerGeneration)
        throw new PublicError(
          "RECIPIENT_UNAVAILABLE",
          "The recipient changed or stopped. Refresh peers_list before sending.",
        );
      const now = this.now();
      const budget = { sender: self, recipient: target, replyTo: args.replyTo, now };
      const refusal = sendBudgetRefusal(queue, budget, this.sendBudget);
      if (refusal) {
        this.log(refusalLogLine(refusal, self, target));
        throw new PublicError("SEND_BUDGET", refusal.message);
      }
      const message = createMessage(
        {
          from: self,
          to: target.key,
          toName: target.name,
          text: args.text,
          replyTo: args.replyTo,
        },
        now,
      );
      queue.enqueue(message);
      this.scheduleWake(ctx, target, self, message);
      return toolReplies.sent(target.name, message.id);
    }
    if (
      args.messageId !== undefined &&
      (typeof args.messageId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,239}$/.test(args.messageId))
    )
      throw new PublicError(
        "INVALID_MESSAGE_ID",
        "Use the message ID from the notification as messageId, or omit messageId to read the next unread messages.",
      );
    const state =
      args.messageId === undefined ? null : queue.messageStatus(self.key, args.messageId);
    const owner = randomUUID(),
      claim = queue.claim(self.key, owner, Date.now(), 30000, 8);
    if (!claim.rows.length)
      return state === "acked" ? toolReplies.alreadyRead : toolReplies.noNewMessages;
    let result = formatMessages(claim.rows);
    if (claim.rows.length === 8) result += toolReplies.moreMayWait;
    if (Buffer.byteLength(JSON.stringify(result)) > 900000)
      throw Error("AgentBus inbox output exceeds its budget.");
    if (queue.ack(owner, claim.claimIds) !== claim.claimIds.length)
      throw Error("AgentBus acknowledgement failed.");
    if (!queue.summary(self.key).count) {
      const notice = this.queuedNotices.get(self.agentpierSessionId);
      notice?.controller.abort();
      this.queuedNotices.delete(self.agentpierSessionId);
    }
    return result;
  }
  async respond(credential, request, signal) {
    if (
      !request ||
      Array.isArray(request) ||
      request.jsonrpc !== "2.0" ||
      typeof request.method !== "string" ||
      (request.id !== undefined &&
        typeof request.id !== "string" &&
        !(typeof request.id === "number" && Number.isFinite(request.id)))
    )
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON request." },
      };
    // Notifications have no response, including when their grant was revoked.
    if (request.id === undefined) return null;
    const reply = (result) => ({ jsonrpc: "2.0", id: request.id, result });
    try {
      const ctx = await this.authorize(credential);
      const params = request.params || {};
      switch (request.method) {
        case "initialize":
          return reply({
            protocolVersion: [
              "2024-11-05",
              "2025-03-26",
              "2025-06-18",
              "2025-11-25",
            ].includes(params.protocolVersion)
              ? params.protocolVersion
              : "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: agentBusServerName, version: "2.0.0" },
            instructions: intro,
          });
        case "ping":
          return reply({});
        case "tools/list":
          return reply({
            tools: toolsFor(ctx).map(englishTool),
          });
        case "tools/call": {
          try {
            return reply({
              content: [
                {
                  type: "text",
                  text: await this.call(
                    credential,
                    params.name,
                    params.arguments,
                    signal,
                    this.hostRegistration.caller(ctx, params),
                  ),
                },
              ],
            });
          } catch (error) {
            return reply({
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    error instanceof PublicError
                      ? { ...error.public, message: agentText(error.public.message) }
                      : {
                          code: "OPERATION_FAILED",
                          message:
                            "AgentBus operation failed. Check AgentPier and session access. If sending, delivery may have succeeded; do not resend automatically.",
                        },
                  ),
                },
              ],
            });
          }
        }
        case "agentbus/hook": {
          if (!["SessionStart", "UserPromptSubmit", "SessionEnd"].includes(params.event))
            throw Error();
          if (params.event === "SessionEnd") {
            await this.remove(credential, params);
            return reply({ context: null });
          }
          const registered = await this.register(credential, params);
          const count = this.bus
            .queue(registered.ctx.h)
            .summary(registered.peer.key).count;
          return reply({
            context:
              [
                params.event === "SessionStart" ? intro : null,
                count ? toolReplies.unread(count) : null,
              ]
                .filter(Boolean)
                .join("\n") || null,
          });
        }
        default:
          return {
            jsonrpc: "2.0",
            id: request.id,
            error: { code: -32601, message: "Unsupported AgentBus method." },
          };
      }
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: request.id ?? null,
        error: {
          code: -32000,
          message:
            error instanceof PublicError
              ? agentText(error.public.message)
              : "AgentBus access or registration unavailable. Reload the session if necessary.",
        },
      };
    }
  }
  revoke(id) {
    this.queuedNotices.get(id)?.controller.abort();
    this.queuedNotices.delete(id);
    try {
      const ctx = this.access.record(id);
      for (const peer of trustedPeers(ctx.h))
        if (peer.agentpierSessionId === id) unregister(ctx.h, peer.key);
    } catch {
      /* A launch may have failed before registration. */
    }
    this.access.revoke(id);
  }
  async close() {
    this.closed = true;
    this.waitingWakes = [];
    for (const controller of this.wakes.values()) controller.abort();
    this.queuedNotices.clear();
    await this.transport.close();
    await this.drainWakes();
  }
}
