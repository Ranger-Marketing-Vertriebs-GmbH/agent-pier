import { assistantGroupRoutes } from "./assistant-groups.js";
import { assistantOrderRoutes } from "./assistant-order.js";
import { assistantWorkflowRoutes } from "./assistant-workflows.js";
import { assistantRuntimeUpdateRoutes } from "./assistant-runtime-updates.js";
import { assistantRoutineRoutes } from "./assistant-routines.js";
import { assistantHookRoutes } from "./assistant-hooks.js";
import { assistantTeamRoutes } from "./assistant-teams.js";
import { assistantMemoryReviewRoutes } from "./assistant-memory-reviews.js";
import { assistantWorkRoutes } from "./assistant-work.js";
import { assistantProjectAccessRoutes } from "./assistant-project-access.js";
import { assistantLeadShareRoutes } from "./assistant-lead-shares.js";
import { assistantCapabilityRoutes } from "./assistant-capabilities.js";
import { assistantChannelRoutes } from "./assistant-channels.js";
import { assistantWebSearchRoutes } from "./assistant-web-search.js";
import { assistantBrowserNetworkRoutes } from "./assistant-browser-network.js";
import { assistantPdfModelRoutes } from "./assistant-pdf-model.js";
import { assistantDreamingRoutes } from "./assistant-dreaming.js";
import { assistantSemanticMemoryRoutes } from "./assistant-semantic-memory.js";
import { assistantAdvancedSettingsRoutes } from "./assistant-advanced-settings.js";
import { assistantTelegramSenderRoutes } from "./assistant-telegram-senders.js";
import { assistantAccountRoutes, modelRefreshRateLimit } from "./assistant-accounts.js";
import { mcpServerErrors, replyStdioConfirmation } from "./mcp-servers.js";
import { mcpOAuthRateLimit, mcpOAuthRoutes } from "./mcp-oauth.js";
import { assistantShellRoutes, replyShellConfirmation } from "./assistant-shell.js";
import { assistantSkillRoutes } from "./assistant-skills.js";
import { agentSkillCatalogRoutes } from "./agent-skill-catalog.js";
import { userAgentRoutes } from "./user-agents.js";
import { assistantChatRoutes } from "./assistant-chats.js";
import { modelSwitchPreview } from "../../features/assistants/model-switch-preview.js";
import { assistantTalkRoutes } from "./assistant-talk.js";
import { assistantLifecycleRoutes } from "./assistant-lifecycle.js";
import {
  assistantAttachmentRateLimits,
  assistantAttachmentRoutes,
} from "./assistant-attachments.js";
import { assistantPinboardRoutes } from "./assistant-pinboard.js";
import { Router } from "express";
import path from "node:path";
import { readJSON, writePrivate } from "../../lib/storage.js";
import { assistantProblem } from "../../features/assistants/assistant-validation.js";
import { assistantFeatureRoutes } from "./assistant-feature.js";
import { runtimeRouters } from "../../features/assistants/runtimes/runtime-wiring.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { messageIdentity } from "../../lib/i18n/message-identity.js";
import { ASSISTANT_STORAGE_UNSAFE } from "../../features/assistants/assistant-feature.js";
import { runtimeView } from "../../features/assistants/runtime-view.js";
import { runtimesView } from "../../features/assistants/live-runtime-topics.js";
import { replyRestartRequired } from "./restart-required.js";
import { fromSince } from "../../features/users/owner-privacy.js";
import { sendStatus } from "../../features/assistants/chat-commands.js";
import { hostOf, hostReady } from "../../features/assistants/runtimes/runtime-for.js";

// Agent OAuth logins of MCP servers exist only while the agent services do; the
// central list itself is a core route (mcp-servers.js). Agents for restricted users
// (user-agents.js) and the owner's agent skill catalog are agent routes as well.
const assistantPath =
  /^\/(?:assistants?(?:[-/]|$)|user-agents(?:\/|$)|agent-skill-catalog(?:\/|$)|mcp-servers\/[^/]+\/oauth\/)/;
