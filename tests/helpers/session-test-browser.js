import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromiumPipeArgs } from "../../server/features/assistants/chromium-launch.js";
import { CdpPipe } from "../../server/features/browsers/cdp-pipe.js";
import { contractTimeout } from "./contract-timeout.js";
import {
  browserCandidates,
  detectBrowser,
} from "../../server/features/assistants/browser-detection.js";
import { BrowserLaunchCheck } from "../../server/features/assistants/browser-launch-check.js";

// The first launch of a browser app on a runner is slow (the system checks the binary,
// loads its libraries and writes a first profile): seen above the product's 5 s wait for
// the first CDP answer on macOS and Ubuntu runners. The tests assert the browser's
// behavior, not that first start, so it happens here once, with a generous bounded wait,
// and the tests' own launches then start warm.
export const coldStartMs = contractTimeout(60000);

async function warmUp(executablePath) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-browser-warmup-"));
  const child = spawn(executablePath, chromiumPipeArgs({ userData, headless: true }), {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  });
  child.on("error", () => {});
  const pipe = new CdpPipe({
    input: child.stdio[3],
    output: child.stdio[4],
    timeoutMs: coldStartMs,
  });
  try {
    await pipe.send("Browser.getVersion");
    const closed = new Promise((resolve) => pipe.once("close", resolve));
    await pipe.send("Browser.close").catch(() => {});
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5000))]);
  } catch {
    // A browser that does not start fails the tests that use it, with their own message.
  } finally {
    pipe.close();
    child.kill("SIGKILL");
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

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
  if (browser.available && browser.executablePath) await warmUp(browser.executablePath);
  return {
    browser,
    skip:
      !browser.available &&
      (browser.problem
        ? `no Chromium-based browser starts here (${browser.problem})`
        : "no Chromium-based browser"),
  };
}
