// The pipeline schedules over the real run queue: due times, catch-up, skips, failures
// with one notification, restarts and changes by the owner. Synthetic engine and clock.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daily, local, scheduleFixture } from "../helpers/schedule-fixture.js";
import { ScheduleStore } from "../../server/features/pipelines/schedule-store.js";
import { MAX_SCHEDULES } from "../../server/features/pipelines/run-schedules.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { problem } from "../../server/lib/storage.js";

const copy = serverMessages.pipelineSchedules;

test("a due schedule queues one run from the default branch and follows it", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  assert.equal(s.row(id).nextRunAt, local(2027, 1, 4, 7));
  await s.at(local(2027, 1, 4, 6, 59, 59));
  assert.equal(s.items().length, 0);

  await s.at(local(2027, 1, 4, 7));
  const [item] = s.items();
  assert.deepEqual(item.source, { kind: "schedule", id });
  assert.equal(item.task, "Check the releases");
  const run = s.f.engine.get(item.id);
  assert.equal(run.baseBranch, "main");
  assert.equal(run.expectedProjectId, "project");
  assert.deepEqual(s.row(id).lastRun, {
    id: item.id,
    at: local(2027, 1, 4, 7),
    status: "running",
  });
  assert.equal(s.row(id).nextRunAt, local(2027, 1, 5, 7));
  await s.at(local(2027, 1, 4, 7, 0, 10));
  assert.equal(s.items().length, 1);

  s.signals.length = 0;
  await s.f.end();
  assert.equal(s.row(id).lastRun.status, "completed");
  assert.ok(s.signals.includes("project"), "a run that ends signals the topic");
  await s.at(local(2027, 1, 5, 7));
  assert.equal(s.items().length, 2);
  assert.deepEqual(s.notices, [], "normal runs notify nobody");
  assert.deepEqual(s.errors, []);
});

test("the queue's limit holds back a scheduled run like any other", async (t) => {
  const s = scheduleFixture(t);
  s.queue.add("project", { pipelineId: "definition", task: "Busy" });
  await s.queue.idle();
  const { id } = s.create();
  await s.at(local(2027, 1, 4, 7));
  assert.equal(s.row(id).lastRun.state, "queued");
  await s.f.end();
  await s.queue.idle();
  assert.equal(s.row(id).lastRun.status, "running");
});

test("times missed while AgentPier was off are caught up by exactly one run", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  await s.restart(local(2027, 1, 9, 12));
  assert.equal(s.items().length, 1);
  assert.equal(s.row(id).nextRunAt, local(2027, 1, 10, 7));
  await s.f.end();
  await s.restart(local(2027, 1, 9, 13));
  await s.at(local(2027, 1, 10, 6, 59));
  assert.equal(s.items().length, 1);
});

for (const [name, waits] of [
  ["runs", false],
  ["waits for the owner", true],
])
  test(`a due time is skipped while the previous run ${name}`, async (t) => {
    const s = scheduleFixture(t, { gate: waits });
    const { id } = s.create();
    await s.at(local(2027, 1, 4, 7));
    if (waits) await s.f.end();
    assert.equal(s.row(id).lastRun.status, waits ? "awaiting-human" : "running");
    await s.at(local(2027, 1, 5, 7));
    assert.equal(s.items().length, 1);
    assert.equal(s.row(id).skippedAt, local(2027, 1, 5, 7));
    assert.equal(s.row(id).nextRunAt, local(2027, 1, 6, 7));
    assert.deepEqual(s.notices, []);
    // Once it is over, the skipped time is not made up for; the next one runs.
    await s.f.engine.cancel(s.row(id).lastRun.id);
    await s.at(local(2027, 1, 5, 9));
    assert.equal(s.items().length, 1);
    await s.at(local(2027, 1, 6, 7));
    assert.equal(s.items().length, 2);
    assert.equal(s.row(id).skippedAt, null);
  });

