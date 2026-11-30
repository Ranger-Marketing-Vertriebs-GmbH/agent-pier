import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { detectBrowser } from "../../server/features/assistants/browser-detection.js";
import { areaOf } from "../../server/features/devices/host-area.js";
import { BrowserActions } from "../../server/features/browsers/browser-actions.js";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";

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

const page = `<!doctype html>
<html><head><title>Test shop</title></head><body>
<h1>Checkout</h1>
<label>Password <input type="password" id="secret"></label>
<button id="go" onclick="document.getElementById('out').textContent = 'Clicked ' + document.getElementById('secret').value.length">Place order</button>
<p id="out">Waiting</p>
<label>Receipt <input type="file" id="file" onchange="document.getElementById('name').textContent = 'File ' + this.files[0].name"></label>
<p id="name">No file</p>
</body></html>`;

const temp = (t, prefix) => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  // Runs before the browser's stop (hooks run first to last): a profile Chromium still
  // writes to may not be empty yet, and a throw here would skip that stop.
  t.after(() => {
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Left in the temporary folder.
    }
  });
  return folder;
};
const numberOf = (snapshot, pattern) => {
  const found = snapshot.elements.split("\n").find((line) => pattern.test(line));
  assert.ok(found, `${pattern} in\n${snapshot.elements}`);
  return Number(found.split(" ")[0]);
};

test(
  "drives a real page by snapshot numbers",
  { skip: !browser.available && "no Chromium-based browser", timeout: 120000 },
  async (t) => {
    const server = http.createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(page);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}/`;

    const dataDir = temp(t, "browser-actions-chromium-");
    const work = temp(t, "browser-actions-work-");
    fs.writeFileSync(path.join(work, "receipt.txt"), "paid");
    const store = new BrowserStore({ dataDir });
    const entry = store.create({
      name: "Test",
      headless: true,
      allowPrivateNetwork: true,
    });
    const processes = new Map();
    const processFor = (id) => {
      if (!processes.has(id))
        processes.set(
          id,
          new BrowserProcess({
            directory: store.folder(id),
            settings: async () => ({
              executablePath: browser.executablePath,
              headless: true,
              allowPrivateNetwork: store.get(id)?.allowPrivateNetwork === true,
            }),
          }),
        );
      return processes.get(id);
    };
    t.after(async () => {
      for (const process of processes.values()) await process.stop();
    });
    const actions = new BrowserActions({
      store,
      grants: { effectiveFor: async (id) => (id === "s1" ? [entry.id] : []) },
      lease: new BrowserLease(),
      processes: processFor,
    });
    const area = areaOf(work);
    const run = (action, input = {}) =>
      actions.run(
        action,
        { browser: entry.id, ...input },
        { caller: { kind: "session", id: "s1", name: "s1" }, area: () => area },
      );

    const opened = await run("open", { url });
    assert.equal(opened.url, url);
    assert.equal(opened.title, "Test shop");

    let snapshot = await run("snapshot");
    assert.equal(snapshot.title, "Test shop");
    const password = numberOf(snapshot, /textbox "Password".* password/);
    const button = numberOf(snapshot, /button "Place order"/);
    await run("type", { element: password, text: "hunter2" });
    await run("click", { element: button });
    assert.equal((await run("wait", { text: "Clicked 7", timeoutMs: 5000 })).found, true);
    snapshot = await run("snapshot");
    assert.match(snapshot.elements, /"Clicked 7"/);

    // What a password field holds is never shown, not even as bullets.
    assert.doesNotMatch(snapshot.elements, /•/);
    const file = numberOf(snapshot, /button "Receipt"/);
    assert.deepEqual(await run("upload", { element: file, paths: ["receipt.txt"] }), {
      files: ["receipt.txt"],
    });
    assert.equal(
      (await run("wait", { text: "File receipt.txt", timeoutMs: 5000 })).found,
      true,
    );
    await assert.rejects(run("upload", { element: button, paths: ["receipt.txt"] }), {
      code: "BROWSER_NOT_FILE_INPUT",
    });

    const shot = await run("screenshot");
    assert.equal(shot.mimeType, "image/jpeg");
    assert.equal(shot.image.subarray(0, 2).toString("hex"), "ffd8");
    assert.ok(Math.max(shot.width, shot.height) <= 1280);

    const tabs = await run("tabs");
    assert.equal(tabs.tabs.filter((tab) => tab.current).length, 1);
  },
);
