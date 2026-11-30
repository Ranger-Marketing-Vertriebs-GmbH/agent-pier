import test from "node:test";
import assert from "node:assert/strict";
import { CdpPipe, socketLike } from "../../server/features/browsers/cdp-pipe.js";
import { NavigationGuard } from "../../server/features/assistants/runtimes/hermes/hermes-browser-guard.js";
import { BrowserWindowKeeper } from "../../server/features/assistants/browser-window-keeper.js";
import { CdpInput } from "../../server/features/assistants/browser-input.js";
import { fakeChromium } from "../helpers/fake-chromium-pipe.js";

// The guard, window keeper and takeover input driven over a session browser's pipe
// (socketLike) instead of a loopback CDP port.

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const tick = () => new Promise((r) => setImmediate(r));

function browser(answer) {
  const fake = fakeChromium({ answer });
  const child = fake.spawn("chromium", [], {});
  const pipe = new CdpPipe({ input: child.stdio[3], output: child.stdio[4] });
  return { child, pipe };
}

test("the guard runs over a pipe connection and refuses a private request", async () => {
  const { child, pipe } = browser();
  let lost = 0;
  const guard = new NavigationGuard({
    connection: socketLike(pipe),
    lookup: publicLookup,
    onLost: () => lost++,
    WebSocketImpl: class {
      constructor() {
        throw Error("no socket may be opened");
      }
    },
  });
  await guard.start();
  assert.deepEqual(
    child.received.slice(0, 3).map((m) => m.method),
    ["Fetch.enable", "Target.setDiscoverTargets", "Target.setAutoAttach"],
  );
  child.event("Fetch.requestPaused", {
    requestId: "R1",
    request: { url: "http://127.0.0.1:8080/" },
  });
  for (let n = 0; n < 20 && !child.received.some((m) => m.params?.requestId); n++)
    await tick();
  const verdict = child.received.find((m) => m.params?.requestId === "R1");
  assert.equal(verdict.method, "Fetch.failRequest");
  assert.equal(verdict.params.errorReason, "BlockedByClient");
  // The browser going away is a lost guard.
  child.exit("SIGSEGV");
  await tick();
  assert.equal(lost, 1);
});

test("the window keeper parks a fresh pipe browser's windows without losing frames", async () => {
  const { child, pipe } = browser(({ method }) => {
    if (method === "Target.getTargets")
      return { targetInfos: [{ targetId: "P1", type: "page", url: "about:blank" }] };
    if (method === "Target.attachToTarget") return { sessionId: "S1" };
    if (method === "Browser.getWindowForTarget") return { windowId: 7 };
    if (method === "Browser.getWindowBounds")
      return { bounds: { windowState: "normal", left: 1, top: 2, width: 3, height: 4 } };
    if (method === "Runtime.evaluate")
      return {
        result: {
          value: { availLeft: 0, availTop: 0, availWidth: 1000, availHeight: 800 },
        },
      };
  });
  let closed = 0;
  const keeper = new BrowserWindowKeeper(null, {
    connect: async () => socketLike(pipe),
    settleMs: 0,
    onClose: () => closed++,
    fetch: () => {
      throw Error("no port may be polled");
    },
  });
  assert.equal(await keeper.start({ fresh: true }), true);
  const methods = child.received.map((m) => m.method);
  assert.ok(methods.includes("Emulation.setFocusEmulationEnabled"));
  const parked = child.received.find(
    (m) => m.method === "Browser.setWindowBounds" && m.params.bounds.left !== undefined,
  );
  assert.deepEqual(parked.params.bounds, { left: 960, top: 760 });
  // A pipe browser that ends is not waited for again on a port.
  child.exit("SIGSEGV");
  await tick();
  assert.equal(closed, 1);
  assert.equal(keeper.closed, true);
});

test("takeover input dispatches over a pipe connection", async () => {
  const { child, pipe } = browser(({ method }) =>
    method === "Target.attachToTarget" ? { sessionId: "S1" } : undefined,
  );
  const input = new CdpInput(null, {
    connect: async () => socketLike(pipe),
    fetch: () => {
      throw Error("no port may be asked");
    },
  });
  const results = await input.dispatch("T1", [["Input.insertText", { text: "hi" }]]);
  assert.deepEqual(results, [{}]);
  const sent = child.received.map(({ method, sessionId }) => [method, sessionId]);
  assert.deepEqual(sent, [
    ["Target.attachToTarget", undefined],
    ["Input.insertText", "S1"],
  ]);
  input.close();
  await assert.rejects(input.connect(), { message: "closed" });
});

test("socketLike on a closed pipe closes instead of reusing the last id", async () => {
  const { child, pipe } = browser();
  const socket = socketLike(pipe);
  const messages = [];
  let closes = 0;
  socket.onmessage = (event) => messages.push(JSON.parse(event.data));
  socket.onclose = () => closes++;
  socket.send(JSON.stringify({ id: 1, method: "A", params: {} }));
  for (let n = 0; n < 5; n++) await tick();
  assert.deepEqual(messages, [{ id: 1, result: {} }]);
  // The pipe has closed, its "close" not yet told: a send must not map pipe id 1 again.
  pipe.closed = true;
  socket.send(JSON.stringify({ id: 2, method: "B", params: {} }));
  for (let n = 0; n < 5; n++) await tick();
  assert.equal(closes, 1);
  assert.equal(socket.readyState, 3);
  assert.equal(child.received.length, 1);
  assert.deepEqual(messages, [{ id: 1, result: {} }]);
  assert.equal(pipe.getMaxListeners(), 0);
});
