import net from "node:net";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { messages, send } from "./wire.js";
import { maxReplyText } from "./native-push.js";

// Replies a channel holds at once; the oldest is forgotten first.
const maxRuns = 16;
// Cut replies a channel repeats after a reconnect; the server keeps each once.
const maxCuts = 16;
// Results of the latest commands, so a command id seen again does not run again.
const maxCommandResults = 32;

/** Why a command was refused: an SDK may throw a plain object instead of an Error. */
function refusal(error) {
  const reason = [error?.message, error?.data?.message, error?.name, error].find(
    (value) => typeof value === "string" && value,
  );
  return (reason ?? "refused").slice(0, 500);
}

/** Reconnectable native-side channel. Only the native owner decides whether a request still exists. */
export class NativeRequestChannel {
  /**
   * `epoch` continues another invocation's channel (claude-hook-handover.js);
   * `onReady(message)` hears each ready, before pending requests are republished.
   * `commands` offers server-originated commands; `onCommand(name, params)` runs each
   * one and resolves its data (a throw refuses it with the error's message).
   */
  constructor({
    env = process.env,
    onDisconnect = () => {},
    onReady = () => {},
    adapterVersion,
    epoch,
    commands = false,
  } = {}) {
    this.onDisconnect = onDisconnect;
    this.commands = commands === true;
    this.onCommand = async () => {
      throw Error("unknown command");
    };
    this.commandResults = new Map();
    this.onReady = onReady;
    this.adapterVersion = adapterVersion;
    this.launch = JSON.parse(fs.readFileSync(env.AGENTPIER_REQUEST_FILE, "utf8"));
    if (this.launch.token !== env.AGENTPIER_REQUEST_TOKEN)
      throw Error("Invalid native request launch");
    this.epoch = epoch ?? randomUUID();
    this.pending = new Map();
    // Reply text streaming now, whole: a reconnect sends it again from the start.
    this.runs = new Map();
    this.cuts = [];
    this.closed = false;
    this.ready = new Promise((resolve) => {
      this.resolveReady = resolve;
    });
    this.connect();
  }
  connect() {
    if (this.closed) return;
    const socket = (this.socket = net.createConnection(this.launch.socketPath));
    socket.on("connect", () =>
      send(socket, {
        type: "hello",
        sessionId: this.launch.id,
        token: this.launch.token,
        epoch: this.epoch,
        ...(this.adapterVersion ? { adapterVersion: this.adapterVersion } : {}),
        ...(this.commands ? { commands: true } : {}),
      }),
    );
    socket.on("error", () => {});
    messages(socket, async (message) => {
      if (message.type === "ready") {
        this.connected = true;
        this.onReady(message);
        this.resolveReady();
        for (const [key, entry] of this.pending)
          if (entry.status === "pending")
            send(socket, { type: "publish", key, request: entry.request });
        for (const [runId, run] of this.runs) {
          run.sent = 0;
          this.flush(runId, run);
        }
        for (const cut of this.cuts) send(socket, cut);
        if (this.promptReady) send(socket, { type: "prompt-ready" });
        if (this.taskState) send(socket, { type: "tasks", ...this.taskState });
        if (this.serverState) send(socket, { type: "server", ...this.serverState });
        if (this.preparingTool)
          send(socket, { type: "preparing", name: this.preparingTool });
      }
      if (message.type === "command" && this.commands)
        return void this.command(socket, message);
      if (message.type !== "answer") return;
      const entry = this.pending.get(message.key);
      if (!entry || entry.status !== "pending")
        return void send(socket, {
          type: "result",
          delivery: message.delivery,
          status: "stale",
        });
      // Claim before awaiting native I/O; neither reconnect nor duplicate commands can redeliver.
      entry.status = "responding";
      try {
        await entry.deliver(message.answer);
        this.pending.delete(message.key);
        send(socket, { type: "result", delivery: message.delivery, status: "answered" });
      } catch (error) {
        entry.status = error?.stale ? "stale" : "unknown";
        send(socket, {
          type: "result",
          delivery: message.delivery,
          status: entry.status,
        });
      }
    });
    socket.on("close", () => {
      this.connected = false;
      if (!this.closed) this.onDisconnect();
      if (!this.closed) {
        this.timer = setTimeout(() => this.connect(), 1000);
        this.timer.unref?.();
      }
    });
  }
  /** Run a server command once per id and answer on the socket it came on. */
  async command(socket, { id, name, params }) {
    if (typeof id !== "string" || !id || id.length > 100) return;
    let result = this.commandResults.get(id);
    if (!result) {
      result = Promise.resolve()
        .then(() => this.onCommand(name, params))
        .then(
          (data) => ({ ok: true, ...(data !== undefined ? { data } : {}) }),
          (error) => ({ ok: false, reason: refusal(error) }),
        );
      this.commandResults.set(id, result);
      if (this.commandResults.size > maxCommandResults)
        this.commandResults.delete(this.commandResults.keys().next().value);
    }
    send(socket, { type: "command-result", id, ...(await result) });
  }
  publish(key, request, deliver) {
    if (this.pending.has(key)) return;
    this.pending.set(key, { request, deliver, status: "pending" });
    if (this.connected) send(this.socket, { type: "publish", key, request });
  }
  /**
   * A hint that the session's history changed; lost while disconnected. A turn that
   * failed at the usage limit says so (`failure`, with the CLI's message as `detail`).
   */
  activity(event, { failure, detail } = {}) {
    if (this.connected)
      send(this.socket, {
        type: "activity",
        ...(event ? { event } : {}),
        ...(failure ? { failure, ...(detail ? { detail } : {}) } : {}),
      });
  }
  /**
   * The native owner's prompt reports (`type: "prompt"`, lost while disconnected) and
   * its `prompt-ready`, which every reconnect repeats: a restarted server knows the
   * source again.
   */
  prompt(event) {
    if (event.type === "prompt-ready") this.promptReady = true;
    if (this.connected) send(this.socket, event);
  }
  /**
   * The tasks a Codex launch can stop (codex-tasks.js), whole on every change; a
   * reconnect repeats the latest, so a restarted server knows them again.
   */
  tasks(state) {
    this.taskState = state;
    if (this.connected) send(this.socket, { type: "tasks", ...state });
  }
  /**
   * Where an OpenCode launch's private server answers (clis/opencode/server-state.js);
   * every reconnect repeats it, because AgentPier keeps it in memory only.
   */
  server(state) {
    this.serverState = state;
    if (this.connected) send(this.socket, { type: "server", ...state });
  }
  /**
   * The tool call the model is writing now (its name only), or null once it runs,
   * text follows or the turn ends. A reconnect repeats it.
   */
  preparing(name) {
    const tool = typeof name === "string" && name ? name.slice(0, 120) : null;
    if (tool === (this.preparingTool ?? null)) return;
    this.preparingTool = tool;
    if (this.connected)
      send(this.socket, { type: "preparing", ...(tool ? { name: tool } : {}) });
  }
  /** Append reply text to run `runId` ({thread, turn} label it). */
  streamDelta(runId, delta, meta = {}) {
    const run = this.runs.get(runId);
    this.streamText(runId, (run?.text || "") + delta, meta);
  }
  /** The reply so far of run `runId`; a rewrite starts it again. */
  streamText(runId, text, meta = {}) {
    if (typeof text !== "string" || !text) return;
    text = text.slice(0, maxReplyText);
    let run = this.runs.get(runId);
    if (run && !text.startsWith(run.text)) run.sent = 0;
    if (!run) {
      run = { text: "", sent: 0, meta };
      this.runs.set(runId, run);
      if (this.runs.size > maxRuns) this.runs.delete(this.runs.keys().next().value);
    }
    run.text = text;
    this.flush(runId, run);
  }
  flush(runId, run) {
    if (!this.connected || run.text.length <= run.sent) return;
    send(this.socket, {
      type: "stream",
      runId,
      from: run.sent,
      text: run.text.slice(run.sent),
      ...run.meta,
    });
    run.sent = run.text.length;
  }
  /**
   * The CLI gave up run `runId` and keeps none of its text: the server does. It stood
   * before the user message `before`, else at the end of its turn.
   */
  streamCut(runId, { before } = {}) {
    const run = this.runs.get(runId);
    if (!run?.text.trim()) return;
    const cut = {
      type: "stream-cut",
      runId,
      text: run.text,
      ...run.meta,
      ...(before ? { before } : {}),
    };
    this.cuts = [...this.cuts, cut].slice(-maxCuts);
    if (this.connected) send(this.socket, cut);
  }
  /** Run `runId` ended; without one, every run (of `turn`, when given) ended. */
  streamEnd(runId, { turn } = {}) {
    const ended = runId
      ? [runId]
      : [...this.runs]
          .filter(([, run]) => !turn || run.meta.turn === turn)
          .map(([id]) => id);
    for (const id of ended) {
      if (!this.runs.delete(id)) continue;
      if (this.connected) send(this.socket, { type: "stream-end", runId: id });
    }
  }
  resolve(key, outcome) {
    this.pending.delete(key);
    send(this.socket, { type: "resolved", key, ...(outcome ? { outcome } : {}) });
  }
  /**
   * Stops reconnecting and forgets every request, but keeps the socket: a successor
   * joining under the same epoch takes the requests over, and the broker then
   * closes this socket. close() still ends it.
   */
  release() {
    this.closed = true;
    clearTimeout(this.timer);
    this.pending.clear();
    this.runs.clear();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.socket?.destroy();
    this.pending.clear();
    this.runs.clear();
  }
}
