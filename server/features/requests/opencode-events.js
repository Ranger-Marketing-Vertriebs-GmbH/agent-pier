// What a session's private OpenCode server reports on `/api/event`, passed on over
// the launch's native request channel in the terms the Codex proxy uses there
// (codex-activity.js, codex-tasks.js): activity, the live reply, the tool call being
// written and the subagents that can be stopped.
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { sendChatPrompt } from "./opencode-chat-prompt.js";
import { promptTextHash } from "../chat/delivery-acceptance.js";
import { SESSION_ID } from "../clis/opencode/server-state.js";
import { maxReplyText } from "./native-push.js";
import { relayOpenCodeRequests } from "./opencode-requests.js";

// The most a `tasks` push may carry (codex-tasks.js).
const MAX_TASKS = 64;
const MAX_KNOWN = 256;
const MAX_DEPTH = 16;
const MAX_DETAIL = 500;
// OpenCode starts a parent again within milliseconds of its last subagent's end, to
// take the result; only an end that lasts longer is the end of the work.
const GRACE_MS = 300;
// Prompts AgentPier gave the session itself that are remembered; the oldest go first.
const MAX_OWN_PROMPTS = 64;
// Ends before the stop service's 10 s (chat/task-control.js).
const COMMAND_TIMEOUT_MS = 8000;
// All calls of one chat message together.
const MESSAGE_MS = 3000;
// The errors of a turn that the account's quota or rate limit ended.
const USAGE_LIMITS = new Set(["provider.quota", "provider.rate-limit"]);

/** Why a turn failed, as `{ failure, detail }`; a used-up limit is `usage-limit`. */
function turnFailure({ type, message } = {}) {
  return {
    failure: USAGE_LIMITS.has(type) ? "usage-limit" : (type ?? "unknown"),
    ...(typeof message === "string" ? { detail: message.slice(0, MAX_DETAIL) } : {}),
  };
}

/**
 * The reply and the tool calls of the followed session. Each text of an assistant
 * message is one run, `<message>:<ordinal>`, labelled with its message as the turn. A
 * text whose start was not seen shows once it is complete: its deltas alone would
 * miss the beginning. Of the calls being written the newest shows, by name only.
 */
function liveReply(channel) {
  const runs = new Map();
  const calls = new Map();
  const called = (id) => {
    if (id === undefined) calls.clear();
    else calls.delete(id);
    channel.preparing([...calls.values()].at(-1) ?? null);
  };
  /** Ends the runs of `message`, or every run. */
  const end = (message) => {
    for (const [id, run] of runs)
      if (!message || run.turn === message) {
        runs.delete(id);
        channel.streamEnd(id);
      }
    called();
  };
  const observe = (type, data) => {
    const turn = data.assistantMessageID;
    const id = `${turn}:${data.ordinal}`;
    if (type === "session.text.started") {
      called();
      runs.set(id, { turn, text: "" });
    } else if (type === "session.text.delta") {
      const run = runs.get(id);
      if (!run || run.text.length >= maxReplyText) return;
      run.text += data.delta;
      channel.streamText(id, run.text, { turn });
    } else if (type === "session.text.ended") {
      called();
      runs.delete(id);
      channel.streamText(id, data.text, { turn });
      channel.streamEnd(id);
    } else if (type === "session.tool.input.started") {
      // A control character would make the push invalid.
      calls.set(data.id, String(data.name).replace(/\p{Cc}/gu, " "));
      channel.preparing(calls.get(data.id));
    } else if (type === "session.tool.called" || type === "session.tool.failed")
      called(data.id);
    else if (type === "session.step.ended" || type === "session.step.failed") end(turn);
  };
  return { observe, end };
}

