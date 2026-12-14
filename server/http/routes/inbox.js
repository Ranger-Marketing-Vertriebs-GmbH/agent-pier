import { Router } from "express";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { inboxTypes } from "../../features/inbox/inbox-items.js";
import { CRAFT_QUESTION_KEY } from "../../features/craft/rebuild-questions.js";

// A mod's request is `mod:<id>:<revision>` (mod-store.js: id and revision formats).
const MOD_ITEM_KEY = /^mod:[a-z][a-z0-9-]{1,30}:[0-9a-f]{16}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
// A rebuild's question is addressed as `<rebuildId>:<questionId>`.
const idPatterns = { craft: CRAFT_QUESTION_KEY, mod: MOD_ITEM_KEY };
const validId = (type, id) => (idPatterns[type] ?? idPattern).test(id);

// The owner's inbox: what waits for a decision, read only. Answers go through each
// source's own endpoint, which also keeps their checks in one place.
export function inboxRoutes({ inbox }) {
  const router = Router();
  router.get("/inbox", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await inbox.snapshot());
  });
  router.get("/inbox/:type/:id", async (req, res) => {
    const { type, id } = req.params;
    if (!inboxTypes.includes(type) || !validId(type, id))
      throw problem(serverMessages.http.notFound, 404);
    res.set("Cache-Control", "no-store");
    res.json(await inbox.status(type, id));
  });
  return router;
}
