import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

/*
 * One typing step of the Android device contract
 * (tests/integration/android-devices-contract.test.js): a text is typed into a
 * field of a real device and read back, as a caller of the tools does it.
 *
 * `type` answers as soon as the device took the text; where the text went it
 * cannot see. So a step is tried up to `attempts` times, and an attempt counts
 * only when the field holds the text afterwards. Two things end an attempt
 * without it:
 *
 * - The text did not arrive although the call answered it as typed: the app took
 *   the focus back between the tap and the text (Chrome still loads after a boot,
 *   or selects what the bar holds a moment after its first key). Android's doing,
 *   which a caller meets by reading the screen.
 * - The call answered DEVICE_TEXT_UNCERTAIN: a command of keys did not end in
 *   its time (device-typing.js KEYS_PIECE_TIMEOUT_MS), so the text may have
 *   arrived in part. That is the answer the product owes a caller on a device
 *   that stalls, and it tells the caller to read the field and type again. On
 *   GitHub's runner the app stalls now and then at the first keys after it came
 *   back to the front (docs/devices.md, Typing). The keys of the command that
 *   was cut off may still arrive for a moment, so the step waits until the field
 *   holds the same in two reads before it focuses it anew.
 *
 * Every attempt that did not count is reported with what the field held, so a
 * run says how often each happened. Any other refusal fails the step at once,
 * and so does a step none of whose attempts arrived.
 */

/**
 * Runs one typing step and resolves what `type()` resolved in the attempt that
 * arrived.
 *
 * - `name`: the step, for the report. `wanted`: the text; `arrived(held)` says
 *   whether the field holds it (default: exactly `wanted`).
 * - `prepare()`: gives the field the focus anew, so that the text replaces what
 *   it holds. `type()`: types. `read()`: what the field holds, or null when it
 *   cannot be read.
 * - `note(text)`: hears the report. `describe()`: more about the screen for an
 *   attempt that did not arrive. `evidence(error)`: what the device says after a
 *   DEVICE_TEXT_UNCERTAIN, for the report.
 * - `settleMs`: how long the field may take to show the text; `pauseMs`: between
 *   two reads. `onAttempt({ name, attempt })` hears of the attempt that arrived.
 */
export async function typingStep({
  name,
  wanted,
  arrived = (held) => held === wanted,
  prepare,
  type,
  read,
  note = () => {},
  describe = async () => "",
  evidence = async () => "",
  onAttempt = () => {},
  attempts = 4,
  settleMs = 15000,
  pauseMs = 200,
  now = Date.now,
  wait = (ms) => delay(ms),
}) {
  const holds = (held) =>
    held === null ? "nothing readable" : `${held.length} characters`;
  // What the field holds once two reads in a row agree.
  const atRest = async () => {
    let last = await read();
    for (const end = now() + settleMs; now() <= end;) {
      await wait(pauseMs);
      const next = await read();
      if (next === last) break;
      last = next;
    }
    return last;
  };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await prepare();
    let result;
    try {
      result = await type();
    } catch (error) {
      if (error?.code !== "DEVICE_TEXT_UNCERTAIN") throw error;
      const said = await evidence(error);
      const held = await atRest();
      note(
        `typing step "${name}": attempt ${attempt} was answered as uncertain (${
          error.detail ?? "no detail"
        }). The field holds ${holds(held)} of ${wanted.length}${said ? `; ${said}` : ""}`,
      );
      continue;
    }
    let held = null;
    for (const end = now() + settleMs; ;) {
      held = await read();
      if ((held !== null && arrived(held)) || now() > end) break;
      await wait(pauseMs);
    }
    if (held !== null && arrived(held)) {
      onAttempt({ name, attempt });
      note(`typing step "${name}": arrived in attempt ${attempt}`);
      return result;
    }
    let same = 0;
    while (held && same < held.length && held[same] === wanted[same]) same++;
    const more = await describe();
    note(
      `typing step "${name}": attempt ${attempt} did not arrive. The field holds ${holds(
        held,
      )} of ${wanted.length}${held ? `, equal up to ${same}` : ""}${more ? `; ${more}` : ""}`,
    );
  }
  assert.fail(`typing step "${name}": the text did not arrive in ${attempts} attempts`);
}
