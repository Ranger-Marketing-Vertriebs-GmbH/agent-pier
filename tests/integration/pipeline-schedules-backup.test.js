// Pipeline schedules in a backup: they come back with their project, and no time from
// before the restore starts anything on the restored instance.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { local, scheduleFixture, storedSchedule } from "../helpers/schedule-fixture.js";
import { ScheduleStore } from "../../server/features/pipelines/schedule-store.js";
import { dueOccurrence } from "../../server/features/pipelines/schedule-times.js";
import { ProjectMemory } from "../../server/features/memory/project-memory.js";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";

test("a restored schedule keeps its settings and starts no time from before", async (t) => {
  const s = scheduleFixture(t);
  const root = path.join(s.f.dir, "restore");
  const source = path.join(root, "source"),
    target = path.join(root, "target"),
    project = path.join(root, "project"),
    destination = path.join(root, "destination");
  for (const folder of [project, destination])
    await fs.mkdir(folder, { recursive: true });
  const memory = new ProjectMemory({ dataDir: source });
  t.after(() => memory.close());
  const scope = await memory.register(project);
  // Last run, failure and skip belong to the old instance's queue and runs.
  const saved = storedSchedule(scope.id, {
    paused: false,
    countFrom: local(2027, 1, 4, 7),
    lastDay: "2027-01-04",
    run: { id: "run-old", at: 1, pending: true },
    skippedAt: 2,
    error: { message: "No remote", at: 3 },
    notified: true,
  });
  new ScheduleStore({ dataDir: source }).insert(saved);
  const backup = await new Backup({ dataDir: source, home: root }).create();
  const report = await new Restore({ dataDir: source }).apply({
    archive: backup.file,
    targetDataDir: target,
    projectMap: { [scope.id]: destination },
  });
  const newId = report.projectMappings[0].to;
  assert.notEqual(newId, scope.id);

  const firstStart = local(2027, 2, 1, 9);
  const open = (now) => new ScheduleStore({ dataDir: target, now: () => now });
  assert.deepEqual(open(firstStart).of(scope.id), []);
  const [restored] = open(firstStart).of(newId);
  for (const field of ["id", "pipelineId", "pipelineName", "task", "when", "paused"])
    assert.deepEqual(restored[field], saved[field], field);
  assert.deepEqual(
    [restored.run, restored.skippedAt, restored.error, restored.notified],
    [null, null, null, false],
  );
  assert.equal(dueOccurrence(restored.when, restored, firstStart), null);
  // A second start keeps counting from the first one: its missed time is caught up.
  const later = local(2027, 2, 2, 9);
  const [again] = open(later).of(newId);
  assert.equal(again.countFrom, firstStart);
  assert.equal(dueOccurrence(again.when, again, later).at, local(2027, 2, 2, 7));
});
