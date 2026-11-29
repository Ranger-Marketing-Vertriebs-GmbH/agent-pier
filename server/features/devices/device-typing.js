import { setTimeout as delay } from "node:timers/promises";
import {
  commandFailed,
  invalid,
  KEY_PIECE,
  MAX_TEXT,
  typeCommands,
} from "./device-input.js";
import { refusal } from "./device-registry.js";
import { DeviceScrcpy } from "./device-scrcpy.js";

/*
 * Typing text into the field that is focused on a device (AGENTPIER-510), as one
 * function for the agents' and sessions' `type` action and the owner's text field.
 * What it answers as typed is what the device took: a text that may have arrived
 * in part is DEVICE_TEXT_UNCERTAIN, never a success.
 *
 * Two ways to type:
 *
 * - Keys: the device's own `input text`. Key events, no side effect, and they
 *   work in a field that refuses pasted text. Printable ASCII only (space to `~`),
 *   and slow. Android drops key events that wait longer than about ten seconds
 *   while `input text` still ends with 0, so a text is typed as several commands
 *   (device-input.js), each with KEYS_PIECE_TIMEOUT_MS: a command that ended in
 *   time was typed in full (the slowest that arrived whole took 9.8 s, the fastest
 *   that lost characters 10.1 s), one that did not makes the text uncertain. The
 *   commands are one call on the device's queue and have KEYS_BUDGET_MS together.
 *
 *   How fast a device types differs by a factor of fifty and changes within a
 *   minute, so the commands are sized as the call goes (`nextPiece`):
 *
 *     macOS on Apple silicon, idle                  3 to 7 ms a character
 *     the same with 32 busy processes on 16 cores   50 to 120 ms
 *     GitHub's Linux runner (2 cores, KVM)          34 ms (600 characters in 20 s)
 *     the same in its first seconds with Chrome     150 to 245 ms (49 characters
 *                                                   in 7.4 to 12 s, six runs)
 *
 *   One command of 49 characters therefore took longer than its 8 s on the
 *   runner, and before commands had a time of their own the same text was lost
 *   there now and then. The first command types KEYS_PIECE_FIRST characters
 *   (2.5 s at the slowest pace seen), and each further one as many as the last
 *   two's slower pace puts at KEYS_PIECE_TARGET_MS, at most twice the last and between
 *   KEYS_PIECE_MIN and KEY_PIECE. A command of `input` starts in 25 ms on the
 *   Mac and 150 to 450 ms on the runner; that is part of the measured pace.
 * - Clipboard: scrcpy's server (scrcpy-session.js) reads the device's clipboard,
 *   sets it to the text and presses PASTE, and after `settleMs` sets it back to
 *   what it held. Any text, in one piece, in about half a second whatever its
 *   length (430 ms for 100 and for 3,000 characters, 550 to 710 ms on a loaded
 *   host). scrcpy's own "inject text" is not used: it drops every character
 *   outside the key map without a word (measured: `–`, CJK and emoji were lost).
 *
 * Which one (`typingPlan`):
 *
 *   printable ASCII, up to KEYS_MAX characters      keys
 *   printable ASCII, longer                         clipboard; without scrcpy's
 *                                                   server keys, up to
 *                                                   KEYS_TEXT_MAX characters
 *                                                   (DEVICE_TEXT_TOO_LONG beyond)
 *   anything else that can be typed                 clipboard; without scrcpy's
 *                                                   server
 *                                                   DEVICE_TEXT_COMPONENT_MISSING
 *
 * KEYS_MAX is 200: such a text takes about 1.2 s as keys on an idle Mac, three times the
 * clipboard's time, and keeps the clipboard and its side effects out of the
 * ordinary short input (a search word, a name, a password field that refuses a
 * paste). KEYS_TEXT_MAX is 2,000: about 12 s on an idle host, and inside
 * KEYS_BUDGET_MS on one that is five times slower. A caller that needs keys for a
 * longer text sends it in parts of up to KEYS_MAX characters.
 *
 * A line break comes as `\n`: `\r\n` and a lone `\r` are typed as one.
 *
 * The paste path is one call on the device's queue (DeviceService#call), so the
 * order of calls holds, an agent or a session is refused while the owner holds the
 * device (DEVICE_HELD), and a takeover ends a call that runs. It uses the control
 * socket of the device's video session when one runs, else a control-only server
 * for the call (ready about 130 ms after its start on the pinned emulator; a whole
 * call took 145 to 178 ms before the pause).
 *
 * What a caller cannot see:
 * - A field that refuses pasted text stays empty and nobody is told (a web input
 *   whose paste handler prevents the default), and a field with a length limit
 *   keeps what it takes (Chrome's address bar: 5,000 characters). The tools say:
 *   look at the screen.
 * - Text typed while another view has the focus goes there, or nowhere: an app
 *   that still loads takes the focus back. That is Android's doing, and the tools
 *   say to read the overview first and afterwards.
 * - The clipboard is the device's one clipboard. The server acknowledges the
 *   clipboard and sends the PASTE key without waiting for the app, which reads the
 *   clipboard a moment later: set back at once, the field got the OLD clipboard in
 *   every trial; after 20, 50, 100 and 200 ms it got the text in every trial
 *   (macOS on Apple silicon, Chrome and native fields). PASTE_SETTLE_MS is 300 ms:
 *   fifteen times the shortest pause that worked, for a slower host. It is a pause,
 *   not a confirmation: on a device slower than that the field may get the earlier
 *   clipboard instead of the text.
 * - When the pause cannot be kept (the call was ended meanwhile) or the clipboard
 *   cannot be set back, the typed text stays in the clipboard: the field is never
 *   put at risk for the clipboard's sake. The result says which (`clipboard`).
 * - Only text is put back: a clipboard that held something else (an image) holds
 *   nothing afterwards, and one that held more than 256 KiB of text is cut.
 *
 * Refusals: DEVICE_INPUT_INVALID (400; no text, or longer than the limit),
 * DEVICE_TEXT_UNSUPPORTED (400; a control character other than a line break and a
 * tab, or half a surrogate pair), DEVICE_TEXT_COMPONENT_MISSING (text beyond ASCII
 * while scrcpy's server is not installed: the owner updates the Android
 * components), DEVICE_TEXT_TOO_LONG (400; more than KEYS_TEXT_MAX characters of
 * ASCII while it is not installed), DEVICE_TEXT_UNCERTAIN (the text may have
 * arrived in full, in part or not at all: a command of keys did not end in time or
 * failed after others or in a command of several `input text`, the keys' time
 * was over, or anything failed after the paste was sent; `detail` says how far
 * the keys came, or that the pasted text may still be in the device's clipboard
 * when it could not be set back), DEVICE_HELPER_FAILED and
 * DEVICE_HELPER_TIMEOUT (the server did not start: nothing was typed),
 * DEVICE_COMMAND_FAILED (the device refused the first keys: nothing was typed),
 * and what the device service throws. A call that is ended while it types (the
 * owner takes the device, the caller's deadline) answers what ended it.
 */
