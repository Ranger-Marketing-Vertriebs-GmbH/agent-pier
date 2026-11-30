import test from "node:test";
import assert from "node:assert/strict";
import { BrowserLease } from "../../server/features/browsers/browser-lease.js";
import {
  browserNote,
  sendBrowserNote,
} from "../../server/features/browsers/browser-notes.js";

function make(extra = {}) {
  let t = 1000;
  const notes = [];
  const lease = new BrowserLease({
    now: () => t,
    leaseMs: 5 * 60_000,
    onNote: (note) => notes.push(note),
    ...extra,
  });
  return { lease, notes, advance: (ms) => (t += ms) };
}
const fails = (fn, code) =>
  assert.throws(fn, (error) => error.code === code && error instanceof Error);

test("a second session gets BROWSER_BUSY while the lease runs", () => {
  const { lease, advance } = make();
  lease.acquire("b1", "s1");
  advance(60_000);
  assert.throws(
    () => lease.acquire("b1", "s2"),
    (error) => error.code === "BROWSER_BUSY" && error.retryAfterMs === 4 * 60_000,
  );
  assert.equal(lease.holder("b1"), "s1");
});

test("a second session succeeds after leaseMs", () => {
  const { lease, advance } = make();
  lease.acquire("b1", "s1");
  advance(5 * 60_000);
  assert.equal(lease.holder("b1"), null);
  lease.acquire("b1", "s2");
  assert.equal(lease.holder("b1"), "s2");
});

test("the holder extends its own lease", () => {
  const { lease, advance } = make();
  lease.acquire("b1", "s1");
  advance(4 * 60_000);
  lease.acquire("b1", "s1");
  advance(4 * 60_000);
  assert.equal(lease.holder("b1"), "s1");
  fails(() => lease.acquire("b1", "s2"), "BROWSER_BUSY");
});

test("owner hold refuses every session with BROWSER_HELD", () => {
  const { lease } = make();
  lease.acquire("b1", "s1");
  lease.ownerTake("b1");
  fails(() => lease.acquire("b1", "s1"), "BROWSER_HELD");
  fails(() => lease.acquire("b1", "s2"), "BROWSER_HELD");
  assert.equal(lease.holder("b1"), null);
  lease.ownerHandBack("b1");
  lease.acquire("b1", "s2");
  assert.equal(lease.holder("b1"), "s2");
});

test("ownerTake and ownerHandBack note the holder and requesters once each", () => {
  const { lease, notes } = make();
  lease.acquire("b1", "s1");
  lease.request("b1", "s2", "needs login");
  lease.request("b1", "s1", "again");
  lease.request("b1", "s2", "twice");
  assert.deepEqual(
    lease.requests("b1").map((r) => [r.sessionId, r.reason]),
    [
      ["s2", "twice"],
      ["s1", "again"],
    ].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );
  lease.ownerTake("b1");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, "taken");
  assert.equal(notes[0].browserId, "b1");
  assert.deepEqual([...notes[0].sessionIds].sort(), ["s1", "s2"]);
  lease.ownerHandBack("b1");
  assert.equal(notes.length, 2);
  assert.equal(notes[1].kind, "returned");
  assert.deepEqual([...notes[1].sessionIds].sort(), ["s1", "s2"]);
  lease.ownerHandBack("b1");
  assert.equal(notes.length, 2);
});

test("dismiss clears requests; a throwing onNote keeps the lease state", () => {
  const { lease } = make({
    onNote: () => {
      throw new Error("boom");
    },
  });
  lease.request("b1", "s2", "x");
  lease.dismiss("b1");
  assert.deepEqual(lease.requests("b1"), []);
  lease.acquire("b1", "s1");
  lease.ownerTake("b1");
  fails(() => lease.acquire("b1", "s2"), "BROWSER_HELD");
  lease.ownerHandBack("b1");
  lease.acquire("b1", "s2");
});

test("releaseSession frees the browser at once", () => {
  const { lease } = make();
  lease.acquire("b1", "s1");
  lease.acquire("b2", "s1");
  lease.acquire("b3", "s3");
  lease.release("b3", "other");
  assert.equal(lease.holder("b3"), "s3");
  lease.releaseSession("s1");
  assert.equal(lease.holder("b1"), null);
  assert.equal(lease.holder("b2"), null);
  assert.equal(lease.holder("b3"), "s3");
  lease.acquire("b1", "s2");
});

test("browserNote returns the exact strings", () => {
  assert.equal(
    browserNote("taken", "Work"),
    '[AgentPier] The owner took over the browser "Work". Browser calls are refused until it is handed back; you will be told.',
  );
  assert.equal(
    browserNote("returned", "Work"),
    '[AgentPier] The browser "Work" is available again. Continue your browser task.',
  );
});

test("sendBrowserNote delivers to running sessions only", async () => {
  const sent = [];
  const services = {
    sessions: {
      get: async (id) => {
        if (id === "gone") throw new Error("missing");
        return { id, status: id === "idle" ? "stopped" : "running", tool: "claude" };
      },
    },
    chatDelivery: { send: async (id, body) => sent.push([id, body]) },
  };
  const browser = { id: "b1", name: "Work" };
  await sendBrowserNote(services, "s1", "taken", browser, 5);
  await sendBrowserNote(services, "idle", "taken", browser, 5);
  await sendBrowserNote(services, "gone", "taken", browser, 5);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "s1");
  assert.equal(sent[0][1].text, browserNote("taken", "Work"));
  assert.equal(sent[0][1].submit, true);
  assert.match(sent[0][1].deliveryId, /^[0-9a-f-]{36}$/);
});

test("held says whether the owner holds; onChange hears every change of the holder", () => {
  const changes = [];
  const { lease, advance } = make({ onChange: (id) => changes.push(id) });
  assert.equal(lease.held("b1"), false);
  lease.acquire("b1", "s1");
  lease.acquire("b1", "s1");
  lease.request("b1", "s2", "why");
  lease.ownerTake("b1");
  assert.equal(lease.held("b1"), true);
  lease.ownerHandBack("b1");
  assert.equal(lease.held("b1"), false);
  lease.request("b1", "s2", "again");
  lease.dismiss("b1");
  lease.acquire("b1", "s1");
  lease.release("b1", "s1");
  lease.release("b1", "s1");
  lease.acquire("b2", "s1");
  lease.releaseSession("s1");
  // A stopped session that held nothing is still announced (its lists changed).
  lease.releaseSession("s9");
  advance(1);
  assert.deepEqual(changes, [
    "b1",
    "b1",
    "b1",
    "b1",
    "b1",
    "b1",
    "b1",
    "b1",
    "b2",
    "b2",
    null,
  ]);
  // A throwing listener never breaks the state.
  const quiet = make({
    onChange: () => {
      throw Error("boom");
    },
  }).lease;
  quiet.acquire("b1", "s1");
  assert.equal(quiet.holder("b1"), "s1");
});

test("a holder extending its lease is no change; a new holder and an expired one are", () => {
  const changes = [];
  const { lease, advance } = make({ onChange: (id) => changes.push(id) });
  lease.acquire("b1", "s1");
  advance(60_000);
  lease.acquire("b1", "s1");
  lease.acquire("b1", "s1");
  assert.deepEqual(changes, ["b1"]);
  // The extension still counts: the lease runs from the last call.
  assert.equal(lease.until("b1"), 1000 + 60_000 + 5 * 60_000);
  advance(5 * 60_000);
  assert.equal(lease.holder("b1"), null);
  assert.equal(lease.until("b1"), null);
  lease.acquire("b1", "s1");
  assert.deepEqual(changes, ["b1", "b1"]);
});
