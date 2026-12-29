import test from "node:test";
import assert from "node:assert/strict";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";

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