/**
 * Follows the server behind `client` (clis/opencode/server-client.js) for the session
 * `sessionId` and reports to `channel` (NativeRequestChannel) until the returned
 * function is called. `onActivity(update)` hears each activity before the channel
 * does. The session works while it or a subagent below it, at any depth, runs:
 * OpenCode runs them in the background, and their parent's turn ends first. The
 * permission requests and questions of the session and those subagents go to the chat
 * (opencode-requests.js, which says what `unattended` means). After every (re)connect the
 * current state is read and reported again, because events sent meanwhile are lost.
 *
 * The user can open another conversation in the terminal UI. OpenCode has no event
 * for that as such; what shows it is `session.viewed` (the UI showed a session that
 * finished unseen, or finished in view) and a user's prompt. When either names another
 * top-level session of the folder `directory`, `onSession(id)` binds it, and once that
 * resolves true the reports are about that session. One left running still counts as
 * work.
 */
export function followOpenCode({
  client,
  channel,
  sessionId,
  directory,
  unattended,
  onActivity = () => {},
  onSession = () => false,
}) {
  const stopped = new AbortController();
  const { signal } = stopped;
  const reply = liveReply(channel);
  // Every session seen, as `{ parentID, directory }`, and those running now.
  const known = new Map();
  // Prompts AgentPier sent over the API: no one typed them.
  const own = new Map();
  let running = new Set();
  // OpenCode names no turn: the followed session's running execution gets an id here.
  let execution = null;
  let current = sessionId;
  let state = null;
  // Every session followed so far, and how the current one's last turn failed.
  const followed = new Set([sessionId]);
  let failure;
  // The timer of a completion held for `GRACE_MS`; the session works until then.
  let held = null;

  function remember(id, { parentID, location }) {
    known.set(id, { parentID, directory: location?.directory });
    if (known.size <= MAX_KNOWN) return;
    const needed = new Set([...followed, ...running, ...[...running].flatMap(ancestors)]);
    known.delete([...known.keys()].find((key) => key !== id && !needed.has(key)));
  }
  /** The parents of a session as far as they are known, nearest first. */
  function ancestors(id) {
    const found = [];
    let parent = known.get(id)?.parentID;
    for (; parent && found.length < MAX_DEPTH; parent = known.get(parent)?.parentID)
      found.push(parent);
    return found;
  }
  /** What is known about a session, asked once; null when the server has none. */
  async function lookup(id) {
    if (!SESSION_ID.test(id)) return null;
    if (!known.has(id))
      try {
        remember(id, (await client.get(`/api/session/${id}`, { signal })).data);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    return known.get(id) ?? null;
  }
  /** Looks up a session and every parent above it. */
  async function trace(id) {
    let next = id;
    for (let depth = 0; next && depth < MAX_DEPTH; depth++)
      next = (await lookup(next))?.parentID;
  }
  const isSubagent = (id) => ancestors(id).includes(current);
  const requests = relayOpenCodeRequests({
    client,
    channel,
    signal,
    covers: (id) => id === current || isSubagent(id),
    folderOf: (id) => known.get(id)?.directory,
    directory,
    unattended,
  });
  /** Reads the pending requests of the followed session and its running subagents. */
  const rereadRequests = () =>
    requests.reread([current, ...[...running].filter(isSubagent)]);
  const working = () =>
    [...running].some((id) => [id, ...ancestors(id)].some((key) => followed.has(key)));
  function release() {
    clearTimeout(held);
    held = null;
  }

  function reportActivity(event) {
    state = held || working() ? "working" : "idle";
    const update = { state, event, at: Date.now() };
    // Also at the end of the last subagent, which must not read as a turn that worked.
    if (event === "turn/completed") Object.assign(update, failure);
    try {
      onActivity(update);
    } catch {
      // The push still lets the chat read again.
    }
    channel.activity(event, update);
  }
  /** The id of the answer running now, or null; one not seen starting gets a new id. */
  function answer() {
    if (!running.has(current)) execution = null;
    else if (execution?.session !== current)
      execution = { session: current, id: randomUUID() };
    return execution?.id ?? null;
  }
  // A subagent's session stands for its turn.
  const reportTasks = () =>
    channel.tasks({
      turns: [
        ...[...running]
          .filter(isSubagent)
          .slice(1 - MAX_TASKS)
          .map((id) => ({ threadId: id, turnId: id })),
        ...(answer() ? [{ threadId: current, turnId: answer() }] : []),
      ],
      terminals: [],
      terminalMethods: false,
    });
  /** Reports the followed session from what is known, not from an event of its own. */
  function reportState() {
    if (working()) release();
    reply.end();
    reportActivity("thread/status/changed");
    reportTasks();
  }

  async function reread() {
    known.clear();
    const [{ data: active }] = await Promise.all([
      client.get("/api/session/active", { signal }),
      lookup(current),
    ]);
    // Events were lost, so it may be another execution by now.
    execution = null;
    running = new Set(Object.keys(active).filter((id) => SESSION_ID.test(id)));
    for (const id of running) await trace(id);
    reportState();
    await rereadRequests();
  }
  async function shown(id) {
    if (id === current) return;
    const session = await lookup(id);
    if (!session || session.parentID || session.directory !== directory) return;
    if ((await onSession(id)) !== true) return;
    current = id;
    followed.add(id);
    failure = undefined;
    reportState();
    // The switch stands, only its requests are missing: read everything again.
    await rereadRequests().catch(connect);
  }
  /**
   * The server took a prompt into the session's inbox: what confirms a chat message
   * typed into the terminal UI. The text is as the TUI sent it, with each image as a
   * placeholder.
   */
  function accepted({ inboxID, item }) {
    if (own.has(inboxID)) {
      const message = own.get(inboxID);
      own.delete(inboxID);
      // Its id names the chat message, also when the answer to the command got lost.
      if (message)
        channel.prompt({
          type: "prompt",
          kind: "accepted",
          imageCount: 0,
          promptId: inboxID,
        });
      return;
    }
    const { text, files } = item.payload ?? {};
    channel.prompt({
      type: "prompt",
      kind: "accepted",
      // A file the prompt mentions is attached too; only images count as sent ones.
      imageCount: (files ?? []).filter((file) => file.mime?.startsWith("image/")).length,
      ...(typeof text === "string" ? { textHash: promptTextHash(text) } : {}),
    });
  }
  async function started(id) {
    running.add(id);
    if (id === current) {
      failure = undefined;
      execution = null;
    } else await trace(id);
    if (working()) release();
    if (state !== "working" && working()) reportActivity("turn/started");
    if (id === current || isSubagent(id)) reportTasks();
  }
  function ended(id, failed) {
    running.delete(id);
    if (id === current) {
      reply.end();
      failure = failed;
    }
    const over = state !== "idle" && !held && !working();
    if (over && !followed.has(id)) holdCompletion();
    else if (over || (id === current && failed)) reportActivity("turn/completed");
    if (id === current || isSubagent(id)) reportTasks();
  }
  function holdCompletion() {
    const timer = setTimeout(() => {
      inOrder(() => {
        if (held !== timer) return;
        held = null;
        reportActivity("turn/completed");
      }).catch(() => {});
    }, GRACE_MS);
    held = timer;
  }
  async function observe({ type, data }) {
    const id = data?.sessionID ?? data?.form?.sessionID;
    if (!SESSION_ID.test(id)) return;
    // Whose request it is must be known; the lists have what this event cannot tell.
    if (type === "permission.asked" || type === "form.created")
      try {
        await trace(id);
      } catch {
        return connect();
      }
    try {
      requests.observe(type, data);
    } catch {
      // The rest of the event still counts.
    }
    if (type === "session.created") remember(id, data);
    else if (type === "session.viewed") await shown(id);
    else if (type === "session.inbox.enqueued") {
      if (data.item?.type !== "user") return;
      await shown(id);
      if (id === current) accepted(data);
    } else if (type === "session.execution.started") await started(id);
    else if (type === "session.execution.failed") ended(id, turnFailure(data.error));
    else if (
      type === "session.execution.succeeded" ||
      type === "session.execution.interrupted"
    )
      ended(id);
    else if (id === current) reply.observe(type, data);
  }

  // One at a time and in order, also while a lookup is under way.
  let queue = Promise.resolve();
  function inOrder(job) {
    const done = queue.then(() => (signal.aborted ? undefined : job()));
    queue = done.catch(() => {});
    return done;
  }

  /**
   * Remembers a prompt sent from here, whose inbox event no one typed (`accepted`);
   * `message` for one of the chat.
   */
  function ownPrompt(id, message = false) {
    own.set(id, message);
    if (own.size > MAX_OWN_PROMPTS) own.delete(own.keys().next().value);
  }

  /** The commands AgentPier may send (native-commands.js), a closed set. */
  const commands = {
    /**
     * Stops a subagent below the followed session, or the followed session's own answer
     * `turnId` (`answer`), never a later one. Prompts that wait in the session's inbox
     * stay there after an interrupt; `resume` goes on with them.
     */
    async "session.abort"({ sessionID, turnId }) {
      const own = turnId !== undefined;
      // What the events before this command say about the running answer.
      if (own) await inOrder(() => {});
      else await trace(sessionID);
      if (own && (sessionID !== current || answer() !== turnId))
        throw Error("session not running");
      if (!own && !isSubagent(sessionID)) throw Error("not a child");
      const { data } = await client.post(
        `/api/session/${sessionID}/interrupt${own ? "?resume=true" : ""}`,
        undefined,
        { signal, timeoutMs: COMMAND_TIMEOUT_MS },
      );
      if (data?.interrupted !== true) throw Error("session not running");
    },
    /** Switches the followed session's model, from its next model call on. */
    async "session.model"({ providerID, id, variant }) {
      const named = variant === undefined ? [providerID, id] : [providerID, id, variant];
      if (!named.every((value) => typeof value === "string" && value))
        throw Error("invalid model");
      await client.post(
        `/api/session/${current}/model`,
        { model: { providerID, id, variant } },
        { signal, timeoutMs: COMMAND_TIMEOUT_MS },
      );
    },
    /**
     * Gives the conversation `sessionID` a prompt, never another one the user opened
     * since. `delivery`, `id` (one OpenCode takes once) and `resume` are the server's
     * own terms; without `resume` an idle session starts.
     */
    async "session.prompt"({ sessionID, id, text, delivery, resume }) {
      if (typeof text !== "string" || !text) throw Error("invalid prompt");
      if (sessionID !== current) throw Error("another conversation is open");
      if (id !== undefined) ownPrompt(id);
      await client.post(
        `/api/session/${current}/prompt`,
        { id, text, delivery, resume },
        { signal, timeoutMs: COMMAND_TIMEOUT_MS },
      );
    },
    /**
     * A chat message for the conversation `sessionID` as the agent and model `shown` on
     * the screen; resolves `{ taken }` (opencode-chat-prompt.js). `again`: an earlier
     * command with this id may have sent it; `ask`: only say whether.
     */
    async "session.message"({ sessionID, id, text, files, shown, again, ask }) {
      const isOpen = () => sessionID === current;
      const call = { signal: AbortSignal.any([signal, AbortSignal.timeout(MESSAGE_MS)]) };
      if (typeof text !== "string" || !text || typeof id !== "string")
        return { taken: false };
      // What the events before this command say about the open conversation.
      await Promise.race([inOrder(() => {}), once(call.signal, "abort")]);
      if (!again && (call.signal.aborted || !isOpen())) return { taken: false };
      ownPrompt(id, true);
      const prompt = { id, text, files };
      const target = { sessionID, directory, isOpen };
      return sendChatPrompt({ client, target, shown, prompt, call, again, ask });
    },
  };
  // From here on the chat can wait for the server to take a typed prompt.
  channel.prompt({ type: "prompt-ready" });
  channel.onCommand = async (name, params) => {
    if (!Object.hasOwn(commands, name)) throw Error("unknown command");
    return commands[name](params ?? {});
  };

  /** Follows the events on a new stream, whose opening rereads until it succeeds. */
  let stream;
  function connect() {
    stream?.abort();
    if (signal.aborted) return;
    const own = (stream = new AbortController());
    client.events({
      onOpen: () => inOrder(reread),
      onEvent: (event) => void inOrder(() => observe(event)).catch(() => {}),
      signal: AbortSignal.any([signal, own.signal]),
    });
  }
  connect();
  return function stop() {
    stopped.abort();
    release();
    reply.end();
    requests.stop();
  };
}
