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
import {
  BrowserLaunchCheck,
  probeLaunch,
} from "../../server/features/assistants/browser-launch-check.js";

// The first launch of a browser app on a runner is slow (the system checks the binary,
// loads its libraries and writes a first profile): seen above the product's 5 s wait for
// the first CDP answer on macOS and Ubuntu runners. The tests assert the browser's
// behavior, not that first start, so it happens here once, with a generous bounded wait,
// and the tests' own launches then start warm.
export const coldStartMs = contractTimeout(60000);

const stderrLimit = 4096;

const reportWaitMs = 5000;

/**
 * Starts the test browser over the pipe, as the CDP pipe tests do, in a process group
 * of its own, and keeps the last 4 KB of its stderr. `exitReport()` resolves once it
 * ended (5 s at most) with its exit code or signal and that tail, which says why a
 * browser ended before its test was done; `end()` kills the browser and its helpers.
 */
export function spawnPipeBrowser(executablePath, userData) {
  const child = spawn(executablePath, chromiumPipeArgs({ userData, headless: true }), {
    detached: true,
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
  });
  child.on("error", () => {});
  child.end = () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-stderrLimit);
  });
  // "exit", not "close": a helper of an aborted browser may keep stderr open.
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    child.once("exit", resolve);
  });
  child.exitReport = async () => {
    const ended = await Promise.race([
      exited.then(() => true),
      new Promise((resolve) => setTimeout(resolve, reportWaitMs, false)),
    ]);
    if (!ended) return "the browser did not end within 5 s";
    // The last lines it wrote before the end may still be on their way.
    await new Promise((resolve) => setTimeout(resolve, 200));
    return describeExit({ code: child.exitCode, signal: child.signalCode, stderr });
  };
  return child;
}

/**
 * `error` of a test on a spawnPipeBrowser child, with the browser's exit report added
 * when the browser closed under the test.
 */
export async function withExitReport(child, error) {
  if (error?.code !== "BROWSER_CLOSED") return error;
  error.message += ` (${await child.exitReport()})`;
  return error;
}

/** One line per fact of a browser's exit, for a test's failure output. */
export function describeExit({ code, signal, stderr }) {
  return `exit code ${code ?? "none"}, signal ${signal ?? "none"}; stderr tail:\n${
    stderr.trim() || "(empty)"
  }`;
}

/**
 * Prints, under CI, why a BrowserProcess's browser ended when no stop asked for it
 * (its "exited" report): CI logs then show what the browser said before it went.
 */
export function reportBrowserExits(browserProcess, what) {
  browserProcess.on("exited", (report) => {
    if (process.env.CI && !report.requested)
      console.error(`The browser of ${what} ended on its own: ${describeExit(report)}`);
  });
  return browserProcess;
}

async function warmUp(executablePath) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-browser-warmup-"));
  const child = spawnPipeBrowser(executablePath, userData);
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
  } catch (error) {
    // A browser that does not start fails the tests that use it, with their own message.
    const report = await child.exitReport();
    if (process.env.CI)
      console.error(
        `The warm-up start of ${executablePath} failed (${error.code || error.message}): ${report}`,
      );
  } finally {
    pipe.close();
    child.end();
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
  // Each launch check probe: its app, outcome and duration, for the CI log.
  const probes = [];
  if (named) {
    browser = { available: fs.existsSync(named), name: "Test", executablePath: named };
  } else {
    const timed = async (executablePath) => {
      const started = Date.now();
      const outcome = await probeLaunch(executablePath);
      probes.push(`${executablePath} ${outcome} in ${Date.now() - started} ms`);
      return outcome;
    };
    const check = new BrowserLaunchCheck({
      // "slow" counts as starting. On a loaded runner the first start of the Chromium
      // without a usable sandbox printed nothing for 20 s, so it was chosen and every
      // start of it failed; its next start, now warm, says so within 1 s.
      probe: async (executablePath) => {
        const outcome = await timed(executablePath);
        return outcome === "slow" ? timed(executablePath) : outcome;
      },
    });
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
  if (process.env.CI)
    console.error(
      `Session browser tests use ${browser.executablePath} (${browser.name})${
        browser.launch
          ? `; passed over ${browser.launch.name}: ${browser.launch.problem}`
          : ""
      }${probes.length ? ` (launch check: ${probes.join(", ")})` : ""}.`,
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
