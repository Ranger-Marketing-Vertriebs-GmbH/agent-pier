import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import WebSocket from "ws";
import { applicationFixture } from "../helpers/application.js";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { connect, issue } from "../helpers/session-mcp.js";
import { detectBrowser } from "../../server/features/assistants/browser-detection.js";
import { browserNote } from "../../server/features/browsers/browser-notes.js";

// A coding session's browser end to end on a real Chromium-based browser: the owner
// creates a browser and assigns it over HTTP, the session drives a local page through
// its MCP bridge (session-stdio.js), the owner takes the browser over in the live view
// and hands it back, and the session uploads a file from its working folder. Only the
// chat delivery (the session's prompt) is stubbed. Required under CI, like the
// assistant browser contracts; skipped locally without a browser app.
function testBrowser() {
  const named = process.env.AGENTPIER_TEST_BROWSER_PATH;
  const browser = named
    ? { available: fs.existsSync(named), name: "Test", executablePath: named }
    : detectBrowser();
  if (process.env.CI && !browser.available)
    throw Error(
      "No Chromium-based browser for the session browser contract: install one or set AGENTPIER_TEST_BROWSER_PATH.",
    );
  return browser;
}
const browser = testBrowser();
const waitMs = contractTimeout(20000);

const page = `<!doctype html>
<html><head><title>Studio</title></head><body>
<h1>Upload video</h1>
<label>Video title <input type="text" id="title"></label>
<button onclick="document.getElementById('out').textContent = 'Saved ' + document.getElementById('title').value">Save</button>
<p id="out">Not saved</p>
<label>Thumbnail <input type="file" id="file" onchange="document.getElementById('name').textContent = 'File ' + this.files[0].name"></label>
<p id="name">No file</p>
</body></html>`;

const numberOf = (snapshot, pattern) => {
  const found = snapshot.elements.split("\n").find((line) => pattern.test(line));
  assert.ok(found, `${pattern} in\n${snapshot.elements}`);
  return Number(found.split(" ")[0]);
};

async function waitFor(check, what) {
  const end = Date.now() + waitMs;
  while (!check()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// The owner's live view socket: its state messages, and a bounded wait for one.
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
    const timer = setTimeout(() => reject(Error("the live view did not open")), waitMs);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      reject(Error(`refused with ${res.statusCode}`));
    });
  });
  // Only messages after the `from`th count, so a wait never matches an earlier state.
  const until = (match, what, from = 0) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const found = messages.slice(from).find(match);
        if (!found) return;
        waiters.delete(check);
        clearTimeout(timer);
        resolve(found);
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(Error(`no ${what}: ${JSON.stringify(messages.at(-1))}`));
      }, waitMs);
      waiters.add(check);
      check();
    });
  return {
    until,
    seen: () => messages.length,
    send: (command) => ws.send(JSON.stringify(command)),
  };
}

test(
  "a session drives its assigned browser, yields to the owner's takeover and uploads from its folder",
  {
    skip: !browser.available && "no Chromium-based browser",
    timeout: contractTimeout(180000),
  },
  async (t) => {
    const server = http.createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(page);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}/studio`;

    // Never a window on the owner's display: the browser runs headless.
    const f = await applicationFixture(t, {
      sessionBrowsers: {
        detect: async () => ({
          name: "Test",
          executablePath: browser.executablePath,
          visible: { available: false, reason: "noDisplay" },
          managed: false,
        }),
      },
    });
    t.after(() => f.application.browserProcesses.stopAll());
    const sent = [];
    f.application.chatDelivery.send = async (id, body) => {
      sent.push({ id, ...body });
      return { delivered: true };
    };
    fs.writeFileSync(path.join(f.project, "thumbnail.txt"), "frame");

    // The owner creates the browser and assigns it to the session.
    const created = await f.request("/api/browsers", {
      method: "POST",
      body: { name: "Studio", headless: true, allowPrivateNetwork: true },
    });
    assert.equal(created.status, 201, await created.clone().text());
    const { id } = (await created.json()).browser;
    const issued = await issue(f, { session: { name: "Publish the video" } });
    const assigned = await f.request(`/api/sessions/${issued.session.id}/browsers`, {
      method: "PUT",
      body: { browserIds: [id] },
    });
    assert.equal(assigned.status, 200, await assigned.clone().text());

    const client = await connect(t, f, issued);
    const call = (name, args = {}) =>
      client.callTool({ name, arguments: { browser: "Studio", ...args } });
    const ok = async (name, args) => {
      const result = await call(name, args);
      assert.equal(
        result.isError,
        undefined,
        `${name}: ${JSON.stringify(result.content)}`,
      );
      return result.structuredContent;
    };

    const opened = await ok("browser_open", { url });
    assert.equal(opened.title, "Studio");
    let snapshot = await ok("browser_snapshot");
    assert.equal(snapshot.title, "Studio");
    const title = numberOf(snapshot, /textbox "Video title"/);
    const save = numberOf(snapshot, /button "Save"/);
    await ok("browser_type", { element: title, text: "Launch day" });
    await ok("browser_click", { element: save });
    assert.equal(
      (await ok("browser_wait", { text: "Saved Launch day", timeoutMs: 10000 })).found,
      true,
    );

    // The owner takes over: the session is refused and told; the hand-back tells it
    // the browser is available again.
    const view = await ownerView(t, f, id);
    await view.until(
      (m) => m.type === "state" && m.state.targetId && m.state.holder,
      "the live state with the session holding the browser",
    );
    view.send({ type: "take" });
    await view.until((m) => m.type === "state" && m.state.control?.mine, "the take");
    const held = await call("browser_snapshot");
    assert.equal(held.isError, true);
    assert.equal(JSON.parse(held.content[0].text).code, "BROWSER_HELD");
    await waitFor(() => sent.length === 1, "the taken note");
    assert.equal(sent[0].id, issued.session.id);
    assert.equal(sent[0].text, browserNote("taken", "Studio"));
    const taken = view.seen();
    view.send({ type: "handBack" });
    await view.until(
      (m) => m.type === "state" && m.state.control && !m.state.control.held,
      "the hand-back",
      taken,
    );
    await waitFor(() => sent.length === 2, "the returned note");
    assert.equal(sent[1].text, browserNote("returned", "Studio"));

    // The session continues and uploads a file from its working folder.
    snapshot = await ok("browser_snapshot");
    const thumbnail = numberOf(snapshot, /button "Thumbnail"/);
    assert.deepEqual(
      await ok("browser_upload", { element: thumbnail, paths: ["thumbnail.txt"] }),
      { files: ["thumbnail.txt"] },
    );
    assert.equal(
      (await ok("browser_wait", { text: "File thumbnail.txt", timeoutMs: 10000 })).found,
      true,
    );
  },
);