/** How long after a paste the clipboard is left alone before it is set back. */
export const PASTE_SETTLE_MS = 300;
/** How long a typed text may be, in UTF-16 units (an emoji counts two). */
export { MAX_TEXT };
/** What the owner's text field sends at most: its message is bounded (8 KiB). */
export const MAX_OWNER_TEXT = 1000;
/** Up to this many characters of printable ASCII are typed as keys in any case. */
export const KEYS_MAX = 200;
/** The longest text that is typed as keys, where the clipboard cannot be used. */
export const KEYS_TEXT_MAX = 2000;
/**
 * How long one command of keys may take: under the ten seconds after which Android
 * drops key events that still wait.
 */
export const KEYS_PIECE_TIMEOUT_MS = 8000;
/** How many characters the first command of a text types, whatever the device. */
export const KEYS_PIECE_FIRST = 10;
/** The fewest characters a command types (a command costs a start of `input`). */
export const KEYS_PIECE_MIN = 5;
/** How long a command of keys should take, as far as the last one's pace tells. */
export const KEYS_PIECE_TARGET_MS = 3000;

/**
 * How many characters the next command of keys types, after one of `size`
 * characters took `tookMs`: as many as take KEYS_PIECE_TARGET_MS at that pace, at
 * most twice `size` (one quick command is no promise), never fewer than
 * KEYS_PIECE_MIN or more than KEY_PIECE. `earlierPace` is the pace of the command
 * before that one (ms a character): the slower of the two counts, because a
 * loaded device types in fits and starts (10 characters in 1.9 s, then 15 in
 * 6.8 s). Without a command so far (`size` 0): KEYS_PIECE_FIRST.
 */
