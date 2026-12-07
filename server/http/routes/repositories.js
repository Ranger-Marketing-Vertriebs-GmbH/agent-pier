import { Router } from "express";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { annotateFolders } from "../../application/project-folder-annotations.js";
import { remoteTransport, wantsRemotes } from "../../features/repositories/git-remote.js";
import { GithubTokenVault } from "../../features/repositories/github-token-vault.js";

export function repositoriesRoutes(services) {
  const { repositories, github, gitRemotes, sessions } = services;
  const router = Router();
  // Where tokens are saved: the application's GithubTokenVault, read per request; the
  // store's own file behaviour until one is set.
  let files = null;
  const tokens = () =>
    services.githubTokens ?? (files ??= new GithubTokenVault({ repositories }));
  // A created, rotated or deleted profile reaches the agents using it (agent-github.js);
  // their shell folders were already updated by github.sync().
  // Not awaited: the Gateway converges in the background, under admission.
  const agents = () => {
    const assistants = services.assistants;
    const agentGithub = assistants?.workflows?.github;
    if (agentGithub) assistants.admit(() => agentGithub.refresh()).catch(() => {});
  };
  router.get("/repositories", async (req, res) => {
    const projects = repositories.listProjects();
    const annotated =
      gitRemotes && wantsRemotes(req)
        ? await gitRemotes.annotate(projects, "path")
        : projects;
    res.json({
      credentials: repositories.listCredentials().map((item) => tokens().view(item)),
      projects: await annotateFolders(
        services.memory,
        annotated,
        (project) => project.path,
      ),
    });
  });
  router.post("/git-credentials", async (req, res) => {
    const credential = await tokens().create(req.body);
    await github.sync();
    agents();
    res.status(201).json(tokens().view(credential));
  });
  router.patch("/git-credentials/:id", async (req, res) => {
    const credential = await tokens().update(req.params.id, req.body);
    await github.sync();
    agents();
    res.json(tokens().view(credential));
  });
  // Calls the host's API with the saved token; the response carries only the result.
  router.post("/git-credentials/:id/check", async (req, res) => {
    const credential = await repositories.checkCredential(req.params.id);
    if (!credential) throw problem(serverMessages.repositories.profileChanged, 409);
    res.json(tokens().view(credential));
  });
  router.get("/sessions/:id/github", async (req, res) => {
    const session = await sessions.get(req.params.id);
    const remote = gitRemotes
      ? remoteTransport(await gitRemotes.read(session.cwd))
      : null;
    res.json({ ...github.status(session.id), remote });
  });
  router.delete("/git-credentials/:id", async (req, res) => {
    await tokens().remove(req.params.id);
    await github.sync();
    agents();
    res.status(204).end();
  });
  router.post("/repositories/clone", async (req, res) =>
    res.status(201).json(await repositories.clone(req.body)),
  );
  router.get("/repositories/discover", async (req, res) =>
    res.json(
      await repositories.discover({
        credentialId: req.query.credentialId,
        query: req.query.q,
        organization: req.query.organization,
        page: req.query.page,
      }),
    ),
  );
  return router;
}
