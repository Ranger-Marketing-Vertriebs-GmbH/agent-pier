import test from "node:test";
import assert from "node:assert/strict";
import { openCodeTaskDriver } from "../../server/features/chat/opencode-task-driver.js";

test("the OpenCode driver stops agents only, through session.abort", async () => {
  const sent = [];
  const commands = {
    connected: (id) => id === "s",
    send: async (...args) => {
      sent.push(args);
      return { ok: true };
    },
  };
  const driver = openCodeTaskDriver({ commands });
  const session = { id: "s", tool: "opencode", status: "running" };
  assert.equal(driver.connected(session), true);
  assert.equal(driver.connected({ ...session, id: "t" }), false);
  assert.equal(driver.canStop(session, { kind: "agent", id: "ses_child" }), true);
  assert.equal(driver.canStop(session, { kind: "shell", id: "x" }), false);
  assert.deepEqual(await driver.stop(session, { kind: "agent", id: "ses_child" }), {
    ok: true,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "s");
  assert.deepEqual(sent[0][1], {
    name: "session.abort",
    params: { sessionID: "ses_child" },
  });
});
