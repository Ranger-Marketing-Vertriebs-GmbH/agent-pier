// The permission requests and questions of a session's OpenCode server in the chat: each
// is published on the launch's native request channel, and the chat's answer goes back
// through the server's reply routes. OpenCode's terminal UI shows the same requests, so
// whoever answers first wins.
import path from "node:path";
import { optionLabel } from "./option-labels.js";
import { questionAnswers, questionsView } from "./native-questions.js";
import { requestValue } from "./request-validation.js";
import { shellToolName } from "../clis/opencode/requests.js";

// Ends before the broker's 10 s (request-delivery.js).
const REPLY_TIMEOUT_MS = 8000;
// The card shows a request without the command once this lookup takes longer.
const LOOKUP_TIMEOUT_MS = 2000;
// In Auto mode the terminal UI answers by itself; what it leaves open for longer needs
// the owner.
const AUTO_ANSWER_MS = 500;
// The most characters requestValue leaves in a field; it drops a longer one.
const MAX_FIELD = 32000;
// The parts of a description, together below MAX_FIELD with their markers.
const MAX_RESOURCES = 5000;
const MAX_FOLDER = 500;
const MAX_COMMAND = 10000;
const MAX_INPUT = 12000;
const MAX_PATTERNS = 3000;
// Ended requests that are remembered; the oldest go first.
const MAX_ENDED = 256;
// The field types a question of the chat can fill.
const FIELD_TYPES = ["string", "multiselect"];
// A folder on another machine (`box:/srv`), or one the shell would expand.
const ELSEWHERE = /^(~|[^/]*:)/;

// A description reads the same in every UI language: it holds no sentence.
const cut = (text, max) =>
  text.length > max ? `${text.slice(0, max)}\n[… ${text.length} chars]` : text;
const fits = (text) => text.length <= MAX_FIELD && !text.includes("\0");
const gone = () => Object.assign(Error("Native request resolved"), { stale: true });
const at = (sessionID, ...rest) =>
  ["/api/session", ...[sessionID, ...rest].map(encodeURIComponent)].join("/");

/**
 * The card of a permission request; `shell` is its command (shellCall). A command too
 * long for its field, or one for another machine, shows in the description instead.
 * Without `command` in the subject only the owner answers it (request-approvals.js).
 */
function permissionView({ action, resources, save = [], metadata = {} }, shell = {}) {
  const { command, cwd, elsewhere } = shell;
  const whole = command && !elsewhere && fits(command) && fits(cwd ?? "");
  return {
    kind: "permission",
    subject: {
      tool: action,
      ...(whole ? { command, ...(cwd ? { cwd } : {}) } : {}),
      description: [
        cut(resources.join("\n"), MAX_RESOURCES),
        ...(command && !whole
          ? [cut(elsewhere ?? cwd ?? "", MAX_FOLDER), cut(command, MAX_COMMAND)]
          : []),
        ...(Object.keys(metadata).length
          ? [cut(JSON.stringify(metadata, null, 2), MAX_INPUT)]
          : []),
        ...(save.length ? ["always:", cut(save.join("\n"), MAX_PATTERNS)] : []),
      ]
        .filter(Boolean)
        .join("\n")
        .replaceAll("\0", "␀"),
    },
    options: [
      { id: "once", ...optionLabel("once"), scope: "once" },
      // OpenCode keeps these patterns for the project, also after this session.
      ...(save.length
        ? [{ id: "always", ...optionLabel("always"), scope: "persistent" }]
        : []),
      // With a note the turn goes on and the model reads it; without one it ends.
      { id: "reject", ...optionLabel("deny"), note: true },
    ],
  };
}

/** The fields of a question form as questions, or null when the chat cannot fill it. */
function formQuestions({ metadata, fields }) {
  if (metadata?.kind !== "question") return null;
  if (
    !fields.every(
      ({ type, when, hidden }) => FIELD_TYPES.includes(type) && !when && !hidden,
    )
  )
    return null;
  return fields.map(({ title, description, type, options, custom }) => ({
    header: title,
    question: description ?? title ?? "",
    options,
    multiple: type === "multiselect",
    custom,
  }));
}

/** The answer of a form: the values of the chosen options, or the owner's own text. */
function formAnswer(fields, questions, answers) {
  const given = questionAnswers(questions, answers);
  return Object.fromEntries(
    fields.map(({ key, type, options = [] }, i) => {
      const values = given[i].map(
        (text) => options.find(({ label }) => label === text)?.value ?? text,
      );
      return [key, type === "multiselect" ? values : values[0]];
    }),
  );
}

/**
 * Relays the requests of the sessions `covers(id)` is true for between the server behind
 * `client` and `channel` (NativeRequestChannel). It has no stream of its own: the
 * follower (opencode-events.js) passes each event to `observe` in order and calls
 * `reread(sessionIDs)` with the covered sessions after a (re)connect or a switch, when
 * the pending lists decide. `folderOf(id)` is the folder of a session, `directory` the
 * launch's own. `unattended`: OpenCode's terminal UI answers permission requests itself
 * (`--auto`). `stop` takes back what is still open; `signal` ends its calls.
 */
