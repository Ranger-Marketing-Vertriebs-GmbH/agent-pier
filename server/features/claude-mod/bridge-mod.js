// The `agentpier-bridge` Claude Code mod (hooks module, Claude Code 2.1.287 or newer).
// AgentPier copies this file into a per-launch plugin folder and loads it with
// `--plugin-dir`; it runs inside Claude Code's mod runtime (no Node, no DOM): every
// outside effect goes through `$`. It reports the session's turns, token-level reply
// text, tool calls (from the moment the model begins one), subagents, compactions
// and whether a prompt typed at the composer entered or a hook dropped it to
// AgentPier over the request broker's private Unix socket
// (server/features/claude-mod/claude-mod-socket.js).
//
// Beside its reports it keeps one long-poll open for AgentPier's commands. The only
// command is `task.stop`, sent when the owner stops a background task in AgentPier's
// chat: the mod runs Claude Code's TaskStop tool for that task id (`$.tool.call`)
// and reports the result. This is the one case where the mod changes what Claude
// Code does: it stops that task, and for a stopped agent it drops the `killed`
// task notification that would otherwise start a model turn ("Stopped in
// AgentPier"). It does so only for a stop the owner asked for.
//
// Otherwise it never changes what Claude Code does: every hook passes the event on
// unchanged, chunks are forwarded the moment they arrive, and reports are buffered
// and sent about every 100 ms, one request at a time, never awaited by a hook.
// Without AgentPier's launch environment (a remote or headless run, a plain
// `claude`) it stays quiet. It never logs anything.

const protocol = 1;
// This copy reports prompt.accepted / prompt.dropped. A copy from before (protocol 1
// all the same) has no such report, so the server keeps the text fallback for it.
const prompts = true;
const flushMs = 100;
const maxText = 64 * 1024;
const maxQueue = 512;
const url = "http://agentpier/claude-mod/v1/events";
const commandsUrl = "http://agentpier/claude-mod/v1/commands";
// Reports that must survive a failed request; the others describe a moment. A
// tool's start and end keep the running tools (and the end of a call's
// preparation) right through a failed request.
const kept = new Set([
  "tool.start",
  "tool.end",
  "hello",
  "turn.start",
  "turn.complete",
  "session.end",
  "prompt.accepted",
  "prompt.dropped",
  "command.result",
]);
// The command ids and stopped agents a copy remembers.
const maxRemembered = 64;
const taskId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : null;
const taskTypes = new Set(["local_bash", "local_agent"]);
const stoppedReason = "Stopped in AgentPier";
const remember = (set, value) => {
  set.add(value);
  if (set.size > maxRemembered) set.delete(set.values().next().value);
};
// A prompt report names at most this many images and a drop's reason this many chars.
const maxImages = 32;
const maxReason = 500;
const imageName = (name) =>
  typeof name === "string" && /^[^\0-\x1f\x7f/]{1,255}$/.test(name) ? name : "?";
// Claude Code's version as its polls name it; AgentPier checks it again.
const cliVersion = (value) =>
  typeof value === "string" &&
  /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$/.test(value)
    ? value
    : undefined;

const quietly = (fn) => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

/** AgentPier's launch environment; null when this is no AgentPier launch. */
export async function launchConfig(values) {
  try {
    const [socketPath, file, token] = await values;
    const session = /\/([A-Za-z0-9][A-Za-z0-9_-]{0,79})\.launch\.json$/.exec(
      file || "",
    )?.[1];
    if (
      typeof socketPath !== "string" ||
      !socketPath.startsWith("/") ||
      socketPath.length > 100 ||
      !session ||
      typeof token !== "string" ||
      !/^[a-f0-9]{64}$/.test(token)
    )
      return null;
    return { socketPath, session, token };
  } catch {
    return null;
  }
}

