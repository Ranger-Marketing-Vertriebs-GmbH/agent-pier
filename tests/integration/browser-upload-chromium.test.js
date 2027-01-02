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
import {
  ACTION_LIMITS,
  BrowserActions,
} from "../../server/features/browsers/browser-actions.js";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import { BrowserProcess } from "../../server/features/browsers/browser-process.js";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";
import { pagesOf, viewportOf } from "../../server/features/browsers/browser-page.js";
import { FILE_DIALOG_LIMITS } from "../../server/features/browsers/browser-page-actions.js";

// Uploads on pages as real sites build them: the file input is hidden and a button,
// a label or a button inside a frame opens its file dialog. The navigation guard
// intercepts every dialog; browser_upload answers it, and no native dialog opens.

const { browser, skip } = await sessionTestBrowser("the session browser upload test");

// Each page reports what its inputs received into the top page's text.
const report = `function (input, where) {
  const names = [...input.files].map((f) => f.name + " " + f.size).join(", ");
  const text = where + " got " + names;
  if (window.top === window) document.getElementById("out").textContent += text + ";";
  else window.top.postMessage(text, "*");
}`;
const shell = (body) => `<!doctype html><html><head><title>Studio</title>
<style>body{margin:0} iframe{position:absolute;left:0;top:0;width:100%;height:50%;border:0}</style>
<script>const report = ${report};
addEventListener("message", (e) => { document.getElementById("out").textContent += e.data + ";"; });
</script></head><body>${body}<p id="out" style="margin-top:60vh"></p></body></html>`;
const main = shell(`<h1>Branding</h1>
<input type="file" id="picture" accept="image/*" style="display:none" onchange="report(this, 'Picture')">
<button onclick="document.getElementById('picture').click()">Change picture</button>
<label>Add banners<input type="file" multiple style="position:absolute;width:1px;height:1px;opacity:0;overflow:hidden" onchange="report(this, 'Banners')"></label>
<button onclick="document.getElementById('out').textContent += 'Saved;'">Publish</button>
<input type="file" id="folder" webkitdirectory style="display:none" onchange="report(this, 'Folder')">
<button onclick="document.getElementById('folder').click()">Upload folder</button>
<input type="file" id="late" style="display:none" onchange="report(this, 'Late')">
<button onclick="setTimeout(() => document.getElementById('late').click(), 1000)">Later</button>`);
const framed = (src) => shell(`<iframe src="${src}"></iframe>`);
const inner = `<!doctype html><html><head><script>const report = ${report};
addEventListener("mousemove", () => window.top.postMessage("Frame reachable", "*"), { once: true });
</script>
<style>body{margin:0} button{width:100vw;height:100vh}</style></head><body>
<input type="file" id="f" style="display:none" onchange="report(this, 'Frame')">
<button onclick="document.getElementById('f').click()">Upload in frame</button></body></html>`;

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
  "uploads through buttons, labels and frames that open a hidden file input",
  { skip, timeout: 180000 },
  async (t) => {
    const server = http.createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      const port = server.address().port;
      const pages = {
        "/": main,
        "/same": framed("/inner"),
        // Another site (localhost, not 127.0.0.1): an out-of-process frame.
        "/cross": framed(`http://localhost:${port}/inner`),
        "/inner": inner,
      };
      response.end(pages[request.url] ?? "");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;

    const dataDir = temp(t, "browser-upload-chromium-");
    const work = temp(t, "browser-upload-work-");
    fs.mkdirSync(path.join(work, "brand"));
    fs.writeFileSync(path.join(work, "brand", "logo-1600.png"), "logo");
    fs.writeFileSync(path.join(work, "brand", "banner.png"), "banner!");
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
    const area = areaOf(work);
    const run = (action, input = {}) =>
      actions.run(
        action,
        { browser: entry.id, ...input },
        { caller: { kind: "session", id: "s1", name: "s1" }, area: () => area },
      );
    const received = async (text) =>
      assert.equal((await run("wait", { text, timeoutMs: 5000 })).found, true, text);

    // Moves the pointer over the point (fractions of the page, as x and y of a tool)
    // until the frame there says that it felt it. A frame that has only just loaded,
    // one of another site above all, is not yet given the browser's input: a click at
    // once can go nowhere, and an upload by its point then finds no file dialog.
    const pointerReachesFrame = async (x, y) => {
      const tabs = pagesOf(process.cdp);
      const page = await tabs.page((await tabs.currentTab()).targetId);
      const { cssWidth, cssHeight } = await viewportOf(page);
      const end = Date.now() + 10000;
      for (let step = 0; ; step++) {
        await page.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: Math.round(cssWidth * x) + (step % 2),
          y: Math.round(cssHeight * y),
          modifiers: 0,
        });
        if ((await run("wait", { text: "Frame reachable;", timeoutMs: 200 })).found)
          return;
        assert.ok(Date.now() < end, "the frame never received the pointer");
      }
    };

    await run("open", { url: `${base}/` });
    let snapshot = await run("snapshot");
    // The hidden input is not in the snapshot; the button that opens it is.
    assert.doesNotMatch(snapshot.elements, /Choose File/i);
    const change = numberOf(snapshot, /button "Change picture"/);

    // A plain click opens no dialog (the page is not left hanging) and says so. The
    // click waits 50 ms for the dialog Chromium reports (clickMs), which a busy host
    // can miss; here it waits for as long as the dialog takes.
    actions.limits = {
      ...ACTION_LIMITS,
      fileDialog: { ...FILE_DIALOG_LIMITS, clickMs: 5000 },
    };
    const clicked = await run("click", { element: change });
    actions.limits = ACTION_LIMITS;
    assert.match(clicked.fileDialog ?? "no file dialog within 5 s", /browser_upload/);

    // The button's dialog takes one file, from the working folder.
    await assert.rejects(
      run("upload", {
        element: change,
        paths: ["brand/logo-1600.png", "brand/banner.png"],
      }),
      { code: "BROWSER_INPUT_INVALID" },
    );
    assert.deepEqual(
      await run("upload", { element: change, paths: ["brand/logo-1600.png"] }),
      { files: ["brand/logo-1600.png"], uploads: { running: 0, finished: 0, failed: 0 } },
    );
    await received("Picture got logo-1600.png 4;");

    // A label for a visually hidden input that takes several files.
    snapshot = await run("snapshot");
    const banners = numberOf(snapshot, /"Add banners"/);
    assert.deepEqual(
      await run("upload", {
        element: banners,
        paths: ["brand/logo-1600.png", "brand/banner.png"],
      }),
      {
        files: ["brand/logo-1600.png", "brand/banner.png"],
        uploads: { running: 0, finished: 0, failed: 0 },
      },
    );
    await received("Banners got logo-1600.png 4, banner.png 7;");

    // A button that opens no file dialog: refused after the click, nothing uploaded.
    const publish = numberOf(snapshot, /button "Publish"/);
    await assert.rejects(
      run("upload", { element: publish, paths: ["brand/banner.png"] }),
      {
        code: "BROWSER_NOT_FILE_INPUT",
      },
    );
    await received("Saved;");

    // A folder input takes no files (Chromium reports its dialog as one for a file).
    const folder = numberOf(snapshot, /button "Upload folder"/);
    await assert.rejects(
      run("upload", { element: folder, paths: ["brand/banner.png"] }),
      {
        code: "BROWSER_NOT_FILE_INPUT",
        detail: /webkitdirectory/,
      },
    );

    // A dialog the page opens a second after an earlier click is not given the files
    // of the next upload on a button that opens none.
    const later = numberOf(snapshot, /button "Later"/);
    assert.equal((await run("click", { element: later })).fileDialog, undefined);
    await assert.rejects(
      run("upload", { element: publish, paths: ["brand/banner.png"] }),
      {
        code: "BROWSER_NOT_FILE_INPUT",
        detail: /earlier click/,
      },
    );
    const text = (await run("snapshot")).elements;
    assert.doesNotMatch(text, /Late got|Folder got/);

    // A button inside a frame, same site or another (out of process), by its point:
    // snapshots do not list what a frame shows.
    for (const [page, label] of [
      ["/same", "same-site frame"],
      ["/cross", "cross-site frame"],
    ]) {
      await run("open", { url: `${base}${page}` });
      assert.equal(
        (await run("wait", { timeoutMs: 5000 })).loaded,
        true,
        `${label} loaded`,
      );
      assert.doesNotMatch((await run("snapshot")).elements, /Upload in frame/);
      await pointerReachesFrame(0.5, 0.25);
      const done = await run("upload", {
        x: 0.5,
        y: 0.25,
        paths: ["brand/banner.png"],
      });
      assert.deepEqual(
        done,
        { files: ["brand/banner.png"], uploads: { running: 0, finished: 0, failed: 0 } },
        label,
      );
      await received("Frame got banner.png 7;");
    }
  },
);
