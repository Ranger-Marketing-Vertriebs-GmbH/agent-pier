import { Router } from "express";

/** Every project a grant names (the grants page names them). */
function grantedProjects(mcpAccess) {
  const ids = new Set();
  if (!mcpAccess.listGrants) return ids;
  for (let offset = 0, total = 1; offset < total; offset += 100) {
    const page = mcpAccess.listGrants({ offset, limit: 100 });
    for (const grant of page.grants) for (const id of grant.projectIds) ids.add(id);
    total = page.total;
  }
  return ids;
}

/**
 * The status with each project folder once: its current row (ProjectDuplicates#listed),
 * an older one only while a grant names it or it holds the only pipeline work
 * (`duplicateOf`, `pipelineWork`), like every project list (web/lib/project-list.js):
 * the consent page offers each folder once, the grants page names what grants hold.
 * Approval still sees every row.
 */
async function describedStatus(status, { mcpAccess, memory, projectDuplicates }) {
  if (!memory || !projectDuplicates || !status.resources?.projects?.length) return status;
  const granted = grantedProjects(mcpAccess);
  const marks = new Map(
    (
      await projectDuplicates.listed(memory.projects().projects, (id) => granted.has(id))
    ).map(({ id, duplicateOf, pipelineWork }) => [
      id,
      {
        ...(duplicateOf ? { duplicateOf } : {}),
        ...(pipelineWork !== undefined ? { pipelineWork } : {}),
      },
    ]),
  );
  return {
    ...status,
    resources: {
      ...status.resources,
      projects: status.resources.projects
        .filter((project) => marks.has(project.id))
        .map((project) => ({ ...project, ...marks.get(project.id) })),
    },
  };
}

// Mounted behind the application owner authentication and mutation guards.
export function mcpAccessRoutes({ mcpAccess, memory, projectDuplicates }) {
  const router = Router();
  router.use("/mcp-access", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  router.get("/mcp-access", async (_request, response) =>
    response.json(
      await describedStatus(mcpAccess.status(), {
        mcpAccess,
        memory,
        projectDuplicates,
      }),
    ),
  );
  router.get("/mcp-access/grants", (request, response) =>
    response.json(mcpAccess.listGrants(request.query)),
  );
  router.get("/mcp-access/authorizations/:id", (request, response) =>
    response.json(mcpAccess.consent(request.params.id)),
  );
  router.post("/mcp-access/authorizations/:id/approve", (request, response) =>
    response.json(mcpAccess.approve(request.params.id, request.body)),
  );
  router.post("/mcp-access/authorizations/:id/deny", (request, response) =>
    response.json(mcpAccess.deny(request.params.id)),
  );
  router.post("/mcp-access/grants/:id/revoke", (request, response) =>
    response.json(mcpAccess.revoke(request.params.id)),
  );
  return router;
}
