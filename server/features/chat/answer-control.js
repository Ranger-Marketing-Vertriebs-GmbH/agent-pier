import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { withAnswerStops } from "./answer-stops.js";
import { withCutReplies } from "./cut-replies.js";
import { isStoppedRow } from "./stopped-row.js";

const MAX_TURN = 200;
const failures = {
  UNSUPPORTED: ["answerStopUnsupported", 409],
  CHANNEL_DOWN: ["taskStopChannelDown", 503],
  DIALOG: ["answerStopDialog", 409],
  REFUSED: ["answerStopRefused", 409],
  TIMEOUT: ["answerStopTimeout", 504],
};
const fail = (code) => {
  const [key, status] = failures[code] ?? failures.REFUSED;
  return Object.assign(problem(serverMessages.chat[key], status), {
    code: `ANSWER_STOP_${failures[code] ? code : "REFUSED"}`,
  });
};
const ENDED = { stopped: false };

/**
 * Stops the answer a session's CLI is writing; the session, its conversation and its
 * background work go on. The browser names the turn it saw, so a click that arrives
 * late never ends the next answer. Each CLI's part is the `answer` member of its task
 * driver (task-control.js, whose `drivers` this shares):
 *
 * - `turn(session, conversation)`: the id of the main loop's turn running now, or null;
 *   `conversation` is the CLI's conversation id.
 * - `stop({ session, turn, conversation, tx })`: ends that turn, under the session's
 *   input lock (`tx`, session-chat-input.js), and resolves once the CLI confirmed it:
 *   `{ ok: true }`, with `unrecorded: true` when its history has no record of it;
 *   `{ ok: false, gone: true }` for a turn that ended by itself; `{ ok: false, code }`.
 * - `losesText`: the CLI's history drops the text written so far; the mark keeps it.
 *
 * A stop leaves a mark of kind "answer" (task-stop-store.js); `rows` shows it.
 */
export class AnswerControl {
  /**
   * `listen(sessionId, send)` follows the live reply frames (ChatStreams); `onChange`
   * asks open chats to read again.
   */
  constructor({ sessions, chat, drivers, stops, listen, onChange, timeoutMs = 10000 }) {
    Object.assign(this, {
      sessions,
      chat,
      drivers,
      stops,
      listen,
      onChange,
      timeoutMs,
    });
    this.inflight = new Map();
  }

  turn(session, conversation) {
    if (session.status !== "running" || session.purpose || session.pipeline?.headless)
      return null;
    try {
      return this.drivers.get(session.tool)?.answer?.turn(session, conversation) ?? null;
    } catch {
      return null;
    }
  }

  /** Chat rows with what is known of answers stopped in the chat or cut short. */
  rows(session, messages) {
    let marks = [];
    let cuts = [];
    try {
      marks = this.stops.answers(session);
      cuts = this.stops.cuts(session);
    } catch {
      /* A chat without its notes is better than none. */
    }
    return withAnswerStops(withCutReplies(messages, cuts), marks);
  }

  /** Keeps the text of a reply the CLI gave up; a repeated report changes nothing. */
  cut(sessionId, { runId, text, turn, before }) {
    const session = { id: sessionId };
    const id = `cut:${runId}`;
    if (!text.trim() || this.stops.has(session, id)) return;
    this.remember(session, {
      id,
      kind: "cut",
      at: Date.now(),
      ...(turn ? { run: turn } : {}),
      ...(before ? { before } : {}),
      replies: [{ id: runId, text }],
    });
    this.onChange?.(sessionId);
  }

  /** The snapshot with the stopped rows and `answer`, the turn Stop would end. */
  overlay(session, snapshot) {
    if (!snapshot) return snapshot;
    const turn = this.turn(session, snapshot.providerSessionId);
    // A second Codex process reads a turn that still runs as interrupted when it cannot
    // see the end of the conversation's file: an answer that runs was not stopped.
    const messages = turn
      ? snapshot.messages?.filter((row) => !(isStoppedRow(row) && row.turn === turn))
      : snapshot.messages;
    return {
      ...snapshot,
      messages: this.rows(session, messages),
      answer: turn
        ? { turn, stopping: this.inflight.has(this.key(session, turn)) }
        : null,
    };
  }

