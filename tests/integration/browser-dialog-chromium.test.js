import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";

// A page's own dialogs (alert, confirm, prompt, the question before leaving a page)
// stop its script until they are answered. The tools say so instead of taking the
// tab for hung, and browser_dialog answers them.

const { browser, skip } = await sessionTestBrowser("the session browser dialog test");

const page = `<!doctype html><html><head><title>Dialogs</title></head><body>
<button onclick="document.title = 'r:' + confirm('Delete all?')">Ask</button>
<button onclick="document.title = 'p:' + prompt('Your name?', 'nobody')">Name</button>
<button onclick="setTimeout(() => { alert('${"Long ".repeat(200)}'); document.title = 'told'; }, 300)">Soon</button>
<button onclick="window.onbeforeunload = (event) => { event.preventDefault(); return 'x'; }; document.title = 'armed'">Arm</button>
<a href="/next">Leave</a>
<label>Field <input></label>
</body></html>`;

test(
  "a page's dialog is reported, answered, and not taken for a hung tab",
  { skip, timeout: 180000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: {
        "/": page,
        "/next": "<!doctype html><title>Next</title><p>Next page</p>",
      },
    });
    const opened = await run("open", { url: `${base}/` });
    let snapshot = await run("snapshot");
    const button = (name) => numberOf(snapshot, new RegExp(`button "${name}"`));
    const title = async () => (await run("tabs")).tabs[0].title;
    // Refused with the dialog's own code: the tab is not taken for hung, and no call
    // waits for the page first (a wait of 30 s is refused long before it is over).
    const refusedFast = async (promise, label) => {
      const started = Date.now();
      await assert.rejects(promise, { code: "BROWSER_DIALOG_OPEN", status: 409 }, label);
      assert.ok(Date.now() - started < 15000, `${label}: ${Date.now() - started} ms`);
    };
    // Waits until the tab shows a dialog of `kind`, by asking for the tabs.
    const dialogShown = async (kind) => {
      let tab;
      for (const end = Date.now() + 20000; Date.now() < end;) {
        tab = (await run("tabs")).tabs[0];
        if (tab.dialog?.kind === kind) return tab;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail(`no ${kind} dialog: ${JSON.stringify(tab)}`);
    };

    // The click that opens the dialog says so, with what the dialog asks.
    const asked = await run("click", { element: button("Ask") }).catch((error) => error);
    assert.equal(asked.code, "BROWSER_DIALOG_OPEN");
    assert.match(asked.detail, /confirm/);
    assert.match(asked.detail, /"Delete all\?"/);
    const listed = (await run("tabs")).tabs[0];
    assert.deepEqual(
      [listed.state, listed.dialog],
      ["dialog", { kind: "confirm", message: "Delete all?" }],
    );
    for (const [action, input] of [
      ["snapshot", {}],
      ["text", {}],
      ["screenshot", {}],
      ["wait", { timeoutMs: 30000 }],
      ["wait", { text: "Ask", timeoutMs: 30000 }],
      ["type", { text: "x" }],
      ["reload", {}],
    ])
      await refusedFast(run(action, input), action);
    // Nothing replaced the tab.
    assert.equal((await run("tabs")).tabs[0].tab, opened.tab);

    assert.deepEqual(await run("dialog", { accept: false }), {
      dialog: "confirm",
      message: "Delete all?",
      accepted: false,
    });
    assert.equal(await title(), "r:false");
    assert.equal((await run("tabs")).tabs[0].state, undefined);
    await assert.rejects(run("dialog", { accept: true }), {
      code: "BROWSER_INPUT_INVALID",
    });

    // A prompt takes a text.
    await refusedFast(run("click", { element: button("Name") }), "prompt");
    assert.deepEqual(await run("dialog", { accept: true, text: "Ada" }), {
      dialog: "prompt",
      message: "Your name?",
      accepted: true,
    });
    assert.equal(await title(), "p:Ada");

    // A dialog that opens by itself: the next call says so. Its text is bounded.
    await run("click", { element: button("Soon") });
    await dialogShown("alert");
    await refusedFast(run("snapshot"), "alert");
    const told = await run("dialog", { accept: true });
    assert.equal(told.dialog, "alert");
    assert.ok(told.message.length <= 301, `${told.message.length} characters`);
    assert.match(told.message, /^Long Long /);
    assert.equal(await title(), "told");

    // The question before leaving a page: a navigation the caller asked for goes on.
    const arm = async () => {
      snapshot = await run("snapshot");
      await run("click", { element: button("Arm") });
      await run("type", { element: numberOf(snapshot, /textbox "Field"/), text: "x" });
      assert.equal(await title(), "armed");
    };
    await arm();
    assert.equal((await run("open", { url: `${base}/next` })).title, "Next");
    // Back brings the page as it was left, armed or loaded anew.
    assert.equal((await run("back")).moved, true);
    await arm();
    assert.equal((await run("reload")).title, "Dialogs");
    await arm();
    assert.equal((await run("open", { url: `${base}/next` })).title, "Next");
    await run("back");
    await arm();
    assert.equal((await run("forward")).title, "Next");
    await run("back");

    // Leaving by the page's own link asks the session.
    await arm();
    await run("click", { element: numberOf(snapshot, /link "Leave"/) }).catch((error) =>
      assert.equal(error.code, "BROWSER_DIALOG_OPEN"),
    );
    assert.equal((await dialogShown("beforeunload")).state, "dialog");
    assert.equal((await run("dialog", { accept: false })).dialog, "beforeunload");
    assert.equal(await title(), "armed");
    await run("click", { element: numberOf(snapshot, /link "Leave"/) }).catch(() => {});
    await dialogShown("beforeunload");
    await run("dialog", { accept: true });
    assert.equal((await run("wait", { text: "Next page" })).found, true);
  },
);