/** The state one loaded copy of the module keeps; a reload starts it over. */
// The runtime's `$` is spelled at each call site and never handed around, so the
// hooks give the bridge closures over their own `$` (`io`): read the environment,
// start a timer, send a request.
export class Bridge {
  constructor() {
    this.io = null;
    this.config = null;
    // Claude Code's version (a promise, read once per copy).
    this.version = null;
    this.disabled = false;
    this.queue = [];
    this.timer = null;
    this.inflight = false;
    this.failures = 0;
    this.turn = null;
    this.agents = new Map();
    // The command poll: its state, the commands this copy ran (by id), the agents it
    // stopped, the task ids it is stopping now and the agents the last poll named.
    this.polling = false;
    this.pollOff = false;
    this.pollFailures = 0;
    this.ran = new Set();
    this.stoppedAgents = new Set();
    this.stopping = new Set();
    this.suppress = new Set();
    // This copy's name on its polls: AgentPier gives a command to each copy once, so
    // a copy that replaced this one (a reload) gets a pending stop again.
    this.instance =
      Math.random().toString(36).slice(2, 12).padEnd(10, "0") + Date.now().toString(36);
  }
  use(io) {
    this.io = io;
    this.config ??= launchConfig(io.env());
    // Every poll names it, so a restarted AgentPier knows it without a new hello.
    this.version ??= Promise.resolve()
      .then(() => io.version?.())
      .then(cliVersion, () => undefined);
    this.poll();
    return this;
  }
  /** One long-poll for AgentPier's commands; the next follows when it ends. */
  async poll() {
    if (this.polling || this.pollOff || this.disabled || !this.io) return;
    this.polling = true;
    let wait = 0;
    try {
      const config = await this.config;
      if (!config) return void (this.pollOff = true);
      const version = await this.version;
      const response = await this.io.fetch(commandsUrl, {
        method: "GET",
        socketPath: config.socketPath,
        headers: {
          authorization: `Bearer ${config.token}`,
          "x-agentpier-session": config.session,
          "x-agentpier-instance": this.instance,
          ...(version ? { "x-agentpier-cli": version } : {}),
          // A restarted AgentPier learns from it that a turn is running.
          ...(this.turn ? { "x-agentpier-turn": this.turn.id } : {}),
        },
      });
      // No command channel here (an older AgentPier, another launch): stop asking.
      if ([401, 403, 404, 410].includes(response.status))
        return void (this.pollOff = true);
      if (response.ok !== true) throw Error("poll failed");
      this.pollFailures = 0;
      const answer = quietly(() => JSON.parse(response.text || "{}")) || {};
      if (Array.isArray(answer.suppress))
        this.suppress = new Set(answer.suppress.map(taskId).filter(Boolean));
      // A newer copy of the mod polls now (a reload): this one leaves it the channel.
      if (answer.superseded === true) this.pollOff = true;
      const commands = Array.isArray(answer.commands) ? answer.commands : [];
      for (const command of commands) this.runCommand(command);
    } catch {
      this.pollFailures++;
      wait = Math.min(10000, flushMs * 2 ** this.pollFailures);
    } finally {
      this.polling = false;
    }
    if (this.pollOff || this.disabled) return;
    if (!wait) return void this.poll();
    if (quietly(() => this.io.after(wait, () => this.poll())) === undefined)
      this.pollOff = true;
  }
  /** Run one command (once per id) and report its result; resolves that result. */
  async runCommand(command) {
    const id = typeof command?.id === "string" ? command.id.slice(0, 120) : null;
    if (!id || this.ran.has(id)) return null;
    remember(this.ran, id);
    const result = await this.stopTask(command);
    this.push({ type: "command.result", id, ...result });
    this.flushSoon();
    return result;
  }
  async stopTask(command) {
    const task = command?.name === "task.stop" ? taskId(command.taskId) : null;
    if (!task) return { ok: false, reason: "Unknown command" };
    this.stopping.add(task);
    try {
      const answer = await this.io.call({ tool: "TaskStop", task_id: task });
      if (answer?.isError) {
        const text = String(
          typeof answer.result === "string" ? answer.result : answer.text || "",
        );
        // Finished or never there: nothing left to stop. Claude Code answers "No task
        // found" for an unknown id and "is not running (status: …)" for one that ended.
        if (/No task found|is not running \(status: /.test(text))
          return { ok: false, gone: true };
        return { ok: false, reason: text.slice(0, maxReason) };
      }
      const type = answer?.result?.task_type;
      if (type === "local_agent") remember(this.stoppedAgents, task);
      return { ok: true, ...(taskTypes.has(type) ? { taskType: type } : {}) };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error).slice(0, maxReason) };
    } finally {
      this.stopping.delete(task);
    }
  }
  /**
   * The reason to drop a prompt, or undefined: the task notification of an agent
   * that this copy stopped or AgentPier's last poll named, unless it says the agent
   * finished on its own. A prompt that carries more than one notification enters.
   */
  dropReason(e) {
    if (e?.origin?.kind !== "task-notification" || typeof e.text !== "string") return;
    if (e.text.split("<task-notification>").length !== 2) return;
    if (e.text.split("<task-id>").length !== 2) return;
    const id = /<task-id>([^<]{1,80})<\/task-id>/.exec(e.text)?.[1];
    const status = /<status>([^<]{1,40})<\/status>/.exec(e.text)?.[1];
    if (status && status !== "killed" && status !== "stopped") return;
    if (id && (this.stoppedAgents.has(id) || this.suppress.has(id))) return stoppedReason;
  }
  push(event) {
    if (this.disabled) return;
    this.queue.push(event);
    // A flood of reports while AgentPier is away keeps the newest and what matters.
    if (this.queue.length > maxQueue)
      this.queue = this.queue.filter(
        (item, index) => item.run || kept.has(item.type) || index > maxQueue / 2,
      );
    this.schedule();
  }
  hello(version) {
    this.push({ type: "hello", protocol, ...(version ? { cli: version } : {}) });
  }
  turnStart({ turnId, agentId }) {
    if (agentId !== undefined) return this.agentStart(agentId);
    this.turn = { id: turnId, order: 0, runs: new Map(), thinking: -1 };
    this.push({ type: "turn.start", turn: turnId });
  }
  /** One model request: a chunk observer for the main loop, null for a subagent's. */
  step({ turnId, index, agentId }) {
    if (agentId !== undefined || this.disabled) return null;
    // A reloaded copy hears the rest of a turn whose start it missed.
    if (this.turn?.id !== turnId)
      this.turn = { id: turnId, order: 0, runs: new Map(), thinking: -1 };
    const turn = this.turn;
    return (chunk) => {
      if (chunk?.kind === "text" && typeof chunk.text === "string" && chunk.text)
        this.text(turn, index, chunk.index, chunk.text);
      else if (
        chunk?.kind === "thinking" &&
        turn.thinking !== `${index}:${chunk.index}`
      ) {
        // Thinking is shown as a state only; its text never leaves Claude Code.
        turn.thinking = `${index}:${chunk.index}`;
        this.push({ type: "phase", turn: turn.id, phase: "thinking" });
      } else if (
        chunk?.kind === "tool" &&
        typeof chunk.id === "string" &&
        typeof chunk.name === "string" &&
        Number.isInteger(chunk.index)
      ) {
        // The model begins a tool call; its input streams next and never leaves.
        this.push({
          type: "tool.prepare",
          turn: turn.id,
          step: index,
          block: chunk.index,
          id: chunk.id,
          name: chunk.name.slice(0, 120),
        });
        this.flushSoon();
      } else if (chunk?.kind === "stop") this.flushSoon();
    };
  }
  text(turn, step, block, text) {
    const key = `${step}:${block}`;
    let run = turn.runs.get(key);
    if (!run) {
      run = { turn: turn.id, step, block, order: turn.order++, text: "", sent: 0 };
      turn.runs.set(key, run);
    }
    if (run.text.length >= maxText) return;
    run.text += text.slice(0, maxText - run.text.length);
    if (this.queue.at(-1)?.run !== run) this.push({ run });
    else this.schedule();
  }
  turnComplete({ turnId, agentId, isAborted, durationMs, usage }) {
    if (agentId !== undefined) return this.agentEnd(agentId);
    this.push({
      type: "turn.complete",
      turn: turnId,
      aborted: isAborted === true,
      ...(Number.isFinite(durationMs) ? { durationMs: Math.round(durationMs) } : {}),
      ...(usage && Number.isFinite(usage.output_tokens)
        ? {
            usage: {
              input: Math.round(usage.input_tokens) || 0,
              output: Math.round(usage.output_tokens),
            },
          }
        : {}),
    });
    if (this.turn?.id === turnId) this.turn = null;
    this.flushSoon();
  }
  toolStart({ tool, tool_use_id: id, agentId, task_id }) {
    if (agentId !== undefined || typeof id !== "string") return false;
    // The TaskStop this copy runs for AgentPier is no tool call of the session.
    if (tool === "TaskStop" && this.stopping.has(task_id)) return false;
    this.push({ type: "tool.start", id, name: String(tool) });
    return true;
  }
  toolEnd(id) {
    this.push({ type: "tool.end", id });
  }
  agentSpawned(agentId, kind) {
    if (typeof agentId === "string") this.agents.set(agentId, String(kind || ""));
  }
  agentStart(agentId) {
    this.push({ type: "agent.start", id: agentId, kind: this.agents.get(agentId) || "" });
  }
  agentEnd(agentId) {
    this.agents.delete(agentId);
    this.push({ type: "agent.end", id: agentId });
  }
  /**
   * A prompt typed at the composer (AgentPier's deliveries arrive there) entered or
   * was queued, or a hook dropped it. Only its images' file names leave, never its
   * text: the engine appends the prompt to a settings hook's reason, which is cut off.
   */
  promptSubmitted(e, result) {
    if (e?.origin?.kind !== "composer" || !result || typeof result !== "object") return;
    const images = (e.attachments || [])
      .filter((item) => item?.type === "image")
      .slice(0, maxImages)
      // An unnamed image keeps its place, so the count stays right.
      .map((item) => imageName(item.filename));
    if (typeof result.drop === "string") {
      const reason = result.drop.split("\n\n\nOriginal prompt:")[0].slice(0, maxReason);
      this.push({ type: "prompt.dropped", at: Date.now(), images, reason });
    } else
      this.push({
        type: "prompt.accepted",
        at: Date.now(),
        images,
        queued: Boolean(e.turnId),
      });
    this.flushSoon();
  }
  sessionEnd() {
    this.push({ type: "session.end" });
    this.flushSoon();
  }
  schedule(ms = flushMs) {
    if (this.timer || this.inflight || this.disabled || !this.io) return;
    this.timer = true;
    const timer = quietly(() =>
      this.io.after(Math.max(1, ms), () => {
        this.timer = null;
        this.flush();
      }),
    );
    // No timer runs: the next report tries again.
    if (timer === undefined) this.timer = null;
  }
  flushSoon() {
    if (this.timer === null && !this.inflight) this.flush();
  }
  /** The queued reports as wire events; text runs send what they have not sent yet. */
  take() {
    const events = [];
    for (const item of this.queue) {
      if (!item.run) {
        events.push(item);
        continue;
      }
      const run = item.run;
      if (run.text.length <= run.sent) continue;
      events.push({
        type: "text",
        turn: run.turn,
        step: run.step,
        block: run.block,
        order: run.order,
        from: run.sent,
        text: run.text.slice(run.sent),
      });
      run.sent = run.text.length;
    }
    this.queue = [];
    return events;
  }
  /** Send the whole text of every current run again (AgentPier lost track). */
  resend() {
    for (const run of this.turn?.runs.values() || []) {
      run.sent = 0;
      this.queue.push({ run });
    }
  }
  async flush() {
    if (this.inflight || this.disabled || !this.io) return;
    this.inflight = true;
    let ok = false;
    let events = [];
    try {
      const config = await this.config;
      if (!config) {
        // No AgentPier here: stay quiet for the rest of this copy's life.
        this.disabled = true;
        this.queue = [];
        return;
      }
      events = this.take();
      if (!events.length) return void (ok = true);
      const response = await this.io.fetch(url, {
        method: "POST",
        socketPath: config.socketPath,
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
          "x-agentpier-session": config.session,
        },
        body: JSON.stringify({ protocol, prompts, events }),
      });
      ok = response.ok === true;
      // Not this launch's channel any more (another launch, a removed session).
      if ([401, 403, 404, 410].includes(response.status)) {
        this.disabled = true;
        this.queue = [];
        return;
      }
      if (ok && quietly(() => JSON.parse(response.text || "{}").resync)) this.resend();
    } catch {
      ok = false;
    } finally {
      this.inflight = false;
      if (!this.disabled) this.settle(ok, events);
    }
  }
  settle(ok, events) {
    if (ok) this.failures = 0;
    else {
      this.failures++;
      const again = events.filter((event) => kept.has(event.type));
      this.queue = [...again, ...this.queue];
      if (events.some((event) => event.type === "text")) this.resend();
    }
    if (this.queue.length)
      this.schedule(ok ? flushMs : Math.min(10000, flushMs * 2 ** this.failures));
  }
}

