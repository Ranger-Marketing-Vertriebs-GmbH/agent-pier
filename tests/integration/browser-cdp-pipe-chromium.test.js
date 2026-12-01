import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { coldStartMs, sessionTestBrowser } from "../helpers/session-test-browser.js";
import { chromiumPipeArgs } from "../../server/features/assistants/chromium-launch.js";
import { CdpPipe } from "../../server/features/browsers/cdp-pipe.js";

const { browser, skip } = await sessionTestBrowser("the CDP pipe test");

function listeningPorts(pid) {
  try {
    return execFileSync(
      "lsof",
      ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", String(pid)],
      {
        encoding: "utf8",
      },
    ).trim();
  } catch (error) {
    // lsof exits 1 when nothing matches.
    if (error.status === 1) return "";
    throw error;
  }
}

test(
  "opens a real Chromium over the pipe",
  { skip, timeout: coldStartMs + 30000 },
  async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-cdp-pipe-"));
    const child = spawn(
      browser.executablePath,
      chromiumPipeArgs({ userData, headless: true }),
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    const pipe = new CdpPipe({
      input: child.stdio[3],
      output: child.stdio[4],
      timeoutMs: coldStartMs,
    });
    try {
      const version = await pipe.send("Browser.getVersion");
      assert.equal(typeof version.product, "string");
      const target = await pipe.send("Target.createTarget", { url: "about:blank" });
      assert.equal(typeof target.targetId, "string");
      assert.equal(listeningPorts(child.pid), "");
      // Google refuses sign-ins in a browser that reports automation
      // (navigator.webdriver), which the pipe switch alone would turn on.
      const { sessionId } = await pipe.send("Target.attachToTarget", {
        targetId: target.targetId,
        flatten: true,
      });
      const { result } = await pipe.send(
        "Runtime.evaluate",
        { expression: "navigator.webdriver", returnByValue: true },
        sessionId,
      );
      assert.equal(result.value, false);
      const closed = new Promise((resolve) => pipe.once("close", resolve));
      await pipe.send("Browser.close").catch(() => {});
      await closed;
    } finally {
      pipe.close();
      child.kill("SIGKILL");
      // Chromium's helpers may still write into the profile for a moment.
      fs.rmSync(userData, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  },
);

// A Google sign-in on a website made Chrome offer to sign the profile into the browser
// in a tab of its own (chrome://signin-dice-web-intercept.top-chrome), which the live
// view shows blank. That offer comes from account consistency (DICE), which announces
// itself to Google's sign-in pages with the X-Chrome-ID-Consistency-Request header; with
// browser sign-in off the header is never sent. The request is answered over Fetch, so
// nothing reaches Google.
test(
  "never offers a browser sign-in on Google's sign-in page",
  { skip, timeout: coldStartMs + 30000 },
  async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-cdp-signin-"));
    const child = spawn(
      browser.executablePath,
      chromiumPipeArgs({ userData, headless: true }),
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    const pipe = new CdpPipe({
      input: child.stdio[3],
      output: child.stdio[4],
      timeoutMs: coldStartMs,
    });
    try {
      const { targetId } = await pipe.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await pipe.send("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      const page = pipe.session(sessionId);
      const paused = new Promise((resolve) => page.on("Fetch.requestPaused", resolve));
      await page.send("Fetch.enable", {
        patterns: [{ urlPattern: "https://accounts.google.com/*" }],
      });
      const navigation = page
        .send("Page.navigate", { url: "https://accounts.google.com/ServiceLogin" })
        .catch(() => {});
      const { requestId, request } = await paused;
      await page.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: "content-type", value: "text/html" }],
        body: Buffer.from("<p>sign in</p>").toString("base64"),
      });
      await navigation;
      const names = Object.keys(request.headers).map((name) => name.toLowerCase());
      assert.ok(!names.includes("x-chrome-id-consistency-request"), names.join(", "));
      const closed = new Promise((resolve) => pipe.once("close", resolve));
      await pipe.send("Browser.close").catch(() => {});
      await closed;
    } finally {
      pipe.close();
      child.kill("SIGKILL");
      fs.rmSync(userData, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  },
);
