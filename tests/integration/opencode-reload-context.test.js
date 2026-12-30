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

test("a reload gets the latest model, over the server and from the database", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [answered("a", "old-model"), user("next"), answered("b", "new-model")]);
  assert.equal(await modelOf(f), "spike/new-model");
  f.store();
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

test("a history that cannot be read leaves the reload without a model", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [answered("a", "stored-model")]);
  // A table AgentPier only shows something of.
  f.store();
  f.alter("ALTER TABLE session_v2 DROP COLUMN idle_outcome");
  assert.equal(await modelOf(f), "spike/stored-model");
  f.storeBefore();
  assert.equal(await modelOf(f), "spike/stored-model");
  for (const sql of [
    "ALTER TABLE session_message RENAME COLUMN seq TO place",
    "ALTER TABLE session_message RENAME TO message_v3",
    "UPDATE session_message SET data='{'",
  ]) {
    f.store();
    f.alter(sql);
    assert.deepEqual(await f.history.readReloadContext(f.session, NATIVE), {}, sql);
    // Its folder is still known, and no other project's conversation is taken over.
    f.alter("UPDATE session_v2 SET directory='/elsewhere'");
    await assert.rejects(f.history.readReloadContext(f.session, NATIVE), { status: 409 });
  }
  f.store();
  f.alter("ALTER TABLE session_v2 RENAME COLUMN directory TO folder");
  assert.deepEqual(await f.history.readReloadContext(f.session, NATIVE), {});
  assert.deepEqual(f.calls(), []);
  // A computed folder is not computed.
  f.store();
  f.alter("ALTER TABLE session_message RENAME TO message_v3");
  f.alter("ALTER TABLE session_v2 RENAME COLUMN directory TO folder");
  f.alter("ALTER TABLE session_v2 ADD COLUMN directory AS (hex(zeroblob(400000000)))");
  assert.deepEqual(await f.history.readReloadContext(f.session, NATIVE), {});
  await f.history.close();
  await assert.rejects(f.history.readReloadContext(f.session, NATIVE), { status: 503 });
});

test("a message above the limit or an undo without its message keeps no reload", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [answered("a", "stored-model"), user("x".repeat(17 * 1024 * 1024))]);
  f.store();
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 413 });
  assert.deepEqual(await f.history.readReloadContext(f.session, NATIVE), {});
  f.alter("UPDATE session_v2 SET directory='/elsewhere'");
  await assert.rejects(f.history.readReloadContext(f.session, NATIVE), { status: 409 });

  const undone = await openCodeHistory(t);
  undone.add({ revert: { messageID: "msg_gone" } }, [answered("a", "stored-model")]);
  for (const store of [false, true]) {
    if (store) undone.store();
    await assert.rejects(undone.history.readPage(undone.session, NATIVE), {
      status: 409,
    });
    assert.deepEqual(await undone.history.readReloadContext(undone.session, NATIVE), {});
  }
});
