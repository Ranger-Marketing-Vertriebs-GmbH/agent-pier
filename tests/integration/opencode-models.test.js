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
  const sessions = {
    control: (_id, run) =>
      run({
        session: record,
        screen: () => assert.fail("the screen is not read"),
      }),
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
  return { server, models, sent, commands, state, record };
}

test("shows the default model, then the session's own", async (t) => {
  const f = await setup(t);
  assert.deepEqual(await f.models.read("s1"), {
    currentModel: "spike/one",
    currentSource: "cli",
    picker: null,
    pending: false,
    notice: null,
  });
  f.server.sessions.get(SESSION).info.model = { providerID: "spike", id: "two" };
  assert.equal((await f.models.read("s1")).currentModel, "spike/two");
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