export function nextPiece(size = 0, tookMs = 0, earlierPace = 0) {
  if (!size) return KEYS_PIECE_FIRST;
  const pace = Math.max(Math.max(tookMs, 1) / size, earlierPace);
  const fits = Math.floor(KEYS_PIECE_TARGET_MS / pace);
  return Math.max(KEYS_PIECE_MIN, Math.min(KEY_PIECE, 2 * size, fits));
}
/**
 * How long all commands of one text may take: inside the shortest deadline of a
 * tool call (110 s for an agent, 140 s for a session), a boot included.
 */
export const KEYS_BUDGET_MS = 60000;

const printable = /^[ -~]+$/;
// Every control character but tab, line feed and carriage return, C1 controls
// included.
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** `text` as it is typed: every kind of line break as one `\n`. */
export const typedText = (text) =>
  typeof text === "string" ? text.replace(/\r\n?/g, "\n") : text;

/**
 * Which characters `text` holds: "keys" for printable ASCII, "clipboard" for
 * everything else that can be typed. Throws DEVICE_INPUT_INVALID and
 * DEVICE_TEXT_UNSUPPORTED. `typingPlan` decides how it is typed.
 */
export function typingRoute(text, max = MAX_TEXT) {
  const value = typedText(text);
  if (typeof value !== "string" || !value.length || value.length > max)
    throw invalid("text");
  if (printable.test(value)) return "keys";
  if (control.test(value) || !value.isWellFormed())
    throw refusal("DEVICE_TEXT_UNSUPPORTED", 400);
  return "clipboard";
}

/**
 * How `text` is typed (see above): `{ text, via: "keys" }` or
 * `{ text, via: "clipboard" }`; `text` is what is
 * typed (`typedText`). `helper` says whether scrcpy's server is installed. Throws
 * what `typingRoute` throws, DEVICE_TEXT_TOO_LONG (400) and
 * DEVICE_TEXT_COMPONENT_MISSING.
 */
export function typingPlan(text, { helper, max = MAX_TEXT } = {}) {
  const value = typedText(text);
  const ascii = typingRoute(value, max) === "keys";
  if (ascii && (value.length <= KEYS_MAX || !helper)) {
    if (value.length > KEYS_TEXT_MAX) throw refusal("DEVICE_TEXT_TOO_LONG", 400);
    return { text: value, via: "keys" };
  }
  if (!helper) throw refusal("DEVICE_TEXT_COMPONENT_MISSING");
  return { text: value, via: "clipboard" };
}

