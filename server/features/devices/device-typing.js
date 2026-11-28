import { setTimeout as delay } from "node:timers/promises";
import { commandFailed, invalid, MAX_TEXT, typeCommand } from "./device-input.js";
import { refusal } from "./device-registry.js";
import { DeviceScrcpy } from "./device-scrcpy.js";

/*
 * Typing text into the field that is focused on a device (AGENTPIER-510), as one
 * function for the agents' and sessions' `type` action and the owner's text field.
 *
 * - Printable ASCII (space to `~`) is typed with the device's own `input text`:
 *   key events, no side effect, and it works in a field that refuses pasted text.
 * - Anything else (umlauts, accents, other scripts, emoji, line breaks, tabs) has
 *   no key in the device's key map. It goes through the device's clipboard with
 *   scrcpy's server (scrcpy-session.js): the clipboard is read, set to the text and
 *   pasted (the PASTE key), and after `settleMs` set back to what it held.
 *   scrcpy's own "inject text" is not used: it drops every character outside the
 *   key map without a word (measured: `–`, CJK and emoji were lost).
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
 *   whose paste handler prevents the default). The tools say: look at the screen.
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
 * components), DEVICE_TEXT_TIMEOUT (the server did not acknowledge the paste: the
 * text may or may not have arrived), DEVICE_HELPER_FAILED and
 * DEVICE_HELPER_TIMEOUT (the server did not start: nothing was typed),
 * DEVICE_COMMAND_FAILED, and what the device service throws.
 */
/** How long after a paste the clipboard is left alone before it is set back. */
export const PASTE_SETTLE_MS = 300;
/** How long a typed text may be, in UTF-16 units (an emoji counts two). */
export { MAX_TEXT };
/** What the owner's text field sends at most: its message is bounded (8 KiB). */
export const MAX_OWNER_TEXT = 1000;

const printable = /^[ -~]+$/;
// Every control character but tab and line feed, C1 controls included.
const control = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

/**
 * How `text` is typed: "keys" for printable ASCII, "clipboard" for everything else
 * that can be typed. Throws DEVICE_INPUT_INVALID and DEVICE_TEXT_UNSUPPORTED.
 */
export function typingRoute(text, max = MAX_TEXT) {
  if (typeof text !== "string" || !text.length || text.length > max)
    throw invalid("text");
  if (printable.test(text)) return "keys";
  if (control.test(text) || !text.isWellFormed())
    throw refusal("DEVICE_TEXT_UNSUPPORTED", 400);
  return "clipboard";
}

export class DeviceTyping {
  /**
   * `devices` is the DeviceService, `scrcpy` the DeviceScrcpy; `settleMs`,
   * `ackTimeoutMs` and `wait(ms, signal)` are replaced in tests.
   */
  constructor({
    devices,
    scrcpy = new DeviceScrcpy({ devices }),
    settleMs = PASTE_SETTLE_MS,
    ackTimeoutMs = 5000,
    wait = (ms, signal) => delay(ms, null, { signal }),
  }) {
    Object.assign(this, { devices, scrcpy, settleMs, ackTimeoutMs, wait });
  }
  /**
   * Types `text` on device `id` for `caller` and resolves `{ typed, via }`: the
   * number of UTF-16 units and "keys" or "clipboard"; with "clipboard" also
   * `clipboard`: "restored" or "kept" (the typed text is still in it). `signal`,
   * `start` and `caller` are DeviceService#adb's; `max` bounds the text.
   */
  async type(id, text, { caller, signal, start = true, max = MAX_TEXT } = {}) {
    const route = typingRoute(text, max);
    if (route === "keys") {
      const answer = await this.devices.adb(id, ["shell", typeCommand(text)], {
        caller,
        signal,
        start,
        timeoutMs: 60000,
        maxBytes: 16384,
      });
      if (answer.code !== 0) throw commandFailed(answer);
      return { typed: text.length, via: "keys" };
    }
    // Before the device is asked, or started, for nothing.
    const missing = () => refusal("DEVICE_TEXT_COMPONENT_MISSING");
    if (!this.scrcpy.server()) throw missing();
    return this.devices.call(
      id,
      async (transport) => {
        if (!transport.spawnOn || !transport.connect) throw missing();
        const control = await this.scrcpy.borrow(id, transport, transport.signal);
        try {
          const options = { timeoutMs: this.ackTimeoutMs, signal: transport.signal };
          const { previous } = await control.session
            .setClipboard(text, { ...options, paste: true, read: true })
            .catch((error) => {
              throw error?.code === "DEVICE_HELPER_TIMEOUT"
                ? refusal("DEVICE_TEXT_TIMEOUT")
                : error;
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
      },
      { caller, signal, start },
    );
  }
}
