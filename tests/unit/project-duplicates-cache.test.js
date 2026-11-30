import test from "node:test";
import assert from "node:assert/strict";
import { ProjectDuplicates } from "../../server/application/project-duplicates.js";

const row = (id, cwd, createdAt) => ({ id, name: "lab", cwd, kind: "git", createdAt });

test("project lists ask Git which row is current only when a folder's rows change", async (t) => {
  const duplicates = new ProjectDuplicates({
    pipelineDefinitions: {
      getVerification: () => ({ steps: [] }),
      getRisk: () => ({ custom: false }),
    },
    pipelines: { store: { hasProject: () => false } },
  });
  const asked = [];
  duplicates.resolveCurrent = async (projects) => {
    asked.push(projects.length);
    return new Map([["/w/lab", "b"]]);
  };
  const rows = [row("a", "/w/lab", "2026-01-01"), row("b", "/w/lab", "2026-01-02")];
  for (let i = 0; i < 3; i++)
    assert.deepEqual(
      (await duplicates.listed(rows)).map((project) => project.id),
      ["b"],
    );
  assert.equal(asked.length, 1, "repeated list reads reuse the answer");
  // A folder elsewhere with one row does not matter; a new row of the folder does.
  await duplicates.listed([...rows, row("solo", "/w/solo", "2026-01-03")]);
  assert.equal(asked.length, 1);
  await duplicates.listed([...rows, row("c", "/w/lab", "2026-01-04")]);
  assert.equal(asked.length, 2);
  // At most a minute: a folder replaced on disk without a registration is seen.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  await duplicates.listed([...rows, row("c", "/w/lab", "2026-01-04")]);
  assert.equal(asked.length, 3);
});
