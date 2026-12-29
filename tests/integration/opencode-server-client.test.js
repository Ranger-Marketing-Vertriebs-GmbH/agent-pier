import test from "node:test";
import assert from "node:assert/strict";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";
import { realOpenCode } from "../helpers/opencode-real.js";

async function setup(t) {
  const server = await fakeOpenCodeServer();
  t.after(() => server.close());
  return { server, client: openCodeClient(server) };
}

/** A promise per call of the returned function, in call order. */
function queue() {
  const values = [];
  const waiting = [];
  return {
    push: (value) => (waiting.length ? waiting.shift()(value) : values.push(value)),
    next: () =>
      values.length
        ? Promise.resolve(values.shift())
        : new Promise((resolve) => waiting.push(resolve)),
  };
}

test("get authenticates with Basic and unwraps data", async (t) => {
  const { server, client } = await setup(t);
  await client.post("/api/session", { id: "ses_one", title: "One" });
  const { status, data } = await client.get("/api/session/ses_one");
  assert.equal(status, 200);
  assert.equal(data.id, "ses_one");
  assert.equal(data.title, "One");
  assert.equal(
    server.requests.at(-1).authorization,
    `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}`,
  );
});

test("an unwrapped answer, a cursor and 204 keep their meaning", async (t) => {
  const { client } = await setup(t);
  assert.equal((await client.get("/api/info")).data.version, "2.7.0");
  await client.post("/api/session", { id: "ses_one" });
  const messages = await client.get("/api/session/ses_one/message");
  assert.deepEqual(messages.data, []);
  assert.deepEqual(messages.cursor, {});
  const switched = await client.post("/api/session/ses_one/model", {
    model: { providerID: "spike", id: "other-model" },
  });
  assert.deepEqual(switched, { status: 204, data: null });
});

test("an error answer rejects with its status and never shows the password", async (t) => {
  const { server, client } = await setup(t);
  const wrong = openCodeClient({ url: server.url, password: "wrong-secret" });
  for (const [call, status] of [
    [() => wrong.get("/api/session"), 401],
    [() => wrong.post("/api/session", {}), 401],
    [() => client.del("/api/session/ses_missing"), 404],
  ])
    await assert.rejects(call, (error) => {
      assert.equal(error.status, status);
      assert.doesNotMatch(`${error.message}\n${error.stack}`, /wrong-secret/);
      assert.ok(!`${error.message}\n${error.stack}`.includes(server.password));
      return true;
    });
});

test("events arrive, the stream reconnects and abort ends it", async (t) => {
  const { server, client } = await setup(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const opened = queue();
  const events = queue();
  let closed = 0;
  const done = client.events({
    onOpen: () => opened.push(true),
    onEvent: (event) => events.push(event),
    onClose: () => closed++,
    signal: controller.signal,
  });

  await opened.next();
  // Multi-byte text survives however the stream is chunked.
  server.emit("session.text.delta", { sessionID: "ses_one", delta: "Grüße ✓" });
  const first = await events.next();
  assert.equal(first.type, "session.text.delta");
  assert.equal(first.data.delta, "Grüße ✓");

  server.dropEvents();
  await opened.next();
  assert.equal(closed, 1);
  server.emit("session.execution.succeeded", { sessionID: "ses_one" });
  assert.equal((await events.next()).type, "session.execution.succeeded");

  controller.abort();
  await done;
});

test("reconnecting backs off from 250 ms, doubling to 5 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  let attempts = 0;
  const client = openCodeClient({
    url: "http://127.0.0.1:1",
    password: "secret",
    fetch: async () => {
      attempts++;
      throw new TypeError("fetch failed");
    },
  });
  const done = client.events({ onEvent() {}, signal: controller.signal });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  for (const [index, delay] of [250, 500, 1000, 2000, 4000, 5000, 5000].entries()) {
    t.mock.timers.tick(delay - 1);
    await settle();
    assert.equal(attempts, index + 1, `attempt before ${delay} ms`);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(attempts, index + 2, `attempt after ${delay} ms`);
  }
  controller.abort();
  await done;
});

