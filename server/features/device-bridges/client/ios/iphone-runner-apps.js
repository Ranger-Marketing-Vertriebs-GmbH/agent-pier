import fs from "node:fs";
import path from "node:path";

/*
 * What iphone-runner.js knows of the phone beside its own runner: the runner apps
 * it installed there, and whether something else drives the phone's UI.
 *
 * - `runnerApps({ file })` notes in `<config folder>/ios/iphone-installed.json`
 *   (`{ <udid>: [runner bundle id] }`) the runner apps a test session installed,
 *   and `remove(udid, also)` uninstalls them (devicectl `uninstall app`) within
 *   `totalMs` altogether: only ids of AgentPier's runner form (RUNNER_ID), whatever
 *   the file says, so nothing of the owner's is ever uninstalled.
 * - `foreignDriver()` is true while another XCTest runner process runs on the
 *   phone (`<Target>-Runner.app`, not our runner app's) or something listens on
 *   WDA's port 47701 or Appium's default 8100 through usbmux: the owner's own WDA
 *   or UI tests, which are never used or stopped, and which a second XCTest
 *   session might end.
 */
export const RUNNER_ID = /^dev\.agentpier\.wda\.[a-z0-9]{10}\.xctrunner$/;
// WebDriverAgent's default port, where the owner's Appium runs it.
export const APPIUM_PORT = 8100;
// The executable of an XCTest runner app, `<Target>-Runner.app/<Target>-Runner`.
const XCTEST_RUNNER = /Runner\.app\/[^/]+$/;
const UNINSTALL_TIMEOUT_S = 30;

export function runnerApps({ file, devicectl, log = () => {} }) {
  const read = () => {
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  };
  const write = (value) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    } catch {}
  };
  return {
    /** Notes that runner app `runnerId` is on phone `udid`. */
    note(udid, runnerId) {
      const value = read();
      const ids = Array.isArray(value[udid]) ? value[udid] : [];
      if (ids.includes(runnerId)) return;
      value[udid] = [...ids, runnerId];
      write(value);
    },
    /**
     * Uninstalls the runner apps noted for `udid`, and `also` (the current
     * build's), within `totalMs`: true when every one is gone.
     */
    async remove(udid, also = [], { totalMs }) {
      const value = read();
      const noted = Array.isArray(value[udid]) ? value[udid] : [];
      const ids = [...new Set([...noted, ...also])].filter(
        (id) => typeof id === "string" && RUNNER_ID.test(id),
      );
      const deadline = Date.now() + totalMs;
      let removed = true;
      for (const id of ids) {
        const left = Math.floor((deadline - Date.now()) / 1000);
        if (left < 1) {
          removed = false;
          log(`No time was left to remove ${id} from iPhone ${udid}.`);
          break;
        }
        let timer;
        try {
          // devicectl's own timeout is not sure to end it: the total holds anyway.
          await Promise.race([
            devicectl.json(["device", "uninstall", "app", "-d", udid, id], {
              timeoutS: Math.min(UNINSTALL_TIMEOUT_S, left),
            }),
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(Object.assign(new Error("late"), { code: "TIMEOUT" })),
                deadline - Date.now(),
              );
            }),
          ]);
        } catch (error) {
          removed = false;
          log(`Could not remove ${id} from iPhone ${udid} (${error?.code || "error"}).`);
        } finally {
          clearTimeout(timer);
        }
      }
      if (removed) {
        delete value[udid];
        write(value);
      }
      return removed;
    },
  };
}

/** Whether something else drives phone `udid`'s UI (see above). */
export async function foreignDriver({ devicectl, usbmux, udid, runnerId, ports, log }) {
  try {
    const ours = (
      await devicectl.json([
        "device",
        "info",
        "apps",
        "-d",
        udid,
        "--bundle-id",
        runnerId,
      ])
    )?.apps?.[0]?.url;
    const { runningProcesses = [] } = await devicectl.json([
      "device",
      "info",
      "processes",
      "-d",
      udid,
    ]);
    const runner = runningProcesses.find(
      ({ executable }) =>
        typeof executable === "string" &&
        XCTEST_RUNNER.test(executable) &&
        !(typeof ours === "string" && executable.startsWith(ours)),
    );
    if (runner) return true;
  } catch (error) {
    // The ports still tell; a moment's devicectl failure does not block the screen.
    log(`Could not list iPhone ${udid}'s processes (${error?.code || "error"}).`);
  }
  for (const port of ports) if (await usbmux.listening(udid, port)) return true;
  return false;
}
