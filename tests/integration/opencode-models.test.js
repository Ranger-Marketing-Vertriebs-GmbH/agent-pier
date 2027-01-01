import test from "node:test";
import assert from "node:assert/strict";
import { ModelController } from "../../server/features/models/model-controller.js";
import { OpenCodeModels } from "../../server/features/models/opencode-models.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";

const SESSION = "ses_own";

// The model control of an OpenCode session over its server and its command channel.
async function setup(t, { session = {} } = {}) {
  const server = await fakeOpenCodeServer();
  t.after(() => server.close());
  const client = openCodeClient(server);
  await client.post("/api/session", { id: SESSION });
  server.models.push(
    { providerID: "spike", id: "one", name: "One", enabled: true },
    { providerID: "spike", id: "two", name: "Two", enabled: true },
    { providerID: "spike", id: "off", name: "Off", enabled: false },
  );
  const sent = [];
  const commands = {
    async send(id, { name, params }) {
      sent.push([id, name, params]);
      await client.post(`/api/session/${SESSION}/model`, { model: params });
      return { ok: true };
    },
  };
  const record = {
    id: "s1",
    tool: "opencode",
    status: "running",
    cwd: "/fake/project",
    ...session,
  };
  // One lock for every session, as SessionManager#control has.
  let queue = Promise.resolve();
  const sessions = {
    control(_id, run) {
      const result = queue.then(() =>
        run({
          session: record,
          screen: () => assert.fail("the screen is not read"),
        }),
      );
      queue = result.catch(() => {});
      return result;
    },
  };
  const state = { value: { url: server.url, password: server.password } };
  const models = new ModelController({
    sessions,
    apis: {
      opencode: new OpenCodeModels({
        bindings: { resolve: async () => ({ id: SESSION }) },
        serverState: () => state.value,
        commands,
      }),
    },
  });
  return { server, models, sessions, sent, commands, state, record };
}

test("shows the default model, then the session's own", async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.models.read("s1"), {
    currentModel: "spike/one",
    currentSource: "cli",
    isDefault: true,
    picker: null,
    pending: false,
    notice: null,
  });
  f.server.sessions.get(SESSION).info.model = { providerID: "spike", id: "two" };
  const own = await f.models.read("s1");
  assert.deepEqual([own.currentModel, own.isDefault], ["spike/two", false]);
  // Without the server the last one stays.
  f.state.value = null;
  const stale = await f.models.read("s1");
  assert.deepEqual([stale.currentModel, stale.currentSource], ["spike/two", "confirmed"]);
});

test("lists, searches and switches through the session.model command", async (t) => {
  const f = await setup(t);
  const opened = await f.models.open("s1");
  assert.equal(opened.pending, true);
  assert.deepEqual(
    opened.picker.options.map((option) => [option.id, option.label, option.current]),
    [
      ["spike/one", "One", true],
      ["spike/two", "Two", false],
    ],
  );
  // The open picker is part of what a later read shows.
  assert.equal((await f.models.read("s1")).picker.token, opened.picker.token);
  const found = await f.models.search("s1", {
    token: opened.picker.token,
    query: "TW",
  });
  assert.deepEqual(
    found.picker.options.map((option) => option.id),
    ["spike/two"],
  );
  await assert.rejects(
    f.models.select("s1", { token: opened.picker.token, optionId: "spike/two" }),
    { status: 409 },
  );
  await assert.rejects(
    f.models.select("s1", { token: found.picker.token, optionId: "spike/off" }),
    { status: 400 },
  );
  const chosen = await f.models.select("s1", {
    token: found.picker.token,
    optionId: "spike/two",
  });
  assert.deepEqual(f.sent, [["s1", "session.model", { providerID: "spike", id: "two" }]]);
  assert.deepEqual(
    [chosen.currentModel, chosen.picker, chosen.pending],
    ["spike/two", null, false],
  );
  // Nothing on the screen ever holds chat input.
  assert.doesNotThrow(() => f.models.guardInput("s1", f.record, "anything"));
});

