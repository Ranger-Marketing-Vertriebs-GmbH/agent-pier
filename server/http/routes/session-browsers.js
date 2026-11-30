import { Router } from "express";
import {
  sessionBrowserAccess,
  setSessionBrowserAccess,
} from "../../features/browsers/browser-views.js";
import { answering } from "./browsers.js";

/**
 * The browsers one coding session may use, for the owner only
 * (features/browsers/browser-views.js, where the answer is described):
 *
 *   GET /api/sessions/:id/browsers   200, the session's browser access
 *   PUT /api/sessions/:id/browsers   200, the same after the change; the body is
 *                                    `{ browserIds }`, the explicit grants
 *
 * The same value is the live topic `session.browsers:<session id>`. A launch takes
 * the body of the PUT as `browserAccess` (POST /api/sessions). A refusal answers
 * `{ code, error: code }`: BROWSER_ASSIGNMENT_INVALID (400) for another shape or an
 * unknown browser, BROWSER_SESSION_INELIGIBLE (409) for a session that cannot be
 * given browsers; an unknown session is the session routes' 404. The PUT is audited
 * as `session.updated` with the kind `browser-grants`, never which browsers.
 */
export function sessionBrowsersRoutes(services) {
  const router = Router();
  router.use("/sessions/:id/browsers", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get(
    "/sessions/:id/browsers",
    answering(async (req, res) => {
      res.json(
        sessionBrowserAccess(services, await services.sessions.get(req.params.id)),
      );
    }),
  );
  router.put(
    "/sessions/:id/browsers",
    answering(async (req, res) => {
      const session = await services.sessions.get(req.params.id);
      res.json(setSessionBrowserAccess(services, session, req.body ?? null));
    }),
  );
  return router;
}
