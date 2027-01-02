import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import { ACTION_LIMITS } from "../../server/features/browsers/browser-actions.js";
import { FILE_DIALOG_LIMITS } from "../../server/features/browsers/browser-page-actions.js";

// What became of an upload: browser_upload hands the files to the page, and the page
// then sends them on its own. The requests with a body that the tab starts after it
// are counted (running, finished, failed) in the answers of upload and wait.

const { browser, skip } = await sessionTestBrowser("the session browser progress test");

// Each input sends its file on change: by fetch, as a form by XHR, or to an address
// that refuses it; a beacon goes out beside each, which is no upload.
const page = `<!doctype html><html><head><title>Uploader</title></head><body>
<label>Video <input type="file" id="video"></label>
<label>Form <input type="file" id="form"></label>
<label>Refused <input type="file" id="refused"></label>
<p id="out">idle</p>
<script>
const out = document.getElementById("out");
const say = (text) => { out.textContent = text; };
video.onchange = async () => {
  navigator.sendBeacon("/beacon", "seen");
  say("sending");
  const answer = await fetch("/store", { method: "POST", body: video.files[0] });
  await answer.text();
  say("stored " + answer.status);
};
form.onchange = () => {
  const data = new FormData();
  data.append("file", form.files[0]);
  const request = new XMLHttpRequest();
  request.open("POST", "/store");
  request.onload = () => say("form stored " + request.status);
  request.send(data);
};
refused.onchange = async () => {
  const answer = await fetch("/refuse", { method: "PUT", body: refused.files[0] });
  await answer.text();
  say("refused " + answer.status);
};
</script></body></html>`;

test(
  "upload and wait say what became of the requests an upload started",
  { skip, timeout: 120000 },
  async (t) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const drained = (request) =>
      new Promise((resolve) => request.on("data", () => {}).on("end", resolve));
    const { base, run, actions } = await sessionBrowserPages(t, {
      browser,
      files: { "clip.mp4": "x".repeat(200000), "notes.txt": "notes" },
      routes: {
        "/": page,
        "/beacon": async (request, response) => {
          await drained(request);
          response.end("ok");
        },
        // Stores slowly: the first answer waits until the test lets it go.
        "/store": async (request, response) => {
          await drained(request);
          await held;
          response.end("stored");
        },
        "/refuse": async (request, response) => {
          await drained(request);
          response.statusCode = 413;
          response.end("too large");
        },
      },
    });
    // A page begins to send a moment after it got the files, and Chromium reports a
    // request's end a moment after the page has its answer: on a busy host both take
    // longer than the product's short waits, so the test waits for as long as it takes.
    actions.limits = {
      ...ACTION_LIMITS,
      fileDialog: { ...FILE_DIALOG_LIMITS, sendMs: 10000 },
    };
    const uploadsAfter = async (text) => {
      assert.equal((await run("wait", { text, timeoutMs: 10000 })).found, true, text);
      let uploads;
      for (const end = Date.now() + 10000; Date.now() < end;) {
        ({ uploads } = await run("wait", { text }));
        if (uploads.running === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return uploads;
    };
    await run("open", { url: `${base}/` });
    const snapshot = await run("snapshot");
    // Before any upload there is nothing to report.
    assert.equal("uploads" in (await run("wait", { text: "idle" })), false);

    // The files are with the page; its request is still running.
    const video = numberOf(snapshot, /"Video"/);
    const handed = await run("upload", { element: video, paths: ["clip.mp4"] });
    assert.deepEqual(handed, {
      files: ["clip.mp4"],
      uploads: { running: 1, finished: 0, failed: 0 },
    });
    const during = await run("wait", { text: "sending" });
    assert.deepEqual(during.uploads, { running: 1, finished: 0, failed: 0 });
    release();
    // The beacon beside it is no upload.
    assert.deepEqual(await uploadsAfter("stored 200"), {
      running: 0,
      finished: 1,
      failed: 0,
    });

    // A form sent by XHR; the counts start over with each upload.
    const form = numberOf(snapshot, /"Form"/);
    await run("upload", { element: form, paths: ["notes.txt"] });
    assert.deepEqual(await uploadsAfter("form stored 200"), {
      running: 0,
      finished: 1,
      failed: 0,
    });

    // An upload the site answers with an error is failed, though it was answered.
    const refused = numberOf(snapshot, /"Refused"/);
    await run("upload", { element: refused, paths: ["notes.txt"] });
    assert.deepEqual(await uploadsAfter("refused 413"), {
      running: 0,
      finished: 0,
      failed: 1,
    });
  },
);
