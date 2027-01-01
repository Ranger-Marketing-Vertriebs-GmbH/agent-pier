// One session of the temporary AgentPier, used as the web chat uses it: messages with
// their receipts, the transcript, request cards, the model list, uploads and the live
// stream. What a check makes of it is in login-features.mjs and login-steps.mjs.
import { randomUUID } from "node:crypto";
import { accountId } from "./login-folder.mjs";
import { CannotRun, namesLimitWarning, reasonIn } from "./login-verdict.mjs";

/** Messages one run may send, whatever fails and is repeated. */
export const MAX_MESSAGES = 50;
// Fast and cheap, by the name the CLI takes or its picker shows.
const CLAUDE_MODEL = "haiku";
const CHEAP_CODEX = /\b(?:mini|nano|luna)\b/i;
const LOW_EFFORT = /^(?:minimal|low|light)\b/i;
// What a session may ask at its start, answered as a new user would.
const STARTUP_ANSWERS = {
  trust: "trust",
  securityNotes: "continue",
  autoModeDefault: "decline",
  autoModeBilling: "continue",
  addedFolder: "add",
  // Codex asks it for a model that has a successor.
  modelChoice: "existing",
};
const DENY = ["deny", "decline", "cancel"];

export const isAnswer = ({ role, narration }) => role === "assistant" && !narration;
export const textOf = (rows) => rows.map(({ text }) => text ?? "").join("\n");

/**
 * The chat of one check run. `until(what, limit, read)` asks until `read` gives a truthy
 * value; `live(route, onFrame)` opens the chat's live stream and resolves its end.
 */
