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
