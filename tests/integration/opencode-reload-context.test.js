import test from "node:test";
import assert from "node:assert/strict";
import {
  openCodeHistory,
  NATIVE,
  reply,
  user,
} from "../helpers/opencode-history-fixture.js";

const answered = (id, model) =>
  reply(id, undefined, { model: { providerID: "spike", id: model } });
const modelOf = async (f, session = f.session) =>
  (await f.history.readReloadContext(session, NATIVE)).observability?.context.modelId;

test("a reload gets the latest model, over the server and from an export", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [answered("a", "old-model"), user("next"), answered("b", "new-model")]);
  assert.equal(await modelOf(f), "spike/new-model");
  f.export();
  assert.equal(await modelOf(f), "spike/new-model");
});

test("an undone reply does not choose the model", async (t) => {
  const f = await openCodeHistory(t);
  f.add({ revert: { messageID: "msg_b" } }, [
    answered("a", "kept-model"),
    answered("b", "undone-model"),
  ]);
  assert.equal(await modelOf(f), "spike/kept-model");
});

test("a provider connection's session gets the id its connection knows", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [answered("a", "vendor/model")]);
  const session = (cliModelId) => ({ ...f.session, provider: { cliModelId } });
  assert.equal(await modelOf(f, session("spike/first")), "vendor/model");
  // Another provider's model is none of the connection's: the launch keeps its own.
  assert.equal(await modelOf(f, session("other/first")), null);
});

test("a session OpenCode has not stored yet reloads without a model", async (t) => {
  const f = await openCodeHistory(t);
  f.serve(null);
  assert.deepEqual(await f.history.readReloadContext(f.session, NATIVE), {});
});

test("the conversation's identity is still checked", async (t) => {
  const f = await openCodeHistory(t);
  f.add({ location: { directory: f.root } }, [answered("a", "m")]);
  await assert.rejects(f.history.readReloadContext(f.session, NATIVE), { status: 409 });
  await assert.rejects(f.history.readReloadContext(f.session, "../x"));
});