export class DeviceTyping {
  /**
   * `devices` is the DeviceService, `scrcpy` the DeviceScrcpy; `settleMs`,
   * `ackTimeoutMs`, `pieceTimeoutMs`, `budgetMs`, `now` and `wait(ms, signal)` are
   * replaced in tests. `onPiece({ characters, ms })` hears of every command of keys
   * that was typed (the contract test reports them).
   */
  constructor({
    devices,
    scrcpy = new DeviceScrcpy({ devices }),
    settleMs = PASTE_SETTLE_MS,
    ackTimeoutMs = 5000,
    pieceTimeoutMs = KEYS_PIECE_TIMEOUT_MS,
    budgetMs = KEYS_BUDGET_MS,
    now = Date.now,
    onPiece = null,
    wait = (ms, signal) => delay(ms, null, { signal }),
  }) {
    Object.assign(this, { devices, scrcpy, settleMs, ackTimeoutMs, wait });
    Object.assign(this, { pieceTimeoutMs, budgetMs, now, onPiece });
  }
  /**
   * Types `text` on device `id` for `caller` and resolves `{ typed, via }`: the
   * number of UTF-16 units that were typed (`typedText`) and "keys" or
   * "clipboard"; with "clipboard" also `clipboard`: "restored" or "kept" (the
   * typed text is still in it). `signal`, `start` and `caller` are
   * DeviceService#adb's; `max` bounds the text.
   */
  async type(id, text, { caller, signal, start = true, max = MAX_TEXT } = {}) {
    // Before the device is asked, or started, for nothing.
    const plan = typingPlan(text, { helper: !!this.scrcpy.server(id), max });
    const work =
      plan.via === "keys"
        ? (transport) => this.#keys(plan, transport)
        : (transport) => this.#paste(id, plan.text, transport);
    return this.devices.call(id, work, { caller, signal, start });
  }
  // The text as commands of keys, one after the other, each in its own time and
  // sized by the pace of the one before.
  async #keys({ text }, transport) {
    const from = this.now();
    let typed = 0;
    let size = nextPiece();
    let pace = 0;
    const uncertain = (rest) =>
      refusal("DEVICE_TEXT_UNCERTAIN", 409, {
        detail: `The first ${typed} of ${text.length} characters were typed. ${rest}`,
      });
    while (typed < text.length) {
      const [command] = typeCommands(text.slice(typed, typed + size), size);
      const at = this.now();
      const left = this.budgetMs - (at - from);
      if (left <= 0)
        throw uncertain(
          "The device is too slow for the rest in one call; nothing of it was sent.",
        );
      let answer;
      try {
        answer = await transport.exec(["shell", command.shell], {
          timeoutMs: Math.min(this.pieceTimeoutMs, left),
          maxBytes: 16384,
        });
      } catch (error) {
        // Ended with its call: the device service says why.
        if (transport.signal?.aborted) throw error;
        throw uncertain(
          `Of the next ${command.length}, some may have arrived: the device did not take them in time.`,
        );
      }
      if (answer.code !== 0) {
        // The device refused the very first keys: nothing was typed. A command of
        // several `input text` may have typed its first ones before it failed.
        if (!typed && command.parts === 1) throw commandFailed(answer);
        throw uncertain(
          command.parts === 1
            ? `The device refused the next ${command.length}.`
            : `The device refused part of the next ${command.length}; some of them may have arrived.`,
        );
      }
      typed += command.length;
      const ms = this.now() - at;
      this.onPiece?.({ characters: command.length, ms });
      size = nextPiece(command.length, ms, pace);
      pace = ms / command.length;
    }
    return { typed, via: "keys" };
  }
  async #paste(id, text, transport) {
    const missing = () => refusal("DEVICE_TEXT_COMPONENT_MISSING");
    if (!transport.spawnOn || !transport.connect) throw missing();
    const control = await this.scrcpy.borrow(id, transport, transport.signal);
    try {
      const options = { timeoutMs: this.ackTimeoutMs, signal: transport.signal };
      const { previous } = await control.session
        .setClipboard(text, { ...options, paste: true, read: true })
        .catch(async (error) => {
          // Ended with its call: the device service says why. Anything else
          // happened after the paste was sent: the server did not acknowledge it,
          // or ended. Whether the text arrived nobody knows.
          if (transport.signal?.aborted) throw error;
          // The clipboard may hold the text now. It is set back, after the pause
          // a paste needs, when what it held was read and the server still runs.
          let restored = false;
          if (error?.previous !== undefined && !control.session.ended)
            try {
              await this.wait(this.settleMs, transport.signal);
              await control.session.setClipboard(error.previous ?? "", options);
              restored = true;
            } catch {
              // Not possible: the detail says so.
            }
          if (transport.signal?.aborted) throw error;
          throw refusal("DEVICE_TEXT_UNCERTAIN", 409, {
            ...(!restored && {
              detail: "The text may still be in the device's clipboard.",
            }),
          });
        });
      // The text is on its way into the field. Whatever happens now, the call
      // typed it; the clipboard is set back only after the whole pause.
      let clipboard = "kept";
      try {
        await this.wait(this.settleMs, transport.signal);
        await control.session.setClipboard(previous ?? "", options);
        clipboard = "restored";
      } catch {
        // The typed text stays in the clipboard.
      }
      return { typed: text.length, via: "clipboard", clipboard };
    } finally {
      control.release();
    }
  }
}
