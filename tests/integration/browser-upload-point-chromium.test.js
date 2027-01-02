import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import { pagesOf } from "../../server/features/browsers/browser-page.js";

// A point (x, y) is a place in what a screenshot shows. On a page zoomed in by a pinch
// that is a part of the layout viewport only: an element number always hit its element
// there, a point did not, and the screenshot itself undid the zoom after it was taken.
// And a click that opens no file dialog says what it hit, so the caller sees when that
// was something else.

const { browser, skip } = await sessionTestBrowser("the session browser point test");

const page = `<!doctype html><html><head><title>Studio</title>
<style>body{margin:0;height:3000px;width:2000px}
button{position:absolute;width:120px;height:40px}
#up{left:520px;top:900px} #publish{left:320px;top:860px} #covered{left:320px;top:1000px}
#notice{position:absolute;left:300px;top:990px;width:200px;height:70px;background:#ccc}</style>
</head><body>
<input type="file" id="file" style="display:none" onchange="document.title = 'got ' + this.files[0].name; this.value = ''">
<button id="up" onclick="document.getElementById('file').click()">Upload thumbnail</button>
<button id="publish" onclick="document.title = 'published'">Publish</button>
<button id="covered" onclick="document.getElementById('file').click()">Covered upload</button>
<div id="notice" role="dialog" aria-label="Cookie notice">We use cookies</div>
</body></html>`;

test(
  "a point is a place in what the screenshot shows, and a refusal says what was hit",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run, process } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
      files: { "thumb.png": "png" },
    });
    await run("open", { url: `${base}/` });
    const tabs = pagesOf(process.cdp);
    const session = await tabs.page((await tabs.currentTab()).targetId);
    const evaluate = async (expression) =>
      (await session.send("Runtime.evaluate", { expression, returnByValue: true })).result
        .value;
    // Where an element's centre lies in the visible part of the page, as fractions:
    // what a caller reads off a screenshot.
    const seenAt = async (id) =>
      JSON.parse(
        await evaluate(`(() => {
          const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
          const v = visualViewport;
          return JSON.stringify({
            x: (r.left + r.width / 2 - v.offsetLeft) / v.width,
            y: (r.top + r.height / 2 - v.offsetTop) / v.height,
          });
        })()`),
      );
    const title = async () => (await run("tabs")).tabs.find((tab) => tab.current).title;
    const becomes = async (wanted) => {
      for (const end = Date.now() + 5000; Date.now() < end;)
        if ((await title()) === wanted) return;
        else await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(await title(), wanted);
    };

    // Scrolled, not zoomed: the point hits, as the element number does.
    await evaluate("scrollTo(300, 800)");
    assert.deepEqual(
      await run("upload", { ...(await seenAt("up")), paths: ["thumb.png"] }),
      {
        files: ["thumb.png"],
        uploads: { running: 0, finished: 0, failed: 0 },
        uploads: { running: 0, finished: 0, failed: 0 },
      },
    );
    await becomes("got thumb.png");

    // Zoomed in by a pinch, the visible part is a part of the layout viewport: a
    // point is a place in that part.
    await evaluate("document.title = 'Studio'");
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    assert.equal(await evaluate("visualViewport.scale"), 2);
    const zoomed = await seenAt("up");
    assert.ok(zoomed.x > 0 && zoomed.x < 1 && zoomed.y > 0 && zoomed.y < 1);
    assert.deepEqual(await run("upload", { ...zoomed, paths: ["thumb.png"] }), {
      files: ["thumb.png"],
      uploads: { running: 0, finished: 0, failed: 0 },
    });
    await becomes("got thumb.png");
    // A screenshot of a zoomed page undoes the zoom (Chromium's capture of a clip
    // does): it does so first, so that the picture shows the page as it then is.
    await evaluate("document.title = 'Studio'");
    const shot = await run("screenshot");
    assert.equal(await evaluate("visualViewport.scale"), 1);
    assert.equal(shot.width, await evaluate("innerWidth"));
    assert.deepEqual(
      await run("upload", { ...(await seenAt("up")), paths: ["thumb.png"] }),
      { files: ["thumb.png"], uploads: { running: 0, finished: 0, failed: 0 } },
    );
    await becomes("got thumb.png");
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    // A click by a point says what it hit.
    const clicked = await run("click", await seenAt("publish"));
    assert.equal(clicked.hit, 'button "Publish"');
    await becomes("published");
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });

    // A point on something that opens no dialog: the refusal names it.
    const refusedPoint = await run("upload", {
      ...(await seenAt("publish")),
      paths: ["thumb.png"],
    }).catch((error) => error);
    assert.equal(refusedPoint.code, "BROWSER_NOT_FILE_INPUT");
    assert.match(refusedPoint.detail, /landed on button "Publish"/);
    assert.match(refusedPoint.detail, /no file dialog/);

    // An element number likewise; and one that something else covers says what the
    // click landed on instead.
    const snapshot = await run("snapshot");
    const publish = numberOf(snapshot, /button "Publish"/);
    const refusedElement = await run("upload", {
      element: publish,
      paths: ["thumb.png"],
    }).catch((error) => error);
    assert.equal(refusedElement.code, "BROWSER_NOT_FILE_INPUT");
    assert.match(refusedElement.detail, /button "Publish"/);
    assert.doesNotMatch(refusedElement.detail, /instead/);
    const covered = numberOf(snapshot, /button "Covered upload"/);
    const refusedCovered = await run("upload", {
      element: covered,
      paths: ["thumb.png"],
    }).catch((error) => error);
    assert.equal(refusedCovered.code, "BROWSER_NOT_FILE_INPUT");
    assert.match(
      refusedCovered.detail,
      /landed on dialog "Cookie notice" instead of button "Covered upload"/,
    );
    const onCovered = await run("click", { element: covered });
    assert.equal(onCovered.clicked, covered);
    assert.equal(onCovered.hit, 'dialog "Cookie notice"');
    // The element itself, hit: its own role and name.
    assert.equal((await run("click", { element: publish })).hit, 'button "Publish"');
  },
);
