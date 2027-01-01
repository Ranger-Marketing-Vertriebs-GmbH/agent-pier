import { messageIdentity } from "../lib/i18n/message-identity.js";
import { serverMessages } from "../lib/i18n/de.js";
import express from "express";
import path from "node:path";
import { projectDir } from "../lib/config.js";
import { appDocumentPath } from "./security.js";
import { cacheControlFor } from "./cache-policy.js";
/** The body of an unknown /api route; refusals that must not reveal a route reuse it. */
export const notFoundBody = () => ({
  error: serverMessages.http.notFound,
  ...messageIdentity(serverMessages.http.notFound),
});
export function registerResponses(app) {
  const notFound = notFoundBody();
  app.use("/api", (_req, res) => res.status(404).json(notFound));
  const dist = path.join(projectDir, "dist");
  app.use(
    express.static(dist, {
      dotfiles: "deny",
      index: "index.html",
      setHeaders: (res, file) =>
        res.setHeader("Cache-Control", cacheControlFor(path.relative(dist, file))),
    }),
  );
  app.use((req, res, next) => {
    if (
      req.method !== "GET" ||
      !req.headers.accept?.includes("text/html") ||
      /^\/(?:assets|web|\.data)(?:\/|$)/.test(req.path) ||
      /\.[^/]+$/.test(req.path)
    )
      return next();
    const known = appDocumentPath.test(req.path);
    res
      .status(known ? 200 : 404)
      .sendFile("index.html", { root: dist, dotfiles: "deny" }, (error) => {
        if (error) next(error);
      });
  });
  app.use((_req, res) => res.set("Cache-Control", "no-store").status(404).json(notFound));
  app.use((error, _req, res, _next) => {
    res.setHeader("Cache-Control", "no-store");
    let status = error.status || error.statusCode || 400;
    if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;
    const message =
      status === 500
        ? serverMessages.http.internalError
        : error.type === "entity.parse.failed"
          ? serverMessages.http.invalidJson
          : error.message || serverMessages.http.requestFailed;
    res.status(status).json({
      ...(error.code === "MEMORY_DISCOVERY_CONFIG" ||
      error.code === "CLI_UPDATE_REQUIRED" ||
      error.code === "CLI_VERSION_UNSUPPORTED" ||
      error.code === "OPENCODE_DATA_COPY_FAILED" ||
      /^(?:(?:AUTOPILOT|SSH|SECRET|ARTIFACT|PREVIEW|PROJECT_GROUP|VIEW|PIPELINE|TICKET_RULES|MCP_CLI|MCP_PACKAGE|MCP_DIRECTORY|USER|DEVICES?|MOD)_[A-Z_]+|CHAT_(?:ARCHIVED|MAIN|BUSY|COMMAND|COMMAND_QUEUED|CONFIRM|COMPACT_NOTHING|COMPACT_FAILED|HINT_FAILED)|(?:TASK|ANSWER)_STOP_[A-Z_]+|PROJECT_DELETING|PROJECT_DELETE_(?:STALE|BLOCKED|REFUSED|ABORTED|NAME|NOT_FAILED)|PROJECT_FOLDER_REAPPEARED|PROJECT_NOT_FOUND|PROJECT_SESSIONS_UNREADABLE|SESSION_LOGIN_OPEN|LOGIN_(?:USERNAME|PASSWORD)_INVALID)$/.test(
        error.code || "",
      )
        ? { code: error.code }
        : {}),
      // A Composer order exists even when its first session launch needs attention.
      ...(error.orderId && error.autopilotStart === true
        ? { orderId: error.orderId }
        : {}),
      // Which CLI is too old, its version and the minimum (cli-version.js).
      ...(error.code === "CLI_UPDATE_REQUIRED" && error.updateRequired
        ? { updateRequired: error.updateRequired }
        : {}),
      // Which CLI is of a release line AgentPier does not work with (cli-version.js).
      ...(error.code === "CLI_VERSION_UNSUPPORTED" && error.versionUnsupported
        ? { versionUnsupported: error.versionUnsupported }
        : {}),
      // Why a run cannot be sent back to a stage (return-blocks.js).
      ...(error.code === "PIPELINE_RETURN_BLOCKED" && typeof error.reason === "string"
        ? { reason: error.reason }
        : {}),
      // The CLI's own reason a task could not be stopped (task-control.js).
      ...(error.code === "TASK_STOP_REFUSED" && typeof error.reason === "string"
        ? { reason: error.reason }
        : {}),
      // The account's open sign-in session that blocks a start (session-lifecycle.js).
      ...(error.code === "SESSION_LOGIN_OPEN" && typeof error.sessionId === "string"
        ? { sessionId: error.sessionId }
        : {}),
      // Deletion aborted after the agents' grants were revoked (project-deletion.js),
      // and the refusal that stopped it (project-deletion-preflight.js).
      ...(error.grantsRevoked === true ? { grantsRevoked: true } : {}),
      ...(error.code === "PROJECT_DELETE_REFUSED" && typeof error.reason === "string"
        ? { reason: error.reason }
        : {}),
      error: message,
      ...messageIdentity(message),
    });
  });
}
