import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import { pagesOf } from "../../server/features/browsers/browser-page.js";

// A tab whose page is busy for a while, one whose script never returns and one whose
// renderer crashed: the heavy reads wait for a busy page, the other two are told apart
// from a browser that is gone, and browser_reload brings each back.

const { browser, skip } = await sessionTestBrowser("the session browser tab health test");

const page = `<!doctype html><html><head><title>Uploads</title></head><body>
<h1>Upload queue</h1>
<button onclick="setTimeout(() => { const end = Date.now() + 7000; while (Date.now() < end); document.title = 'Rested'; }, 200)">Busy</button>
<button onclick="setTimeout(() => { for (;;); }, 200)">Hang</button>
</body></html>`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "a busy tab gets time, a hung or crashed one is named and reloaded",
  { skip, timeout: 180000 },
  async (t) => {
    const { base, run, process } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page, "/other": "<title>Other</title><p>Fine</p>" },
    });
    const url = `${base}/`;
    const opened = await run("open", { url });
    let snapshot = await run("snapshot");

    // Busy for seven seconds: the snapshot waits for the page instead of giving up
    // after five.
    await run("click", { element: numberOf(snapshot, /button "Busy"/) });
    await pause(600);
    const started = Date.now();
    snapshot = await run("snapshot");
    assert.ok(Date.now() - started > 3000, "the page was busy during the snapshot");
    assert.match(snapshot.elements, /button "Busy"/);
    assert.equal((await run("tabs")).tabs[0].title, "Rested");

    // A script that never returns: the tab does not answer, the browser does.
    await run("open", { url: `${base}/other`, newTab: true });
    const other = (await run("tabs")).tabs.find((tab) => tab.current).tab;
    await run("tab_select", { tab: opened.tab });
    snapshot = await run("snapshot");
    await run("click", { element: numberOf(snapshot, /button "Hang"/) });
    await pause(600);
    await assert.rejects(run("click", { element: numberOf(snapshot, /button "Busy"/) }), {
      code: "BROWSER_TAB_UNRESPONSIVE",
      status: 504,
    });
    assert.equal(process.running(), true);
    let tabs = (await run("tabs")).tabs;
    assert.deepEqual(
      tabs.map((tab) => [tab.tab, tab.current, tab.state]),
      [
        [opened.tab, true, "unresponsive"],
        [other, false, undefined],
      ],
    );
    // Chromium reloads no page whose script never returns: the tab is replaced by a
    // new one at the same address, which becomes the current tab, and the answer says so.
    const replaced = await run("reload");
    assert.equal(replaced.replaced, true);
    assert.equal(replaced.url, url);
    assert.equal(replaced.title, "Uploads");
    assert.notEqual(replaced.tab, opened.tab);
    assert.match(replaced.note, /did not answer/);
    tabs = (await run("tabs")).tabs;
    assert.deepEqual(
      tabs.map((tab) => [tab.tab, tab.current, tab.state]).sort(),
      [
        [other, false, undefined],
        [replaced.tab, true, undefined],
      ].sort(),
    );
    // Numbers of the tab that is gone are stale; the new one works.
    await assert.rejects(run("click", { element: 1 }), { code: "BROWSER_ELEMENT_STALE" });
    snapshot = await run("snapshot");
    assert.match(snapshot.elements, /button "Hang"/);

    // A crashed renderer is told apart, at once, and reloaded in place.
    const pages = pagesOf(process.cdp);
    const session = await pages.page(replaced.tab);
    session.send("Page.crash").catch(() => {});
    for (const end = Date.now() + 10000; Date.now() < end; await pause(100))
      if ((await run("tabs")).tabs.find((tab) => tab.current).state === "crashed") break;
    const before = Date.now();
    await assert.rejects(run("snapshot"), { code: "BROWSER_TAB_CRASHED", status: 502 });
    await assert.rejects(run("screenshot"), { code: "BROWSER_TAB_CRASHED" });
    assert.ok(Date.now() - before < 3000, "a crashed tab answers at once");
    assert.equal(process.running(), true);
    const reloaded = await run("reload");
    assert.equal(reloaded.tab, replaced.tab);
    assert.equal(reloaded.replaced, undefined);
    assert.equal(reloaded.url, url);
    assert.equal((await run("tabs")).tabs.find((tab) => tab.current).state, undefined);
    snapshot = await run("snapshot");
    assert.match(snapshot.elements, /heading "Upload queue"/);
  },
);
