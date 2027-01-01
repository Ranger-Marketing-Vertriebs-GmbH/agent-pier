// The owner's schedule routes over HTTP: the whole life of a schedule, what is refused,
// the audit log, the live topic, and that users and MCP clients cannot reach them.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setup } from "../helpers/mcp-pipeline-fixture.js";
import { openLive } from "../helpers/live-socket.js";
import { auditRows } from "../helpers/project-rebind.js";
import { signedInUser } from "../helpers/users.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const copy = serverMessages.pipelineSchedules;

async function scheduleApp(t) {
  const c = await setup(t);
  const call = async (endpoint, method = "GET", body, options = {}) => {
    const response = await c.app.request(endpoint, { method, body, ...options });
    const text = await response.text();
    return {
      status: response.status,
      body: text.startsWith("{") ? JSON.parse(text) : text,
    };
  };
  const base = `/api/pipeline-schedules/${c.project.id}`;
  const body = (extra = {}) => ({
    pipelineId: c.pipeline.id,
    task: "Check the releases",
    when: { repeat: "daily", time: "07:00" },
    ...extra,
  });
  return { ...c, call, base, body };
}

test("the owner creates, reads, edits, pauses, starts and deletes a schedule", async (t) => {
  const c = await scheduleApp(t);
  const made = await c.call(c.base, "POST", c.body());
  assert.equal(made.status, 201);
  const { id } = made.body.schedule;
  const list = await c.call(c.base);
  assert.equal(list.status, 200);
  assert.equal(
    list.body.timeZone,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    "the host's time zone",
  );
  assert.deepEqual(list.body.schedules, [made.body.schedule]);
  assert.equal(made.body.schedule.pipelineName, "Build");
  assert.ok(made.body.schedule.nextRunAt > Date.now());

  const when = { repeat: "weekly", time: "18:30", weekday: 5 };
  const edited = await c.call(`${c.base}/${id}`, "PUT", c.body({ when, paused: true }));
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.body.schedule.when, when);
  assert.equal(edited.body.schedule.nextRunAt, null);

  const started = await c.call(`${c.base}/${id}/start`, "POST");
  assert.equal(started.status, 201);
  const runId = started.body.schedule.lastRun.id;
  const queue = await c.call(`/api/pipeline-queue/${c.project.id}`);
  assert.deepEqual(
    queue.body.items.map((item) => [item.id, item.source]),
    [[runId, { kind: "schedule", id }]],
  );
  const twice = await c.call(`${c.base}/${id}/start`, "POST");
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error, copy.unfinished);

  // The run stays when its schedule is deleted.
  assert.equal((await c.call(`${c.base}/${id}`, "DELETE")).status, 204);
  assert.deepEqual((await c.call(c.base)).body.schedules, []);
  await c.services.pipelineQueue.changed();
  assert.equal((await c.call(`/api/pipeline-runs/${runId}`)).status, 200);

  for (const type of ["created", "updated", "started", "deleted"]) {
    const rows = auditRows(c.app, `pipeline.${type}`).filter(
      (row) => row.details?.kind === "schedule" && row.outcome === "success",
    );
    assert.equal(rows.length, 1, type);
    assert.doesNotMatch(JSON.stringify(rows), /Check the releases/);
  }
});

test("bad input, unknown projects and another project's schedule are refused", async (t) => {
  const c = await scheduleApp(t);
  const { id } = (await c.call(c.base, "POST", c.body())).body.schedule;
  for (const [extra, status] of [
    [{ when: "0 7 * * *" }, 400],
    [{ when: undefined }, 400],
    [{ task: "" }, 400],
    [{ paused: 1 }, 400],
    [{ pipelineId: "missing" }, 404],
  ]) {
    assert.equal((await c.call(c.base, "POST", c.body(extra))).status, status);
    assert.equal((await c.call(`${c.base}/${id}`, "PUT", c.body(extra))).status, status);
  }
  const other = `/api/pipeline-schedules/${c.other.id}`;
  for (const [endpoint, method, body] of [
    [`${other}/${id}`, "PUT", c.body()],
    [`${other}/${id}`, "DELETE"],
    [`${other}/${id}/start`, "POST"],
    ["/api/pipeline-schedules/missing", "GET"],
    ["/api/pipeline-schedules/missing", "POST", c.body()],
  ])
    assert.equal((await c.call(endpoint, method, body)).status, 404, endpoint);
  assert.equal((await c.call(c.base)).body.schedules.length, 1);
});

