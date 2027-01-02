import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";

// Requests that are still running when their document is replaced end without a
// word from Chromium. They must not count on: after a navigation `wait` settles, and
// an upload the navigation cut off is no longer running.

const { browser, skip } = await sessionTestBrowser("the request navigation test");

const busy = `<!doctype html><html><head><title>Busy</title></head><body>
<label>File <input type="file" onchange="send(this)"></label>
<button onclick="document.querySelector('iframe').src = '/quiet'">Move frame</button>
<iframe src="/frame" title="Frame"></iframe>
<p id="out"></p>
<script>
fetch("/hang");
function send(input) {
  fetch("/hang", { method: "POST", body: input.files[0] });
  document.getElementById("out").textContent = "sending";
}
</script></body></html>`;

test(
  "requests cut off by a navigation stop counting",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      files: { "video.bin": "v".repeat(2000) },
      routes: {
        "/": busy,
        "/quiet": "<!doctype html><title>Quiet</title><p>Quiet page</p>",
        "/frame": "<!doctype html><p>Frame</p><script>fetch('/hang')</script>",
        // Never answered.
        "/hang": () => {},
      },
    });
    const elsewhere = base.replace("127.0.0.1", "localhost");
    // Twice on the same site, then to another site and back: nothing piles up.
    for (const quiet of [`${base}/quiet`, `${base}/quiet`, `${elsewhere}/quiet`]) {
      await run("open", { url: `${base}/` });
      const snapshot = await run("snapshot");
      const sent = await run("upload", {
        element: numberOf(snapshot, /button "File"/),
        paths: ["video.bin"],
      });
      assert.deepEqual(sent.uploads, { running: 1, finished: 0, failed: 0 }, quiet);
      const before = await run("wait", { timeoutMs: 400 });
      // The page's fetch, the frame's fetch and the upload.
      assert.deepEqual([before.settled, before.pendingRequests], [false, 3], quiet);

      // The frame goes to another document: its request is gone with it.
      await run("click", { element: numberOf(snapshot, /button "Move frame"/) });
      const moved = await run("wait", { timeoutMs: 1500 });
      assert.deepEqual([moved.settled, moved.pendingRequests], [false, 2], quiet);

      await run("open", { url: quiet });
      const after = await run("wait", { timeoutMs: 5000 });
      assert.deepEqual(
        [after.settled, after.loaded, after.pendingRequests, after.ignoredRequests],
        [true, true, 0, undefined],
        quiet,
      );
      // The upload broke off: it failed, and it is not running.
      assert.deepEqual(after.uploads, { running: 0, finished: 0, failed: 1 }, quiet);
    }
  },
);
