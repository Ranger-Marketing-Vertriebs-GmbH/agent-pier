import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import { ACTION_LIMITS } from "../../server/features/browsers/browser-actions.js";
import { TEXT_LIMITS } from "../../server/features/browsers/browser-text.js";
import { WAIT_RULES } from "../../server/features/browsers/browser-wait.js";

// Pages built from web components keep their content in shadow roots. The text tools
// read open shadow roots where the page shows them, in the order it shows them, with
// the light DOM a slot takes in at the slot's place and only once. Closed shadow
// roots stay out.

const { browser, skip } = await sessionTestBrowser("the session browser shadow test");

const page = `<!doctype html><html><head><title>Studio</title><style>body{margin:0}</style></head><body>
<h1>Before components</h1>
<studio-card id="card"><span slot="title">Slotted title</span><p>Slotted body</p><em slot="unused">Never shown</em></studio-card>
<studio-closed></studio-closed>
<p>After components</p>
<div style="display:contents">Contents words</div>
<studio-bare>Bare <b>light</b></studio-bare>
<script>
customElements.define("studio-inner", class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" }).innerHTML =
      '<div><button id="save">Save draft</button></div><span style="display:none">Inner hidden</span><div>Changes saved</div>';
  }
});
customElements.define("studio-card", class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" }).innerHTML =
      '<section aria-label="Card"><h2><slot name="title">Fallback title</slot></h2>' +
      '<div>Card text</div><slot></slot><div><slot name="missing">Fallback shown</slot></div>' +
      '<studio-inner></studio-inner></section>';
  }
});
customElements.define("studio-bare", class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" }).innerHTML =
      "<style>:host{display:contents}</style>Host words <slot></slot>";
  }
});
customElements.define("studio-closed", class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "closed" }).innerHTML = "<p>Closed words</p>";
  }
});
</script></body></html>`;

test(
  "text and wait read open shadow roots and slots as the page shows them",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
    });
    await run("open", { url: `${base}/` });
    const flat = (text) => text.replace(/\s+/g, " ").trim();

    // The page's text: in the order shown, slotted content at its slot and once.
    const whole = flat((await run("text")).text);
    assert.equal(
      whole,
      "Before components Slotted title Card text Slotted body Fallback shown Save draft Changes saved After components Contents words Host words Bare light",
    );
    for (const [text, count] of [
      ["Card text", 1],
      ["Slotted title", 1],
      ["Slotted body", 1],
      ["Changes saved", 1],
      ["Contents words", 1],
      ["Host words Bare light", 1],
      ["Never shown", 0],
      ["Fallback title", 0],
      ["Inner hidden", 0],
      ["Closed words", 0],
    ]) {
      const found = await run("text", { contains: text });
      assert.deepEqual([found.found, found.count], [count > 0, count], text);
      const waited = await run("wait", { text, timeoutMs: 300 });
      assert.equal(waited.found, count > 0, `wait ${text}`);
      if (count)
        assert.deepEqual([waited.inViewport, waited.snippet], [true, text], text);
    }
    // Text that runs across a component's parts.
    assert.equal((await run("wait", { text: "Card text Slotted body" })).found, true);
    assert.deepEqual(
      await run("wait", { text: "Changes saved", gone: true, timeoutMs: 300 }),
      {
        gone: false,
        found: true,
        inViewport: true,
        snippet: "Changes saved",
      },
    );

    // One element: the snapshot lists what is inside a component, and the element's
    // text and a wait inside it see the same.
    const snapshot = await run("snapshot");
    const card = numberOf(snapshot, /region "Card"/);
    const inside = await run("snapshot", { element: card });
    assert.match(inside.elements, /button "Save draft"/);
    assert.match(inside.elements, /Slotted title/);
    // That snapshot numbered anew: the element itself is number 1 now.
    const card1 = 1;
    assert.equal(
      flat((await run("text", { element: card1 })).text),
      "Slotted title Card text Slotted body Fallback shown Save draft Changes saved",
    );
    assert.equal((await run("wait", { element: card1, text: "Save draft" })).found, true);
    assert.deepEqual(
      await run("wait", { element: card1, text: "After components", timeoutMs: 300 }),
      { found: false },
    );

    // A click inside a shadow root says what it landed on.
    const save = numberOf(inside, /button "Save draft"/);
    assert.equal((await run("click", { element: save })).hit, 'button "Save draft"');
  },
);

test(
  "a page with more components than are read says so, and is not guessed at",
  { skip, timeout: 120000 },
  async (t) => {
    const flat = { hosts: 1, depth: 40 };
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
      limits: {
        ...ACTION_LIMITS,
        text: { ...TEXT_LIMITS, flat },
        wait: { locate: { ...WAIT_RULES.locate, flat } },
      },
    });
    await run("open", { url: `${base}/` });
    const whole = await run("text");
    assert.match(whole.text, /Card text/);
    assert.doesNotMatch(whole.text, /Save draft/);
    assert.match(whole.note, /web components/);
    assert.match((await run("text", { contains: "Save draft" })).note, /web components/);
    // What was read is found; what may lie in the rest is not called hidden or gone.
    assert.equal((await run("wait", { text: "Card text" })).found, true);
    assert.deepEqual(await run("wait", { text: "Save draft", timeoutMs: 300 }), {
      found: false,
      unjudged: true,
    });
    assert.equal(
      (await run("wait", { text: "Save draft", gone: true, timeoutMs: 300 })).gone,
      false,
    );
  },
);
