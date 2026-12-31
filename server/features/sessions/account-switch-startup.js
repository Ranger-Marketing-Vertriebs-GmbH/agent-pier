import { setTimeout as sleep } from "node:timers/promises";
import { cliDriver } from "../clis/drivers.js";
import { isCodingCli } from "../clis/catalog.js";
import { parseSessionActivity } from "./session-activity.js";

/**
 * Follows a CLI that continues a session under another account until its prompt is
 * usable. Claude Code reports the old session id at once and only then asks its
 * questions; the switch answers those the owner has decided by switching.
 *
 * Every question starts on the row that leaves, so a key is only sent once the screen
 * shows what the previous one did, and a confirmation is not repeated: Claude Code may
 * have taken it already and still show the old question.
 */
export class AccountSwitchStartup {
  constructor({
    services,
    stepMs = 100,
    redrawMs = 1500,
    firstKeyMs = 750,
    repeatMs = 15000,
    settleMs = 900,
    limitMs = 30000,
  }) {
    Object.assign(this, { services, stepMs, redrawMs, firstKeyMs, repeatMs });
    Object.assign(this, { settleMs, limitMs, waits: new Map() });
  }
  /** Whether this session's reload moved it to another account whose CLI may ask. */
  follows(session) {
    return (
      isCodingCli(session.tool) &&
      Boolean(cliDriver(session.tool).tui.switchStep) &&
      Boolean(session.reload?.targetAccountId) &&
      session.reload.targetAccountId === session.accountId
    );
  }
  /** What is known about the startup of the session's current reload. */
  wait(session) {
    const request = session.reload.requestId;
    let wait = this.waits.get(session.id);
    if (!wait || wait.request !== request) {
      wait = { request, seen: null, confirmed: new Map() };
      this.waits.set(session.id, wait);
    }
    return wait;
  }
  forget(id) {
    this.waits.delete(id);
  }
  /**
   * One look at the screen: `{ dialog, selected, key }` of a question the switch
   * answers, else `{ ready, other }`. `expected` is the look a key was chosen for; the
   * key is pressed only while the screen still shows it, under the session lock.
   */
  look(session, expected = null) {
    const { switchStep, blockingScreen } = cliDriver(session.tool).tui;
    return this.services.sessions.control(
      session.id,
      async (control) => {
        const raw = await control.screen();
        const { cwd } = control.session;
        const step = switchStep(raw, cwd);
        if (!step)
          return {
            ready: ["idle", "working"].includes(
              parseSessionActivity(session.tool, raw).state,
            ),
            // A question only the owner can answer: it must reach the chat.
            other: Boolean(blockingScreen?.(raw, { cwd, started: true, session })),
          };
        if (expected && !changed(step, expected)) {
          await control.keys([step.key]);
          return { ...step, pressed: true };
        }
        return step;
      },
      { reloading: true },
    );
  }
  /** Answers the open questions and returns the last look at the screen. */
  async answer(session) {
    const wait = this.wait(session);
    let step = await this.look(session);
    for (let count = 0; step.dialog && count < 12; count++) {
      // Claude Code ignores keys while its first screen settles.
      wait.seen ??= Date.now();
      const early = wait.seen + this.firstKeyMs - Date.now();
      if (early > 0) await sleep(early);
      const confirmed = wait.confirmed.get(step.dialog);
      if (confirmed && Date.now() - confirmed < this.repeatMs) return step;
      const pressed = await this.look(session, step);
      if (!pressed.pressed) {
        step = pressed;
        continue;
      }
      if (pressed.key === "Enter") wait.confirmed.set(pressed.dialog, Date.now());
      const end = Date.now() + this.redrawMs;
      do {
        await sleep(this.stepMs);
        step = await this.look(session);
      } while (!changed(step, pressed) && Date.now() < end);
      if (!changed(step, pressed)) return step;
    }
    return step;
  }
  /** Answers what is open; never fails the reload that follows the startup. */
  async advance(session) {
    try {
      return await this.answer(session);
    } catch {
      return {};
    }
  }
  /**
   * Whether the reload is over: the prompt stayed usable for `settleMs`, another
   * question needs the owner, or `limitMs` passed since the CLI named its conversation.
   */
  settled(session, { ready = false, other = false } = {}) {
    const now = Date.now();
    const wait = this.wait(session);
    wait.since ??= now;
    wait.readyAt = ready ? (wait.readyAt ?? now) : null;
    return (
      other ||
      (wait.readyAt !== null && now - wait.readyAt >= this.settleMs) ||
      now - wait.since >= this.limitMs
    );
  }
  /**
   * Whether `id` is the copy of conversation `source` the new account goes on with:
   * null while its transcript is not written yet, at most for `limitMs`.
   */
  async copied(session, id, source) {
    const { copyOf } = cliDriver(session.tool).transfer ?? {};
    if (!copyOf) return false;
    const copy = await copyOf({ history: this.services.history, session, id, source });
    if (copy !== null) return copy;
    const wait = this.wait(session);
    wait.unwritten ??= Date.now();
    return Date.now() - wait.unwritten < this.limitMs ? null : false;
  }
}

const changed = (step, before) =>
  step.dialog !== before.dialog || step.selected !== before.selected;
