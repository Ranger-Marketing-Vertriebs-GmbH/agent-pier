import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { CdpPipe, socketLike } from "../../server/features/browsers/cdp-pipe.js";
import { chromiumPipeArgs } from "../../server/features/assistants/chromium-launch.js";

function make(options) {
  const input = new PassThrough();
  const output = new PassThrough();
  const written = [];
  input.on("data", (chunk) => written.push(chunk.toString()));
  return { pipe: new CdpPipe({ input, output, ...options }), input, output, written };
}
const tick = () => new Promise((r) => setImmediate(r));

test("frames messages as NUL-terminated JSON", async () => {
  const { pipe, written, output } = make();
  const call = pipe.send("Browser.getVersion");
  await tick();
  assert.equal(written.join(""), '{"id":1,"method":"Browser.getVersion","params":{}}\0');
  output.write('{"id":1,"result":{"product":"X"}}\0');
  assert.deepEqual(await call, { product: "X" });
});

test("resolves by id across split chunks", async () => {
  const { pipe, output } = make();
  const a = pipe.send("A");
  const b = pipe.send("B");
  output.write('{"id":2,"result":{"n":');
  await tick();
  output.write('2}}\0{"id":1,"result":{"n":1}}\0');
  assert.deepEqual(await b, { n: 2 });
  assert.deepEqual(await a, { n: 1 });
});

test("routes events with sessionId", async () => {
  const { pipe, output } = make();
  const seen = { S: [], T: [] };
  pipe.session("S").on("Page.frameNavigated", (p) => seen.S.push(p));
  pipe.session("T").on("Page.frameNavigated", (p) => seen.T.push(p));
  output.write('{"method":"Page.frameNavigated","params":{"a":1},"sessionId":"S"}\0');
  await tick();
  assert.deepEqual(seen, { S: [{ a: 1 }], T: [] });
});

test("rejects pending calls with BROWSER_CLOSED when the stream ends", async () => {
  const { pipe, output } = make();
  const call = pipe.send("A");
  let closed = false;
  pipe.on("close", () => (closed = true));
  output.end();
  await assert.rejects(call, { code: "BROWSER_CLOSED" });
  assert.equal(closed, true);
  await assert.rejects(pipe.send("B"), { code: "BROWSER_CLOSED" });
});

test("rejects with BROWSER_CDP_TIMEOUT after timeoutMs", async () => {
  const { pipe } = make({ timeoutMs: 20 });
  await assert.rejects(pipe.send("A"), { code: "BROWSER_CDP_TIMEOUT" });
});

test("a call may name its own wait", async () => {
  const { pipe, output } = make({ timeoutMs: 20 });
  const slow = pipe.send("A", {}, undefined, { timeoutMs: 500 });
  setTimeout(() => output.write('{"id":1,"result":{"late":true}}\0'), 80);
  assert.deepEqual(await slow, { late: true });
  const { pipe: patient } = make({ timeoutMs: 5000 });
  await assert.rejects(patient.send("A", {}, "S1", { timeoutMs: 20 }), {
    code: "BROWSER_CDP_TIMEOUT",
  });
});

test("maps CDP errors to BROWSER_CDP_FAILED", async () => {
  const { pipe, output } = make();
  const call = pipe.send("A");
  output.write('{"id":1,"error":{"code":-32601,"message":"nope"}}\0');
  await assert.rejects(call, (e) => {
    assert.equal(e.code, "BROWSER_CDP_FAILED");
    assert.deepEqual(e.cdp, { code: -32601, message: "nope" });
    return true;
  });
});

test("socketLike keeps caller ids apart from the pipe's own", async () => {
  const { pipe, output, written } = make();
  const socket = socketLike(pipe);
  const messages = [];
  socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data)));
  const own = pipe.send("Own"); // pipe id 1
  socket.send(JSON.stringify({ id: 1, method: "Theirs", params: {}, sessionId: "S" }));
  await tick();
  const frames = written
    .join("")
    .split("\0")
    .filter(Boolean)
    .map((f) => JSON.parse(f));
  assert.deepEqual(
    frames.map((f) => f.id),
    [1, 2],
  );
  output.write('{"id":2,"result":{"ok":true},"sessionId":"S"}\0{"id":1,"result":{}}\0');
  output.write('{"method":"Ev","params":{},"sessionId":"S"}\0');
  await own;
  await tick();
  assert.deepEqual(messages, [
    { id: 1, result: { ok: true }, sessionId: "S" },
    { method: "Ev", params: {}, sessionId: "S" },
  ]);
  let closed = false;
  socket.addEventListener("close", () => (closed = true));
  output.end();
  await tick();
  assert.equal(closed, true);
  assert.equal(socket.readyState, 3);
});

test("chromiumPipeArgs uses the pipe and no port", () => {
  const args = chromiumPipeArgs({ userData: "/u", headless: true, platform: "linux" });
  assert.equal(args[0], "--remote-debugging-pipe");
  assert.ok(args.includes("--user-data-dir=/u"));
  assert.ok(args.includes("--headless=new"));
  assert.ok(args.includes("--disable-auto-reload"));
  assert.equal(args.at(-1), "about:blank");
  assert.ok(!args.some((a) => a.includes("remote-debugging-port")));
});

// --remote-debugging-pipe turns on Blink's AutomationControlled feature
// (navigator.webdriver === true), and Google's sign-in refuses such a browser as
// "not secure". A session browser exists for sign-ins, so the pipe launch switches it off.
test("chromiumPipeArgs leaves no automation trace for sign-ins", () => {
  for (const headless of [false, true]) {
    const args = chromiumPipeArgs({ userData: "/u", headless, platform: "darwin" });
    assert.ok(args.includes("--disable-blink-features=AutomationControlled"));
    assert.ok(!args.includes("--enable-automation"));
  }
});

// A Google sign-in on a website made Chrome offer a browser sign-in in a tab of its own
// (chrome://signin-dice-web-intercept.top-chrome), blank in the live view. The profile
// never signs into Chrome, so account consistency (DICE) stays off.
test("chromiumPipeArgs keeps the profile out of browser sign-in", () => {
  for (const headless of [false, true]) {
    const args = chromiumPipeArgs({ userData: "/u", headless, platform: "darwin" });
    assert.ok(args.includes("--allow-browser-signin=false"));
  }
});
