import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RunStore, normalizeRun } from "../../server/features/pipelines/run-store.js";
import { VerificationRunner } from "../../server/features/pipelines/verify-runner.js";
import { fixture } from "../helpers/pipeline-engine.js";
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-run-storage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("independent run stores reject stale writes without erasing a newer durable transition", (t) => {
  const dir = temporary(t),
    a = new RunStore(dir),
    b = new RunStore(dir);
  t.after(() => {
    a.close();
    b.close();
  });
  a.create({ id: "run", status: "running" });
  const stale = a.get("run"),
    fresh = b.get("run");
  fresh.status = "cancelled";
  b.save(fresh);
  stale.status = "completed";
  assert.throws(() => a.save(stale), { status: 409 });
  assert.equal(a.get("run").status, "cancelled");
});
test("run database and verification receipt symlinks never grant access outside private storage", async (t) => {
  const dir = temporary(t),
    outside = path.join(dir, "outside");
  fs.writeFileSync(outside, "private");
  fs.mkdirSync(path.join(dir, "pipeline-runs"));
  fs.symlinkSync(outside, path.join(dir, "pipeline-runs", "runs.sqlite"));
  assert.throws(() => new RunStore(dir), { status: 409 });
  assert.equal(fs.readFileSync(outside, "utf8"), "private");
  const runner = new VerificationRunner({ directory: dir });
  fs.mkdirSync(path.join(dir, "external"));
  fs.writeFileSync(
    path.join(dir, "external", "result.json"),
    '{"status":"pass","steps":[]}',
  );
  fs.symlinkSync(path.join(dir, "external"), path.join(dir, "verification", "forged"));
  await assert.rejects(
    runner.inspect({ id: "forged", startedAt: new Date().toISOString() }),
    { status: 409 },
  );
});
test("closing rejects new launches and waits for an existing run operation before closing storage", async (t) => {
  const f = fixture(t);
  let release;
  const original = f.driver.start;
  f.driver.start = async (input) => {
    await new Promise((r) => {
      release = r;
    });
    return original(input);
  };
  const first = f.engine.start({ pipelineId: "definition", cwd: f.dir, task: "Task" });
  while (!release) await new Promise((r) => setImmediate(r));
  const close = f.engine.close();
  await assert.rejects(
    f.engine.start({ pipelineId: "definition", cwd: f.dir, task: "Late" }),
    { status: 503 },
  );
  release();
  await first;
  await close;
});

test("recovery adopts a prepared owned workspace before the missing first launch", async (t) => {
  const f = fixture(t);
  const prepared = path.join(f.dir, "already-prepared");
  fs.mkdirSync(prepared);
  f.workspace.prepare = async (input) => ({
    runId: input.runId,
    cwd: prepared,
    projectRoot: f.dir,
    projectId: "project",
    branch: "owned",
    baseSha: "head",
  });
  const { compileSnapshot } =
    await import("../../server/features/pipelines/graph-navigation.js");
  const graph = compileSnapshot(f.definitions.snapshot());
  f.engine.store.create({
    id: "interrupted-provision",
    pipelineId: "definition",
    pipelineName: "Test",
    task: "Task",
    cwd: f.dir,
    baseBranch: "main",
    status: "running",
    phase: "provisioning",
    ...graph,
    currentNodeId: graph.entry,
    workingDir: "",
    executionLog: [],
    loopState: {},
    createdAt: new Date().toISOString(),
  });
  await f.engine.recover();
  const run = f.engine.get("interrupted-provision");
  assert.equal(run.workingDir, prepared);
  assert.equal(run.status, "running");
  assert.equal(f.launches.length, 1);
  await f.engine.recover();
  assert.equal(f.launches.length, 1);
});

test("recovery after durable loop reset launches one repair without consuming another iteration", async (t) => {
  const f = fixture(t, { loop: true });
  const r = await f.engine.start({ pipelineId: "definition", cwd: f.dir, task: "Task" });
  await f.end();
  const save = f.engine.store.save.bind(f.engine.store);
  let interrupted = false;
  f.engine.store.save = (run) => {
    const result = save(run);
    if (!interrupted && run.loopState["review->build"]?.iterations === 1) {
      interrupted = true;
      throw Error("simulated process interruption after durable reset");
    }
    return result;
  };
  await f.end({
    result: "fail",
    summary: "Repair",
    findings: [{ severity: "high", title: "Issue" }],
  });
  assert.equal(f.launches.length, 2);
  await f.restart();
  assert.equal(f.launches.length, 3);
  assert.equal(f.engine.get(r.id).currentNodeId, "build");
  assert.equal(f.engine.get(r.id).loopState["review->build"].iterations, 1);
});

test("an interrupted operator reconciliation resumes its proven successful verdict", async (t) => {
  const f = fixture(t),
    r = await f.engine.start({ pipelineId: "definition", cwd: f.dir, task: "Task" });
  // A clean exit whose owned process group was not yet proven stopped.
  await f.end(undefined, {
    status: "failed",
    exitCode: 0,
    isError: true,
    quiesced: false,
  });
  f.outcomes.set(f.launches[0].sessionId, {
    status: "completed",
    exitCode: 0,
    quiesced: true,
  });
  const save = f.engine.store.save.bind(f.engine.store);
  let interrupted = false;
  f.engine.store.save = (run) => {
    const result = save(run);
    if (!interrupted && run.status === "running") {
      interrupted = true;
      throw Error("simulated process interruption");
    }
    return result;
  };
  await assert.rejects(f.engine.gate(r.id, { action: "reconcile" }), /simulated/);
  await f.restart();
  assert.equal(f.engine.get(r.id).status, "completed");
  assert.equal(f.launches.length, 1);
});

