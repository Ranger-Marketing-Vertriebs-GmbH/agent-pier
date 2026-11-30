import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { applicationFixture } from "../helpers/application.js";
import { fakeChromium, fakePages } from "../helpers/fake-chromium-pipe.js";
import { connect, issue } from "../helpers/session-mcp.js";
import { signedInUser, upgradeStatus } from "../helpers/users.js";
import { browserNote } from "../../server/features/browsers/browser-notes.js";

// The owner's live view of a session browser over /api/browsers/:id/stream, on an
// application whose session browsers run as fake Chromium processes; only the chat
// delivery (the session's prompt) is stubbed.
const timeout = 60000;
const executablePath = "/Applications/Fake Chromium.app/Contents/MacOS/Fake Chromium";

async function browsersApp(t) {
  const pages = fakePages({ title: "Shop" });
  const fake = fakeChromium({ answer: pages.answer });
  const f = await applicationFixture(t, {
    sessionBrowsers: {
      detect: async () => ({
        name: "Fake Chromium",
        executablePath,
        visible: { available: true },
      }),
      process: {
        spawn: fake.spawn,
        kill: fake.kill,
        commandOf: async () => "",
        graceMs: 50,
        keeper: () => ({ start: async () => {}, close() {} }),
      },
    },
  });
  const sent = [];
  f.application.chatDelivery.send = async (id, body) => {
    sent.push({ id, ...body });
    return { delivered: true };
  };
  return { f, fake, pages, sent };
}

// The owner's socket: its state messages, and a wait for one that matches.
async function ownerView(t, f, id) {
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/api/browsers/${id}/stream`, {
    origin: f.url,
    headers: { cookie: f.cookie },
  });
  t.after(() => ws.terminate());
  const messages = [];
  const waiters = new Set();
  ws.on("message", (data, binary) => {
    if (binary) return;
    messages.push(JSON.parse(String(data)));
    for (const waiter of [...waiters]) waiter();
  });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("unexpected-response", (_req, res) =>
      reject(Error(`refused with ${res.statusCode}`)),
    );
  });
  const until = (match, what) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const found = messages.find(match);
        if (!found) return;
        waiters.delete(check);
        clearTimeout(timer);
        resolve(found);
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(Error(`no ${what}: ${JSON.stringify(messages.at(-1))}`));
      }, 10000);
      waiters.add(check);
      check();
    });
  const send = (command) => ws.send(JSON.stringify(command));
  return { ws, messages, until, send };
}

test(
  "the owner's take refuses the session with BROWSER_HELD and sends the taken note; hand-back sends the returned note",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const { browserStore: store, sessionBrowserGrants: grants } = a.f.application;
    const browser = store.create({ name: "Shop" });
    const issued = await issue(a.f, { session: { name: "Fix the login" } });
    const client = await connect(t, a.f, issued);
    grants.set(issued.session, { browserIds: [browser.id] });
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    const first = await call("browser_snapshot", { browser: "Shop" });
    assert.equal(first.isError, undefined, JSON.stringify(first.content));

    const view = await ownerView(t, a.f, browser.id);
    const live = await view.until(
      (m) => m.type === "state" && m.state.targetId === "T1",
      "state with the tab",
    );
    assert.deepEqual(live.state.holder, {
      sessionId: issued.session.id,
      name: "Fix the login",
    });
    assert.deepEqual(live.state.control, { held: false, mine: false });

    view.send({ type: "take" });
    await view.until((m) => m.type === "state" && m.state.control.mine, "the take");
    const refused = await call("browser_snapshot", { browser: "Shop" });
    assert.equal(refused.isError, true);
    assert.equal(JSON.parse(refused.content[0].text).code, "BROWSER_HELD");
    await waitFor(() => a.sent.length === 1, "the taken note");
    assert.equal(a.sent[0].id, issued.session.id);
    assert.equal(a.sent[0].text, browserNote("taken", "Shop"));
    assert.equal(a.sent[0].submit, true);

    // The owner's typing reaches the shown tab over the pipe.
    view.send({ type: "text", text: "hello" });
    await waitFor(
      () => a.pages.state.inputs.some((input) => input.method === "Input.insertText"),
      "the owner's text",
    );

    view.send({ type: "handBack" });
    await view.until(
      (m) => m.type === "state" && !m.state.control.held && m.state.targetId,
      "the hand-back",
    );
    await waitFor(() => a.sent.length === 2, "the returned note");
    assert.equal(a.sent[1].text, browserNote("returned", "Shop"));
    const again = await call("browser_snapshot", { browser: "Shop" });
    assert.equal(again.isError, undefined, JSON.stringify(again.content));
  },
);

test(
  "a session browser stream path refuses a restricted user",
  { timeout },
  async (t) => {
    const a = await browsersApp(t);
    const browser = a.f.application.browserStore.create({ name: "Shop" });
    const { cookie } = await signedInUser(a.f);
    // Like every owner-only socket, a user's refusal looks like an unknown path.
    assert.equal(
      await upgradeStatus(a.f, `/api/browsers/${browser.id}/stream`, cookie),
      404,
    );
    // The owner is admitted; a browser that is not running says so.
    const view = await ownerView(t, a.f, browser.id);
    const stopped = await view.until(
      (m) => m.type === "state" && m.state.status === "stopped",
      "a stopped state",
    );
    assert.equal(stopped.state.holder, null);
  },
);

async function waitFor(check, what) {
  const end = Date.now() + 10000;
  while (!check()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
