import { deleteSession } from "../../application/session-deletion.js";
import {
  requireChatInput,
  requireCurrentChatInput,
  requireUnblockedScreen,
} from "../../application/request-input-guard.js";
import { dismissDelivery } from "../../features/chat/chat-delivery-dismiss.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { Router } from "express";
import { problem, nameValue } from "../../lib/storage.js";
import { publicSession } from "../../features/sessions/session-public.js";
import { rememberOwnerLaunchMode } from "../owner-launch-mode.js";
export function sessionsRoutes(services) {
  const { sessions, launch, models, requests, chatDelivery } = services;
  const router = Router();
  router.delete("/sessions/:id/mcp", async (req, res) => {
    await sessions.get(req.params.id);
    res.json(await services.sessionMcp.revoke(req.params.id));
  });
  router.post("/sessions/:id/mcp", async (req, res) => {
    await sessions.get(req.params.id);
    res.json(publicSession(await services.sessionMcp.restore(req.params.id)));
  });
  router.post("/sessions", async (req, res) => {
    const session = await launch(req.body);
    rememberOwnerLaunchMode(services, req, session, req.body?.launchMode);
    res.status(201).json(publicSession(session));
  });
  router.get("/sessions/:id/reload", async (req, res) =>
    res.json(await services.reload.status(req.params.id)),
  );
  router.post("/sessions/:id/reload", async (req, res) =>
    res.json(await services.reload.request(req.params.id, req.body)),
  );
  router.delete("/sessions/:id/reload", async (req, res) =>
    res.json(await services.reload.cancel(req.params.id)),
  );
  router.patch("/sessions/:id", async (req, res) => {
    const name = nameValue(req.body?.name);
    await sessions.rename(req.params.id, name);
    res.json(publicSession(await sessions.get(req.params.id)));
  });
  router.post("/sessions/:id/stop", async (req, res) => {
    if (services.reload) await services.reload.stop(req.params.id);
    else await sessions.stop(req.params.id);
    res.json(publicSession(await sessions.get(req.params.id)));
  });
  router.delete("/sessions/:id", async (req, res) => {
    await deleteSession(services, await sessions.get(req.params.id));
    res.status(204).end();
  });
  router.get("/sessions/:id/screen", async (req, res) =>
    res.json({ text: await sessions.screen(req.params.id) }),
  );
  router.get("/sessions/:id/input/:deliveryId", async (req, res) =>
    res.json(
      await chatDelivery.status(req.params.id, req.params.deliveryId, req.query.scope),
    ),
  );
  router.post("/sessions/:id/input/:deliveryId/cancel", async (req, res) => {
    res.json(
      await chatDelivery.cancel(
        req.params.id,
        req.params.deliveryId,
        req.body?.deliveryScope,
      ),
    );
  });
  // The owner gives up on an uncertain or rejected delivery; the terminal is untouched.
  router.post("/sessions/:id/input/:deliveryId/dismiss", async (req, res) => {
    res.json(
      await dismissDelivery(
        chatDelivery,
        req.params.id,
        req.params.deliveryId,
        req.body?.deliveryScope,
      ),
    );
  });
  router.post("/sessions/:id/input/:deliveryId/recovery", async (req, res) => {
    res.json(await chatDelivery.recover(req.params.id, req.params.deliveryId, req.body));
  });
  router.post("/sessions/:id/input", async (req, res) => {
    if (
      typeof req.body?.text !== "string" ||
      req.body.text.length > 32000 ||
      typeof req.body.submit !== "boolean"
    )
      throw problem(serverMessages.http.invalidTerminalInput);
    if (Object.hasOwn(req.body, "deliveryId"))
      return res.json(await chatDelivery.send(req.params.id, req.body));
    await requireChatInput(requests, req.params.id);
    await sessions.input(
      req.params.id,
      req.body.text,
      req.body.submit,
      async (session, raw) => {
        requireCurrentChatInput(requests, req.params.id);
        requireUnblockedScreen(session, raw);
        return models.guardInput(req.params.id, session, raw);
      },
    );
    res.json({ ok: true });
  });
  return router;
}
