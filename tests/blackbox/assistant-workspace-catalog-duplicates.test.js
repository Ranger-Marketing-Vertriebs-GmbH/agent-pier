import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { workflowFixture } from "../helpers/assistant-workflow-fixture.js";
import { assistantWorkflowRoutes } from "../../server/http/routes/assistant-workflows.js";
import { mcpAccessRoutes } from "../../server/http/routes/mcp-access.js";
import { ProjectDuplicates } from "../../server/application/project-duplicates.js";
import { listedProjects } from "../../web/lib/project-list.js";

// The owner's Access tab listed every stored row of a folder: the same name and path
// two or three times. The server now lists each folder once.
async function withOlderRow(t) {
  const f = await workflowFixture(t);
  const services = f.workflows.s;
  services.projectDuplicates = new ProjectDuplicates({
    ...services,
    pipelineDefinitions: {
      getVerification: () => ({ steps: [] }),
      getRisk: () => ({ custom: false }),
    },
    pipelines: { store: { hasProject: () => false } },
  });
  // An older row of the same folder (a restart before the device-number fix).
  const older = "a".repeat(64);
  services.memory.db
    .prepare("INSERT INTO projects VALUES (?,?,?,?,?,?)")
    .run(
      older,
      f.project.name,
      f.project.cwd,
      "directory",
      JSON.stringify(["directory", f.project.cwd, "1", "1"]),
      "2026-09-08T10:00:00Z",
    );
  return { f, services, older };
}
async function serve(t, router) {
  const app = express();
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("the Access tab catalog lists a folder with several rows once", async (t) => {
  const { f, older } = await withOlderRow(t);
  const base = await serve(t, assistantWorkflowRoutes({ assistants: f.assistants }));
  const catalog = async () => {
    const response = await fetch(`${base}/assistant-workspace-catalog`);
    assert.equal(response.status, 200);
    return (await response.json()).projects;
  };
  assert.deepEqual(
    (await catalog()).map((row) => row.id),
    [f.project.id],
    "an older row no agent holds is left out by the server",
  );
  // An agent still holds the older row: it stays, marked, so it can be revoked.
  const { access } = f.workflows;
  const id = f.channel.assistantId;
  const policy = access.get(id);
  access.write(id, { ...policy, projectIds: [...policy.projectIds, older] });
  const projects = await catalog();
  assert.deepEqual(
    projects.find((row) => row.id === older),
    {
      id: older,
      name: f.project.name,
      path: f.project.cwd,
      duplicateOf: f.project.id,
      pipelineWork: false,
    },
  );
  assert.deepEqual(
    listedProjects(projects).map((row) => row.id),
    [f.project.id],
    "another agent's tab shows the folder once",
  );
  assert.deepEqual(
    listedProjects(projects, [older])
      .map((row) => row.id)
      .sort(),
    [f.project.id, older].sort(),
    "the agent that holds the older row sees it to revoke it",
  );
  const named = listedProjects(projects, [older]).find((row) => row.id === older).name;
  assert.ok(named.startsWith(`${f.project.name} (`), "named as the older entry");
});

test("the MCP grants page names an older row a grant holds", async (t) => {
  const { f, services, older } = await withOlderRow(t);
  const rows = services.memory.projects().projects;
  const mcpAccess = {
    status: () => ({
      available: true,
      resources: {
        projects: rows.map(({ id, name }) => ({ id, name })),
        accounts: [],
        connections: [],
      },
    }),
    listGrants: ({ offset }) => ({
      grants: offset ? [] : [{ projectIds: [older] }],
      total: 1,
    }),
  };
  const base = await serve(t, mcpAccessRoutes({ mcpAccess, ...services }));
  const { projects } = (await (await fetch(`${base}/mcp-access`)).json()).resources;
  assert.equal(projects.find((row) => row.id === older).duplicateOf, f.project.id);
  // The consent page still offers the folder once; the grant's view names it.
  assert.deepEqual(
    listedProjects(projects).map((row) => row.id),
    [f.project.id],
  );
  const named = listedProjects(projects, [older]).find((row) => row.id === older);
  assert.ok(named.name.startsWith(`${f.project.name} (`));
});

test("the MCP consent page lists a folder with several rows once", async (t) => {
  const { f, services, older } = await withOlderRow(t);
  const rows = services.memory.projects().projects;
  const mcpAccess = {
    status: () => ({
      available: true,
      resources: {
        projects: rows.map(({ id, name }) => ({ id, name })),
        accounts: [],
        connections: [],
      },
    }),
  };
  const base = await serve(t, mcpAccessRoutes({ mcpAccess, ...services }));
  const response = await fetch(`${base}/mcp-access`);
  assert.equal(response.status, 200);
  const { projects } = (await response.json()).resources;
  assert.deepEqual(
    projects.map((row) => row.id),
    [f.project.id],
    "the page offers the folder once; approval still checks every row",
  );
  assert.equal(
    projects.some((row) => row.id === older),
    false,
  );
});
