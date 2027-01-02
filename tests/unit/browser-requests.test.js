import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { TabRequests } from "../../server/features/browsers/browser-requests.js";

// The guard's sessions: G1 is tab T1's page, G2 a frame in it, G9 another tab's page.
const tabOf = (session) => ({ G1: "T1", G2: "T1", G9: "T9" })[session] ?? null;
function tracker(limits) {
  const pipe = new EventEmitter();
  let clock = 1000;
  const requests = new TabRequests(pipe, tabOf, {
    now: () => clock,
    ...(limits && { limits }),
  });
  const send = (method, params, session) => pipe.emit("event", method, params, session);
  return {
    pipe,
    requests,
    tick: (ms) => (clock += ms),
    start: (id, session = "G1", extra = {}) =>
      send(
        "Network.requestWillBeSent",
        {
          requestId: id,
          type: extra.type ?? "Fetch",
          request: { hasPostData: !!extra.body },
        },
        session,
      ),
    answer: (id, status, session = "G1", mimeType = "text/html") =>
      send(
        "Network.responseReceived",
        { requestId: id, response: { status, mimeType } },
        session,
      ),
    finish: (id, session = "G1") =>
      send("Network.loadingFinished", { requestId: id }, session),
    fail: (id, session = "G1") =>
      send("Network.loadingFailed", { requestId: id }, session),
    send,
  };
}

test("counts the requests a tab has running, its frames included", () => {
  const t = tracker();
  t.tick(700);
  // Nothing ever ran: quiet since the tracker began.
  assert.deepEqual(t.requests.pending("T1"), { running: 0, ignored: 0, quietMs: 700 });
  t.start("a");
  t.start("b", "G2");
  t.start("z", "G9");
  // A session the guard does not hold is nobody's tab.
  t.start("x", "other");
  assert.deepEqual(t.requests.pending("T1"), { running: 2, ignored: 0, quietMs: 0 });
  assert.equal(t.requests.pending("T9").running, 1);
  t.tick(100);
  t.finish("a");
  t.tick(50);
  // A redirect is the same request; a request ends in whatever session reports it.
  t.start("b", "G2");
  t.fail("b", "G1");
  t.tick(300);
  assert.deepEqual(t.requests.pending("T1"), { running: 0, ignored: 0, quietMs: 300 });
  assert.equal(t.requests.pending("T9").running, 1);
});

test("streams and long requests do not count as running", () => {
  const t = tracker({ longMs: 10000, perTab: 2000 });
  t.start("events", "G1", { type: "EventSource" });
  t.start("typed", "G1");
  t.answer("typed", 200, "G1", "text/event-stream; charset=utf-8");
  t.start("poll");
  t.tick(600);
  assert.deepEqual(t.requests.pending("T1"), { running: 1, ignored: 2, quietMs: 0 });
  // After ten seconds the long poll no longer counts; quiet from then on.
  t.tick(9400);
  assert.deepEqual(t.requests.pending("T1"), { running: 0, ignored: 3, quietMs: 0 });
  t.tick(500);
  assert.deepEqual(t.requests.pending("T1"), { running: 0, ignored: 3, quietMs: 500 });
  // A shorter patience, as a caller may name it.
  t.start("slow");
  t.tick(1000);
  assert.equal(t.requests.pending("T1").running, 1);
  assert.equal(t.requests.pending("T1", { longMs: 1000 }).running, 0);
});

test("uploads are the requests with a body since the last upload", () => {
  const t = tracker();
  assert.equal(t.requests.uploads("T1"), null);
  t.start("before", "G1", { body: true });
  t.requests.markUpload("T1");
  assert.deepEqual(t.requests.uploads("T1"), { running: 0, finished: 0, failed: 0 });
  t.start("file", "G1", { body: true });
  t.start("second", "G2", { body: true, type: "XHR" });
  t.start("refused", "G1", { body: true });
  t.start("page", "G1");
  t.start("beacon", "G1", { body: true, type: "Ping" });
  assert.deepEqual(t.requests.uploads("T1"), { running: 3, finished: 0, failed: 0 });
  for (const id of ["before", "page", "beacon"]) t.finish(id);
  t.answer("file", 200);
  t.finish("file");
  t.fail("second", "G2");
  // Answered, but with an error: not stored.
  t.answer("refused", 413);
  t.finish("refused");
  assert.deepEqual(t.requests.uploads("T1"), { running: 0, finished: 1, failed: 2 });
  assert.equal(t.requests.uploads("T9"), null);
  // The next upload counts from zero.
  t.start("left", "G1", { body: true });
  t.requests.markUpload("T1");
  t.finish("left");
  assert.deepEqual(t.requests.uploads("T1"), { running: 0, finished: 0, failed: 0 });
});

test("a frame, a crashed page and a closed tab take their requests with them", () => {
  const t = tracker();
  t.requests.markUpload("T1");
  t.start("frame", "G2", { body: true });
  t.start("page", "G1", { body: true });
  t.send("Target.detachedFromTarget", { sessionId: "G2" }, "G1");
  assert.deepEqual(t.requests.uploads("T1"), { running: 1, finished: 0, failed: 1 });
  t.send("Target.targetCrashed", { targetId: "T1" });
  assert.deepEqual(t.requests.uploads("T1"), { running: 0, finished: 0, failed: 2 });
  assert.equal(t.requests.pending("T1").running, 0);
  t.send("Target.targetDestroyed", { targetId: "T1" });
  assert.equal(t.requests.uploads("T1"), null);
  // Nothing is counted once the browser is gone.
  t.pipe.emit("close");
  t.start("late");
  assert.equal(t.requests.pending("T1").running, 0);
});

test("a tab keeps a bounded number of requests", () => {
  const t = tracker({ longMs: 10000, perTab: 3 });
  for (const id of ["a", "b", "c", "d", "e"]) t.start(id);
  assert.equal(t.requests.pending("T1").running, 3);
});