  key(session, turn) {
    return `${session.id}\0${turn}`;
  }

  /** `{ stopped: true }`, or `{ stopped: false }` when `turn` had already ended. */
  async stop(sessionId, turn) {
    if (typeof turn !== "string" || !turn || turn.length > MAX_TURN)
      throw problem(serverMessages.chat.answerStopInvalid, 400);
    const session = await this.sessions.get(sessionId);
    const driver = this.drivers.get(session.tool)?.answer;
    if (!driver || session.purpose || session.pipeline?.headless)
      throw fail("UNSUPPORTED");
    const key = this.key(session, turn);
    // Two clicks, or two devices: one stop, one answer.
    const running = this.inflight.get(key);
    if (running) return running;
    const run = this.run(session, driver, turn).finally(() => {
      this.inflight.delete(key);
      this.onChange?.(sessionId);
    });
    this.inflight.set(key, run);
    this.onChange?.(sessionId);
    return run;
  }

  async run(session, driver, turn) {
    const snapshot = await this.chat.read(session.id);
    const conversation = snapshot.providerSessionId;
    const running = () => this.turn(session, conversation) === turn;
    if (!running()) return ENDED;
    const since = Date.now();
    const heard = driver.losesText ? this.hear(session.id, conversation) : null;
    const mark = async (result) => {
      let last = snapshot;
      // Rows read before the CLI's record of the stop lack the text it kept: the mark
      // would put its note there without it.
      this.chat.invalidate?.(session.id);
      if (result.unrecorded) {
        // Its prompt may have reached the history only now.
        last = await this.chat.read(session.id).catch(() => snapshot);
      }
      const after = last.messages?.at(-1)?.id;
      const replies = heard?.texts() ?? [];
      this.remember(session, {
        id: `answer:${turn}`,
        kind: "answer",
        run: turn,
        since,
        at: Date.now(),
        ...(after ? { after } : {}),
        ...(replies.length ? { replies } : {}),
      });
    };
    const attempt = this.sessions
      .withChatInput(session.id, async (tx) =>
        // It may have ended while another input held the session.
        running()
          ? driver.stop({ session, turn, conversation, tx })
          : { ok: false, gone: true },
      )
      .then(async (result) => {
        if (result?.ok) await mark(result);
        return result;
      })
      .finally(() => heard?.end());
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail("TIMEOUT")), this.timeoutMs);
    });
    try {
      // A late stop still leaves its mark: the chat then shows what happened.
      const result = await Promise.race([attempt, timeout]);
      if (result?.ok) return { stopped: true };
      if (result?.gone) return ENDED;
      throw fail(result?.code);
    } catch (error) {
      if (error.code === "ANSWER_STOP_TIMEOUT") attempt.catch(() => {});
      // A session that stopped or was reloaded meanwhile ended the answer itself.
      else if (!running()) return ENDED;
      if (/^TASK_STOP_/.test(error.code || ""))
        throw fail(error.code.slice("TASK_STOP_".length));
      if (error.status) throw error;
      console.error("AgentPier could not stop an answer.", error);
      throw fail("REFUSED");
    } finally {
      clearTimeout(timer);
    }
  }

  /** The text of the main conversation's replies, from the live frames until `end()`. */
  hear(sessionId, conversation) {
    const runs = new Map();
    const end = this.listen(sessionId, ({ type, runId, from, text, thread }) => {
      if (type !== "stream" || (thread && thread !== conversation)) return;
      runs.set(runId, (from ? (runs.get(runId) ?? "").slice(0, from) : "") + text);
    });
    return {
      end,
      texts: () =>
        [...runs].filter(([, text]) => text.trim()).map(([id, text]) => ({ id, text })),
    };
  }

  remember(session, mark) {
    try {
      this.stops.record(session, mark);
    } catch {
      console.error("AgentPier could not save an answer's end.");
    }
  }
}
