import { Router } from "express";
import { assistantProblem } from "../../features/assistants/assistant-validation.js";
import { replyRestartRequired } from "./restart-required.js";
export function assistantChannelRoutes({
  assistantChannels: channels,
  assistantSpeech: speech,
  assistantTelegramSenders: senders,
  assistants,
  ownerPrivacy,
}) {
  const router = Router();
  router.use(["/assistant-channels", "/assistant-speech"], (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  // A user's channel carries her private Telegram texts (owner-privacy.js).
  router.get("/assistant-channels", (_req, res) =>
    res.json(
      ownerPrivacy && assistants
        ? ownerPrivacy.filterChannels(channels.list(), (id) =>
            assistants.store.getConversation(id),
          )
        : channels.list(),
    ),
  );
  router.post("/assistant-channels", async (req, res) =>
    res.status(201).json(await channels.create(req.body)),
  );
  router.patch("/assistant-channels/:id", async (req, res) =>
    res.json(await channels.update(req.params.id, req.body)),
  );
  router.post("/assistant-channels/:id/pair", async (req, res) =>
    res.json(
      await channels.pair(
        req.params.id,
        req.body?.revision,
        req.body?.appUrl,
        req.body?.language,
      ),
    ),
  );
  router.delete("/assistant-channels/:id", async (req, res) =>
    res.json(await channels.disconnect(req.params.id, req.body?.revision)),
  );
  router.post("/assistant-channels/:id/inputs/:inputId/:action", async (req, res) =>
    res.json(
      await channels.recoverInput(req.params.id, req.params.inputId, req.params.action),
    ),
  );
  router.post(
    "/assistant-channels/:id/notifications/:notificationId/:action",
    async (req, res) =>
      res.json(
        await channels.recoverNotification(
          req.params.id,
          req.params.notificationId,
          req.params.action,
        ),
      ),
  );
  router.get("/assistant-speech", (_req, res) => res.json(speech.get()));
  router.put("/assistant-speech", async (req, res) => {
    // A new key goes to the token backend before the write (speech-connections.js).
    if (!senders)
      return res.json(
        await speech.withKey(req.body, (vaultRef) => speech.save(req.body, { vaultRef })),
      );
    // The Deepgram key may run in the Gateway with the agents' own bots: a change
    // revokes backups and, once confirmed, restarts a Gateway that uses another key.
    const body = req.body;
    const object = !!body && typeof body === "object" && !Array.isArray(body);
    const { confirmRestart, ...input } = object ? body : {};
    try {
      res.json(
        await senders.saveSpeech(object ? input : body, {
          confirmed: confirmRestart === true,
        }),
      );
    } catch (error) {
      replyRestartRequired(res, error);
    }
  });
  router.use((error, _req, _res, next) => {
    if (["telegramBotInUse", "active"].includes(error.key)) return next(error);
    const key =
      {
        TELEGRAM_WEBHOOK: "channelWebhook",
        TELEGRAM_CONFLICT: "channelPolling",
        TELEGRAM_TOKEN: "channelToken",
      }[error.code] || { 400: "invalid", 404: "notFound", 409: "conflict" }[error.status];
    next(assistantProblem(key || "channelUnavailable", key ? error.status : 503));
  });
  return router;
}
