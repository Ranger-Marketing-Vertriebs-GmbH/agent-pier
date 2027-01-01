import { setTimeout as sleep } from "node:timers/promises";
import { claudeComposerState } from "../sessions/claude-composer.js";
import { claudeQuestion } from "../sessions/claude-prompt.js";
import { claudeInterruptedSince, transcriptEnd } from "../sessions/claude-interrupt.js";

/**
 * Claude Code's `answer` member (chat/answer-control.js). It has no command that ends a
 * turn, so a stop presses Esc in the terminal, once, and only while the bridge mod
 * (`mod`) reports that very turn running and the screen shows the prompt box: in a
 * dialog, picker or native question Esc would answer something else. The exception is
 * the question AgentPier shows as a card (`asked(sessionId)`): Claude Code draws its own
 * dialog for it beside the card, and Esc in either ends the turn and closes both.
 * Two presses are at least `gapMs` apart: Esc Esc opens the rewind selector.
 *
 * The transcript's interrupt record confirms the stop. An answer stopped before its
 * first word has none (Claude Code takes the prompt back into its box); there the mod's
 * report that the turn was aborted counts, and the stop is `unrecorded`. Messages that
 * waited behind the turn are sent on by Claude Code itself.
 */
export function claudeAnswer({
  mod,
  sessions,
  history,
  asked = () => false,
  gapMs = 1500,
  readyMs = 500,
  confirmMs = 6000,
  recordMs = 700,
  settleMs = 250,
  stepMs = 50,
}) {
  const pressed = new Map();
  const ended = { ok: false, gone: true };
  return {
    turn: (session) => mod.turn(session.id),
    async stop({ session, turn, conversation, tx }) {
      const { id } = session;
      const running = () => mod.turn(id) === turn;
      const file = await history.claudeFile(session, conversation).catch(() => null);
      await sleep(Math.max(0, (pressed.get(id) ?? 0) + gapMs - Date.now()));
      for (const deadline = Date.now() + readyMs; ;) {
        const fresh = await tx.screen();
        const { state } = claudeComposerState(fresh.raw, fresh.pane, fresh.composer);
        if (["empty", "text", "draft"].includes(state)) break;
        if (state === "dialog" && asked(id) && claudeQuestion(fresh)) break;
        // A frame Claude Code is still drawing may show no prompt box for a moment.
        if (state === "dialog" || Date.now() >= deadline)
          return { ok: false, code: "DIALOG" };
        await sleep(stepMs);
      }
      const from = file && (await transcriptEnd(file).catch(() => null));
      if (!running()) return ended;
      pressed.set(id, Date.now());
      await sessions.tmux(["send-keys", "-t", `${sessions.target(id)}:0.0`, "Escape"]);

      let over = null;
      for (const deadline = Date.now() + confirmMs; Date.now() < deadline;) {
        if (
          from !== null &&
          (await claudeInterruptedSince(file, from).catch(() => false))
        ) {
          // The waiting messages are on their way; the next input finds a quiet prompt.
          await sleep(settleMs);
          return { ok: true };
        }
        if (!running()) over ??= Date.now();
        if (over !== null && Date.now() - over >= recordMs)
          return mod.turnEnd(id, turn)?.aborted ? { ok: true, unrecorded: true } : ended;
        await sleep(stepMs);
      }
      return { ok: false, code: "TIMEOUT" };
    },
  };
}
