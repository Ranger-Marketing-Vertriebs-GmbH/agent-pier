import { serverMessages } from "../../lib/i18n/de.js";
import { Router } from "express";
import { problem } from "../../lib/storage.js";
import { wantsRemotes } from "../../features/repositories/git-remote.js";
import {
  annotateFolders,
  listedDeletions,
} from "../../application/project-folder-annotations.js";

function pageValue(raw) {
  if (raw === undefined) return 1;
  if (
    typeof raw !== "string" ||
    !/^[1-9]\d*$/.test(raw) ||
    !Number.isSafeInteger(Number(raw))
  )
    throw problem(serverMessages.memory.invalidPage);
  return Number(raw);
}
function content(body) {
  return {
    title: body?.title,
    content: body?.content,
    expectedRevision: body?.expectedRevision,
    requestId: body?.requestId,
  };
}

export function memoryRoutes({
  memory,
  directory,
  gitRemotes,
  projectDuplicates,
  deletionGuard,
}) {
  const router = Router();
  router.get("/memory/projects", async (request, response) => {
    // Each folder once: its current row, which names the older rows it hides
    // (`olderDuplicates`). `?all=1` adds the older rows, marked `duplicateOf`, for a
    // page that opens one (its knowledge, runs or artifacts) before it is merged;
    // web/lib/project-list.js hides them unless kept. `?duplicates=1` of earlier
    // clients changes nothing.
    const rows = memory.projects().projects;
    const projects =
      request.query?.all === "1"
        ? await projectDuplicates.describe(rows)
        : await projectDuplicates.listed(rows);
    const annotated =
      gitRemotes && wantsRemotes(request)
        ? await gitRemotes.annotate(projects, "cwd")
        : projects;
    response.json({
      projects: await annotateFolders(memory, annotated, (project) => project.cwd),
      deletions: listedDeletions(memory),
    });
  });
  router.get("/memory/projects/:projectId/merge", async (request, response) =>
    response.json(
      await projectDuplicates.preview(request.params.projectId, request.query.olderId),
    ),
  );
  router.post("/memory/projects/:projectId/merge", async (request, response) =>
    response.json(
      await projectDuplicates.merge(request.params.projectId, {
        olderId: request.body?.olderId,
        fingerprint: request.body?.fingerprint,
      }),
    ),
  );
  router.post("/memory/projects", async (request, response) => {
    const cwd = await directory(request.body?.cwd);
    // No new project inside a folder being deleted.
    deletionGuard?.refuse(cwd);
    const project = await memory.register(cwd);
    if (!project) throw problem(serverMessages.memory.projectFolderExcluded, 422);
    response.status(201).json(project);
  });
  router.get("/memory/migration-backups", (_request, response) =>
    response.json({ count: memory.migrationBackupCount() }),
  );
  const base = "/memory/projects/:projectId/entries";
  router.get(base, (request, response) => {
    const { page, q, archived, sort } = request.query;
    if (archived !== undefined && archived !== "true" && archived !== "false")
      throw problem(serverMessages.memory.invalidArchiveFilter);
    if (sort !== undefined && typeof sort !== "string")
      throw problem(serverMessages.memory.invalidSort);
    const result = memory.list(request.params.projectId, {
      query: q ?? "",
      page: pageValue(page),
      archived: archived === "true",
      ...(sort === undefined ? {} : { sort }),
    });
    // The GUI shows full entries; search excerpts are for agents.
    response.json({
      ...result,
      items: result.items.map(({ excerpt: _, ...item }) => item),
    });
  });
  router.post(base, (request, response) =>
    response
      .status(201)
      .json(
        memory.write(request.params.projectId, content(request.body), { kind: "user" }),
      ),
  );
  router.get(base + "/:id", (request, response) =>
    response.json(
      memory.read(
        request.params.projectId,
        request.params.id,
        request.query.revision === undefined
          ? {}
          : { revision: pageValue(request.query.revision) },
      ),
    ),
  );
  router.patch(base + "/:id", (request, response) =>
    response.json(
      memory.write(
        request.params.projectId,
        { ...content(request.body), id: request.params.id },
        { kind: "user" },
      ),
    ),
  );
  // Owner-only through the GUI: agents have no MCP tool to forget entries.
  router.delete(base + "/:id", (request, response) =>
    response.json(
      memory.forget(
        request.params.projectId,
        request.params.id,
        {
          expectedRevision: request.body?.expectedRevision,
          reason: request.body?.reason,
          removeBackups: request.body?.removeBackups,
        },
        { kind: "user" },
      ),
    ),
  );
  router.get(base + "/:id/revisions", (request, response) =>
    response.json(
      memory.revisions(request.params.projectId, request.params.id, {
        page: pageValue(request.query.page),
      }),
    ),
  );
  router.post(base + "/:id/archive", (request, response) =>
    response.json(
      memory.archive(
        request.params.projectId,
        request.params.id,
        {
          expectedRevision: request.body?.expectedRevision,
          archived: request.body?.archived,
        },
        { kind: "user" },
      ),
    ),
  );
  return router;
}