export function relayOpenCodeRequests({
  client,
  channel,
  signal,
  covers,
  folderOf,
  directory,
  unattended = false,
}) {
  // Permission requests not in the chat yet and requests that are, by their id, the ids
  // of those that ended, and how often one was taken back while it was pending.
  const waiting = new Map();
  const open = new Map();
  const ended = new Set();
  const withdrawn = new Map();

  function drop(id) {
    clearTimeout(waiting.get(id)?.timer);
    waiting.delete(id);
  }
  function remove(item) {
    open.delete(item.id);
    channel.resolve(item.key);
  }
  function remember(id) {
    ended.add(id);
    if (ended.size > MAX_ENDED) ended.delete(ended.values().next().value);
  }
  /** The server ended a request; while its answer is under way that decides. */
  function settle(id) {
    remember(id);
    drop(id);
    const item = open.get(id);
    if (item?.answering) item.settled = true;
    else if (item) remove(item);
  }

  async function reply(item, body, answer) {
    if (open.get(item.id) !== item) throw gone();
    if (answer.handoff) return;
    item.answering = true;
    try {
      await client.post(`${item.route}/reply`, body(answer), {
        signal,
        timeoutMs: REPLY_TIMEOUT_MS,
      });
      remember(item.id);
      open.delete(item.id);
    } catch (error) {
      item.answering = false;
      // Unknown there, or a form that was answered already.
      if ([404, 409].includes(error.status)) {
        settle(item.id);
        throw gone();
      }
      if (item.settled) remove(item);
      throw error;
    }
  }

  function publish({ id, sessionID, source }, kind, view, body) {
    try {
      // One the broker refuses would cost the session its channel.
      requestValue(view);
    } catch {
      return;
    }
    const item = {
      id,
      sessionID,
      call: source?.id,
      route: at(sessionID, kind, id),
      // The broker announces a key once; a request that was taken back needs a new one.
      key: withdrawn.has(id) ? `${id}:${withdrawn.get(id)}` : id,
    };
    open.set(id, item);
    channel.publish(item.key, view, (answer) => reply(item, body, answer));
  }

  /**
   * The whole `command` of the shell call that asks, read from its message: the request
   * lists only the parts OpenCode checks, without `cd`, variables or loops. With its
   * `cwd` when that is not the launch's folder, or `elsewhere`, a folder that cannot be
   * placed here. Undefined when there is none to read; the card shows the parts then.
   */
  async function shellCall({ action, sessionID, source }, folder) {
    if (action !== shellToolName || !source) return;
    try {
      const { data } = await client.get(at(sessionID, "message", source.messageID), {
        signal,
        timeoutMs: LOOKUP_TIMEOUT_MS,
      });
      const call = data.content.find(
        ({ type, id }) => type === "tool" && id === source.id,
      );
      const { command, workdir } = call.state.input;
      if (call.name !== shellToolName || typeof command !== "string") return;
      if (ELSEWHERE.test(workdir ?? "")) return { command, elsewhere: workdir };
      const cwd = path.resolve(folder, workdir ?? ".");
      return { command, ...(cwd !== directory ? { cwd } : {}) };
    } catch {
      // No such message or call, or no answer in time.
    }
  }
  const known = (id) => waiting.has(id) || open.has(id) || ended.has(id);
  /** Publishes a permission request, in Auto mode only if it stays open. */
  function askPermission(request) {
    const { id, sessionID, source } = request;
    if (known(id)) return;
    const item = { id, sessionID, call: source?.id };
    // Read now: the follower forgets the sessions it knows on a reconnect.
    const folder = folderOf(sessionID) ?? directory;
    waiting.set(id, item);
    const show = async () => {
      const shell = await shellCall(request, folder);
      // Ended or taken back meanwhile.
      if (waiting.get(id) !== item) return;
      waiting.delete(id);
      publish(
        request,
        "permission",
        permissionView(request, shell),
        ({ choice, message }) => ({
          decision: choice,
          ...(message ? { message } : {}),
        }),
      );
    };
    // Not awaited: the lookup must not hold back the events that follow.
    const start = () => void show().catch(() => {});
    if (unattended) item.timer = setTimeout(start, AUTO_ANSWER_MS);
    else start();
  }
  function askForm(form) {
    const questions = known(form.id) ? null : formQuestions(form);
    if (!questions) return;
    const view = { kind: "question", questions: questionsView(questions, "opencode") };
    const source = form.metadata.tool;
    publish({ ...form, source }, "form", view, ({ answers }) => ({
      answer: formAnswer(form.fields, questions, answers),
    }));
  }

  function observe(type, data) {
    if (type === "permission.asked") {
      if (covers(data.sessionID)) askPermission(data);
    } else if (type === "form.created") {
      if (covers(data.form.sessionID)) askForm(data.form);
    } else if (type === "permission.replied") settle(data.requestID);
    else if (type === "form.replied" || type === "form.cancelled") settle(data.id);
    else if (type === "session.tool.failed")
      // An interrupted call ends its permission request without a word.
      for (const { id, sessionID, call } of [...waiting.values(), ...open.values()])
        if (call === data.id && sessionID === data.sessionID) settle(id);
  }

  /** The pending requests of a session; none when the server does not know it. */
  async function pending(sessionID, kind) {
    try {
      return (await client.get(at(sessionID, kind), { signal })).data;
    } catch (error) {
      if (error.status === 404) return [];
      throw error;
    }
  }
  async function reread(sessionIDs) {
    for (const { id, sessionID } of [...waiting.values()])
      if (!covers(sessionID)) drop(id);
    for (const item of [...open.values()])
      if (!covers(item.sessionID)) {
        withdrawn.set(item.id, (withdrawn.get(item.id) ?? 0) + 1);
        remove(item);
      }
    const read = (kind) => Promise.all(sessionIDs.map((id) => pending(id, kind)));
    const [permissions, forms] = await Promise.all([read("permission"), read("form")]);
    const listed = new Set([...permissions.flat(), ...forms.flat()].map(({ id }) => id));
    for (const id of [...waiting.keys(), ...open.keys()]) if (!listed.has(id)) settle(id);
    for (const request of permissions.flat()) askPermission(request);
    for (const form of forms.flat()) askForm(form);
  }

  function stop() {
    for (const id of [...waiting.keys()]) drop(id);
    for (const item of [...open.values()]) remove(item);
  }
  return { observe, reread, stop };
}