// A dialog that opens while a button or a key is still down: the call ends with the
// dialog, and the button or key is let go all the same. The page sees what it sees
// from a person: the press, the release and the click, once each.
const held = `<!doctype html><html><head><title>Held</title><style>body{margin:0}
#pad{width:300px;height:120px;background:#ddd}</style></head><body>
<button id="down">Down</button>
<button id="up">Up</button>
<label>Keys <input id="keys"></label>
<div id="pad" role="application" aria-label="Pad"></div>
<script>
window.seen = [];
const note = (what) => { seen.push(what); document.title = seen.join(" "); };
const down = document.getElementById("down");
down.addEventListener("mousedown", () => { note("down"); alert("On mouse down"); });
down.addEventListener("mouseup", () => note("up"));
down.addEventListener("click", () => note("click"));
const up = document.getElementById("up");
up.addEventListener("mousedown", () => note("u-down"));
up.addEventListener("mouseup", () => { note("u-up"); alert("On mouse up"); });
up.addEventListener("click", () => note("u-click"));
const keys = document.getElementById("keys");
keys.addEventListener("keydown", (event) => {
  note("keydown:" + event.key);
  if (event.key === "Enter" || event.key === "x") alert("On key down");
});
keys.addEventListener("keyup", (event) => {
  note("keyup:" + event.key);
  if (event.key === "y") alert("On key up");
});
const pad = document.getElementById("pad");
pad.addEventListener("mousedown", () => { note("pad-down"); alert("On pad down"); });
pad.addEventListener("mouseup", () => note("pad-up"));
</script></body></html>`;

test(
  "a dialog opened by a press leaves no button or key held",
  { skip, timeout: 180000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": held },
    });
    await run("open", { url: `${base}/` });
    const snapshot = await run("snapshot");
    const title = async () => (await run("tabs")).tabs[0].title;
    // Everything the page has seen so far, in order: nothing missing, nothing twice.
    const expected = [];
    const sees = async (...more) => {
      expected.push(...more);
      const wanted = expected.join(" ");
      let now;
      for (const end = Date.now() + 5000; Date.now() < end;) {
        now = await title();
        if (now === wanted) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(now, wanted);
    };
    const opens = async (action, input, message) => {
      const error = await run(action, input).catch((thrown) => thrown);
      assert.equal(
        error.code,
        "BROWSER_DIALOG_OPEN",
        `${action}: ${JSON.stringify(error)}`,
      );
      assert.match(error.detail, new RegExp(JSON.stringify(message)));
      assert.equal((await run("dialog", { accept: true })).message, message);
    };
    const button = (name) => numberOf(snapshot, new RegExp(`button "${name}"`));
    const field = numberOf(snapshot, /textbox "Keys"/);

    // The press opens it: the release follows the dialog.
    await opens("click", { element: button("Down") }, "On mouse down");
    await sees("down", "up", "click");
    // The release opens it: it reached the page, and is not sent a second time.
    await opens("click", { element: button("Up") }, "On mouse up");
    await sees("u-down", "u-up", "u-click");

    assert.deepEqual(await run("type", { element: field, text: "a" }), { typed: 1 });
    await opens("key", { key: "x" }, "On key down");
    await sees("keydown:x", "keyup:x");
    await opens("key", { key: "y" }, "On key up");
    await sees("keydown:y", "keyup:y");
    await opens("type", { element: field, text: "b", submit: true }, "On key down");
    await sees("keydown:Enter", "keyup:Enter");

    // A key refused because a dialog is already open was never pressed: no release
    // of it reaches the page later.
    const opening = await run("key", { key: "x" }).catch((error) => error);
    assert.equal(opening.code, "BROWSER_DIALOG_OPEN");
    const refused = await run("key", { key: "Tab" }).catch((error) => error);
    assert.equal(refused.code, "BROWSER_DIALOG_OPEN");
    await run("dialog", { accept: true });
    await sees("keydown:x", "keyup:x");

    // A drag whose press opens a dialog lets the button go as well.
    await opens(
      "drag",
      { element: numberOf(snapshot, /application "Pad"/), dx: 0.05, dy: 0 },
      "On pad down",
    );
    await sees("pad-down", "pad-up");
    // Nothing is held any more, and nothing came late: the next key is one key.
    await run("click", { element: field });
    await run("key", { key: "ArrowLeft" });
    await sees("keydown:ArrowLeft", "keyup:ArrowLeft");
  },
);
