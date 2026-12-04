import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  reportBrowserExits,
  sessionTestBrowser,
} from "../helpers/session-test-browser.js";
import { areaOf } from "../../server/features/devices/host-area.js";
import { BrowserActions } from "../../server/features/browsers/browser-actions.js";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import { pagesOf } from "../../server/features/browsers/browser-page.js";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";

// browser_drag in a real Chromium: a box an editor moves by pointer events, and an
// HTML5 draggable dropped into a drop zone (which synthetic mouse events alone never
// start).
const { browser, skip } = await sessionTestBrowser("the session browser drag test");

const page = `<!doctype html>
<html><head><title>Story editor</title><style>
body { margin: 0; overflow: hidden; }
#sticker { position: absolute; left: 100px; top: 100px; width: 80px; height: 40px;
  background: #ccc; touch-action: none; }
#card { position: absolute; left: 400px; top: 50px; width: 100px; height: 40px; }
#zone { position: absolute; left: 450px; top: 250px; width: 200px; height: 100px;
  border: 1px solid; }
</style></head><body>
<div id="sticker" role="button" aria-label="Link sticker"></div>
<div id="card" draggable="true" role="button" aria-label="Card">Card</div>
<div id="zone" role="region" aria-label="Drop zone">Drop here</div>
<button id="press" style="position: absolute; left: 20px; top: 300px">Press</button>
<script>
const sticker = document.getElementById("sticker");
window.moves = 0;
let grab = null;
sticker.addEventListener("pointerdown", (event) => {
  grab = { x: event.clientX - sticker.offsetLeft, y: event.clientY - sticker.offsetTop };
  sticker.setPointerCapture(event.pointerId);
});
sticker.addEventListener("pointermove", (event) => {
  if (!grab) return;
  window.moves++;
  sticker.style.left = event.clientX - grab.x + "px";
  sticker.style.top = event.clientY - grab.y + "px";
});
sticker.addEventListener("pointerup", () => (grab = null));
window.events = [];
window.clicks = 0;
document.getElementById("press").addEventListener("click", () => window.clicks++);
const card = document.getElementById("card");
const zone = document.getElementById("zone");
card.addEventListener("dragstart", (event) => {
  window.events.push("dragstart");
  event.dataTransfer.setData("text/plain", "card-1");
});
card.addEventListener("dragend", () => window.events.push("dragend"));
zone.addEventListener("dragenter", () => window.events.push("dragenter"));
zone.addEventListener("dragover", (event) => event.preventDefault());
zone.addEventListener("drop", (event) => {
  event.preventDefault();
  window.events.push("drop:" + event.dataTransfer.getData("text/plain"));
  zone.textContent = "Dropped";
});
</script>
</body></html>`;

