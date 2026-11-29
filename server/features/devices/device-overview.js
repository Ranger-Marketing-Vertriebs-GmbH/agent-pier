import { brief } from "./device-input.js";
import { refusal } from "./device-registry.js";
import {
  CHROME_ACCESSIBILITY,
  HELPER_FILE,
  HELPER_LIMITS,
  HELPER_REMOTE,
  OVERVIEW_WAITS,
  helperAnswer,
  helperCommand,
  helperRan,
} from "./overview-helper.js";
import { dumpNodes } from "./ui-overview.js";

/*
 * Reads the nodes of a device's screen for the UI overview (AGENTPIER-509), on one
 * of two paths:
 *
 * - the fast one: AgentPier's own helper (overview-helper.js), pushed to the device
 *   once per run of it (9 KB, about 15 ms) and run once per overview. It connects,
 *   reads and ends: nothing of it stays on the device between two overviews, so it
 *   has no life to manage and holds the device's one UiAutomation connection only
 *   while it reads, as `uiautomator dump` does.
 * - `uiautomator dump`, as before, whenever the helper is not there, did not start,
 *   declined or answered anything that is not its protocol. It waits a second for
 *   the screen by itself, whatever `wait` says.
 *
 * Both run inside one call on the device's queue (DeviceService#call): the order of
 * calls holds, an agent or a session is refused while the owner holds the device
 * and a takeover ends a read that runs (DEVICE_HELD), and a caller that is gone
 * ends it too (DEVICE_ADB_CANCELLED). Neither is an occasion to try the other path.
 *
 * A device whose helper did not start even right after it was pushed (adb ran the
 * command and something else answered) is read with uiautomator for the rest of its
 * run. A helper that ran and declined (the window in front has no content yet), an
 * adb command that failed and one that printed nothing (the device was gone for a
 * moment) cost that one overview its speed. Each reason is logged once per device
 * and run, without anything of the screen; `counts` and `lastFallback` say which
 * path answered.
 *
 * Once per run of a device, Chrome's command line on it gets the switch that keeps
 * a page's accessibility tree alive, for a device whose first boot did not set it
 * yet (emulator-source.js; CHROME_ACCESSIBILITY in overview-helper.js says why). A
 * failure there does not hold the helper up and is tried again at the next overview.
 */
const chromeFile = "/data/local/tmp/chrome-command-line";
// After the push the helper file is the shell user's alone: adb leaves a pushed
// file writable for everyone.
const ownFile = `chmod 600 ${HELPER_REMOTE}`;
// Adds the switch to the first line of Chrome's command-line file unless it is
// there. A running Chrome reads the file at its next start.
const chromeSwitch =
  `f=${chromeFile}; grep -qs -e --force-renderer-accessibility "$f" || ` +
  `{ l=$(head -n 1 "$f" 2>/dev/null); ` +
  `printf '%s\\n' "\${l:-chrome} ${CHROME_ACCESSIBILITY}" > "$f"; }`;

const dumpBytes = 4 * 2 ** 20;
const failure = (reason, detail = "") => Object.assign(Error(reason), { reason, detail });

