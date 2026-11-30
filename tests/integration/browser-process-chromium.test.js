import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { detectBrowser } from "../../server/features/assistants/browser-detection.js";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";

function testBrowser() {
  const named = process.env.AGENTPIER_TEST_BROWSER_PATH;
  const browser = named
    ? { available: fs.existsSync(named), executablePath: named }
    : detectBrowser();
  if (process.env.CI && !browser.available)
    throw Error(
      "No Chromium-based browser for the session browser test: install one or set AGENTPIER_TEST_BROWSER_PATH.",
    );
  return browser;
}
const browser = testBrowser();

const waitMs = 15000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// `promise`, or a failure naming `what` after `waitMs`: a step that never answers
// fails the test instead of holding it.
function bounded(promise, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(`${what} took over ${waitMs} ms.`)), waitMs);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Navigates a fresh tab to `url` over the pipe; answers the page's body text, or the
// navigation's error text. It waits, for `waitMs` at most, until the tab's main frame
// shows `url` and has loaded: the blank page the tab opened with never counts.
const visit = (pipe, url) => bounded(visitPage(pipe, url), `The visit of ${url}`);
async function visitPage(pipe, url) {
  const { targetId } = await pipe.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await pipe.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const page = pipe.session(sessionId);
  await page.send("Page.enable");
  const { errorText } = await page.send("Page.navigate", { url });
  if (errorText) return { errorText };
  const deadline = Date.now() + waitMs;
  for (;;) {
    // A page in the middle of loading may have no context to evaluate in yet.
    const answer = await page
      .send("Runtime.evaluate", {
        expression:
          "({ href: location.href, ready: document.readyState, text: document.body ? document.body.innerText : '' })",
        returnByValue: true,
      })
      .catch(() => null);
    const { href, ready, text } = answer?.result?.value ?? {};
    if (href === url && ready === "complete") return { text };
    if (Date.now() > deadline)
      throw Error(`The page did not load within ${waitMs} ms (at ${href}, ${ready}).`);
    await pause(100);
  }
}

test(
  "blocks a loopback page unless allowPrivateNetwork",
  { skip: !browser.available && "no Chromium-based browser", timeout: 90000 },
  async (t) => {
    const server = http.createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end("<p>private hello</p>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}/`;
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentpier-session-browser-"),
    );
    let allowPrivateNetwork = false;
    const session = new BrowserProcess({
      directory,
      settings: async () => ({
        executablePath: browser.executablePath,
        headless: true,
        allowPrivateNetwork,
      }),
    });
    // One hook, in this order: node runs after hooks first to last and skips the rest
    // after one throws, and a profile removed under a running Chromium may not be
    // empty yet (ENOTEMPTY), which left the browser and the test process running.
    t.after(async () => {
      await session.stop();
      server.close();
      fs.rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    });

    const blocked = await visit(await bounded(session.start(), "The start"), url);
    assert.equal(blocked.errorText, "net::ERR_BLOCKED_BY_CLIENT");
    await bounded(session.stop(), "The stop");
    assert.equal(fs.existsSync(path.join(directory, "pid.json")), false);

    allowPrivateNetwork = true;
    const allowed = await visit(await bounded(session.start(), "The restart"), url);
    assert.equal(allowed.text, "private hello");
  },
);