/** Forward a step's stream unchanged while `observe` reads each chunk. */
function tap(stream, observe) {
  const iterator = stream[Symbol.asyncIterator]();
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next(value) {
      const result = await iterator.next(value);
      if (!result.done) quietly(() => observe(result.value));
      return result;
    },
    return(value) {
      return iterator.return
        ? iterator.return(value)
        : Promise.resolve({ done: true, value });
    },
    throw(error) {
      return iterator.throw ? iterator.throw(error) : Promise.reject(error);
    },
  };
}

// An observer never decides: should one of its hooks fail, the call goes on as if it
// were not there (`next(e)` replays what an earlier `next` settled to).
const pass = ($, e, next) => next(e);
// What the bridge reaches through a hook's own `$`.
const ioOf = ($) => ({
  env: () =>
    Promise.all([
      $.env.get("AGENTPIER_CLAUDE_BRIDGE_SOCKET"),
      $.env.get("AGENTPIER_REQUEST_FILE"),
      $.env.get("AGENTPIER_REQUEST_TOKEN"),
    ]),
  after: (ms, fn) => $.clock.after(ms, fn),
  fetch: (target, init) => $.http.fetch(target, init),
  call: (input) => $.tool.call(input),
  version: () => $.session.version().then((value) => value?.version),
});

