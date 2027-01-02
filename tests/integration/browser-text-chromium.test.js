import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";

// browser_text reads what a page shows as text, without a snapshot: the rendered text
// only, in bounded parts, or the places where a text occurs.

const { browser, skip } = await sessionTestBrowser("the session browser text test");

const long = Array.from({ length: 700 }, (_, i) => `Zeile ${i + 1} größer`).join(" ");
const page = `<!doctype html><html><head><title>Article</title>
<style>.gone{display:none}.unseen{visibility:hidden}</style></head><body>
<h1>Quarterly   report</h1>
<p id="intro">Revenue rose by
  twelve percent.</p>
<p class="gone">Hidden draft figure 777</p>
<p class="unseen">Invisible note 888</p>
<label>Password <input type="password" id="secret" value="hunter2-secret"></label>
<label>Notes <textarea id="notes">Remember the Milk</textarea></label>
<section aria-label="Details"><h2>Details</h2><p>Revenue by region: north, south.</p>
<p>REVENUE again in capitals.</p></section>
<iframe srcdoc="<p>Framed words 999</p>"></iframe>
<article aria-label="Long">${long}</article>
</body></html>`;

test(
  "browser_text reads rendered text in parts and finds text",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
    });
    await run("open", { url: `${base}/` });
    const first = await run("text");
    assert.ok(Buffer.byteLength(first.text) <= 8000);
    assert.equal(first.truncated, true);
    assert.equal(first.shown, first.text.length);
    assert.ok(first.total > 10000, `total ${first.total}`);
    assert.match(first.text, /Quarterly report|Quarterly {3}report/);
    assert.match(first.text, /Revenue rose by twelve percent\./);
    // Nothing hidden, nothing of a frame, and never what a password field holds.
    assert.doesNotMatch(first.text, /777|888|999|hunter2/);
    assert.match(first.note, new RegExp(`offset ${first.shown}`));

    // The parts join to the whole text, cut between characters.
    let whole = first.text;
    for (let part = first; part.truncated;) {
      part = await run("text", { offset: whole.length });
      assert.ok(Buffer.byteLength(part.text) <= 8000);
      whole += part.text;
    }
    assert.equal(whole.length, first.total);
    assert.match(whole, /Zeile 700 größer/);
    assert.doesNotMatch(whole, /777|888|999|hunter2/);
    assert.doesNotMatch(whole, /\uFFFD/);
    const past = await run("text", { offset: first.total + 10 });
    assert.deepEqual([past.text, past.shown, past.truncated], ["", 0, false]);

    // Where a text occurs: whitespace collapsed, case ignored, a few snippets.
    const found = await run("text", { contains: "revenue   ROSE by twelve" });
    assert.equal(found.found, true);
    assert.equal(found.count, 1);
    assert.match(found.matches[0], /Revenue rose by twelve percent\./);
    const several = await run("text", { contains: "revenue" });
    assert.equal(several.count, 3);
    assert.equal(several.matches.length, 3);
    const many = await run("text", { contains: "Zeile" });
    assert.equal(many.count, 700);
    assert.equal(many.matches.length, 5);
    for (const snippet of many.matches) assert.ok(snippet.length <= 170, snippet);
    for (const hidden of [
      "draft figure 777",
      "Invisible note",
      "Framed words",
      "hunter2",
    ])
      assert.deepEqual(await run("text", { contains: hidden }), {
        found: false,
        count: 0,
        matches: [],
      });

    // One element alone.
    const snapshot = await run("snapshot");
    const details = numberOf(snapshot, /region "Details"/);
    const inside = await run("text", { element: details });
    assert.match(inside.text, /^Details\s+Revenue by region: north, south\./);
    assert.doesNotMatch(inside.text, /Quarterly|Zeile/);
    assert.equal(inside.truncated, false);
    assert.equal((await run("text", { element: details, contains: "revenue" })).count, 2);
    // A field's own text is its value; a password field's is never told.
    const notes = numberOf(snapshot, /textbox "Notes"/);
    assert.equal((await run("text", { element: notes })).text, "Remember the Milk");
    const secret = numberOf(snapshot, /textbox "Password"/);
    assert.deepEqual(await run("text", { element: secret }), {
      text: "",
      total: 0,
      shown: 0,
      truncated: false,
    });
    assert.equal(
      (await run("text", { element: secret, contains: "hunter2" })).found,
      false,
    );

    await assert.rejects(run("text", { element: 9999 }), {
      code: "BROWSER_ELEMENT_STALE",
    });
    await assert.rejects(run("text", { contains: "revenue", offset: 5 }), {
      code: "BROWSER_INPUT_INVALID",
    });
  },
);
