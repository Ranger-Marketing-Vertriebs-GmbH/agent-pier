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

// Navigates a fresh tab to `url` over the pipe; answers the page's body text, or the
// navigation's error text.
async function visit(pipe, url) {
  const { targetId } = await pipe.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await pipe.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const page = pipe.session(sessionId);
  await page.send("Page.enable");
  const loaded = new Promise((resolve) => page.on("Page.loadEventFired", resolve));
  const { errorText } = await page.send("Page.navigate", { url });
  if (errorText) return { errorText };
  await loaded;
  const { result } = await page.send("Runtime.evaluate", {
    expression: "document.body.innerText",
    returnByValue: true,
  });
  return { text: result.value };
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
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}/`;
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentpier-session-browser-"),
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let allowPrivateNetwork = false;
    const session = new BrowserProcess({
      directory,
      settings: async () => ({
        executablePath: browser.executablePath,
        headless: true,
        allowPrivateNetwork,
      }),
    });
    t.after(() => session.stop());

    const blocked = await visit(await session.start(), url);
    assert.equal(blocked.errorText, "net::ERR_BLOCKED_BY_CLIENT");
    await session.stop();
    assert.equal(fs.existsSync(path.join(directory, "pid.json")), false);

    allowPrivateNetwork = true;
    const allowed = await visit(await session.start(), url);
    assert.equal(allowed.text, "private hello");
  },
);
