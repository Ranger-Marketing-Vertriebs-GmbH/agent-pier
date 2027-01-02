import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { pagesOf } from "../../server/features/browsers/browser-page.js";

// A command to a page waits no longer than the call it belongs to. One that was cut
// short to the call's deadline and got no answer is the call's timeout by
// construction: whether the clock already shows the deadline when its timer fires
// (timers fire a little early or late) must not decide, and the tab is not diagnosed
// from it.

// A pipe whose page commands get no answer: they end as the pipe's own timeout at
// once, as a timer that fired early would end them, with the wait they were given.
function silentPipe() {
  const pipe = new EventEmitter();
  pipe.timeoutMs = 5000;
  pipe.sent = [];
  pipe.send = async (method, params, sessionId, options = {}) => {
    pipe.sent.push({ method, sessionId, timeoutMs: options.timeoutMs });
    if (method === "Target.attachToTarget") return { sessionId: "S1" };
    if (method === "Browser.getVersion") return { product: "fake" };
    throw Object.assign(new Error("no answer"), { code: "BROWSER_CDP_TIMEOUT" });
  };
  return pipe;
}
const asked = (pipe, method) => pipe.sent.filter((entry) => entry.method === method);

test("a command cut short to the call's deadline ends as the call's timeout", async () => {
  const pipe = silentPipe();
  const tabs = pagesOf(pipe);
  // The deadline lies ahead when the command ends: the clock does not show it yet.
  const scope = { until: Date.now() + 600 };
  const page = await tabs.page("T1", scope);
  for (const options of [undefined, { heavy: true }, { timeoutMs: 30_000 }])
    await assert.rejects(page.send("Runtime.evaluate", { expression: "1" }, options), {
      code: "BROWSER_CALL_TIMEOUT",
    });
  assert.ok(Date.now() < scope.until, "the deadline still lies ahead");
  // Its wait was the rest of the call, and the browser was asked nothing about the tab.
  for (const sent of asked(pipe, "Runtime.evaluate"))
    assert.ok(sent.timeoutMs > 0 && sent.timeoutMs <= 600, `${sent.timeoutMs}`);
  assert.deepEqual(asked(pipe, "Browser.getVersion"), []);
  // The same through the health check of a tab.
  assert.equal(await tabs.health("T1", 30_000, scope), "ok");
  assert.deepEqual(asked(pipe, "Browser.getVersion"), []);
});

test("a command that ran out of its own time diagnoses the tab", async () => {
  const pipe = silentPipe();
  const tabs = pagesOf(pipe);
  // Its own wait is shorter than what is left of the call.
  const scope = { until: Date.now() + 60_000 };
  const page = await tabs.page("T1", scope);
  await assert.rejects(
    page.send("Runtime.evaluate", { expression: "1" }, { timeoutMs: 50 }),
    { code: "BROWSER_TAB_UNRESPONSIVE" },
  );
  assert.equal(asked(pipe, "Runtime.evaluate")[0].timeoutMs, 50);
  assert.equal(asked(pipe, "Browser.getVersion").length, 1);
  // Without a call around it (no deadline) as well.
  const free = await tabs.page("T1");
  await assert.rejects(free.send("Runtime.evaluate", { expression: "1" }), {
    code: "BROWSER_TAB_UNRESPONSIVE",
  });
  assert.equal(asked(pipe, "Browser.getVersion").length, 2);
});