async function until(check, what) {
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

for (const [name, onOpen] of [
  [
    "a throwing onOpen",
    () => {
      throw new Error("cannot read the state");
    },
  ],
  [
    "a rejecting async onOpen",
    async () => {
      throw new Error("cannot read the state");
    },
  ],
])
  test(`${name} drops its stream and reconnects with backoff`, async (t) => {
    const { server, client } = await setup(t);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const opened = [];
    const done = client.events({
      onOpen: () => {
        opened.push(Date.now());
        return onOpen();
      },
      onEvent() {},
      signal: controller.signal,
    });
    await until(() => opened.length === 3, "three connections");
    // 250 ms, then 500 ms: a failing onOpen does not reset the backoff.
    assert.ok(opened[1] - opened[0] >= 200, `first retry ${opened[1] - opened[0]}`);
    assert.ok(opened[2] - opened[1] >= 450, `second retry ${opened[2] - opened[1]}`);
    await until(() => server.openStreams() === 0, "no open stream");
    controller.abort();
    await done;
  });

test("events are read once an async onOpen has finished", async (t) => {
  const { server, client } = await setup(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const order = [];
  let release;
  const done = client.events({
    onOpen: async () => {
      await new Promise((resolve) => (release = resolve));
      order.push("opened");
    },
    onEvent: () => order.push("event"),
    signal: controller.signal,
  });
  await until(() => release, "onOpen");
  server.emit("session.idle", {});
  release();
  await until(() => order.length === 2, "the event");
  assert.deepEqual(order, ["opened", "event"]);
  controller.abort();
  await done;
});

test("a call that never gets an answer ends by timeout or signal", async (t) => {
  const { server, client } = await setup(t);
  server.stalled.add("/api/info");
  for (const call of [
    () => client.get("/api/info", { timeoutMs: 50 }),
    () => client.post("/api/info", {}, { timeoutMs: 50 }),
    () => client.del("/api/info", { timeoutMs: 50 }),
  ])
    await assert.rejects(call, { name: "TimeoutError" });
  const controller = new AbortController();
  const pending = client.get("/api/info", { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });

  const timeout = t.mock.method(AbortSignal, "timeout");
  server.stalled.clear();
  await client.get("/api/info");
  assert.deepEqual(timeout.mock.calls[0].arguments, [10000]);
});

test("an answer over the limit is dropped", async (t) => {
  const { server, client } = await setup(t);
  await client.post("/api/session", { id: "ses_one", title: "x".repeat(4096) });
  await assert.rejects(
    client.get("/api/session/ses_one", { maxBytes: 4096 }),
    (error) => error.tooLarge === true && !error.message.includes(server.password),
  );
  assert.equal((await client.get("/api/session/ses_one")).data.id, "ses_one");
});

test("an error carries the server's tag and nothing else of its body", async (t) => {
  const { client } = await setup(t);
  await assert.rejects(client.get("/api/session/ses_missing"), (error) => {
    assert.equal(error.tag, "SessionNotFoundError");
    assert.doesNotMatch(error.message, /Session not found/);
    return true;
  });
  const plain = openCodeClient({
    url: "http://127.0.0.1:1",
    password: "secret",
    fetch: async () => new Response("<html>bad gateway</html>", { status: 502 }),
  });
  await assert.rejects(plain.get("/api/info"), (error) => {
    assert.equal(error.status, 502);
    assert.equal("tag" in error, false);
    return true;
  });
});

test("the real helper says that a wrong binary did not start", async (t) => {
  const before = process.env.AGENTPIER_TEST_OPENCODE;
  t.after(() => {
    if (before === undefined) delete process.env.AGENTPIER_TEST_OPENCODE;
    else process.env.AGENTPIER_TEST_OPENCODE = before;
  });
  process.env.AGENTPIER_TEST_OPENCODE = "/nonexistent/opencode";
  const opencode = await realOpenCode(t);
  await assert.rejects(opencode.serve(), /OpenCode did not start: .*ENOENT/);
});
