// What a session's private OpenCode server reports on `/api/event`, passed on over
// the launch's native request channel in the terms the Codex proxy uses there
// (codex-activity.js, codex-tasks.js): activity, the live reply, the tool call being
// written and the subagents that can be stopped.
import { maxReplyText } from "./native-push.js";

// Only such an id goes into a route or a `tasks` push.
const SESSION = /^ses_[A-Za-z0-9]{1,96}$/;
// The most a `tasks` push may carry (codex-tasks.js).
const MAX_TASKS = 64;
const MAX_KNOWN = 256;
const MAX_DETAIL = 500;
// Ends before the stop service's 10 s (chat/task-control.js).
const COMMAND_TIMEOUT_MS = 8000;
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
 * does. The session works while it or one of its subagents runs: OpenCode runs them in
 * the background, and their parent's turn ends first. After every (re)connect the current state is read and reported again, because
 * events sent meanwhile are lost.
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
  onActivity = () => {},
  onSession = () => false,
}) {
  const stopped = new AbortController();
  const { signal } = stopped;
  const reply = liveReply(channel);
  // Every session seen, as `{ parentID, directory }`, and those running now.
  const known = new Map();
  let running = new Set();
  let current = sessionId;
  let state = null;
  // Every session followed so far, and how the current one's last turn failed.
  const followed = new Set([sessionId]);
  let failure;

  function remember(id, { parentID, location }) {
    known.set(id, { parentID, directory: location?.directory });
    if (known.size <= MAX_KNOWN) return;
    const old = [...known.keys()].find((key) => key !== current && !running.has(key));
    known.delete(old);
  }
  /** What is known about a session, asked once; null when the server has none. */
  async function lookup(id) {
    if (!SESSION.test(id)) return null;
    if (!known.has(id))
      try {
        remember(id, (await client.get(`/api/session/${id}`, { signal })).data);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    return known.get(id) ?? null;
  }
  const isChild = (id) => known.get(id)?.parentID === current;
  const working = () =>
    [...running].some((id) => followed.has(id) || followed.has(known.get(id)?.parentID));

  function reportActivity(event) {
    state = working() ? "working" : "idle";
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
  // OpenCode names no turn, so a subagent's session stands for its turn too.
  const reportTasks = () =>
    channel.tasks({
      turns: [...running]
        .filter(isChild)
        .slice(-MAX_TASKS)
        .map((id) => ({ threadId: id, turnId: id })),
      terminals: [],
      terminalMethods: false,
    });
  /** Reports the followed session from what is known, not from an event of its own. */
  function reportState() {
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
    running = new Set(Object.keys(active).filter((id) => SESSION.test(id)));
    for (const id of running) await lookup(id);
    reportState();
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
  }
  async function started(id) {
    running.add(id);
    if (id === current) failure = undefined;
    else await lookup(id);
    if (state !== "working" && working()) reportActivity("turn/started");
    if (isChild(id)) reportTasks();
  }
  function ended(id, failed) {
    running.delete(id);
    if (id === current) {
      reply.end();
      failure = failed;
    }
    if ((id === current && failed) || (state !== "idle" && !working()))
      reportActivity("turn/completed");
    if (isChild(id)) reportTasks();
  }
  async function observe({ type, data }) {
    const id = data?.sessionID;
    if (!SESSION.test(id)) return;
    if (type === "session.created") remember(id, data);
    else if (type === "session.viewed") await shown(id);
    else if (type === "session.inbox.enqueued") {
      if (data.item?.type === "user") await shown(id);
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

  /** The commands AgentPier may send (native-commands.js), a closed set. */
  const commands = {
    /** Stops a subagent of the followed session. */
    async "session.abort"({ sessionID }) {
      await lookup(sessionID);
      if (!isChild(sessionID)) throw Error("not a child");
      const { data } = await client.post(
        `/api/session/${sessionID}/interrupt`,
        undefined,
        { signal, timeoutMs: COMMAND_TIMEOUT_MS },
      );
      if (data?.interrupted !== true) throw Error("session not running");
    },
  };
  channel.onCommand = async (name, params) => {
    if (!Object.hasOwn(commands, name)) throw Error("unknown command");
    return commands[name](params ?? {});
  };

  client.events({
    onOpen: () => inOrder(reread),
    onEvent: (event) => void inOrder(() => observe(event)).catch(() => {}),
    signal,
  });
  return function stop() {
    stopped.abort();
    reply.end();
  };
}
