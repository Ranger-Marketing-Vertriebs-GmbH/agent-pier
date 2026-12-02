import test from "node:test";
import assert from "node:assert/strict";
import { patchState } from "../../server/features/sessions/live-state-topic.js";

const row = (id, status, activity) => ({ id, name: id, status, activity });

function services({ stored = {}, inbox = null } = {}) {
  const read = [];
  return {
    read,
    sessions: {
      metadata: async (id) => {
        if (!stored[id]) throw Object.assign(new Error("gone"), { status: 404 });
        return stored[id];
      },
    },
    activity: {
      read: async (session) => {
        read.push(session.id);
        return { state: "working", label: "Arbeitet", observedAt: "t1" };
      },
    },
    inbox: { summary: async () => inbox },
  };
}

test("a session key reads that session's activity alone", async () => {
  const value = {
    sessions: [
      row("a", "running", { state: "idle" }),
      row("b", "running", { state: "idle" }),
    ],
    inbox: null,
    readStartedAt: 5,
  };
  const s = services({ stored: { a: { id: "a", status: "running", tool: "claude" } } });
  const next = await patchState(s, value, ["session:a"]);
  assert.deepEqual(s.read, ["a"]);
  assert.equal(next.sessions[0].activity.state, "working");
  // The other rows and the old value stay as they were.
  assert.equal(next.sessions[1], value.sessions[1]);
  assert.equal(value.sessions[0].activity.state, "idle");
  assert.equal(next.readStartedAt, 5);
});

test("a stopped row keeps its activity; the inbox key reads the inbox count", async () => {
  const value = { sessions: [row("a", "stopped", { state: "stopped" })], inbox: null };
  const s = services({
    stored: { a: { id: "a", status: "stopped" } },
    inbox: { revision: 2, counts: { all: 1 } },
  });
  const next = await patchState(s, value, ["session:a", "inbox"]);
  assert.deepEqual(s.read, []);
  assert.deepEqual(next.sessions, value.sessions);
  assert.deepEqual(next.inbox, { revision: 2, counts: { all: 1 } });
});

test("an unknown, removed or restatused session reads the whole state", async () => {
  const value = { sessions: [row("a", "running", {})] };
  assert.equal(await patchState(services(), value, ["session:x"]), undefined);
  assert.equal(await patchState(services(), value, ["session:a"]), undefined);
  const stopped = services({ stored: { a: { id: "a", status: "stopped" } } });
  assert.equal(await patchState(stopped, value, ["session:a"]), undefined);
  assert.equal(await patchState(services(), {}, ["inbox"]), undefined);
});