test("a previous run that still waits in the queue skips the next one too", async (t) => {
  const s = scheduleFixture(t);
  s.queue.add("project", { pipelineId: "definition", task: "Busy" });
  await s.queue.idle();
  const { id } = s.create();
  await s.at(local(2027, 1, 4, 7));
  await s.at(local(2027, 1, 5, 7));
  assert.equal(s.items().length, 2);
  assert.equal(s.row(id).skippedAt, local(2027, 1, 5, 7));
});

test("a restart between recording the due time and adding the item adds it once", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  // The disk fails exactly when the item is added: the reservation is saved already.
  const add = t.mock.method(s.queue, "add", () => {
    throw Object.assign(new Error("disk"), { code: "ENOSPC" });
  });
  await s.at(local(2027, 1, 4, 7));
  assert.equal(add.mock.callCount(), 1);
  const reserved = s.saved().schedules[0];
  assert.equal(reserved.run.pending, true);
  assert.equal(reserved.countFrom, local(2027, 1, 4, 7));
  assert.equal(s.items().length, 0);

  await s.restart(local(2027, 1, 4, 7));
  assert.deepEqual(
    s.items().map((item) => item.id),
    [reserved.run.id],
  );
  assert.equal(s.saved().schedules[0].run.pending, undefined);
  await s.restart(local(2027, 1, 4, 7, 0, 1));
  assert.equal(s.items().length, 1);
  assert.equal(s.row(id).lastRun.id, reserved.run.id);
});

for (const [name, itemRemoved] of [
  ["its item is queued", false],
  ["only its run is left", true],
])
  test(`a restart before the added item is recorded adds no second one: ${name}`, async (t) => {
    const s = scheduleFixture(t);
    s.create();
    await s.at(local(2027, 1, 4, 7));
    const [{ id }] = s.items();
    if (itemRemoved) s.queue.remove("project", id);
    const saved = s.saved();
    await s.restart(local(2027, 1, 4, 7), () => {
      saved.schedules[0].run = { id, at: local(2027, 1, 4, 7), pending: true };
      fs.writeFileSync(s.file, JSON.stringify(saved));
    });
    assert.deepEqual(
      s.items().map((item) => item.id),
      itemRemoved ? [] : [id],
    );
    assert.equal(s.saved().schedules[0].run.pending, undefined);
    assert.deepEqual(s.errors, []);
    assert.equal(s.f.launches.length, 1);
  });

test("a start that fails shows its reason and notifies once until one works again", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  s.state.broken = problem("Pipeline gone", 404);
  await s.at(local(2027, 1, 4, 7));
  assert.deepEqual(s.row(id).error, {
    message: "Pipeline gone",
    at: local(2027, 1, 4, 7),
  });
  assert.equal(s.row(id).lastRun, null);
  assert.equal(s.notices.length, 1);
  assert.deepEqual(
    { ...s.notices[0], eventId: "" },
    {
      kind: "schedule-failed",
      eventId: "",
      projectId: "project",
      scheduleId: id,
      label: "Release check",
    },
  );
  // Another day, another reason, a restart: still the same episode.
  s.state.broken = problem("Profile gone", 409);
  await s.at(local(2027, 1, 5, 7));
  await s.restart(local(2027, 1, 6, 8));
  assert.equal(s.row(id).error.message, "Profile gone");
  assert.equal(s.notices.length, 1);

  s.state.broken = null;
  await s.at(local(2027, 1, 7, 7));
  assert.equal(s.row(id).error, null);
  assert.equal(s.items().length, 1);
  await s.f.end();
  s.state.broken = problem("Pipeline gone", 404);
  await s.at(local(2027, 1, 8, 7));
  assert.equal(s.notices.length, 2);
  assert.notEqual(s.notices[0].eventId, s.notices[1].eventId);
});

test("a full queue and a project that is gone fail the start", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  for (let i = 0; i < 201; i += 1)
    s.queue.add("project", { pipelineId: "definition", task: `Item ${i}` }) &&
      i === 0 &&
      (await s.queue.idle());
  await s.at(local(2027, 1, 4, 7));
  assert.equal(s.row(id).error.message, serverMessages.pipelineQueue.full);
  s.known.delete("project");
  await s.at(local(2027, 1, 5, 7));
  assert.equal(s.saved().schedules[0].error.message, "Project not found");
  assert.equal(s.notices.length, 1);
});