test("verification reads an opened receipt safely while its pathname is atomically replaced", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-receipt-race-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const runner = new VerificationRunner({ directory });
  const job = { id: "fixture", startedAt: new Date().toISOString() };
  const folder = runner.folder(job);
  fs.mkdirSync(folder);
  const heartbeat = path.join(folder, "heartbeat.json"),
    replacement = path.join(folder, "replacement.json");
  fs.writeFileSync(heartbeat, JSON.stringify({ at: Date.now() }));
  fs.writeFileSync(replacement, JSON.stringify({ at: Date.now() }));
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...args) => {
    const fd = open(file, ...args);
    if (file === heartbeat && fs.existsSync(replacement))
      fs.renameSync(replacement, heartbeat);
    return fd;
  });
  assert.deepEqual(await runner.inspect(job), { status: "running" });
});

test("a run persisted with one active turn loads, recovers and finishes", async (t) => {
  const f = fixture(t);
  const run = await f.engine.start({
    pipelineId: "definition",
    cwd: f.dir,
    task: "Task",
  });
  // Rewrite the stored run into the shape earlier builds persisted.
  const stored = f.engine.store.get(run.id);
  stored.activeTurn = stored.activeTurns.build;
  delete stored.activeTurns;
  f.engine.store.save(stored);
  const raw = () => {
    const db = new DatabaseSync(path.join(f.dir, "pipeline-runs", "runs.sqlite"));
    try {
      return JSON.parse(db.prepare("SELECT doc FROM runs WHERE id=?").get(run.id).doc);
    } finally {
      db.close();
    }
  };
  assert.equal(raw().activeTurn.nodeId, "build");
  await f.restart();
  const loaded = f.engine.get(run.id);
  assert.equal(loaded.activeTurn, undefined);
  assert.equal(loaded.activeTurns.build.sessionId, f.launches[0].sessionId);
  assert.equal(f.launches.length, 1, "the recorded turn is not launched again");
  await f.end({ result: "pass", summary: "Done" });
  const finished = f.engine.get(run.id);
  assert.equal(finished.status, "completed");
  assert.deepEqual(finished.activeTurns, {});
  // The next save writes the current shape.
  assert.equal(Object.hasOwn(raw(), "activeTurn"), false);
});

test("a run an earlier build saved last keeps only that build's active turn", () => {
  // An earlier build keeps fields it does not know, so `activeTurns` may be stale.
  const stale = { turnId: "t1", nodeId: "build" };
  const live = { turnId: "t2", nodeId: "build" };
  const cases = [
    [{ activeTurns: { build: stale }, activeTurn: null }, {}],
    [{ activeTurns: { build: stale }, activeTurn: live }, { build: live }],
    [
      { activeTurns: { review: stale }, activeTurn: { ...live, nodeId: "fix" } },
      { fix: { ...live, nodeId: "fix" } },
    ],
    [{ activeTurns: { build: stale } }, { build: stale }],
  ];
  for (const [run, expected] of cases)
    assert.deepEqual(
      normalizeRun({ nodes: [], executionLog: [], ...run }).activeTurns,
      expected,
    );
});
test("a removed run is announced once, and run filters use the field indexes", (t) => {
  const dir = temporary(t),
    removed = [],
    store = new RunStore(dir, () => {}, { onRemove: (id) => removed.push(id) });
  t.after(() => store.close());
  store.create({ id: "a", status: "completed", projectId: "p1" });
  store.create({ id: "b", status: "running", projectId: "p2" });
  store.remove("a");
  store.remove("a");
  assert.deepEqual(removed, ["a"]);
  const plan = (sql, ...args) =>
    store.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...args)
      .map((row) => row.detail)
      .join("\n");
  assert.match(
    plan(
      "SELECT doc FROM runs WHERE json_extract(doc,'$.status')=? ORDER BY rowid DESC",
      "x",
    ),
    /runs_status/,
  );
  assert.match(
    plan("SELECT 1 FROM runs WHERE json_extract(doc,'$.projectId')=? LIMIT 1", "p2"),
    /runs_project/,
  );
  assert.deepEqual(
    store.page({ status: "running" }).runs.map((run) => run.id),
    ["b"],
  );
  assert.equal(store.page({ projectId: "p1" }).total, 0);
  assert.equal(store.page({ status: "running", projectId: "p2" }).total, 1);
  assert.equal(store.page().total, 1);
});
test("unfinished() reads every run that has not ended, newest first", (t) => {
  const dir = temporary(t),
    store = new RunStore(dir);
  t.after(() => store.close());
  for (const [id, status] of [
    ["a", "completed"],
    ["b", "running"],
    ["c", "failed"],
    ["d", "awaiting-human"],
    ["e", "cancelled"],
    ["f", "pending"],
    ["g", undefined],
  ])
    store.create({ id, status });
  assert.deepEqual(
    store.unfinished().map((run) => run.id),
    ["g", "f", "d", "b"],
  );
  assert.deepEqual(
    store.unfinished(),
    store
      .all()
      .filter((run) => !["completed", "failed", "cancelled"].includes(run.status)),
  );
});
