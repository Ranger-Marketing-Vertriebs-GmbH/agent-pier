import test from "node:test";
import assert from "node:assert/strict";
import { agentId, event, scripted, settle } from "../helpers/hermes-scripted.js";

// Hermes's `prompt.suggestion` as the port's "suggestion" event: only for the newest
// finished turn of its session, and its text nowhere but in `suggestion`.
async function session() {
  const { peer, sessions, events } = await scripted((frame) =>
    frame.method === "session.create"
      ? { session_id: "s1", stored_session_id: "s1" }
      : { admission_id: `ad-${frame.params?.submission_id}`, status: "queued" },
  );
  const { key } = await sessions.create({ agentId });
  const seen = [];
  events.subscribe((e) => seen.push(e));
  let seq = 0;
  const send = (type, payload, run) =>
    peer.send(
      event(type, "s1", payload, { seq: ++seq, ...(run && { admission_id: run }) }),
    );
  return {
    key,
    seen,
    sessionless: (type, payload) =>
      peer.send(event(type, undefined, payload, { seq: ++seq })),
    submit: (runId) =>
      sessions.send({ key, turn: { message: "Hi" }, idempotencyKey: runId }),
    start: (run, turnId) => send("message.start", { turn_id: turnId }, `ad-${run}`),
    complete: (run, status = "complete") =>
      send("message.complete", { status, text: "Done" }, `ad-${run}`),
    suggest: (turnId, text = "Show me the plan") =>
      send("prompt.suggestion", { text, turn_id: turnId }),
    suggestions: async () => {
      await settle();
      return seen.filter((e) => e.event === "prompt.suggestion");
    },
  };
}

test("a suggestion after the finished turn names the run it follows", async () => {
  const s = await session();
  await s.submit("r1");
  s.start("r1", "t1");
  s.complete("r1");
  s.suggest("t1");
  const [seen, ...more] = await s.suggestions();
  assert.equal(more.length, 0);
  assert.equal(seen.kind, "suggestion");
  assert.equal(seen.sessionKey, s.key);
  assert.equal(seen.runId, null);
  assert.deepEqual(seen.suggestion, { runId: "r1", text: "Show me the plan" });
  assert.ok(!JSON.stringify(seen.payload).includes("plan"));
});

test("one that is early, late, for another turn or without a turn is dropped", async () => {
  const s = await session();
  s.suggest("t0");
  await s.submit("r1");
  s.start("r1", "t1");
  s.suggest("t1");
  s.complete("r1");
  s.suggest("t0");
  s.suggest(undefined);
  await s.submit("r2");
  s.start("r2", "t2");
  // The guess of the first turn arrives while the second runs, and after it.
  s.suggest("t1");
  s.complete("r2");
  s.suggest("t1");
  assert.deepEqual(await s.suggestions(), []);
  s.suggest("t2", "And now?");
  assert.deepEqual(
    (await s.suggestions()).map((e) => e.suggestion),
    [{ runId: "r2", text: "And now?" }],
  );
  // No dropped one reaches the listeners under another kind.
  assert.ok(!JSON.stringify(s.seen).includes("Show me the plan"));
});

test("a turn frame that names no session breaks nothing", async () => {
  const s = await session();
  await s.submit("r1");
  s.sessionless("message.start", { turn_id: "t0" });
  s.sessionless("message.complete", { status: "complete" });
  s.start("r1", "t1");
  s.complete("r1");
  s.suggest("t1");
  const [seen] = await s.suggestions();
  assert.deepEqual(seen.suggestion, { runId: "r1", text: "Show me the plan" });
});
