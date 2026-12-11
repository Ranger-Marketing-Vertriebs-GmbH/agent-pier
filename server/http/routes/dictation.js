import { Router } from "express";
import path from "node:path";
import { destroyBackupKeys } from "../../features/assistants/backup-credentials.js";
import { assistantProblem } from "../../features/assistants/assistant-validation.js";
import { currentSpeech } from "../../application/speech-wiring.js";
import { replyRestartRequired } from "./restart-required.js";

/**
 * Whether the composers can offer live dictation (dictation-service.js), and the
 * owner's speech settings it uses (speech-connections.js), with or without agents
 * (AGENTPIER-554). The agent routes let /assistant-speech through (assistants.js);
 * the voice of talk mode (/assistant-speech/voice) stays an agent route. A restricted
 * user reaches none of these (route-access.js).
 */
export function dictationRoutes(services) {
  const router = Router();
  router.get("/dictation", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(services.dictation.status());
  });
  const speech = () => {
    const store = currentSpeech(services);
    if (!store) throw assistantProblem("channelUnavailable", 503);
    return store;
  };
  router.get("/assistant-speech", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(speech().get());
  });
  router.put("/assistant-speech", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const store = speech();
    const senders = services.assistantTelegramSenders;
    // A new key goes to the token backend before the write (speech-connections.js).
    // Without agents nothing tells whether their bots or Gateway used the old key, so a
    // changed or removed key always destroys their backup keys first, as saveSpeech
    // does (backup-credentials.js): a rollback never brings the old key back.
    if (!senders) {
      const body = req.body;
      const changed =
        !!body &&
        typeof body === "object" &&
        (body.apiKey !== undefined || !!body.removeApiKey);
      return res.json(
        await store.withKey(body, (vaultRef) => {
          store.check(body);
          if (changed)
            destroyBackupKeys(path.join(services.config.dataDir, "assistants"));
          return store.save(body, { vaultRef });
        }),
      );
    }
    if (services.assistants?.maintenance) throw assistantProblem("active", 409);
    // With agents on, the Deepgram key may run in the Gateway with the agents' own bots:
    // a change revokes backups and, once confirmed, restarts a Gateway using another key.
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
  router.use("/assistant-speech", (error, _req, _res, next) => {
    if (["telegramBotInUse", "active"].includes(error.key)) return next(error);
    const key = { 400: "invalid", 404: "notFound", 409: "conflict" }[error.status];
    next(assistantProblem(key || "channelUnavailable", key ? error.status : 503));
  });
  return router;
}
