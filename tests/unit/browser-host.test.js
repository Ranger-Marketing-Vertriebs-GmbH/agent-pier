import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBrowserHost } from "../../server/application/browser-host.js";
import { constructAssistantGraph } from "../../server/application/assistant-graph.js";
import { BrowserLaunchCheck } from "../../server/features/assistants/browser-launch-check.js";
import { ToolInstaller } from "../../server/features/tools/tool-installer.js";
import { fakeManagedChromium } from "../helpers/managed-chromium.js";

function dataDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "browser-host-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "clis"), { mode: 0o700 });
  return dir;
}
// A platform without browser candidates of its own: only the managed app counts.
const isolated = { platform: "win32", env: {} };

test("detect returns the managed browser app, and problem() is null", async (t) => {
  const dir = dataDir(t);
  const executable = fakeManagedChromium(path.join(dir, "clis"));
  const host = createBrowserHost({ dataDir: dir, ...isolated });
  assert.deepEqual(await host.detect(), {
    name: "Chrome for Testing",
    executablePath: executable,
    visible: { available: false, reason: "noDisplay" },
    managed: true,
  });
  assert.equal(host.problem(), null);
});

test("without a browser app detect is null and problem() names BROWSER_NO_APP", async (t) => {
  const host = createBrowserHost({ dataDir: dataDir(t), ...isolated });
  assert.equal(await host.detect(), null);
  assert.equal(host.problem().code, "BROWSER_NO_APP");
  assert.match(host.problem().message, /install/);
});

test("only another browser's app (no separate one) is BROWSER_NO_APP for the page", async () => {
  const found = {
    available: true,
    name: "Google Chrome",
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    visible: { available: false, reason: "noApp" },
  };
  const detection = { detect: () => found, prepare: async () => {} };
  const host = createBrowserHost({ dataDir: "/nowhere", ...isolated, detection });
  // Headless browsers may still start on it; the page offers Install browser.
  assert.equal((await host.detect()).executablePath, found.executablePath);
  assert.equal(host.problem().code, "BROWSER_NO_APP");
  found.visible = { available: false, reason: "noDisplay" };
  assert.equal(host.problem(), null);
});

test("an app the launch check finds not starting is no app for session browsers", async (t) => {
  const dir = dataDir(t);
  fakeManagedChromium(path.join(dir, "clis"));
  const probed = [];
  const check = new BrowserLaunchCheck({
    enabled: true,
    probe: async (executablePath) => (probed.push(executablePath), "sandbox"),
  });
  const host = createBrowserHost({ dataDir: dir, ...isolated, check });
  assert.equal(await host.detect(), null);
  assert.equal(probed.length, 1);
  assert.equal(host.problem().code, "BROWSER_START_FAILED");
});

test("install runs the installer below clis once; a second call joins it", async (t) => {
  const dir = dataDir(t);
  const calls = [];
  let finish;
  const install = (options) => {
    calls.push(options);
    return new Promise((resolve) => (finish = resolve));
  };
  const host = createBrowserHost({ dataDir: dir, ...isolated, install });
  const progress = () => {};
  const first = host.install(progress, { root: "/elsewhere", manifest: "pinned" });
  const second = host.install(() => {});
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(host.installing(), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].root, path.join(dir, "clis"));
  assert.equal(calls[0].progress, progress);
  assert.equal(calls[0].manifest, "pinned");
  finish({ version: "1" });
  assert.deepEqual(await first, { version: "1" });
  assert.equal(host.installing(), false);
});

test("the tool installer installs the managed browser through the host service", async (t) => {
  const dir = dataDir(t);
  const host = { install: async () => ({ version: "1.2.3" }), calls: [] };
  const install = host.install;
  host.install = (onProgress, options) => {
    host.calls.push({ onProgress, options });
    onProgress("step");
    return install();
  };
  const installer = new ToolInstaller({
    dataDir: dir,
    home: dir,
    platform: "linux",
    arch: "x64",
    browserHost: host,
  });
  t.after(() => installer.close?.());
  installer.start("chromium");
  await installer.active.done;
  assert.equal(host.calls.length, 1);
  assert.equal(host.calls[0].options.progress, host.calls[0].onProgress);
  const job = installer.list().installations.find((item) => item.tool === "chromium");
  assert.equal(job.status, "succeeded");
  assert.equal(job.version, "Chrome for Testing 1.2.3");
});

test("the agent graph uses the same host instance", async (t) => {
  const dir = dataDir(t);
  const browserHost = createBrowserHost({ dataDir: dir, ...isolated });
  const graph = constructAssistantGraph({
    config: { dataDir: dir },
    providerConnections: { list: () => [] },
    browserHost,
  });
  t.after(async () => {
    await graph.assistantChannels?.close().catch(() => {});
    await graph.assistantTeams?.close().catch(() => {});
    await graph.assistantWorkflows?.close().catch(() => {});
    await graph.assistants?.close().catch(() => {});
  });
  assert.equal(graph.assistantWebTools.detect, browserHost.detection.detect);
  assert.equal(graph.assistantWebTools.prepareLaunch, browserHost.detection.prepare);
});