const temp = (t, prefix) => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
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
  "drags by pointer events and drops HTML5 draggables",
  { skip, timeout: 120000 },
  async (t) => {
    const server = http.createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(page);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}/`;

    const dataDir = temp(t, "browser-drag-chromium-");
    const store = new BrowserStore({ dataDir });
    const entry = store.create({
      name: "Test",
      headless: true,
      allowPrivateNetwork: true,
    });
    const process = new BrowserProcess({
      directory: store.folder(entry.id),
      settings: async () => ({
        executablePath: browser.executablePath,
        headless: true,
        allowPrivateNetwork: true,
      }),
    });
    reportBrowserExits(process, t.name);
    t.after(() => process.stop());
    const actions = new BrowserActions({
      store,
      grants: { effectiveFor: async (id) => (id === "s1" ? [entry.id] : []) },
      lease: new BrowserLease(),
      processes: () => process,
    });
    const area = areaOf(temp(t, "browser-drag-work-"));
    const run = (action, input = {}, signal) =>
      actions.run(
        action,
        { browser: entry.id, ...input },
        { caller: { kind: "session", id: "s1", name: "s1" }, area: () => area, signal },
      );
    await run("open", { url });
    const evaluate = async (expression) => {
      const tabs = pagesOf(process.pipe());
      const tab = await tabs.currentTab();
      const { result } = await (
        await tabs.page(tab.targetId)
      ).send("Runtime.evaluate", { expression, returnByValue: true });
      return result.value;
    };
    const stickerAt = () =>
      evaluate(
        "({ left: sticker.offsetLeft, top: sticker.offsetTop, moves: window.moves })",
      );
    const { width, height } = await evaluate(
      "({ width: innerWidth, height: innerHeight })",
    );

    // (a) A point by fractions to an offset: the sticker follows the pointer.
    let snapshot = await run("snapshot");
    const sticker = numberOf(snapshot, /button "Link sticker"/);
    const start = { x: 140 / width, y: 120 / height };
    const moved = await run("drag", {
      x: start.x,
      y: start.y,
      dx: 100 / width,
      dy: 50 / height,
    });
    assert.equal(moved.html5Drag, false);
    assert.deepEqual(moved.dragged.from, { x: 140, y: 120 });
    assert.deepEqual(moved.dragged.to, { x: 240, y: 170 });
    let at = await stickerAt();
    assert.deepEqual([at.left, at.top], [200, 150]);
    // Moved in several steps, not in one jump.
    assert.ok(at.moves >= 5, `moves ${at.moves}`);

    // (c) By element number to a point, with a hold first.
    const dropped = await run("drag", {
      element: sticker,
      toX: 300 / width,
      toY: 350 / height,
      durationMs: 100,
      holdMs: 100,
    });
    assert.equal(dropped.html5Drag, false);
    assert.deepEqual(dropped.dragged.from, { x: 240, y: 170 });
    at = await stickerAt();
    assert.deepEqual([at.left, at.top], [260, 330]);

    // (b) An HTML5 draggable by number onto the drop zone by number.
    snapshot = await run("snapshot");
    const html5 = await run("drag", {
      element: numberOf(snapshot, /button "Card"/),
      toElement: numberOf(snapshot, /region "Drop zone"/),
    });
    assert.equal(html5.html5Drag, true);
    assert.deepEqual(html5.dragged.to, { x: 551, y: 301 });
    assert.equal((await run("wait", { text: "Dropped", timeoutMs: 5000 })).found, true);
    // Without interception Chromium starts no HTML5 drag from these events at all.
    assert.deepEqual(await evaluate("window.events"), [
      "dragstart",
      "dragenter",
      "drop:card-1",
      "dragend",
    ]);

    // A destination is required, and one kind only.
    await assert.rejects(run("drag", { x: 0.1, y: 0.1 }), {
      code: "BROWSER_INPUT_INVALID",
    });
    await assert.rejects(run("drag", { x: 0.1, y: 0.1, toX: 0.2, dx: 0.1 }), {
      code: "BROWSER_INPUT_INVALID",
    });

    // An HTML5 drag cancelled midway leaves the page taking mouse input: a click
    // registers and the next drag drops.
    await evaluate("window.events = []; zone.textContent = 'Drop here'");
    snapshot = await run("snapshot");
    const card = numberOf(snapshot, /button "Card"/);
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 600);
    await assert.rejects(
      run("drag", { element: card, toX: 0.6, toY: 0.6, durationMs: 3000 }, caller.signal),
      { code: "BROWSER_CALL_CANCELLED" },
    );
    // Its cleanup runs after the call ended.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(await evaluate("window.events"), ["dragstart", "dragend"]);
    await run("click", { element: numberOf(snapshot, /button "Press"/) });
    assert.equal(await evaluate("window.clicks"), 1);
    const again = await run("drag", {
      element: card,
      toElement: numberOf(snapshot, /region "Drop zone"/),
    });
    assert.equal(again.html5Drag, true);
    assert.equal((await run("wait", { text: "Dropped", timeoutMs: 5000 })).found, true);
  },
);