test("restricted users cannot reach schedules, and no MCP tool names them", async (t) => {
  const c = await scheduleApp(t);
  const { id } = (await c.call(c.base, "POST", c.body())).body.schedule;
  const { cookie } = await signedInUser(c.app);
  for (const [endpoint, method, body] of [
    [c.base, "GET"],
    [c.base, "POST", c.body()],
    [`${c.base}/${id}`, "PUT", c.body({ paused: true })],
    [`${c.base}/${id}`, "DELETE"],
    [`${c.base}/${id}/start`, "POST"],
  ]) {
    const { status } = await c.call(endpoint, method, body, { headers: { cookie } });
    assert.ok([403, 404].includes(status), `${method} ${endpoint}: ${status}`);
  }
  const { schedules } = (await c.call(c.base)).body;
  assert.deepEqual(
    schedules.map((row) => [row.id, row.paused, row.lastRun]),
    [[id, false, null]],
  );
  const names = c.tools.list(c.grant).map((tool) => tool.name);
  assert.ok(names.length > 0);
  assert.ok(!names.some((name) => /schedule/i.test(name)), names.join());
});

test("the live topic pushes writes and the scheduled run's state", async (t) => {
  const c = await scheduleApp(t);
  const topic = `pipeline.schedules:${c.project.id}`;
  const live = openLive(c.app);
  t.after(() => live.ws.close());
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic });
  const snapshot = await live.next((frame) => frame.topic === topic);
  assert.deepEqual(snapshot.data, (await c.call(c.base)).body);
  const row = (data) => data?.schedules?.[0];
  const until = (matches) =>
    live.next((frame) => frame.topic === topic && matches(row(frame.data)), 10000);
  const { id } = (await c.call(c.base, "POST", c.body())).body.schedule;
  await until((schedule) => schedule?.id === id);
  const { lastRun } = (await c.call(`${c.base}/${id}/start`, "POST")).body.schedule;
  await until((schedule) => schedule?.lastRun?.status === "running");
  await c.services.pipelines.cancel(lastRun.id);
  await until((schedule) => schedule?.lastRun?.status === "cancelled");
});

test("a schedule survives a restart of the application", async (t) => {
  const c = await scheduleApp(t);
  const { schedule } = (await c.call(c.base, "POST", c.body())).body;
  await c.app.restart();
  const read = await c.call(c.base);
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.schedules, [schedule]);
});

test("a repository with a remote is run from its default branch", async (t) => {
  const c = await scheduleApp(t);
  const git = (...args) => execFileSync("git", args, { cwd: c.app.project });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "fixture@example.com");
  git("config", "user.name", "Fixture");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("remote", "add", "origin", c.app.project);
  git("fetch", "-q", "origin");
  git("remote", "set-head", "origin", "main");
  // The owner works on another branch; the schedule does not follow the checkout.
  git("checkout", "-q", "-b", "feature");
  const project = await c.services.memory.register(c.app.project);
  const base = `/api/pipeline-schedules/${project.id}`;
  const { id } = (await c.call(base, "POST", c.body())).body.schedule;
  const { schedule } = (await c.call(`${base}/${id}/start`, "POST")).body;
  const item = c.services.pipelineQueue.find(schedule.lastRun.id);
  assert.equal(item.baseBranch, "main");
});
