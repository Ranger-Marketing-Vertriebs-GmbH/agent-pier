// AgentPier does not undo itself: it shows what an undo or redo in OpenCode leaves.
import test from "node:test";
import assert from "node:assert/strict";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import {
  activeOpenCodeExport,
  openCodeRevert,
} from "../../server/features/chat/opencode-revert.js";
import { NATIVE, openCodeHistory, user } from "../helpers/opencode-history-fixture.js";

async function setup(t, count) {
  const f = await openCodeHistory(t);
  f.add(
    {},
    Array.from({ length: count }, (_, i) => user(`m${i}`)),
  );
  const at = `/api/session/${NATIVE}/revert`;
  const client = openCodeClient(f.server);
  return {
    ...f,
    stage: (index) => client.post(`${at}/stage`, { messageID: `msg_m${index}` }),
    commit: () => client.post(`${at}/commit`, {}),
    clear: () => client.del(at),
    ids: async () => (await f.pages()).flat().map(({ text }) => Number(text.slice(1))),
  };
}
const upTo = (count) => Array.from({ length: count }, (_, i) => i);

test("a staged undo hides its messages, a redo shows them, a commit drops them", async (t) => {
  const f = await setup(t, 6);
  await f.stage(4);
  assert.deepEqual(await f.ids(), upTo(4));
  await f.clear();
  assert.deepEqual(await f.ids(), upTo(6));
  await f.stage(2);
  await f.commit();
  assert.deepEqual(await f.ids(), upTo(2));
  await f.stage(0);
  assert.deepEqual(await f.ids(), []);
});

test("an undo far back is followed over several of the server's pages", async (t) => {
  const f = await setup(t, 700);
  await f.stage(90);
  assert.deepEqual(await f.ids(), upTo(90));
  // Exactly at the end of one of the server's pages.
  await f.stage(500);
  assert.deepEqual(await f.ids(), upTo(500));
});

test("a changed undo ends the cursors from before", async (t) => {
  const f = await setup(t, 120);
  const { next } = await f.history.readPage(f.session, NATIVE);
  await f.stage(100);
  await assert.rejects(f.history.readPage(f.session, NATIVE, next), { status: 409 });
});

test("an export hides the same messages and is not changed", async (t) => {
  const f = await setup(t, 6);
  await f.stage(4);
  f.export();
  assert.deepEqual(await f.ids(), upTo(4));
  const exported = { info: { revert: { messageID: "b" } }, messages: [{ id: "a" }] };
  assert.throws(() => activeOpenCodeExport(exported), { status: 409 });
  exported.messages.push({ id: "b" }, { id: "c" });
  assert.deepEqual(activeOpenCodeExport(exported).messages, [{ id: "a" }]);
  assert.equal(exported.messages.length, 3);
  assert.equal(openCodeRevert(undefined), null);
  assert.throws(() => openCodeRevert({ messageID: 7 }), { status: 409 });
});
