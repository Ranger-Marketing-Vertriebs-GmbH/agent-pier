import test from "node:test";
import assert from "node:assert/strict";
import { routineFixture } from "../helpers/native-routines-fixture.js";
import { NativeHeartbeats } from "../../server/features/assistants/native-heartbeats.js";
import { finishRebind } from "../../server/features/assistants/chat-rebind.js";

// Check-ins and routines that commit into the main chat follow it across an owner's
// /reset or /new: OpenClaw follows the chat itself, so AgentPier never re-creates a
// job. What chat-rebind.js still does is read the bindings OpenClaw 2026.11.3 had
// re-created: their earlier job ids, and a re-creation left half done.

function setup(t) {
  const f = routineFixture(t);
  f.store.updateAssistant(
    f.id,
    {
      capabilities: { memory: true, reminders: true },
      heartbeat: { enabled: true, interval: "1h", start: 0, end: 24, timeZone: "UTC" },
    },
    f.store.getAssistant(f.id).revision,
  );
  // Fresh ids per job (the shared fixture counts the jobs it holds), and run records.
  const call = f.assistants.runtime.client.call;
  let next = 0;
  const runs = new Map();
  f.assistants.runtime.client.call = async (method, input) => {
    if (method === "cron.add") {
      f.calls.push({ method, input });
      const job = { ...input, id: `job-${(next += 1)}`, updatedAtMs: 1, state: {} };
      f.jobs.set(job.id, job);
      return { job };
    }
    if (method === "cron.runs") return { entries: runs.get(input.id) || [] };
    return call(method, input);
  };
  const heartbeats = new NativeHeartbeats({
    reminders: f.reminders,
    notifications: { notify: async () => {} },
  });
  const binding = (kind) => f.reminders.bindings.list(f.id).find((b) => b.kind === kind);
  const job = (kind) => f.jobs.get(binding(kind).nativeId);
  return { ...f, heartbeats, runs, binding, job };
}

test("a reset report and a refused commit leave the jobs as they are", async (t) => {
  const f = setup(t);
  await f.heartbeats.sync(f.id);
  await f.routines.create(f.id, f.input);
  const ids = [...f.jobs.keys()];
  const { url, token } = await f.reminders.start();
  const response = await fetch(`${url}/complete/${f.binding("heartbeat").id}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      jobId: f.job("heartbeat").id,
      runAtMs: 1,
      status: "ok",
      summary: "Dentist moved.",
      deliveryStatus: "not-delivered",
      deliveryError: "session rebound for sessionKey: session",
    }),
  });
  assert.ok(response.ok, String(response.status));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([...f.jobs.keys()], ids);
  assert.equal(f.reminders.followChat, undefined);
});

test("a routine moved to another chat is updated in place", async (t) => {
  const f = setup(t);
  await f.routines.create(f.id, f.input);
  const old = f.job("routine");
  const conversation = f.store.getConversation(f.channel.conversationId);
  f.store.db
    .prepare("UPDATE conversations SET session_key=?, body=? WHERE id=?")
    .run(
      "session-2",
      JSON.stringify({ ...conversation, runtimeSessionKey: "session-2" }),
      conversation.id,
    );
  await f.routines.sync(f.id);
  assert.equal(f.job("routine").id, old.id);
  assert.ok(f.calls.some((c) => c.method === "cron.update"));
  assert.equal(f.calls.filter((c) => c.method === "cron.add").length, 1);
});

test("a binding re-created on an earlier runtime keeps its runs and late results", async (t) => {
  const f = setup(t);
  const routine = await f.routines.create(f.id, f.input);
  const now = f.job("routine");
  f.reminders.bindings.patch(f.binding("routine").id, {
    previousNativeIds: ["job-earlier"],
  });
  f.runs.set("job-earlier", [{ runAtMs: 100, status: "ok" }]);
  f.runs.set(now.id, [{ runAtMs: 200, status: "ok" }]);
  const history = await f.routines.runs(f.id, routine.id);
  assert.deepEqual(
    history.entries.map((e) => e.runAtMs),
    [200, 100],
  );
  // A late completion of the earlier job still belongs to the routine.
  await f.reminders.complete(routine.id, {
    jobId: "job-earlier",
    runAtMs: 150,
    status: "ok",
    summary: "Late result.",
  });
  assert.equal(
    f.routines.results.forConversation(f.channel.conversationId).at(-1)?.text,
    "Late result.",
  );
});

test("a re-creation a lost Gateway left half done is finished by the next sync", async (t) => {
  const f = setup(t);
  await f.heartbeats.sync(f.id);
  await f.routines.create(f.id, f.input);
  // As 2026.11.3's re-creation left it: the old job removed, its successor not added.
  for (const kind of ["heartbeat", "routine"]) {
    const from = f.job(kind).id;
    const listed = await f.reminders.jobs(f.store.getAssistant(f.id));
    const {
      id: _id,
      revision: _revision,
      runState: _runState,
      ...routine
    } = listed.find((job) => job.id === from);
    f.reminders.bindings.patch(f.binding(kind).id, { rebind: { from, routine } });
    f.jobs.delete(from);
  }
  await f.heartbeats.sync(f.id);
  await f.routines.sync(f.id);
  for (const kind of ["heartbeat", "routine"]) {
    assert.ok(f.job(kind), kind);
    assert.ok(!f.binding(kind).rebind, kind);
    assert.equal(f.binding(kind).previousNativeIds.length, 1, kind);
  }
  assert.equal(f.jobs.size, 2);
});

test("a pending re-creation without a marker never adopts another job", async () => {
  const added = [];
  const patches = [];
  const reminders = {
    scheduler: () => ({
      remove: async () => assert.fail("nothing of its own is listed"),
      add: async ({ routine }) => (added.push(routine), { id: "job-new" }),
    }),
    bindings: { patch: (id, patch) => patches.push(patch) },
  };
  const binding = { id: "b", rebind: { from: "job-old", routine: { marker: null } } };
  // Someone else's job without a marker of AgentPier's.
  const jobs = [{ id: "job-user", marker: null }];
  const next = await finishRebind(reminders, {}, binding, jobs);
  assert.equal(next.id, "job-new");
  assert.equal(added.length, 1);
  assert.equal(patches[0].nativeId, "job-new");
});