test("an item the queue cannot start fails the schedule, and the next one replaces it", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  const start = t.mock.method(s.f.engine, "start", async () => {
    throw problem("No remote", 409);
  });
  await s.at(local(2027, 1, 4, 7));
  assert.equal(s.row(id).error.message, "No remote");
  assert.equal(s.row(id).lastRun.state, "failed");
  await s.at(local(2027, 1, 5, 7));
  assert.equal(s.items().length, 1, "failed items do not pile up");
  assert.equal(s.notices.length, 1);

  start.mock.restore();
  // Start again on the queue's item ends the failure as well.
  s.queue.retry("project", s.items()[0].id);
  await s.queue.idle();
  assert.equal(s.row(id).error, null);
  assert.equal(s.saved().schedules[0].notified, false);
});

test("neither an edit nor a pause is followed by a catch-up", async (t) => {
  const s = scheduleFixture(t, { now: local(2027, 1, 4, 12) });
  const { id } = s.create({ when: daily("13:00") });
  const body = { pipelineId: "definition", task: "Check", when: daily("11:00") };
  // Moved to a time that passed today already.
  await s.schedules.update("project", id, body);
  await s.at(local(2027, 1, 4, 14));
  assert.equal(s.items().length, 0);
  assert.equal(s.row(id).nextRunAt, local(2027, 1, 5, 11));

  await s.schedules.update("project", id, { ...body, paused: true });
  assert.equal(s.row(id).nextRunAt, null);
  await s.at(local(2027, 1, 7, 12));
  assert.equal(s.items().length, 0);
  await s.schedules.update("project", id, body);
  await s.at(local(2027, 1, 7, 12, 1));
  assert.equal(s.items().length, 0);
  await s.at(local(2027, 1, 8, 11));
  assert.equal(s.items().length, 1);
});

test("an edit right after a due time still runs it, and a later time the same day too", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  s.clock.now = local(2027, 1, 4, 7, 0, 5);
  await s.schedules.update("project", id, {
    pipelineId: "definition",
    task: "New task",
    when: daily("09:00"),
  });
  await s.queue.idle();
  assert.deepEqual(
    s.items().map((item) => item.task),
    ["Check the releases"],
  );
  await s.f.end();
  await s.at(local(2027, 1, 4, 9));
  assert.equal(s.items().length, 2);
});

test("a clock set back repeats nothing; one that was far ahead counts again", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  await s.at(local(2027, 1, 4, 7));
  await s.f.end();
  await s.at(local(2027, 1, 4, 6, 30));
  await s.at(local(2027, 1, 4, 7));
  assert.equal(s.items().length, 1);
  // The clock jumps a year ahead, then is corrected.
  await s.at(local(2028, 1, 4, 8));
  await s.f.end();
  assert.equal(s.items().length, 2);
  await s.at(local(2027, 1, 4, 8));
  assert.equal(s.row(id).nextRunAt, local(2027, 1, 5, 7));
  await s.at(local(2027, 1, 5, 7));
  assert.equal(s.items().length, 3);
});

test("Start now runs at once, also while paused, but not beside an unfinished run", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create({ paused: true });
  const started = await s.schedules.startNow("project", id);
  assert.equal(started.paused, true);
  await s.queue.idle();
  assert.equal(s.row(id).lastRun.status, "running");
  await assert.rejects(s.schedules.startNow("project", id), {
    status: 409,
    message: copy.unfinished,
  });
  await s.f.end();
  // Two clicks at once start one run.
  const both = await Promise.allSettled([
    s.schedules.startNow("project", id),
    s.schedules.startNow("project", id),
  ]);
  assert.deepEqual(both.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(s.items().length, 2);
  // A refusal answers the owner; it neither notifies nor marks the schedule.
  await s.queue.idle();
  await s.f.end();
  s.state.broken = problem("Pipeline gone", 404);
  await assert.rejects(s.schedules.startNow("project", id), { status: 404 });
  assert.equal(s.row(id).error, null);
  assert.deepEqual(s.notices, []);
});

