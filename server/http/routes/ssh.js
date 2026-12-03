import { messageIdentity } from "../../lib/i18n/message-identity.js";
import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { problem } from "../../lib/storage.js";
import { sessionSshAccesses } from "../../features/ssh/session-accesses.js";

export function sshRoutes({
  sshAccesses,
  sshSessions,
  sessions,
  sshIntegration,
  sshManagement,
  sshAgents,
  sshVault,
  projectDuplicates,
}) {
  const router = Router();
  const mutate = (action, input, fallback) =>
    sshManagement ? sshManagement.ui(action, input) : fallback();
  // Each folder once (ProjectDuplicates#sshProjects), for the SSH and Secrets pickers.
  router.get("/ssh-projects", async (_req, res) =>
    res.json(
      !sshManagement
        ? { projects: [] }
        : projectDuplicates
          ? await projectDuplicates.sshProjects()
          : await sshManagement.projects(),
    ),
  );
  router.post("/ssh-projects/reassign", async (req, res) => {
    if (
      !sshManagement ||
      !req.body ||
      Object.keys(req.body).some((key) => !["fromProjectId", "toProjectId"].includes(key))
    )
      throw Object.assign(problem(serverMessages.ssh.invalidProjectReassignment), {
        code: "SSH_INVALID_ARGUMENT",
      });
    try {
      res.json(await sshManagement.ui("reassign", req.body));
    } catch (error) {
      if (error.code !== "SSH_PROJECT_COLLISION") throw error;
      const resourceIds = Array.isArray(error.details?.resourceIds)
        ? error.details.resourceIds
            .filter((id) => typeof id === "string" && /^[0-9a-f-]{36}$/.test(id))
            .slice(0, 100)
        : [];
      res.status(409).json({
        code: "SSH_PROJECT_COLLISION",
        error: serverMessages.ssh.projectCollision,
        ...messageIdentity(serverMessages.ssh.projectCollision),
        details: { resourceIds, truncated: error.details?.truncated === true },
      });
    }
  });
  // This router is behind owner authentication. One shared owner budget also
  // covers multiple logins and proxy addresses without trusting forwarded IPs.
  const downloadLimit = rateLimit({
    windowMs: 60_000,
    limit: 20,
    keyGenerator: () => "owner",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) =>
      res
        .status(429)
        .set("Cache-Control", "no-store")
        .json({
          code: "SSH_DOWNLOAD_RATE_LIMITED",
          error: serverMessages.ssh.downloadRateLimited,
          ...messageIdentity(serverMessages.ssh.downloadRateLimited),
        }),
  });
  router.post("/ssh-keys/:id/download", downloadLimit, (req, res) => {
    const file = sshAccesses.keyStore.openPrivate(req.params.id);
    try {
      const bytes = Buffer.alloc(file.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = fs.readSync(file.fd, bytes, offset, bytes.length - offset, offset);
        if (!count)
          throw Object.assign(problem(serverMessages.ssh.downloadFailed, 409), {
            code: "SSH_DOWNLOAD_FAILED",
          });
        offset += count;
      }
      sshManagement?.emit("ssh.key.exported", req.params.id);
      res
        .set({
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${file.filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        })
        .send(bytes);
    } finally {
      fs.closeSync(file.fd);
    }
  });
  // The key vault's state (vault-status.js); no route where no status is wired.
  if (sshVault)
    router.get("/ssh-vault", async (_req, res) => res.json(await sshVault.read()));
  router.get("/ssh-keys", (_req, res) => res.json({ keys: sshAccesses.keyStore.list() }));
  // The owner names keys here: a second key of the same owner may not take a name.
  const freeName = (body, projectId, id) => {
    if (typeof body?.name === "string" && body.name.trim())
      sshAccesses.keyStore.assertFreeName(body.name.trim(), projectId, id);
  };
  router.post("/ssh-keys", async (req, res) => {
    freeName(req.body, req.body?.projectId ?? null);
    res
      .status(201)
      .json(
        await mutate("createKey", req.body, () => sshAccesses.keyStore.create(req.body)),
      );
  });
  router.patch("/ssh-keys/:id", async (req, res) => {
    const key = sshAccesses.keyStore.list().find((item) => item.id === req.params.id);
    if (key) freeName(req.body, key.projectId, key.id);
    res.json(
      await mutate("renameKey", { id: req.params.id, body: req.body }, () =>
        sshAccesses.keyStore.rename(req.params.id, req.body),
      ),
    );
  });
  router.delete("/ssh-keys/:id", async (req, res) => {
    await mutate("removeKey", { id: req.params.id }, () =>
      sshAccesses.keyStore.remove(req.params.id),
    );
    res.status(204).end();
  });
  // The owner's list and edits carry each host's last connection test.
  const withLastTest = (access) => sshAccesses.withLastTests([access])[0];
  router.get("/ssh-accesses", (_req, res) =>
    res.json({ accesses: sshAccesses.withLastTests(sshAccesses.list()) }),
  );
  router.post("/ssh-accesses/scan", async (req, res) =>
    res.json(await sshAccesses.scan(req.body)),
  );
  router.post("/ssh-accesses", async (req, res) =>
    res
      .status(201)
      .json(
        withLastTest(
          await mutate("createHost", req.body, () => sshAccesses.create(req.body)),
        ),
      ),
  );
  router.patch("/ssh-accesses/:id", async (req, res) =>
    res.json(
      withLastTest(
        await mutate("updateHost", { id: req.params.id, body: req.body }, () =>
          sshAccesses.update(req.params.id, req.body),
        ),
      ),
    ),
  );
  // The answer stays as before; the outcome is kept for the list (lastTest).
  router.post("/ssh-accesses/:id/test", async (req, res) =>
    res.json(await sshAccesses.test(req.params.id)),
  );
  router.delete("/ssh-accesses/:id", async (req, res) => {
    sshAccesses.get(req.params.id);
    // Revoke before removing the host, so helpers fail closed during deletion.
    sshSessions.revokeAccess(req.params.id);
    await mutate("removeHost", { id: req.params.id }, () =>
      sshAccesses.remove(req.params.id),
    );
    res.status(204).end();
  });
  const sessionAccesses = (session, result) =>
    sessionSshAccesses({ sshSessions, sshIntegration, sshAgents }, session, result);
  router.get("/sessions/:id/ssh-accesses", async (req, res) =>
    res.json(await sessionAccesses(await sessions.get(req.params.id))),
  );
  router.put("/sessions/:id/ssh-accesses", async (req, res) => {
    if (
      !req.body ||
      !Array.isArray(req.body.accessIds) ||
      Object.keys(req.body).some((key) => key !== "accessIds")
    )
      throw problem(serverMessages.ssh.invalidBinding);
    const session = await sessions.get(req.params.id);
    const saved = await sshSessions.set(session, req.body.accessIds);
    // The grant is saved and authorizes at once; the agent's alias files follow. A
    // failed write is logged and retried by the agent and never fails the assignment.
    await sshAgents?.sync(session).catch(() => {});
    res.json(await sessionAccesses(session, saved));
  });
  return router;
}
