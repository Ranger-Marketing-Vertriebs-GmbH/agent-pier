import { Router } from "express";
import { auditActor } from "../../features/audit/audit-actor.js";
import { browserView, browsersView } from "../../features/browsers/browser-views.js";

/**
 * The owner's browsers for coding sessions (features/browsers/, wired in
 * application/browser-wiring.js). Owner only, as every route outside /api/me
 * (route-access.js), and never cached. GET /browsers is the live topic `browsers`
 * (browser-views.js describes it).
 *
 *   GET    /api/browsers                          200 { browsers, host }
 *   POST   /api/browsers                          201 { browser }; body { name,
 *                                                 headless?, allowPrivateNetwork?,
 *                                                 projectIds? }
 *   PATCH  /api/browsers/:id                      200 { browser }; the same fields
 *   DELETE /api/browsers/:id                      204 once the process has exited
 *                                                 and the profile folder is gone
 *   POST   /api/browsers/:id/reset                200 { browser }: stopped, profile
 *                                                 cleared, record and grants kept
 *   POST   /api/browsers/:id/start                200 { browser } once it runs
 *   POST   /api/browsers/:id/stop                 200 { browser } once it stopped
 *   DELETE /api/browsers/:id/takeover-requests    204; nobody is told
 *
 * A delete and a reset end the owner's takeover at once and drop the sessions'
 * takeover requests. A settings change applies from the browser's next start. The
 * managed browser app is installed by the tools' job (POST
 * /api/tools/chromium/install); `host` reports it.
 *
 * A refusal answers `{ code, error: code }`: BROWSER_INVALID (400) for another
 * shape, BROWSER_NOT_FOUND (404), BROWSER_NAME_TAKEN (409), and a start's
 * BROWSER_NO_APP or BROWSER_START_FAILED (409). Audited as `browser.created`,
 * `browser.updated` (the changed `fields`), `browser.reset` and `browser.deleted`;
 * never a name.
 */
const stable = /^BROWSER_[A-Z0-9_]+$/;
const fields = ["name", "headless", "allowPrivateNetwork", "projectIds"];
const fail = (code, status) => Object.assign(Error(code), { code, status });

/** A handler whose stable refusals are answered as such. */
export const answering = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    if (!stable.test(error?.code || "")) throw error;
    const { code } = error;
    res.status([400, 403, 404, 409].includes(error.status) ? error.status : 409).json({
      code,
      error: code,
    });
  }
};

/** The body's known fields; BROWSER_INVALID for anything but an object. */
function settings(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw fail("BROWSER_INVALID", 400);
  return Object.fromEntries(
    fields.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]),
  );
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// An audit row never fails what it records.
function audited(services, req, action, resourceId, details = {}) {
  try {
    services.audit?.append({
      action,
      resourceType: "browser",
      resourceId,
      ...auditActor(req.principal),
      source: "user",
      outcome: "success",
      details,
    });
  } catch (error) {
    console.error(
      `AgentPier could not audit a browser change: ${error?.code || "unknown error"}`,
    );
  }
}

export function browsersRoutes(services) {
  const browsers = () => services.browsers;
  const known = (id) => {
    if (!browsers().store.get(id)) throw fail("BROWSER_NOT_FOUND", 404);
  };
  const router = Router();
  router.use("/browsers", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/browsers",
    answering(async (_req, res) => res.json(await browsersView(services))),
  );
  router.post(
    "/browsers",
    answering(async (req, res) => {
      const created = browsers().store.create(settings(req.body));
      audited(services, req, "browser.created", created.id);
      res.status(201).json({ browser: await browserView(services, created.id) });
    }),
  );
  router.patch(
    "/browsers/:id",
    answering(async (req, res) => {
      const { id } = req.params;
      const patch = settings(req.body);
      const before = browsers().store.get(id);
      const after = browsers().store.update(id, patch);
      const changed = fields.filter((key) => !same(before?.[key], after[key]));
      if (changed.length)
        audited(services, req, "browser.updated", id, { fields: changed });
      res.json({ browser: await browserView(services, id) });
    }),
  );
  router.delete(
    "/browsers/:id",
    answering(async (req, res) => {
      const { id } = req.params;
      known(id);
      await browsers().remove(id);
      audited(services, req, "browser.deleted", id);
      res.status(204).end();
    }),
  );
  router.post(
    "/browsers/:id/reset",
    answering(async (req, res) => {
      const { id } = req.params;
      known(id);
      await browsers().reset(id);
      audited(services, req, "browser.reset", id);
      res.json({ browser: await browserView(services, id) });
    }),
  );
  router.post(
    "/browsers/:id/start",
    answering(async (req, res) => {
      const { id } = req.params;
      known(id);
      await browsers().processes.get(id).start();
      res.json({ browser: await browserView(services, id) });
    }),
  );
  router.post(
    "/browsers/:id/stop",
    answering(async (req, res) => {
      const { id } = req.params;
      known(id);
      if (browsers().processes.running(id))
        await browsers().processes.get(id).stop("owner");
      res.json({ browser: await browserView(services, id) });
    }),
  );
  router.delete(
    "/browsers/:id/takeover-requests",
    answering((req, res) => {
      known(req.params.id);
      browsers().lease.dismiss(req.params.id);
      res.status(204).end();
    }),
  );
  return router;
}