export class DeviceOverview {
  /**
   * `devices` is the DeviceService; `file` the built helper on the host; `log(text)`
   * hears why the fast path did not answer.
   */
  constructor({ devices, file = HELPER_FILE, log = (text) => console.warn(text) }) {
    Object.assign(this, { devices, file, log });
    // The devices whose current run has the helper file, and those whose helper
    // did not start in this run.
    this.pushed = new Set();
    this.broken = new Set();
    // The devices whose current run has Chrome's switch in its command-line file.
    this.switched = new Set();
    // "<device id>:<reason>" of what was logged for a device's current run.
    this.logged = new Set();
    /** How many overviews each path answered, and why the last fallback happened. */
    this.counts = { helper: 0, uiautomator: 0 };
    this.lastFallback = null;
    devices.onChanged(() => this.#follow());
    devices.onRemoved((id) => this.#drop(id));
  }
  #drop(id) {
    this.pushed.delete(id);
    this.broken.delete(id);
    this.switched.delete(id);
    for (const key of this.logged) if (key.startsWith(`${id}:`)) this.logged.delete(key);
  }
  // A device that no longer runs, or is reset or deleted, starts anew: a reset
  // wipes the file, and another start may find a helper that works.
  #follow() {
    const known = [...this.pushed, ...this.broken, ...this.switched];
    // A device whose push always failed is only in what was logged of it.
    for (const key of this.logged) known.push(key.slice(0, key.indexOf(":")));
    for (const id of new Set(known)) {
      const status = this.devices.status(id);
      if (status?.state !== "running" || status.operation) this.#drop(id);
    }
  }
  #fellBack(id, error) {
    const reason = error?.reason || error?.code || "failed";
    this.lastFallback = reason;
    const key = `${id}:${reason}`;
    if (this.logged.has(key)) return;
    this.logged.add(key);
    try {
      this.log(
        `Android devices: the fast UI overview did not answer on device ${id} ` +
          `(${reason}${error?.detail ? `: ${error.detail}` : ""}); uiautomator is used.`,
      );
    } catch {
      // A listener's failure is not the overview's.
    }
  }
  async #push(id, exec) {
    const answer = await exec(["push", this.file, HELPER_REMOTE], { timeoutMs: 10000 });
    if (answer.code !== 0) throw failure("push", brief(answer.stderr, 120));
    const own = await exec(["shell", ownFile], { timeoutMs: 5000 });
    if (own.code !== 0) throw failure("push", brief(own.stderr || own.stdout, 120));
    this.pushed.add(id);
  }
  async #switch(id, exec) {
    const answer = await exec(["shell", chromeSwitch], { timeoutMs: 5000 }).catch(
      () => null,
    );
    if (answer?.code === 0) this.switched.add(id);
  }
  async #helper(id, exec, wait) {
    if (this.broken.has(id)) throw failure("not-started");
    const run = async () => {
      if (!this.pushed.has(id)) await this.#push(id, exec);
      // A phone's Chrome is its owner's: its command line is never written.
      if (!this.switched.has(id) && !this.devices.isPhone(id))
        await this.#switch(id, exec);
      return exec(["exec-out", helperCommand(wait)], {
        encoding: "buffer",
        maxBytes: HELPER_LIMITS.bytes + 64,
        // The helper ends itself ten seconds after its wait at the latest.
        timeoutMs: wait.maxMs + 12000,
      });
    };
    // adb ran the command on the device and something that is not the helper
    // answered: the file is not there, or is not it. Anything else (adb failed, or
    // nothing came back) says nothing about the helper.
    const other = (answer) =>
      answer.code === 0 && answer.stdout?.length > 0 && !helperRan(answer.stdout);
    const known = this.pushed.has(id);
    let answer = await run();
    // The file was believed to be there and is not: pushed, and once more.
    if (other(answer) && known) {
      this.pushed.delete(id);
      answer = await run();
    }
    if (other(answer)) {
      this.broken.add(id);
      throw failure("not-started");
    }
    if (!helperRan(answer.stdout))
      throw failure(answer.code === 0 ? "no-answer" : "adb", brief(answer.stderr, 120));
    if (answer.truncated) throw failure("protocol");
    try {
      return helperAnswer(answer.stdout);
    } catch {
      // What the helper says instead of an answer is its own short reason.
      const said = /^agentpier-overview: ([ -~]{1,120})/.exec(
        Buffer.from(answer.stdout).subarray(0, 200).toString("latin1"),
      );
      throw said ? failure("declined", said[1].trim()) : failure("protocol");
    }
  }
  /**
   * The nodes of the screen of device `id` for `caller`, as `dumpNodes` of
   * ui-overview.js returns them: `{ nodes, settled, via }`. `wait` is a name of
   * OVERVIEW_WAITS; `settled` is false when the screen was still changing when the
   * wait ended; `via` is "helper" or "uiautomator". `caller`, `signal` and `start`
   * are DeviceService#call's. Throws DEVICE_SCREEN_UNAVAILABLE (409, with a short
   * `detail`) when neither path shows a screen, and what the device service throws.
   */
  read(id, { caller, signal, start = true, wait = "short" } = {}) {
    const waiting = OVERVIEW_WAITS[wait] ?? OVERVIEW_WAITS.short;
    return this.devices.call(
      id,
      async (transport) => {
        try {
          const read = await this.#helper(id, transport.exec, waiting);
          this.counts.helper++;
          return { nodes: read.nodes, settled: read.settled, via: "helper" };
        } catch (error) {
          // The call was ended: not the helper's failure.
          if (transport.signal?.aborted) throw error;
          this.#fellBack(id, error);
        }
        const answer = await transport.exec(
          ["exec-out", "uiautomator", "dump", "/dev/tty"],
          { maxBytes: dumpBytes, timeoutMs: 30000 },
        );
        const xml = answer.truncated ? "" : String(answer.stdout ?? "");
        if (!/<hierarchy\b/.test(xml))
          throw refusal("DEVICE_SCREEN_UNAVAILABLE", 409, {
            detail: brief(
              typeof answer.stdout === "string" ? answer.stdout : answer.stderr,
            ),
          });
        this.counts.uiautomator++;
        return { nodes: dumpNodes(xml), settled: true, via: "uiautomator" };
      },
      { caller, signal, start },
    );
  }
}