/** @type {import('claude-code').Register} */
export const register = (on) => {
  const bridge = new Bridge();
  on("session.start", async ($, e, next) => {
    bridge.use(ioOf($));
    const version = await bridge.version;
    quietly(() => bridge.hello(version));
    return next(e);
  });
  on("turn.start", ($, e, next) => {
    // A copy the engine replaced mid-session hears no `session.start`.
    if (!bridge.io) bridge.use(ioOf($));
    quietly(() => bridge.turnStart(e));
    return next(e);
  });
  on("turn.step", async function* ($, e, next) {
    const observe = quietly(() => bridge.step(e));
    if (!observe) return yield* next(e);
    return yield* tap(next(e), observe);
  });
  on("turn.complete", ($, e, next) => {
    quietly(() => bridge.turnComplete(e));
    return next(e);
  });
  on("tool.call", async ($, e, next) => {
    const started = quietly(() => bridge.toolStart(e));
    try {
      return await next(e);
    } finally {
      if (started) quietly(() => bridge.toolEnd(e.tool_use_id));
    }
  }).catch(pass);
  on("agent.spawn", async ($, e, next) => {
    const result = await next(e);
    quietly(() => bridge.agentSpawned(result?.agentId, e.subagentType));
    return result;
  }).catch(pass);
  on("session.compact", async ($, e, next) => {
    // A precompute runs ahead in the background; it is no compaction yet.
    if (e.trigger === "precompute" || e.agentId !== undefined) return next(e);
    quietly(() => bridge.push({ type: "compact.start" }));
    try {
      return await next(e);
    } finally {
      quietly(() => bridge.push({ type: "compact.end" }));
    }
  }).catch(pass);
  on("prompt.submit", async ($, e, next) => {
    // The notification of an agent the owner stopped in AgentPier starts no turn.
    const drop = quietly(() => bridge.dropReason(e));
    if (drop) return { drop };
    // Observed once it entered or was queued (or dropped); never changed or held.
    const result = await next(e);
    quietly(() => bridge.promptSubmitted(e, result));
    return result;
  }).catch(pass);
  on("session.end", ($, e, next) => {
    // `/clear` goes on in the same process under a new conversation.
    if (e.reason !== "clear") quietly(() => bridge.sessionEnd());
    return next(e);
  });
};
