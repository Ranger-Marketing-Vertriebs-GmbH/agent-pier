import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import { ACTION_LIMITS } from "../../server/features/browsers/browser-actions.js";

// browser_wait says what it saw. Without text: whether the document has loaded and
// its requests have come to rest, on a page that is "complete" long before its
// content is there. With text: only text the page really shows, and where.

const { browser, skip } = await sessionTestBrowser("the session browser wait test");

// The document is complete at once and shows a skeleton while it fetches its content;
// an event stream stays open for good. Texts that are in the page but not shown: for
// screen readers only, transparent, off the page, not displayed.
const page = `<!doctype html><html><head><title>Dashboard</title>
<style>body{margin:0;min-height:3000px}
.sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
#toast{opacity:0} #off{position:absolute;left:-9999px;top:0} #none{display:none}
#footer{position:absolute;top:2800px}
#behind{position:fixed;left:20px;top:300px;width:200px;height:30px}
#cover{position:fixed;left:0;top:290px;width:300px;height:60px;background:#333}
</style></head><body>
<div id="content"><p>Loading skeleton</p></div>
<div class="sr" aria-live="polite">Änderungen gespeichert</div>
<p id="toast">Toast saved</p><p id="off">Offscreen saved</p><p id="none">None saved</p>
<section aria-label="First"><p>Status: ok</p></section>
<section aria-label="Second"><p>Status: pending</p></section>
<button onclick="setTimeout(() => { document.getElementById('dialog').innerHTML = '<p>Entwurf   gespeichert</p>'; }, 400)">Save</button>
<button onclick="setTimeout(() => { document.getElementById('dialog').textContent = ''; }, 400)">Dismiss</button>
<button onclick="fetch('/hang')">Poll</button>
<div id="dialog" role="dialog" aria-label="Notice"></div>
<p id="behind">Behind text</p><div id="cover"></div>
<p id="footer">Footer imprint</p>
<script>
new EventSource("/events");
fetch("/slow").then((answer) => answer.text()).then((text) => {
  document.getElementById("content").innerHTML = "<h1>" + text + "</h1>";
});
</script></body></html>`;

test(
  "wait reports load and requests, and finds only text the page shows",
  { skip, timeout: 180000 },
  async (t) => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const { base, run, actions } = await sessionBrowserPages(t, {
      browser,
      routes: {
        "/": page,
        "/slow": async (request, response) => {
          await held;
          response.end("Dashboard ready");
        },
        "/events": (request, response) => {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write("data: hello\n\n");
        },
        // Never answered: a long poll.
        "/hang": () => {},
      },
    });
    const opened = await run("open", { url: `${base}/` });
    assert.equal(opened.title, "Dashboard");

    // The document is complete, but its content is still on its way: not settled,
    // and the answer says why. The event stream does not count.
    const early = await run("wait", { timeoutMs: 700 });
    assert.equal("found" in early, false);
    assert.deepEqual(
      [early.settled, early.loaded, early.pendingRequests, early.quietMs],
      [false, true, 1, 0],
    );
    assert.equal(early.ignoredRequests, 1);
    setTimeout(release, 300);
    const settled = await run("wait", { timeoutMs: 10000 });
    assert.deepEqual(
      [settled.settled, settled.loaded, settled.pendingRequests],
      [true, true, 0],
    );
    assert.ok(settled.quietMs >= 500, `quiet for ${settled.quietMs} ms`);
    assert.equal((await run("text", { contains: "Dashboard ready" })).found, true);

    // Text that is in the page but not shown is not found, and the answer says that
    // it is there unseen.
    for (const hidden of ["gespeichert", "Toast saved", "Offscreen saved", "None saved"])
      assert.deepEqual(
        await run("wait", { text: hidden, timeoutMs: 300 }),
        { found: false, ...(hidden !== "None saved" && { hidden: true }) },
        hidden,
      );
    assert.deepEqual(await run("wait", { text: "Nowhere at all", timeoutMs: 300 }), {
      found: false,
    });

    // Text that appears: found where it is shown, whitespace and case aside.
    const snapshot = await run("snapshot");
    await run("click", { element: numberOf(snapshot, /button "Save"/) });
    const saved = await run("wait", { text: "entwurf gespeichert" });
    assert.deepEqual(saved, {
      found: true,
      inViewport: true,
      snippet: "Entwurf gespeichert",
    });
    // Shown, but further down the page.
    assert.deepEqual(await run("wait", { text: "Footer imprint" }), {
      found: true,
      inViewport: false,
      snippet: "Footer imprint",
    });
    // Shown, but something lies over it.
    assert.deepEqual(await run("wait", { text: "Behind text" }), {
      found: true,
      inViewport: true,
      covered: true,
      snippet: "Behind text",
    });

    // Inside one element only.
    const first = numberOf(snapshot, /region "First"/);
    const second = numberOf(snapshot, /region "Second"/);
    assert.equal((await run("wait", { element: first, text: "Status: ok" })).found, true);
    assert.deepEqual(
      await run("wait", { element: second, text: "Status: ok", timeoutMs: 300 }),
      { found: false },
    );

    // Until a text is gone.
    const still = await run("wait", {
      text: "Entwurf gespeichert",
      gone: true,
      timeoutMs: 300,
    });
    assert.deepEqual([still.gone, still.found, still.inViewport], [false, true, true]);
    await run("click", { element: numberOf(snapshot, /button "Dismiss"/) });
    assert.deepEqual(await run("wait", { text: "Entwurf gespeichert", gone: true }), {
      gone: true,
      found: false,
    });

    // A request that never ends keeps the page from settling only for a while (ten
    // seconds; here two).
    actions.limits = { ...ACTION_LIMITS, wait: { ...ACTION_LIMITS.wait, longMs: 2000 } };
    await run("click", { element: numberOf(snapshot, /button "Poll"/) });
    const polling = await run("wait", { timeoutMs: 800 });
    assert.deepEqual([polling.settled, polling.pendingRequests], [false, 1]);
    const patient = await run("wait", { timeoutMs: 10000 });
    assert.deepEqual(
      [patient.settled, patient.pendingRequests, patient.ignoredRequests],
      [true, 0, 2],
    );

    for (const input of [{ gone: true }, { element: first }, { text: "   " }])
      await assert.rejects(run("wait", input), { code: "BROWSER_INPUT_INVALID" });
  },
);
