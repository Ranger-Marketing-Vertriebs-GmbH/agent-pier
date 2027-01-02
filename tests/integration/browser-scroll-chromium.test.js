import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";

// Scrolling by an amount, under a point, to an end, and an answer that says what
// happened: whether anything moved and whether the start or end is reached.

const { browser, skip } = await sessionTestBrowser("the session browser scroll test");

// The title reports every scroll position: "page <y> box <y> row <x>".
const page = `<!doctype html><html><head><title>page 0 box 0 row 0</title>
<style>body{margin:0;height:4000px}
#box{position:fixed;left:0;top:0;width:50%;height:200px;overflow:auto;scroll-behavior:smooth;background:#eee}
#row{position:fixed;right:0;top:0;width:40%;height:100px;overflow-x:auto;white-space:nowrap}
#row span{display:inline-block;width:3000px}</style></head><body>
<div id="box" aria-label="Log" role="region" tabindex="0"><p>First line</p><div style="height:1500px"></div><button>Last in box</button></div>
<div id="row" aria-label="Strip" role="region" tabindex="0"><span>wide</span></div>
<script>
const say = () => document.title = "page " + Math.round(scrollY) + " box " + Math.round(box.scrollTop) + " row " + Math.round(row.scrollLeft);
const box = document.getElementById("box"), row = document.getElementById("row");
for (const target of [window, box, row]) target.addEventListener("scroll", say, { passive: true });
</script></body></html>`;
const short = `<!doctype html><html><head><title>Short</title></head><body><p>Fits</p></body></html>`;
const framed = (src) => `<!doctype html><html><head><title>Framed</title>
<style>body{margin:0} iframe{position:absolute;left:0;top:0;width:100%;height:100%;border:0}</style>
</head><body><iframe src="${src}"></iframe></body></html>`;
const inner = `<!doctype html><html><body style="margin:0;height:5000px"><p>Inner</p></body></html>`;

