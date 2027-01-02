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
    // Shown, with something lying over it: that is not judged.
    assert.deepEqual(await run("wait", { text: "Behind text" }), {
      found: true,
      inViewport: true,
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

// Text that is positioned out of a clipping box that is not its containing block (a
// menu, a popover) is painted; text inside a box that does clip it is not. And a page
// too long to walk whole is judged by the text's own place, never by a guess.
const layouts = `<!doctype html><html><head><title>Layouts</title>
<style>body{margin:0} .clip{overflow:hidden;height:20px;width:300px}
.sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
li{height:20px}</style></head><body>
<div class="clip"><div style="position:absolute;top:150px;left:10px">Gespeichert popup</div></div>
<div class="clip"><div style="position:fixed;top:200px;left:10px">Fixed toast</div></div>
<div class="clip" style="position:relative"><div style="position:absolute;top:150px">Clipped away</div></div>
<div class="clip"><p style="margin-top:100px">Flow clipped</p></div>
<div class="clip" style="transform:translateX(0)"><div style="position:fixed;top:150px">Fixed but clipped</div></div>
<div style="position:relative;height:40px"><div class="clip"><span style="position:absolute;top:10px;left:200px">Menu entry</span></div></div>
<form><textarea>Draft words</textarea><input type="submit" value="Send form"><button>Save form</button></form>
<ul id="rows"></ul>
<script>
const rows = document.getElementById("rows");
const parts = [];
for (let i = 0; i < 7000; i++) {
  if (i === 6000) parts.push("<li>Needle row</li>");
  else if (i === 6100) parts.push('<li>x <span class="sr">Secret row</span></li>');
  else if (i === 6200) parts.push("<li>Split <b>match</b> here</li>");
  else parts.push("<li>Row " + i + "</li>");
}
rows.innerHTML = parts.join("");
</script></body></html>`;

test(
  "wait judges text by what is painted, and does not guess on a long page",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": layouts },
    });
    await run("open", { url: `${base}/` });
    const shown = (text) => run("wait", { text, timeoutMs: 300 });
    for (const text of ["Gespeichert popup", "Fixed toast", "Menu entry"]) {
      assert.deepEqual(
        await shown(text),
        { found: true, inViewport: true, snippet: text },
        text,
      );
      const gone = await run("wait", { text, gone: true, timeoutMs: 300 });
      assert.deepEqual([gone.gone, gone.found], [false, true], text);
    }
    for (const text of ["Clipped away", "Flow clipped", "Fixed but clipped"])
      assert.deepEqual(await shown(text), { found: false, hidden: true }, text);

    // A page's text leaves out what its fields hold: a textarea's content and the
    // label of a submit input are no text of the page; a button's label is.
    for (const text of ["Draft words", "Send form"]) {
      assert.deepEqual(await shown(text), { found: false }, text);
      assert.equal((await run("text", { contains: text })).found, false, text);
    }
    assert.equal((await shown("Save form")).found, true);

    // Row 6000 of a list: found where it is, far below the viewport.
    assert.deepEqual(await shown("Needle row"), {
      found: true,
      inViewport: false,
      snippet: "Needle row",
    });
    // Held for screen readers only, deep in the list: not found.
    assert.deepEqual(await shown("Secret row"), { found: false, hidden: true });
    // Text that runs across elements that deep cannot be placed: said, not guessed.
    assert.deepEqual(await shown("Split match here"), { found: false, unjudged: true });
    const gone = await run("wait", {
      text: "Split match here",
      gone: true,
      timeoutMs: 300,
    });
    assert.deepEqual(gone, { gone: false, found: false, unjudged: true });
  },
);

// Many places hold the text unseen before the one that shows it; a text node that is
// no rendered text beside the same words running across elements; and what lies over
// a text, which is not judged.
const many = `<!doctype html><html><head><title>Many</title>
<style>body{margin:0}
.sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
#scroller{height:60px;overflow:auto} #scroller div{height:20px} #rows p{margin:0;height:6px;font-size:5px} p{margin:2px 0} canvas{height:10px} textarea{height:16px}
#under{position:relative;height:30px} #over{position:absolute;inset:0;background:#fff;pointer-events:none}
#toast{position:fixed;left:300px;top:300px;pointer-events:none} #sibling{position:fixed;left:300px;top:300px;width:200px;height:40px;z-index:-1}
</style></head><body>
<div id="rows"></div><button>Delete</button>
<div id="scroller"></div>
<textarea>hello world</textarea><p><b>hel</b>lo world</p>
<canvas>Canvas words</canvas><p>Can<i>vas</i> words</p>
<div id="under">Under words<div id="over"></div></div>
<div id="sibling"></div><div id="toast">Toast words</div>
<script>
document.getElementById("rows").innerHTML =
  Array.from({ length: 25 }, (_, i) => '<p>Row ' + i + ' <span class="sr">Delete</span></p>').join("");
const scroller = document.getElementById("scroller");
scroller.innerHTML = Array.from({ length: 60 }, (_, i) => "<div>Reply " + i + "</div>").join("");
scroller.scrollTop = 50 * 20;
</script></body></html>`;

test(
  "wait looks past unseen places, and does not take a field's text for the page's",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": many },
    });
    await run("open", { url: `${base}/` });
    const shown = (text, more = {}) => run("wait", { text, timeoutMs: 300, ...more });
    // 25 rows hold "Delete" for screen readers only; then a button shows it.
    const button = await shown("Delete");
    assert.deepEqual([button.found, button.inViewport], [true, true]);
    assert.equal((await shown("Delete", { gone: true })).gone, false);
    // 60 rows in a scroller; rows 50 to 52 show.
    const reply = await shown("Reply");
    assert.deepEqual([reply.found, reply.inViewport], [true, true]);
    assert.match(reply.snippet, /^Reply 5[0-2]$/);
    assert.equal((await shown("Reply", { gone: true })).gone, false);
    // A row scrolled out of the scroller is not shown.
    assert.deepEqual(await shown("Reply 3"), { found: false, hidden: true });
    // A textarea's own text node, or a canvas's, is no text the page shows; the same
    // words in a paragraph are.
    for (const text of ["hello world", "Canvas words"]) {
      const found = await shown(text);
      assert.deepEqual([found.found, found.inViewport], [true, true], text);
      assert.equal((await shown(text, { gone: true })).gone, false, text);
    }
    // What lies over a text is not judged: no answer claims it either way.
    for (const text of ["Under words", "Toast words"]) {
      const found = await shown(text);
      assert.equal(found.found, true, text);
      assert.equal("covered" in found, false, text);
    }
  },
);