test("a model's variants are shown, listed and chosen", async (t) => {
  const f = await setup(t);
  f.server.models[1].variants = [{ id: "low" }, { id: "high" }, null, { id: 5 }];
  const { info } = f.server.sessions.get(SESSION);
  info.model = { providerID: "spike", id: "two", variant: "default" };
  assert.equal((await f.models.read("s1")).currentModel, "spike/two");
  info.model.variant = "low";
  const { currentModel, picker } = await f.models.open("s1");
  assert.equal(currentModel, "spike/two#low");
  assert.deepEqual(
    picker.options.map(({ id, label, current }) => [id, label, current]),
    [
      ["spike/one", "One", false],
      ["spike/two", "Two", false],
      ["spike/two#low", "Two · low", true],
      ["spike/two#high", "Two · high", false],
    ],
  );
  const chosen = await f.models.select("s1", {
    token: picker.token,
    optionId: "spike/two#high",
  });
  assert.equal(chosen.currentModel, "spike/two#high");
  assert.deepEqual(f.sent.at(-1)[2], { providerID: "spike", id: "two", variant: "high" });
});

test("the variant in use is listed beyond the first twenty", async (t) => {
  const f = await setup(t);
  f.server.models[1].variants = Array.from({ length: 30 }, (_, i) => ({ id: `v${i}` }));
  const { info } = f.server.sessions.get(SESSION);
  info.model = { providerID: "spike", id: "two", variant: "v25" };
  const { options, selected } = (await f.models.open("s1")).picker;
  assert.equal(options.length, 23);
  assert.equal(selected, "spike/two#v25");
});

test("a caller with the session lock gets the model the server says now", async (t) => {
  const f = await setup(t);
  // The default is no choice, and another while OpenCode still loads its models.
  assert.equal(await f.models.shown(f.record, ""), null);
  f.server.sessions.get(SESSION).info.model = { providerID: "spike", id: "two" };
  assert.equal(await f.models.shown(f.record, ""), "spike/two");
  f.state.value = null;
  // Remembered only: no proof of what is shown.
  assert.equal(await f.models.shown(f.record, ""), null);
});

test("a refused switch keeps the picker, cancel closes it", async (t) => {
  const f = await setup(t);
  const { picker } = await f.models.open("s1");
  f.commands.send = async () => ({ ok: false, reason: "no" });
  await assert.rejects(
    f.models.select("s1", { token: picker.token, optionId: "spike/two" }),
    { status: 409 },
  );
  f.commands.send = async () => {
    throw Error("channel down");
  };
  await assert.rejects(
    f.models.select("s1", { token: picker.token, optionId: "spike/two" }),
    { status: 409 },
  );
  const closed = await f.models.cancel("s1", { token: picker.token });
  assert.deepEqual([closed.picker, closed.pending], [null, false]);
});

test("without a server the list is refused, and provider rules still apply", async (t) => {
  const f = await setup(t);
  f.state.value = null;
  await assert.rejects(f.models.open("s1"), { status: 409 });
  const pinned = await setup(t, {
    session: { provider: { modelChangeRequiresRestart: true } },
  });
  await assert.rejects(pinned.models.open("s1"), { status: 409 });
});

test("a server that does not answer holds no session lock", async (t) => {
  const f = await setup(t);
  const { picker } = await f.models.open("s1");
  f.server.stalled.add(`/api/session/${SESSION}`);
  f.server.stalled.add("/api/model");
  const waiting = [
    f.models.read("s1"),
    f.models.search("s1", { token: picker.token, query: "" }),
    f.models.open("s1"),
  ].map((call) => call.catch(() => {}));
  const locked = new Promise((resolve) => setTimeout(resolve, 2000, "locked"));
  const free = f.sessions.control("s2", async () => "free");
  assert.equal(await Promise.race([free, locked]), "free");
  await f.server.close();
  await Promise.all(waiting);
});

test("only bounded texts of the server's models reach the browser", async (t) => {
  const f = await setup(t);
  f.server.models.push(
    null,
    { providerID: "spike", id: { a: 1 }, name: "Object id" },
    { providerID: 7, id: "x", name: "Number provider" },
    { providerID: "spike", id: "i".repeat(5000), name: "Long id" },
    { providerID: "spike", id: "unnamed", name: { html: "x" } },
    { providerID: "spike", id: "long", name: "n".repeat(5000) },
  );
  const { picker } = await f.models.open("s1");
  assert.deepEqual(
    picker.options.map(({ id }) => id),
    ["spike/one", "spike/two", "spike/unnamed", "spike/long"],
  );
  assert.equal(picker.options[2].label, "unnamed");
  assert.equal(picker.options[3].label, "n".repeat(200));
  f.server.sessions.get(SESSION).info.model = { providerID: "spike", id: { a: 1 } };
  assert.equal((await f.models.read("s1")).currentModel, "spike/one");
});