export function createChat({
  cli,
  request,
  live,
  project,
  log,
  until,
  limits,
  answerMs,
  quietMs,
}) {
  let session = null;
  let messages = 0;
  // A model list that could not be read stays open and takes every later key.
  let pickerWorks = true;
  const at = (route) => `/api/sessions/${session.id}${route}`;
  const note = (error) => log(`${error.message}\n`);

  const requests = async () =>
    (await request("GET", at("/requests"))).requests.filter(
      ({ status }) => status === "pending",
    );
  const respond = (card, body) =>
    request("POST", at(`/requests/${card.id}/answer`), {
      ...body,
      expectedRevision: card.revision,
    });

  /** Answers a question of the CLI's start; false when `card` is none. */
  async function answerStartup(card) {
    // Trust in a folder or in hooks names no dialog.
    const trust = card.options?.some(({ id }) => id === "trust");
    const dialog = card.subject?.dialog ?? (trust && "trust");
    if (!dialog) return false;
    if (dialog === "login") throw new CannotRun("login-expired");
    const choice = STARTUP_ANSWERS[dialog];
    if (!choice) throw new Error(`The CLI asks an unexpected question: ${dialog}.`);
    log(`The CLI asks: ${dialog}\n${await screenText()}\n`);
    // It may have gone or changed meanwhile; the next look tells.
    await respond(card, { choice }).catch(note);
    return true;
  }

  async function activity() {
    const { activity: now } = await request("GET", at("/reload"));
    if (now.state === "stopped") throw new Error("The CLI ended.");
    return now;
  }

  /** Answers what the CLI asks at its start; true once it waits for a prompt. */
  async function ready() {
    const [open] = await requests();
    if (open) {
      if (!(await answerStartup(open)))
        throw new Error("The CLI asks a question nobody expects.");
      return false;
    }
    return (await activity()).state === "idle";
  }

  async function stop() {
    if (!session) return;
    await request("POST", at("/stop"), {}, { stopping: true, timeout: 10_000 }).catch(
      note,
    );
    session = null;
  }

  async function start() {
    await stop();
    session = await request("POST", "/api/sessions", {
      accountId: accountId(cli),
      cwd: project,
      name: "Login check",
      launchMode: "default",
      ...(cli === "claude" ? { nativeModelId: CLAUDE_MODEL } : {}),
    });
    // A question may follow the first prompt, such as the one about hooks.
    let since = null;
    await until("the prompt of the CLI", limits.start, async () => {
      since = (await ready()) ? (since ?? Date.now()) : null;
      return since !== null && Date.now() - since >= limits.settle;
    });
    // The chat asks at once; later the name may have left the screen.
    await model();
    if (cli === "codex" && pickerWorks) await chooseCheapModel();
  }

  const model = () => request("GET", at("/models"));
  const pick = (operation, body = {}) =>
    request("POST", at(`/models/${operation}`), body).then((state) => state.picker);
  const closePicker = () =>
    until("the model list to close", limits.picker, async () => {
      const { picker: open } = await model();
      if (!open) return true;
      await pick("cancel", { token: open.token }).catch(() => {});
      return false;
    });

  /** The models the chat lists; the list is closed again. */
  async function listModels() {
    pickerWorks = false;
    const open = await pick("open");
    log(`Models: ${JSON.stringify(open?.options)}\n`);
    if (!open?.options.length) throw new Error("The model list was not recognized.");
    await closePicker();
    pickerWorks = true;
    return open;
  }

  /**
   * Chooses the model `wanted(options)` picks and, where the CLI asks for it, the effort
   * `effort(options)` picks. Resolves the labels of both (`effort` null without one).
   */
  async function choose(wanted, effort) {
    let open = await pick("open");
    const option = open && wanted(open.options);
    if (!option) {
      await closePicker();
      return null;
    }
    const chosen = { model: option.label, effort: null };
    open = await pick("select", { token: open.token, optionId: option.id });
    for (let steps = 0; open && steps < 3; steps++) {
      const level = open.kind === "effort" ? effort(open.options) : null;
      if (level) chosen.effort = level.label;
      const optionId = level?.id ?? open.selected;
      open = await pick("select", { token: open.token, optionId });
    }
    return chosen;
  }
  const chooseCheap = () =>
    choose(
      (options) =>
        options.find(({ label }) =>
          cli === "codex" ? CHEAP_CODEX.test(label) : /^haiku\b/i.test(label),
        ),
      (options) => options.find(({ label }) => LOW_EFFORT.test(label)),
    );
  /** Codex takes a cheap model from its own list; any trouble leaves the one it has. */
  async function chooseCheapModel() {
    try {
      log(`Cheap model: ${JSON.stringify(await chooseCheap())}\n`);
    } catch (error) {
      log(`No cheap model chosen: ${error.message}\n`);
    }
    await closePicker().catch(note);
  }

  const snapshot = () => request("GET", at("/chat"));
  /** The rows of the transcript; none while the CLI has not written it yet. */
  const rows = async () => (await snapshot().catch(() => null))?.messages ?? [];

  /** Hands `text` with `files` (uploaded before) over as the composer does. */
  async function send(text, files = [], deliveryId = randomUUID()) {
    if (messages >= MAX_MESSAGES) throw new CannotRun("messages");
    messages++;
    const { id, accountId: owner, tool, createdAt } = session;
    const deliveryScope = JSON.stringify([id, owner, tool, createdAt ?? null]);
    const body = [text, ...files.map(({ path }) => path)].join("\n");
    const receipt = await request("POST", at("/input"), {
      deliveryId,
      deliveryScope,
      text: body,
      submit: true,
    });
    log(`Sent message ${messages}: ${JSON.stringify(receipt)}\n`);
    if (receipt.status === "rejected") throw new Error("The message was not delivered.");
    return {
      status: () =>
        request(
          "GET",
          at(`/input/${deliveryId}?scope=${encodeURIComponent(deliveryScope)}`),
        ),
    };
  }

  /** Uploads a picture as the chat does for a session with attachments and one without. */
  async function upload(name, bytes) {
    if (session.attachments)
      return request("POST", at("/chat/attachments"), {
        name,
        data: bytes.toString("base64"),
      });
    return request(
      "POST",
      at(`/chat/attachments?name=${encodeURIComponent(name)}`),
      bytes,
    );
  }

  /**
   * Follows the chat after the rows `before` until the CLI waits again. `card(request)`
   * answers a request card; one nobody answers is denied. Resolves `{ rows, cards, done }`:
   * the new rows, the cards seen, and whether `done(rows)` held. Once the CLI has said
   * something and stays idle, the turn is over without it.
   */
  async function follow(before, { card, done, limit = answerMs, each } = {}) {
    const cards = [];
    let idleSince = null;
    return until("an answer in the chat", limit, async () => {
      const seen = (await rows()).filter(({ id }) => !before.has(id));
      if (seen.some(({ notice }) => notice === "usage-limit"))
        throw new Error("The chat shows a usage limit.");
      const broken = seen.find(
        ({ role, status }) => role === "assistant" && status === "failed",
      );
      if (broken) throw new Error(`The turn failed: ${broken.text}`);
      for (const open of await requests()) {
        idleSince = null;
        if (await answerStartup(open)) return false;
        // Answered, and still listed for a moment.
        if (cards.some(({ id }) => id === open.id)) return false;
        log(`Card: ${JSON.stringify(open)}\n`);
        const answer = (await card?.(open)) ?? {
          choice: open.options?.find(({ id }) => DENY.includes(id))?.id,
        };
        cards.push(open);
        await respond(open, answer);
        return false;
      }
      await each?.(seen);
      const now = await activity();
      if (now.limit) throw new Error("The session stands at a usage limit.");
      if (now.state !== "idle") {
        idleSince = null;
        return false;
      }
      const complete = !done || done(seen);
      if (complete && seen.some(({ role }) => role !== "user"))
        return { rows: seen, cards, done: true };
      idleSince ??= Date.now();
      // The transcript may follow the end of the turn.
      const over = seen.some(isAnswer) && Date.now() - idleSince > quietMs;
      return over && { rows: seen, cards, done: false };
    });
  }

  const known = async () => new Set((await rows()).map(({ id }) => id));
  /** One message and the turn it starts. */
  async function turn(text, { files, deliveryId, ...options } = {}) {
    const before = await known();
    await send(text, files, deliveryId);
    return follow(before, options);
  }

  async function reload() {
    // The second time the first reload may still be under way.
    if ((await request("GET", at("/reload"))).state !== "reloading")
      await request("POST", at("/reload"), {
        requestId: randomUUID(),
        mode: "now",
        interrupt: true,
      });
    await until("the reloaded conversation", limits.reload, async () => {
      const { state, error } = await request("GET", at("/reload"));
      if (state === "failed") throw new Error(`The reload failed: ${error}`);
      if (state === "completed") return true;
      // The session cannot be asked while its CLI is being replaced.
      await ready().catch((cause) => {
        if (cause instanceof CannotRun) throw cause;
      });
      return false;
    });
    await until("the prompt after the reload", limits.start, ready);
  }

  /** Stops the answer the chat shows running; whether it did, or null without one. */
  async function stopAnswer() {
    const { answer } = await snapshot();
    if (!answer) return null;
    return (await request("POST", at("/answer/stop"), { turn: answer.turn })).stopped;
  }

  /**
   * What the chat's live stream brings from now on: `{ replies, texts, input, close() }`,
   * `texts` with the text of each run so far.
   */
  async function watch() {
    const seen = { replies: [], texts: new Map(), input: null };
    seen.close = await live(at("/chat-stream"), (frame) => {
      if (frame.type === "stream") {
        const { runId, from, text } = frame;
        seen.replies.push({ runId, length: from + text.length });
        seen.texts.set(runId, (seen.texts.get(runId) ?? "").slice(0, from) + text);
      }
      const data = frame.data?.metadata ?? frame.data;
      if (data && "nativeInput" in data) seen.input = data.nativeInput;
    });
    return seen;
  }

  const screenText = async () =>
    (await request("GET", at("/screen")).catch(() => null))?.text ?? "";

  /** Logs what the chat and the screen show now. */
  async function record() {
    if (!session) return {};
    const chat = await snapshot().catch(() => null);
    const screen = await screenText();
    log(`Chat: ${JSON.stringify(chat?.messages)}\n`);
    log(`Numbers: ${JSON.stringify(chat?.observability)}\nScreen:\n${screen}\n`);
    return { last: chat?.messages?.findLast(({ role }) => role === "assistant"), screen };
  }

  /**
   * What the chat and the screen name as the reason of a failure, or null. For a usage
   * limit `recognized` says whether AgentPier's own detection saw it: the answer is
   * marked as a limit, and the session as stopped by it, with the reset the CLI names.
   */
  async function limitSeen() {
    if (!session) return null;
    const { last, screen } = await record();
    const { limit } = await activity().catch(() => ({}));
    const notice = last?.notice === "usage-limit";
    if (notice || limit) {
      const reset = /reset|try again/i;
      const named = reset.test(last?.text ?? "");
      const recognized =
        notice && Boolean(limit) && (!named || reset.test(limit.detail ?? ""));
      return { reason: "plan-limit", recognized };
    }
    return { reason: reasonIn(last?.text) ?? reasonIn(screen), recognized: false };
  }

  /** Whether the chat shows the limit warning on the CLI's screen; null without one. */
  async function warningSeen() {
    if (!session || !namesLimitWarning(await screenText())) return null;
    const stream = await watch();
    try {
      await until(
        "the limit warning",
        limits.warning,
        () => stream.input?.warnings?.length,
      );
      return true;
    } catch (error) {
      if (error instanceof CannotRun) throw error;
      // Gone by now, or missed.
      return namesLimitWarning(await screenText()) ? false : null;
    } finally {
      stream.close();
    }
  }

  return {
    start,
    stop,
    ready,
    stopAnswer,
    listModels,
    model,
    choose,
    chooseCheap,
    closePicker,
    snapshot,
    requests,
    activity,
    rows,
    known,
    send,
    upload,
    follow,
    turn,
    reload,
    watch,
    record,
    limitSeen,
    warningSeen,
    get open() {
      return session !== null;
    },
    get messages() {
      return messages;
    },
  };
}
