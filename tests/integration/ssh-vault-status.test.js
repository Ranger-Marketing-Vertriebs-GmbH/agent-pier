import test from "node:test";
import assert from "node:assert/strict";
import { applicationFixture } from "../helpers/application.js";
import { openLive } from "../helpers/live-socket.js";

// GET /api/ssh-vault and the live topic `ssh.vault`, in file mode (the fixture has no
// enrollment): nothing to reach, and the topic follows the key catalog.

const frameOf = (frame) => frame.topic === "ssh.vault";

test("the route answers the file-mode value for the owner only", async (t) => {
  const f = await applicationFixture(t);
  assert.equal((await fetch(f.url + "/api/ssh-vault")).status, 401);
  const answer = await f.request("/api/ssh-vault");
  assert.equal(answer.status, 200);
  const value = await answer.json();
  assert.deepEqual(
    {
      ...value,
      setupCommand: typeof value.setupCommand,
      exportCommand: typeof value.exportCommand,
    },
    {
      mode: "file",
      reachable: true,
      updateNeeded: false,
      passwordlessSudo: false,
      setupCommand: "string",
      exportCommand: "string",
      keysNeedingAttention: 0,
    },
  );
});

test("the topic is owner only, serves the route's value and follows catalog writes", async (t) => {
  const f = await applicationFixture(t);
  assert.ok(f.application.live.topics.has("ssh.vault"));
  const live = openLive(f);
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic: "ssh.vault" });
  const first = await live.next(frameOf, 5000);
  assert.equal(first.type, "snapshot");
  assert.deepEqual(first.data, await (await f.request("/api/ssh-vault")).json());
  // A key written to the catalog invalidates the topic; the value did not change, so
  // the digest holds the revision and nothing is pushed.
  let invalidated = 0;
  const hub = f.application.live;
  const original = hub.invalidate.bind(hub);
  hub.invalidate = (...args) => {
    if (args[0] === "ssh.vault") invalidated += 1;
    return original(...args);
  };
  const created = await f.request("/api/ssh-keys", {
    method: "POST",
    body: { name: "Vault status key" },
  });
  assert.equal(created.status, 201);
  assert.ok(invalidated > 0);
  await assert.rejects(
    live.next((frame) => frameOf(frame) && frame.type !== "same", 500),
  );
  live.ws.close();
});

test("a restricted user does not reach the topic", async (t) => {
  const f = await applicationFixture(t);
  const { liveGate } = await import("../../server/application/live-wiring.js");
  assert.equal(liveGate({ role: "user" }, "ssh.vault"), false);
  assert.equal(liveGate({ role: "owner" }, "ssh.vault"), true);
  assert.equal(f.application.live.resolve({ role: "user" }, "ssh.vault"), null);
});