test("input is checked, and a project holds a limited number of schedules", async (t) => {
  const s = scheduleFixture(t);
  for (const [input, message] of [
    [{ when: { repeat: "cron", time: "07:00" } }, copy.invalidWhen],
    [{ paused: "no" }, copy.invalidPaused],
    [{ task: "  " }, serverMessages.pipelineQueue.invalidTask],
  ])
    assert.throws(() => s.create(input), { status: 400, message });
  s.state.broken = problem("Not startable", 409);
  assert.throws(() => s.create(), { status: 409 });
  s.state.broken = null;
  const { id } = s.create();
  // A broken pipeline does not keep the owner from pausing its schedule.
  s.state.broken = problem("Not startable", 409);
  const paused = await s.schedules.update("project", id, {
    pipelineId: "definition",
    task: "Check",
    when: daily(),
    paused: true,
  });
  assert.equal(paused.paused, true);
  s.state.broken = null;
  for (let i = 1; i < MAX_SCHEDULES; i += 1) s.create();
  assert.throws(() => s.create(), { status: 409, message: copy.tooMany });
  assert.throws(() => s.schedules.get("other", id), { status: 404 });
});

test("a project being deleted starts nothing and reports nothing", async (t) => {
  const s = scheduleFixture(t);
  const { id } = s.create();
  s.queue.startGuard = () => {
    throw problem("Being deleted", 409);
  };
  await s.at(local(2027, 1, 4, 7));
  assert.equal(s.items().length, 0);
  assert.equal(s.row(id).error, null);
  assert.deepEqual(s.notices, []);
  assert.throws(() => s.create(), { status: 409 });
});

test("the store moves and removes a project's schedules and survives damage", async (t) => {
  const s = scheduleFixture(t);
  s.create();
  const { store } = s.schedules;
  store.moveProject("project", "other");
  assert.equal(store.ownsProject("project"), false);
  assert.equal(store.of("other").length, 1);
  assert.equal(new ScheduleStore({ dataDir: s.f.dir }).of("other").length, 1);
  store.removeProject("other");
  assert.deepEqual(s.saved().schedules, []);

  s.create();
  const good = s.saved();
  good.schedules.push({ id: "broken" });
  fs.writeFileSync(s.file, JSON.stringify(good));
  const lines = [];
  const open = () => new ScheduleStore({ dataDir: s.f.dir, log: (l) => lines.push(l) });
  assert.equal(open().all().length, 1);
  assert.deepEqual(lines, ["pipeline-schedules: dropped-invalid count=1"]);
  // A damaged file, or a newer version's, is set aside with its content.
  for (const text of ["{", JSON.stringify({ ...good, version: 2 })]) {
    fs.writeFileSync(s.file, text);
    assert.deepEqual(open().all(), []);
    const kept = fs
      .readdirSync(path.dirname(s.file))
      .filter((name) => name.startsWith("pipeline-schedules.json.unusable-"));
    assert.ok(
      kept.some(
        (name) => fs.readFileSync(path.join(path.dirname(s.file), name), "utf8") === text,
      ),
    );
  }
});

test("a failed save keeps memory and file alike, and the next pass tries again", async (t) => {
  const s = scheduleFixture(t);
  s.create();
  const save = t.mock.method(s.schedules.store, "save", () => {
    throw Object.assign(new Error("disk"), { code: "ENOSPC" });
  });
  await s.at(local(2027, 1, 4, 7));
  assert.equal(s.errors.length, 1);
  assert.equal(s.items().length, 0, "nothing is queued that is not recorded");
  save.mock.restore();
  await s.at(local(2027, 1, 4, 7, 0, 10));
  assert.equal(s.items().length, 1);
});
