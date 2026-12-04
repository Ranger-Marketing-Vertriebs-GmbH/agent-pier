import { Router } from "express";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { isCodingCli } from "../../features/clis/catalog.js";
import { validToolAccess } from "../../features/tools/session-tool-access.js";
import { reloadChanged } from "../../features/sessions/live-reload-topic.js";

/**
 * The managed tools (REA, Craft Anything) one coding session is granted, for the owner
 * only (features/tools/session-tools.js):
 *
 *   PUT /api/sessions/:id/tool-access   200 `{ tools }`; the body is `{ tools }`, the
 *                                       ids granted from the next launch on
 *
 * The grant is part of the session record (`toolAccess`, pushed with the `state`
 * topic); a running session gets the change with its next Reload & resume. A launch
 * takes the same list as `toolAccess` (POST /api/sessions). A sign-in session, a
 * terminal or a pipeline stage is refused (409). The PUT is audited as
 * `session.updated` with the kind `tool-grants`, never which tools.
 */
export function sessionToolsRoutes(services) {
  const router = Router();
  router.put("/sessions/:id/tool-access", async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Object.keys(body).length !== 1)
      throw problem(serverMessages.sessions.invalidOptions);
    const tools = validToolAccess(body.tools);
    const session = await services.sessions.get(req.params.id);
    if (!isCodingCli(session.tool) || session.purpose === "login" || session.pipeline)
      throw problem(serverMessages.sessions.toolAccessIneligible, 409);
    const saved = await services.sessions.setToolAccess(session.id, tools);
    services.live?.invalidate("state");
    reloadChanged(services.live, session.id);
    res.json({ tools: saved.toolAccess ?? [] });
  });
  return router;
}
