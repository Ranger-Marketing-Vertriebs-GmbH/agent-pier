import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { serverMessages } from "../../lib/i18n/de.js";
import { createModDocs } from "../../features/mods/mod-docs.js";

const MAX_TAIL = 2000;
const flag = (value) => {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw Object.assign(new Error(serverMessages.mods.updateInvalid), {
    status: 400,
    code: "MOD_UPDATE_INVALID",
  });
};

/** The owner's mods: the list with each mod's state, and every decision about one. */
export function modsRoutes({ mods, modDocs = createModDocs() }) {
  const router = Router();
  router.use("/mods", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get("/mods", (_req, res) =>
    res.json({ enabledGlobally: mods.enabledGlobally, mods: mods.list() }),
  );
  // One owner budget for the files these routes read: a mod's web files and the
  // documentation with its screenshots.
  const fileLimit = rateLimit({
    windowMs: 60_000,
    limit: 600,
    keyGenerator: () => "owner",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).end(),
  });
  // Mods › Documentation: both guides, and the screenshots the owner's guide shows
  // (only those it references). "docs" is no mod id (mod-manifest.js).
  router.get("/mods/docs", fileLimit, (_req, res) => res.json(modDocs.read()));
  router.get("/mods/docs/images/:name", fileLimit, (req, res) => {
    const file = modDocs.image(req.params.name);
    res.set("X-Content-Type-Options", "nosniff");
    // The folder may lie under a dot folder; the name itself comes from the allowlist.
    // A file that goes between the check and the read is a 404 too, without its path.
    res.type("png").sendFile(file, { dotfiles: "allow" }, (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  });
  router.get("/mods/:id/logs", (req, res) => {
    const tail = Number(req.query.tail);
    res.json({
      lines: mods.logs(req.params.id, {
        tail: Number.isInteger(tail) && tail > 0 ? Math.min(tail, MAX_TAIL) : undefined,
      }),
    });
  });
  router.post("/mods/:id/approve", async (req, res) =>
    res.json(await mods.approve(req.params.id, { revision: req.body?.revision })),
  );
  router.post("/mods/:id/reject", (req, res) => res.json(mods.reject(req.params.id)));
  router.post("/mods/:id/enable", async (req, res) =>
    res.json(await mods.setEnabled(req.params.id, true)),
  );
  router.post("/mods/:id/disable", async (req, res) =>
    res.json(await mods.setEnabled(req.params.id, false)),
  );
  router.post("/mods/:id/rollback", async (req, res) =>
    res.json(await mods.rollback(req.params.id)),
  );
  router.patch("/mods/:id", (req, res) => res.json(mods.update(req.params.id, req.body)));
  router.delete("/mods/:id", async (req, res) => {
    const deleteData = flag(req.query.deleteData);
    await mods.remove(req.params.id, { deleteData });
    res.json({ ok: true });
  });
  // Web files are cached for good by the browser, so a tab asks for each once per
  // revision; the budget only bounds a runaway loop reading the disk.
  // Reserved first segments: the web files, the mod's own routes and its live reads.
  router.get("/mods/:id/web/:revision/*path", fileLimit, (req, res) => {
    const { path, type } = mods.webFile(
      req.params.id,
      req.params.revision,
      req.params.path.join("/"),
    );
    res.set("Content-Type", type);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.sendFile(path, { cacheControl: false, dotfiles: "allow" });
  });
  router.all("/mods/:id/x/*path", async (req, res) => {
    const query = Object.fromEntries(
      Object.entries(req.query).map(([key, value]) => [
        key,
        String(Array.isArray(value) ? value[0] : value),
      ]),
    );
    const answer = await mods.callRoute(req.params.id, {
      method: req.method,
      path: `/${req.params.path.join("/")}`,
      query,
      body: req.body ?? null,
    });
    res.status(answer.status).json(answer.body);
  });
  // The owner's tab reports a web part's failures and loads into the mod's log.
  router.post("/mods/:id/web-failures", (req, res) =>
    res.json(mods.webReport(req.params.id, req.body)),
  );
  router.get("/mods/:id/live/:name", async (req, res) =>
    res.json(await mods.readLive(req.params.id, req.params.name)),
  );
  return router;
}