test(
  "scroll moves by an amount, under a point and to an end, and says what happened",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: {
        "/": page,
        "/short": short,
        "/inner": inner,
        "/framed": (request, response, origin) => {
          response.setHeader("content-type", "text/html");
          // Another site (localhost, not 127.0.0.1): an out-of-process frame.
          response.end(framed(`${origin.replace("127.0.0.1", "localhost")}/inner`));
        },
      },
    });
    await run("open", { url: `${base}/` });
    // The title follows a scroll a moment later: read until it stands still.
    const title = async () => (await run("tabs")).tabs.find((tab) => tab.current).title;
    const position = async () => {
      let last = await title();
      for (let same = 0; same < 3;) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        const now = await title();
        same = now === last ? same + 1 : 0;
        last = now;
      }
      const [, pageY, boxY, rowX] = /page (\d+) box (\d+) row (\d+)/.exec(last);
      return { page: Number(pageY), box: Number(boxY), row: Number(rowX) };
    };
    // The viewport's height, from where the page's end lies.
    await run("scroll", { to: "bottom" });
    const height = 4000 - (await position()).page;
    assert.ok(height > 100 && height < 2000, `height ${height}`);
    await run("scroll", { to: "top" });

    // The page, by the default amount and by a named one.
    assert.deepEqual(await run("scroll", { direction: "down" }), {
      scrolled: "down",
      moved: true,
      atStart: false,
      atEnd: false,
    });
    let at = await position();
    assert.ok(Math.abs(at.page - height * 0.8) < 12, `page ${at.page} of ${height}`);
    await run("scroll", { direction: "down", amount: 0.25 });
    const next = await position();
    assert.ok(Math.abs(next.page - at.page - height * 0.25) < 12, `step ${next.page}`);
    await run("scroll", { direction: "up", amount: 10 });
    assert.equal((await position()).page, 0);
    // Nothing moves at the start, and the answer says so.
    assert.deepEqual(await run("scroll", { direction: "up" }), {
      scrolled: "up",
      moved: false,
      atStart: true,
      atEnd: false,
    });

    // To an end of the page.
    assert.deepEqual(await run("scroll", { to: "bottom" }), {
      scrolled: "bottom",
      moved: true,
      atStart: false,
      atEnd: true,
    });
    assert.equal((await position()).page, 4000 - height);
    assert.equal((await run("scroll", { to: "bottom" })).moved, false);
    assert.deepEqual(await run("scroll", { direction: "down" }), {
      scrolled: "down",
      moved: false,
      atStart: false,
      atEnd: true,
    });
    assert.equal((await run("scroll", { to: "top" })).atStart, true);
    assert.deepEqual(await position(), { page: 0, box: 0, row: 0 });

    // The area under a point: the box scrolls (smoothly, so its effect comes later),
    // the page does not.
    const inBox = await run("scroll", {
      x: 0.25,
      y: 0.2,
      direction: "down",
      amount: 0.5,
    });
    assert.deepEqual(inBox, {
      scrolled: "down",
      moved: true,
      atStart: false,
      atEnd: false,
    });
    at = await position();
    assert.equal(at.page, 0);
    assert.ok(Math.abs(at.box - height * 0.5) < 12, `box ${at.box}`);
    assert.equal((await run("scroll", { x: 0.25, y: 0.2, to: "bottom" })).atEnd, true);
    at = await position();
    assert.ok(at.box > 1300 && at.page === 0, JSON.stringify(at));
    // At the box's end the wheel moves the page instead: that is what is reported.
    const chained = await run("scroll", {
      x: 0.25,
      y: 0.2,
      direction: "down",
      amount: 0.5,
    });
    assert.equal(chained.moved, true);
    assert.ok((await position()).page > 0);
    await run("scroll", { to: "top" });

    // By element number: inside it, and to its end.
    const snapshot = await run("snapshot");
    const log = numberOf(snapshot, /region "Log"/);
    assert.equal((await run("scroll", { element: log, to: "top" })).atStart, true);
    assert.equal((await position()).box, 0);
    const byElement = await run("scroll", {
      element: log,
      direction: "down",
      amount: 0.3,
    });
    assert.equal(byElement.moved, true);
    assert.ok(Math.abs((await position()).box - height * 0.3) < 12);
    // An element into view says whether that moved anything.
    const last = numberOf(snapshot, /button "Last in box"/);
    assert.deepEqual(await run("scroll", { element: last }), {
      scrolled: last,
      moved: true,
    });
    assert.ok((await position()).box > 1000);
    assert.equal((await run("scroll", { element: last })).moved, false);

    // Sideways.
    const side = await run("scroll", { x: 0.8, y: 0.1, direction: "right", amount: 0.5 });
    assert.deepEqual(side, {
      scrolled: "right",
      moved: true,
      atStart: false,
      atEnd: false,
    });
    assert.ok((await position()).row > 100);

    // What does not go together.
    for (const input of [
      {},
      { amount: 0.5 },
      { direction: "down", to: "top" },
      { x: 0.5, direction: "down" },
      { element: log, x: 0.5, y: 0.5, direction: "down" },
    ])
      await assert.rejects(run("scroll", input), { code: "BROWSER_INPUT_INVALID" });

    // A page that fits: nothing moves, and it is at both ends.
    await run("open", { url: `${base}/short` });
    assert.deepEqual(await run("scroll", { direction: "down" }), {
      scrolled: "down",
      moved: false,
      atStart: true,
      atEnd: true,
    });

    // Inside a frame of another site nothing can be measured: the answer says so
    // rather than claim that nothing moved.
    await run("open", { url: `${base}/framed` });
    const inFrame = await run("scroll", { x: 0.5, y: 0.5, direction: "down" });
    assert.equal(inFrame.scrolled, "down");
    assert.equal("moved" in inFrame, false);
    assert.match(inFrame.note, /frame/);
  },
);
