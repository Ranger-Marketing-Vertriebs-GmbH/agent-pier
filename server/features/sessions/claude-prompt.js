import { setTimeout as sleep } from "node:timers/promises";
import {
  claudeComposerBox,
  claudeComposerState,
  claudePromptView,
  clearClaudeComposer,
  composerProblem,
  confirmClaudeSubmit,
} from "./claude-composer.js";
import { claudeComposerImages } from "./claude-image-paste.js";

const plain = (line) => (line || "").replace(/\x1b\[[0-9;:]*m/g, "");
// Escape needs positive evidence of a menu without a question: the rewind
// selector or model picker title right below its ▔ panel border. A footer alone
// never counts: a short pane scrolls a permission prompt's question away and
// leaves only its options and "Esc to cancel". In Claude's prompt, Escape would
// interrupt a running turn and Esc Esc opens the rewind selector.
const menuTitle = /^ *(?:Rewind|Select model) *$/;
// Permission prompts, plan approval and AskUserQuestion ask the user something;
// their options and footer identify them even when the question scrolled away.
const questionMarker =
  /Do you want to [^\n]*\?|Would you like to [^\n]*\?|Enter to select · [^\n]*to navigate|Tab to amend|ctrl\+e to explain|^ *\d+\. (?:Type something|Chat about this)\.?|^\s*[❯↓↑]?\s*\d+\.\s+(?:Yes|No)\b|^\s*[↓↑] \d+\. /im;

const stateOf = (fresh) =>
  claudeComposerState(fresh.raw, fresh.pane, fresh.composer).state;
const kind = (fresh) => (stateOf(fresh) === "unknown" ? "unreadable" : "draft");
const visibleRows = (fresh) => {
  const rows = fresh.raw.split("\n");
  return (
    Number.isInteger(fresh.pane?.height) ? rows.slice(0, fresh.pane.height) : rows
  ).map(plain);
};
const menuPanel = (rows) =>
  rows.some(
    (row, index) =>
      /^▔{8}/.test(row) &&
      rows.slice(index + 1, index + 3).some((next) => menuTitle.test(next)),
  );

/**
 * A native dialog that asks the user something (permission prompt, plan
 * approval, AskUserQuestion). It is answered by the user, never closed by
 * AgentPier: Escape would deny or cancel it. Any other question-shaped row near
 * the dialog also counts, so an unknown dialog errs toward waiting.
 */
export function claudeQuestion(fresh) {
  if (stateOf(fresh) !== "dialog") return false;
  const bottom = visibleRows(fresh).slice(-24);
  return (
    questionMarker.test(bottom.join("\n")) ||
    bottom.some((row) => /^ +[^❯⏺⎿ ][^\n]*\?\s*$/.test(row))
  );
}

/**
 * A Claude menu without a question that Escape closes: only the rewind selector
 * or model picker, recognized by the title inside its panel. Unknown menus wait.
 */
export function closableClaudeDialog(fresh) {
  if (stateOf(fresh) !== "dialog" || claudeQuestion(fresh)) return false;
  return menuPanel(visibleRows(fresh));
}

async function waitUntil(snapshot, fresh, done, timeoutMs, stepMs = 50) {
  const deadline = performance.now() + timeoutMs;
  while (!done(fresh) && performance.now() < deadline) {
    await sleep(stepMs);
    fresh = await snapshot();
  }
  return fresh;
}

/**
 * Close a Claude menu with single Escape presses until its prompt box returns.
 * Escape is only sent while a closable menu footer is visible and at least
 * `settleMs` after the previous press, so it can neither interrupt a turn nor
 * form Esc Esc. A question is never touched (`CHAT_QUESTION_OPEN`); a menu that
 * stays open ends with `CHAT_DIALOG_NOT_CLOSED`. Both release the session lock
 * quickly: the caller keeps the message pending and retries later.
 */
export async function dismissClaudeDialog(
  manager,
  session,
  initial,
  snapshot,
  {
    attempts = 3,
    settleMs = 1200,
    waitMs = 500,
    escape = true,
    onEscape = async () => {},
  } = {},
) {
  const target = `${manager.target(session.id)}:0.0`;
  const open = (fresh) => stateOf(fresh) === "dialog";
  let fresh = initial;
  if (claudeQuestion(fresh)) throw composerProblem("CHAT_QUESTION_OPEN");
  for (
    let attempt = 0;
    escape && attempt < attempts && closableClaudeDialog(fresh);
    attempt++
  ) {
    await onEscape();
    await manager.tmux(["send-keys", "-t", target, "Escape"]);
    fresh = await waitUntil(
      snapshot,
      await snapshot(),
      (value) => !open(value),
      settleMs,
    );
  }
  fresh = await waitUntil(snapshot, fresh, (value) => !open(value), waitMs);
  if (open(fresh))
    throw composerProblem(
      claudeQuestion(fresh) ? "CHAT_QUESTION_OPEN" : "CHAT_DIALOG_NOT_CLOSED",
    );
  // Let Ink finish redrawing the prompt box before it is judged.
  return waitUntil(snapshot, fresh, (value) => stateOf(value) !== "unknown", 500, 25);
}

/**
 * Make Claude's prompt ready for a fresh chat message. A dialog is closed, a
 * draft is replaced; when an empty prompt cannot be proven (no progress, key or
 * time budget, unreadable layout) the message is appended to whatever the prompt
 * holds instead of being refused. Returns the fresh snapshot and `appended`:
 * false, "draft" (text stays in front of the message) or "unreadable". Only a
 * dialog that stays open refuses.
 */
export async function prepareClaudePrompt(manager, session, initial, snapshot, options) {
  let fresh = initial;
  for (let round = 0; round < 3; round++) {
    // An unreadable frame may be Ink mid-redraw; give it a moment.
    fresh = await waitUntil(
      snapshot,
      fresh,
      (value) => stateOf(value) !== "unknown",
      round ? 0 : 500,
      25,
    );
    const state = stateOf(fresh);
    if (state === "empty") return { fresh, appended: false };
    if (state === "unknown") {
      // A young CLI that has drawn no prompt box is still starting. A paste and an
      // Enter written now would reach it as one burst, and the Enter would be lost
      // with it. Nothing was written, so the delivery holds the message and retries.
      // The native session being reported does not prove that the box is drawn.
      if (
        round === 0 &&
        Number.isFinite(fresh.paneStartedAt) &&
        Date.now() - fresh.paneStartedAt < (options?.startupMs ?? 120_000)
      )
        throw composerProblem("CHAT_CLI_STARTING");
      return { fresh, appended: "unreadable" };
    }
    if (state === "dialog") {
      fresh = await dismissClaudeDialog(
        manager,
        session,
        fresh,
        snapshot,
        options?.dialog,
      );
      continue;
    }
    try {
      return {
        fresh: await clearClaudeComposer(
          manager,
          session,
          fresh,
          snapshot,
          options?.clear,
        ),
        appended: false,
      };
    } catch (error) {
      if (
        ![
          "CHAT_COMPOSER_DIALOG",
          "CHAT_COMPOSER_NOT_CLEARED",
          "CHAT_COMPOSER_UNAVAILABLE",
        ].includes(error.code)
      )
        throw error;
      fresh = await snapshot();
      // Clearing stalled: whatever remains in the prompt is sent along.
      if (stateOf(fresh) !== "dialog") return { fresh, appended: kind(fresh) };
    }
  }
  if (stateOf(fresh) === "dialog")
    throw composerProblem(
      claudeQuestion(fresh) ? "CHAT_QUESTION_OPEN" : "CHAT_DIALOG_NOT_CLOSED",
    );
  return { fresh, appended: stateOf(fresh) !== "empty" && kind(fresh) };
}

/**
 * Before Enter: the paste must show in the prompt box. A menu that opened
 * meanwhile is closed first; a question is left alone and Enter is never sent
 * while any dialog is visible (`CHAT_QUESTION_OPEN` or `CHAT_DIALOG_NOT_CLOSED`
 * with the text pasted). An
 * unreadable layout does not stop the submit (`lenient` after a short wait); an
 * emptied prompt means the paste was lost and stays unconfirmed.
 */
export async function awaitClaudePaste(
  snapshot,
  dismiss,
  { timeoutMs = 2000, unknownMs = 300, dismissals = 2, changedFrom = null } = {},
) {
  const started = performance.now();
  for (;;) {
    const fresh = await snapshot();
    const composer = claudeComposerState(fresh.raw, fresh.pane, fresh.composer);
    const { state } = composer;
    // A placeholder-shaped colorless row never holds the paste, which ends at
    // the cursor: keep waiting as for an empty prompt. Text pasted after image
    // chips shows once the chips-only box changed.
    if (
      ["text", "draft"].includes(state) &&
      !composer.placeholder &&
      (changedFrom === null || claudePromptProof(fresh) !== changedFrom)
    )
      return { unreadable: false, fresh };
    if (state === "dialog") {
      if (dismissals-- <= 0)
        throw composerProblem(
          claudeQuestion(fresh) ? "CHAT_QUESTION_OPEN" : "CHAT_DIALOG_NOT_CLOSED",
        );
      await dismiss(fresh);
      continue;
    }
    const elapsed = performance.now() - started;
    if (state === "unknown" && elapsed >= unknownMs) return { unreadable: true };
    if (elapsed >= timeoutMs) throw composerProblem("CHAT_SUBMIT_UNCONFIRMED");
    await sleep(25);
  }
}

/**
 * Fresh Claude chat input within one transaction: prepare the prompt, check the
 * paste before Enter and confirm the submit. `notice` records informational
 * codes; `timing` (tests only) shortens the native waits.
 */
/**
 * The prompt box contents that a held Enter must still find unchanged. With
 * `text`, only a box that visibly ends with the pasted message counts, so a
 * frame drawn before the paste arrived (or a collapsed paste) proves nothing.
 */
export function claudePromptProof(fresh, text) {
  const box = claudeComposerBox(fresh.raw, fresh.pane);
  if (!box || box.clipped) return null;
  if (text !== undefined) {
    const squash = (value) => value.replace(/\s+/g, "");
    const shown = squash(box.rows.map((row) => row.slice(2)).join(""));
    // Pasted image paths turn into chips; the last text line must show.
    const image = (line) => /^\/.*\.(?:png|jpe?g|gif|webp)$/i.test(line.trim());
    const last = squash(
      text.split("\n").findLast((line) => line.trim() && !image(line)) || "",
    );
    if (last && !shown.endsWith(last)) return null;
  }
  return JSON.stringify(box.rows.map((row) => row.trimEnd()));
}

export function claudeFreshInput({
  manager,
  session,
  snapshot,
  notice,
  escape = true,
  onProof = () => {},
  text,
  timing = {},
}) {
  // Escape only closes menus without a question; still tell the user.
  const dialog = {
    ...timing.dialog,
    escape,
    onEscape: () => notice("CHAT_DIALOG_CLOSED"),
  };
  let appended = false;
  let inert = null;
  // The chips-only prompt box before the text paste of an image message.
  let chips = null;
  const append = async (kind) => {
    if (!kind || appended) return;
    appended = kind;
    await notice(
      kind === "unreadable" ? "CHAT_PROMPT_UNREADABLE" : "CHAT_APPENDED_TO_DRAFT",
    );
  };
  const dismiss = (current) =>
    dismissClaudeDialog(manager, session, current, snapshot, dialog);
  const prove = (fresh) => {
    const proof = claudePromptProof(fresh, text);
    if (proof) onProof(proof);
    return Boolean(proof);
  };
  return {
    async prepare(current) {
      const result = await prepareClaudePrompt(manager, session, current, snapshot, {
        dialog,
        clear: timing.clear,
        startupMs: timing.startupMs,
      });
      await append(result.appended);
      // A placeholder-shaped colorless prompt that ignored the clearing keys.
      inert = result.fresh.inert ? claudePromptView(result.fresh) : null;
      return result.fresh;
    },
    /** Right before the paste: a dialog or draft may have appeared meanwhile. */
    async beforePaste(current) {
      const composer = claudeComposerState(current.raw, current.pane, current.composer);
      // The same inert placeholder was proven empty moments ago: no second round.
      if (composer.placeholder && inert === claudePromptView(current)) return;
      if (composer.state === "dialog" || (!appended && composer.state !== "empty"))
        await this.prepare(current);
    },
    /** Right after the paste: remember the prompt holding our text. */
    async afterPaste() {
      // A proof of the prompt before this paste (image chips) no longer holds.
      onProof(null);
      // Wait for Claude to draw the paste before remembering the prompt.
      const deadline = performance.now() + 500;
      for (;;) {
        const fresh = await snapshot();
        if (["text", "draft"].includes(stateOf(fresh)) && prove(fresh)) return;
        if (performance.now() >= deadline) return;
        await sleep(25);
      }
    },
    /**
     * Between the image paste and the text paste: a menu that opened is closed,
     * a question holds the message (`CHAT_QUESTION_OPEN`) with its chips in
     * place. Remembers the chips-only prompt for a held text and for Enter.
     */
    async beforeText() {
      let fresh = await snapshot();
      if (stateOf(fresh) === "dialog") fresh = await dismiss(fresh);
      chips = claudePromptProof(fresh);
      onProof(chips);
    },
    /** A dialog hid the prompt during the chip wait: close a menu or hold. */
    async dismissOpen() {
      const fresh = await snapshot();
      if (stateOf(fresh) === "dialog") await dismiss(fresh);
    },
    /**
     * Before Enter on an image-only message: at least one of its chips must be
     * visible beyond the `before` chips already there. Unreadable prompts pass.
     */
    async assertImages(before) {
      const fresh = await snapshot();
      const count = claudeComposerImages(fresh.raw, fresh.pane);
      if (count !== null && count <= before)
        throw composerProblem("CHAT_SUBMIT_UNCONFIRMED");
    },
    /** Text for chips pasted before a hold: only into that unchanged prompt. */
    async beforeResume(proof, matches, { text = true } = {}) {
      let fresh = await snapshot();
      if (stateOf(fresh) === "dialog") fresh = await dismiss(fresh);
      const unchanged =
        typeof proof === "string" ? claudePromptProof(fresh) === proof : matches(fresh);
      if (!unchanged) throw composerProblem("CHAT_PROMPT_CHANGED");
      // Only a text paste must change the chips-only prompt before Enter.
      if (text) chips = claudePromptProof(fresh);
    },
    async beforeSubmit() {
      const result = await awaitClaudePaste(snapshot, dismiss, {
        ...timing.paste,
        changedFrom: chips,
      });
      if (result.unreadable) await append("unreadable");
      else prove(result.fresh);
    },
    /**
     * Enter for text pasted before a hold: never while a dialog is open (the
     * message keeps waiting), and only while the prompt box is exactly the one
     * seen after the paste. Anything else stays unconfirmed for the user.
     */
    async beforeResubmit(proof, matches) {
      let fresh = await snapshot();
      if (stateOf(fresh) === "dialog") fresh = await dismiss(fresh);
      const unchanged =
        typeof proof === "string"
          ? claudePromptProof(fresh) === proof
          : matches(fresh.composer ?? {});
      if (!unchanged) throw composerProblem("CHAT_PROMPT_CHANGED");
    },
    /** A message appended to a visible draft starts on its own line. */
    pastePrefix: () => (appended === "draft" ? "\n" : ""),
    confirm: ({ slash }) =>
      confirmClaudeSubmit(snapshot, {
        slash,
        // An unreadable prompt cannot show that it emptied.
        unreadable: appended === "unreadable",
        ...timing.confirm,
      }),
  };
}
