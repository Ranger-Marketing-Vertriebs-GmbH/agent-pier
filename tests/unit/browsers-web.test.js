// The web side of session browsers (web/features/browsers/): routes, the take-over
// link, refusal and host texts by code only, the status of a browser the owner holds,
// and the session dialog's entries with Project managed browsers.
import test from "node:test";
import assert from "node:assert/strict";
import { readRoute, routePath } from "../../web/app/routes.js";
import { setLanguage } from "../../web/lib/i18n/index.js";
import {
  browserGrantEntries,
  browserStatus,
  hostProblem,
  installOffered,
  keptIds,
  refusalText,
  runLocked,
} from "../../web/features/browsers/browser-view.js";
import { takeoverBrowserId } from "../../web/features/browsers/browser-takeover-href.js";

const read = (address) => readRoute(new URL(address, "http://localhost"));
const id = "b-0123456789ab";

test("browser routes read and write their addresses", () => {
  assert.deepEqual(read("/browsers"), { view: "browsers" });
  assert.deepEqual(read(`/browsers/${id}`), { view: "browsers", browserId: id });
  assert.deepEqual(read(`/browsers/${id}/live`), {
    view: "browsers",
    browserId: id,
    live: true,
  });
  assert.deepEqual(read(`/browsers/${id}/live?take=1`), {
    view: "browsers",
    browserId: id,
    live: true,
    take: true,
  });
  for (const address of ["/browsers", `/browsers/${id}`, `/browsers/${id}/live?take=1`])
    assert.equal(routePath(read(address)), address);
  assert.deepEqual(read("/browsers/not-an-id"), { view: "missing" });
  // A take-over link opened from a session's chat leads back to that chat.
  const back = read(`/browsers/${id}/live?take=1&returnTo=%2Fsessions%2Fs-1%2Fchat`);
  assert.equal(back.returnTo, "/sessions/s-1/chat");
});

test("only a session's take-over link with a browser id is one", () => {
  assert.equal(takeoverBrowserId(`agentpier:browser-takeover/${id}`), id);
  assert.equal(takeoverBrowserId("agentpier:browser-takeover"), null);
  assert.equal(takeoverBrowserId(`agentpier:browser-takeover/${id}x`), null);
  assert.equal(takeoverBrowserId("https://example.com"), null);
  assert.equal(takeoverBrowserId(undefined), null);
});

test("refusals and host problems show by their code, never the server's words", () => {
  setLanguage("en");
  assert.match(
    refusalText({ code: "BROWSER_NAME_TAKEN", message: "raw" }),
    /exists already/,
  );
  assert.equal(
    refusalText({ code: "BROWSER_SOMETHING_NEW", message: "raw" }),
    "The request was refused (BROWSER_SOMETHING_NEW).",
  );
  assert.equal(refusalText({ message: "Network down" }), "Network down");
  assert.match(refusalText({ code: "BROWSER_NO_DISPLAY" }), /Headless/);
  assert.match(refusalText({ code: "BROWSER_PENDING" }), /still running/);
  const noApp = {
    available: false,
    problem: { code: "BROWSER_NO_APP" },
    installing: false,
  };
  assert.match(hostProblem(noApp), /no browser app/);
  assert.equal(installOffered(noApp), true);
  assert.equal(hostProblem({ available: true, problem: null }), "");
  assert.equal(
    installOffered({ available: true, problem: null, installing: false }),
    false,
  );
  assert.match(
    hostProblem({ available: false, problem: { code: "OTHER" } }),
    /cannot start/,
  );
  setLanguage("de");
});

test("a browser the owner holds never shows as free, also without a holder", () => {
  setLanguage("en");
  assert.equal(
    browserStatus({ held: true, holder: null, running: true }).text,
    "Taken over by you",
  );
  assert.equal(
    browserStatus({ held: false, holder: { sessionId: "s", name: "Deploy" } }).text,
    "In use by “Deploy”",
  );
  assert.equal(
    browserStatus({ held: false, holder: null, running: false }).text,
    "Stopped",
  );
  setLanguage("de");
});

test("the session dialog locks project browsers as Project managed", () => {
  setLanguage("en");
  const browsers = [
    { id: "b-000000000001", name: "Shop" },
    { id: "b-000000000002", name: "Docs" },
  ];
  const removed = [];
  const entries = browserGrantEntries(browsers, {
    selected: ["b-000000000001"],
    inherited: [{ id: "b-000000000001", name: "Shop", projectId: "p" }],
    onRemoveExplicit: (one) => removed.push(one),
  });
  assert.equal(entries[0].locked, true);
  assert.deepEqual(entries[0].notes, ["Project managed", "Assigned to this session"]);
  entries[0].action.onClick();
  assert.deepEqual(removed, ["b-000000000001"]);
  assert.equal(entries[1].locked, false);
  assert.deepEqual(entries[1].notes, []);
  const kept = ["b-000000000002"];
  assert.equal(keptIds(kept, browsers), kept);
  assert.deepEqual(keptIds(["b-000000000009", "b-000000000002"], browsers), kept);
  setLanguage("de");
});

test("a request whose key is still running is refused, never silently skipped", async () => {
  const locks = new Set();
  const seen = [];
  let finish;
  const first = runLocked(
    locks,
    "update:b1",
    () => new Promise((resolve) => (finish = resolve)),
    () => seen.push([...locks]),
  );
  let sent = false;
  await assert.rejects(
    runLocked(locks, "update:b1", async () => (sent = true)),
    { code: "BROWSER_PENDING" },
  );
  assert.equal(sent, false);
  // Another key runs meanwhile.
  assert.equal(await runLocked(locks, "update:b2", async () => "other"), "other");
  finish("done");
  assert.equal(await first, "done");
  assert.deepEqual(seen, [["update:b1"], []]);
  assert.equal(await runLocked(locks, "update:b1", async () => "again"), "again");
  await assert.rejects(
    runLocked(locks, "x", async () => {
      throw Object.assign(Error("no"), { code: "BROWSER_BUSY" });
    }),
    { code: "BROWSER_BUSY" },
  );
  assert.equal(locks.size, 0);
});
