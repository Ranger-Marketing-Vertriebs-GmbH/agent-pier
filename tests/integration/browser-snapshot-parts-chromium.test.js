import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";

// A page with more elements than one snapshot lists, as a real site's long table: the
// rest is read in parts by `offset`, and one area alone by `element`.

const { browser, skip } = await sessionTestBrowser("the session browser snapshot test");

const rows = (prefix, count) =>
  Array.from(
    { length: count },
    (_, i) => `<li><a href="#${prefix}${i + 1}">${prefix} ${i + 1}</a></li>`,
  ).join("");
const page = `<!doctype html><html><head><title>Long list</title></head><body>
<h1>Videos</h1>
<ul aria-label="First list">${rows("Video", 200)}</ul>
<section aria-label="Comments"><h2>Comments</h2>
<button onclick="document.querySelector('section').remove()">Remove comments</button><ul>${rows("Comment", 100)}</ul>
<button onclick="this.textContent = 'Replied'">Reply</button></section>
<button>Last</button>
</body></html>`;

test(
  "a long page is read in parts by offset and by element",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
    });
    await run("open", { url: `${base}/` });

    const first = await run("snapshot");
    assert.equal(first.shown, 150);
    assert.equal(first.truncated, true);
    assert.ok(first.total > 380, `total ${first.total}`);
    assert.doesNotMatch(first.note, /scroll/i);
    assert.match(first.note, /^Showing elements 1 to 150 of \d+\./);
    assert.match(first.note, /offset 150/);

    // The next part keeps the absolute numbers, and only they are remembered.
    const second = await run("snapshot", { offset: 150 });
    const lines = second.elements.split("\n");
    assert.match(lines[0], /^151 /);
    assert.equal(second.shown, 150);
    assert.match(second.note, /^Showing elements 151 to 300 of \d+\./);
    assert.match(second.note, /offset 300/);
    await assert.rejects(run("click", { element: 1 }), { code: "BROWSER_ELEMENT_STALE" });
    const link = numberOf(second, /link "Video \d+"/);
    assert.ok(link > 150);
    await run("click", { element: link });

    // Every element is reached by walking the parts.
    let seen = first.shown + second.shown;
    let text = first.elements + second.elements;
    for (let offset = 300, part; offset < first.total; offset += part.shown) {
      part = await run("snapshot", { offset });
      assert.ok(part.shown > 0);
      seen += part.shown;
      text += part.elements;
      if (offset + part.shown >= first.total) assert.equal(part.truncated, false);
    }
    assert.equal(seen, first.total);
    assert.match(text, /link "Comment 100"/);
    assert.match(text, /button "Last"/);

    // Past the end: nothing, and the note says how many there are.
    const past = await run("snapshot", { offset: first.total + 5 });
    assert.equal(past.shown, 0);
    assert.equal(past.elements, "");
    assert.match(past.note, new RegExp(`only ${first.total} elements`));

    // One area alone, numbered from 1, in parts too.
    const all = await run("snapshot", { offset: 400 });
    const area = numberOf(all, /^\d+ region "Comments"/);
    const inside = await run("snapshot", { element: area });
    const insideLines = inside.elements.split("\n");
    assert.match(insideLines[0], /^1 \S+ "Comments"/);
    assert.doesNotMatch(inside.elements, /Video \d/);
    assert.doesNotMatch(inside.elements, /button "Last"/);
    assert.equal(inside.shown, 150);
    assert.ok(
      inside.total > 150 && inside.total < first.total / 2,
      `total ${inside.total}`,
    );
    assert.match(inside.note, /element 1 and offset 150/);
    // The area itself stays number 1 in every part of it.
    const rest = await run("snapshot", { element: 1, offset: 150 });
    assert.match(rest.elements.split("\n")[0], /^151 /);
    assert.equal(rest.truncated, false);
    const reply = numberOf(rest, /button "Reply"/);
    await run("click", { element: reply });
    const again = await run("snapshot", { element: 1, offset: 150 });
    assert.match(again.elements, /button "Replied"/);

    // A number that is not of the last snapshot, and an area the page removed.
    await assert.rejects(run("snapshot", { element: 5 }), {
      code: "BROWSER_ELEMENT_STALE",
    });
    const whole = await run("snapshot", { element: 1 });
    await run("click", { element: numberOf(whole, /button "Remove comments"/) });
    await assert.rejects(run("snapshot", { element: 1 }), {
      code: "BROWSER_ELEMENT_STALE",
    });
  },
);
