import fs from "node:fs";
import {
  browserCandidates,
  detectBrowser,
} from "../../server/features/assistants/browser-detection.js";
import { BrowserLaunchCheck } from "../../server/features/assistants/browser-launch-check.js";

/**
 * The browser app the real-Chromium session browser tests drive: the one named by
 * `AGENTPIER_TEST_BROWSER_PATH`, or else the app AgentPier itself would start a
 * session browser on (browser-host.js `detect()`): detection after the Linux launch
 * check, which passes over an app that cannot start with its sandbox on. The Ubuntu
 * runner image prefers /usr/bin/chromium, an unpacked snapshot without a setuid
 * sandbox helper that AppArmor's user namespace limit stops at once; the check then
 * chooses the preinstalled Google Chrome, whose helper lets it start sandboxed. The
 * sandbox is never switched off.
 *
 * Under CI a missing or non-starting app fails the file instead of skipping it;
 * locally the tests skip without one (`skip` is the reason, or false).
 */
export async function sessionTestBrowser(what) {
  const named = process.env.AGENTPIER_TEST_BROWSER_PATH;
  let browser;
  if (named) {
    browser = { available: fs.existsSync(named), name: "Test", executablePath: named };
  } else {
    const check = new BrowserLaunchCheck();
    await check.prepare(browserCandidates());
    const found = detectBrowser({ launch: (app) => check.result(app) });
    browser =
      found.launch?.usable === false
        ? { available: false, problem: `${found.launch.name}: ${found.launch.problem}` }
        : found;
  }
  if (process.env.CI && !browser.available)
    throw Error(
      `No Chromium-based browser that starts for ${what}${
        browser.problem ? ` (${browser.problem})` : ""
      }: install one or set AGENTPIER_TEST_BROWSER_PATH.`,
    );
  return {
    browser,
    skip:
      !browser.available &&
      (browser.problem
        ? `no Chromium-based browser starts here (${browser.problem})`
        : "no Chromium-based browser"),
  };
}