// Core routes under an agent-like name: the feature switch, and the speech settings
// dictation uses with or without agents (dictation.js).
const coreAssistantPaths = new Set(["/assistant-feature", "/assistant-speech"]);
const reply = (res, status, code, message) =>
  res.status(status).json({ code, error: message, ...messageIdentity(message) });
/**
 * Assistant routes exist only while the opt-in feature has created its services;
 * the inner router is rebuilt whenever the feature creates a new service set.
 */
export function assistantRoutes(services) {
  const router = Router();
  // The routes below are built lazily; their rate limiters are built now.
  const limits = {
    mcpOAuthLimit: mcpOAuthRateLimit(),
    modelRefreshLimit: modelRefreshRateLimit(),
    ...assistantAttachmentRateLimits(),
  };
  let built = null;
  let routes = null;
  router.use(assistantFeatureRoutes(services));
  router.use((req, res, next) => {
    if (!assistantPath.test(req.path) || coreAssistantPaths.has(req.path)) return next();
    const { assistantFeature, assistants } = services;
    if (!assistants) {
      if (!assistantFeature?.enabled)
        return reply(res, 404, "ASSISTANTS_DISABLED", serverMessages.assistants.disabled);
      const code = assistantFeature.error || "ASSISTANTS_UNAVAILABLE";
      return reply(
        res,
        503,
        code,
        code === ASSISTANT_STORAGE_UNSAFE
          ? serverMessages.assistants.storageUnsafe
          : serverMessages.assistants.unavailable,
      );
    }
    if (built !== assistants) {
      routes = activeAssistantRoutes({ ...services, ...limits });
      built = assistants;
    }
    return routes(req, res, next);
  });
  // The route inventory walks the agent routes while the agent services exist.
  router.inventory = () =>
    services.assistants ? [activeAssistantRoutes({ ...services, ...limits })] : [];
  return router;
}
function activeAssistantRoutes(services) {
  const { assistants, assistantRuntime, audit } = services;
  const router = Router();
  router.use((req, _res, next) => {
    if (
      assistants.maintenance &&
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      !req.path.startsWith("/assistant-runtime/updates/") &&
      // The owner's "Restart now" waits for a restart attempt in maintenance itself.
      req.path !== "/assistant-runtime/pending-restart"
    )
      return next(assistantProblem("active", 409));
    next();
  });
  router.use(assistantGroupRoutes(services));
  router.use(assistantOrderRoutes(services));
  router.use(assistantCapabilityRoutes(services));
  router.use(assistantRoutineRoutes(services));
  router.use(assistantHookRoutes(services));
  router.use(assistantWorkflowRoutes(services));
  router.use(assistantRuntimeUpdateRoutes(services));
  // A runtime's own routes (Hermes: the owner's opt-in and its update).
  for (const routes of runtimeRouters(services)) router.use(routes);
  router.use(assistantChannelRoutes(services));
  router.use(assistantWebSearchRoutes(services));
  router.use(assistantBrowserNetworkRoutes(services));
  router.use(assistantPdfModelRoutes(services));
  router.use(assistantDreamingRoutes(services));
  router.use(assistantSemanticMemoryRoutes(services));
  router.use(assistantAdvancedSettingsRoutes(services));
  router.use(assistantTelegramSenderRoutes(services));
  router.use(assistantTeamRoutes(services));
  router.use(assistantMemoryReviewRoutes(services));
  router.use(assistantWorkRoutes(services));
  router.use(assistantProjectAccessRoutes(services));
  router.use(assistantLeadShareRoutes(services));
  router.use(assistantAccountRoutes(services));
  router.use(mcpOAuthRoutes(services));
  router.use("/mcp-servers", mcpServerErrors);
  router.use(assistantShellRoutes(services));
  router.use(assistantSkillRoutes(services));
  router.use(agentSkillCatalogRoutes(services));
  router.use(assistantAttachmentRoutes(services));
  router.use(assistantPinboardRoutes(services));
  router.use(userAgentRoutes(services));
  router.use(assistantChatRoutes(services));
  router.use(assistantTalkRoutes(services));
  router.use(assistantLifecycleRoutes(services));
  router.get("/assistants", (_req, res) => res.json(assistants.list()));
  router.post("/assistants", async (req, res) => {
    let result;
    try {
      // A new agent with shell needs the same confirmations as raising it, and one
      // with the first memory wiki the restart's (`confirmRestart`).
      result = await assistants.create(req.body);
    } catch (error) {
      if (replyShellConfirmation(res, error)) return;
      return replyRestartRequired(res, error);
    }
    audit.append({
      action: "assistant.created",
      resourceType: "assistant",
      resourceId: result.id,
      outcome: "success",
      source: "user",
    });
    res.status(201).json(result);
  });
  // Whether a model change switches the model family (owner only, booleans only).
  router.get("/assistants/:id/model-switch", (req, res) => {
    res.json(modelSwitchPreview(assistants, req.params.id, req.query));
  });
  router.patch("/assistants/:id", async (req, res) => {
    const { revision, confirmRestart, ...patch } = req.body;
    const binds = Array.isArray(patch.mcpServers);
    let result;
    const outcome = {};
    try {
      // The owner confirms a Gateway restart for new global web tool sections;
      // `confirmStdio` in the patch confirms binding a stdio MCP server;
      // `confirmShell`, `confirmReview` and `confirmFull` confirm raising the shell
      // level.
      // `freshChats` overrides whether a model switch starts fresh chats.
      result = await assistants.update(req.params.id, patch, revision, {
        confirmed: confirmRestart === true,
        outcome,
      });
    } catch (error) {
      if (replyStdioConfirmation(res, error)) return;
      if (replyShellConfirmation(res, error)) return;
      return replyRestartRequired(res, error);
    }
    // Binding MCP servers is audited by count; a stdio binding records the confirmation.
    if (binds)
      audit.append({
        action: "assistant.updated",
        resourceType: "assistant",
        resourceId: req.params.id,
        outcome: "success",
        source: "user",
        details: {
          fields: ["mcpServers"],
          stdioConfirmed: outcome.stdioAdded === true,
          count: patch.mcpServers.length,
        },
      });
    // A skill assignment is audited by its names: they are public catalog entries.
    if (Array.isArray(patch.skills))
      audit.append({
        action: "assistant.updated",
        resourceType: "assistant",
        resourceId: req.params.id,
        outcome: "success",
        source: "user",
        details: { fields: ["skills"], skills: result.skills || [] },
      });
    res.json(result);
  });
  router.post("/assistants/:id/conversations", async (req, res) =>
    res.json(await assistants.openConversation(req.params.id)),
  );
  // With `cursor` (empty for none): the live window as a diff against that
  // baseline, the same shape as the chat feed's sync frames (conversation-feeds.js).
  // A user's chat read under her opt-in shows only what came after it (privacySince,
  // owner-content-guard.js).
  router.get("/assistant-conversations/:id/messages", async (req, res) => {
    const since = res.locals.privacySince || null;
    res.json(
      typeof req.query.cursor === "string" && req.query.before === undefined
        ? await assistants.feeds.snapshot(req.params.id, req.query.cursor, { since })
        : fromSince(
            await assistants.history(req.params.id, {
              before: req.query.before,
              limit: req.query.limit ? Number(req.query.limit) : 100,
            }),
            since,
          ),
    );
  });
  router.post("/assistant-conversations/:id/messages", async (req, res) => {
    const result = await assistants.send(req.params.id, req.body);
    res.status(sendStatus(result)).json(result);
  });
  // The owner's answers to a request the agent waits on (agent-questions.js).
  router.post(
    "/assistant-conversations/:id/questions/:questionId/answer",
    async (req, res) =>
      res.json(
        await assistants.questions.answer(req.params.id, req.params.questionId, req.body),
      ),
  );
  // The message queued while the agent works; the history shows it to every tab.
  router.post("/assistant-conversations/:id/queued", (req, res) =>
    res.json(assistants.queue(req.params.id, req.body)),
  );
  router.delete("/assistant-conversations/:id/queued", (req, res) =>
    res.json(assistants.takeBackQueued(req.params.id)),
  );
  // The owner's stop control; a work goal's continuation it ends stops as his.
  // Marked before the abort, since the reconciler may settle the attempt within it;
  // a cancel that fails takes the mark back.
  router.post("/assistant-attempts/:id/cancel", async (req, res) => {
    const goals = assistants.teams?.goals;
    goals?.ownerCancel(req.params.id);
    try {
      res.json(await assistants.cancel(req.params.id));
    } catch (error) {
      goals?.ownerCancelFailed(req.params.id);
      throw error;
    }
  });
  router.post("/assistant-attempts/:id/recover", async (req, res) =>
    res.json(await assistants.recover(req.params.id, req.body)),
  );
  router.get("/assistant-runtime", (_req, res) =>
    res.json(
      runtimeView({
        runtime: assistantRuntime,
        assistants,
        bridge: services.assistantTeams?.bridge,
        webTools: services.assistantWebTools,
      }),
    ),
  );
  // Every runtime a new agent may run on, with its traits, its install state and
  // whether it is ready (ADR 0007): the wizard reads how a runtime behaves before an
  // agent exists. Pushed as the live topic `runtimes` (live-runtime-topics.js).
  router.get("/assistant-runtimes", (_req, res) => res.json(runtimesView(services)));
  // The owner's "Restart now" for a pending restart (pending-restart.js): it runs at
  // once and interrupts agent work; nothing pending changes nothing.
  router.post("/assistant-runtime/pending-restart", async (_req, res) => {
    await assistants.pendingRestart?.restartNow();
    res.json(
      runtimeView({
        runtime: assistantRuntime,
        assistants,
        bridge: services.assistantTeams?.bridge,
        webTools: services.assistantWebTools,
      }),
    );
  });
  router.post("/assistant-runtime/:action", async (req, res) =>
    assistants.admit(async () => {
      if (
        assistants.maintenance ||
        services.assistantUpdates?.status().recoveryRequired ||
        services.assistantUpdates?.status().busy
      )
        throw assistantProblem("active", 409);
      const action = req.params.action;
      if (!["enable", "start", "stop", "restart"].includes(action))
        throw assistantProblem("invalid");
      if (["stop", "restart"].includes(action)) await assistants.settleUserTurns?.();
      if (
        ["stop", "restart"].includes(action) &&
        (assistants.ledger.pending().length ||
          (hostReady(assistantRuntime) && (await assistants.reminders?.hasRunning())))
      )
        throw assistantProblem("active", 409);
      // Other settings of the store (the Hermes opt-in) stay as they are.
      const settings = path.join(assistantRuntime.paths.root, "settings.json");
      let stored;
      try {
        stored = readJSON(settings, {});
      } catch {
        stored = {};
      }
      writePrivate(settings, { ...stored, enabled: action !== "stop" });
      const host = hostOf(assistantRuntime);
      if (action === "stop") await host.stop();
      else (action === "restart" ? host.restart() : host.start()).catch(() => {});
      res.status(202).json(host.status());
    }),
  );
  router.use((error, _req, res, next) => {
    if (error.code === "REVIEW_REQUIRED")
      return reply(res, error.status, error.code, error.message);
    next(
      error.status === 503 && error.code ? assistantProblem("unavailable", 503) : error,
    );
  });
  return router;
}
