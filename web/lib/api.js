import { serverMessagesReady, serverProblemText } from "./server-messages.js";
import { artifactCopy } from "./i18n/messages/artifacts.js";
import { apiCopy as copy } from "./i18n/messages/components.js";
import { memoryCopy } from "./i18n/messages/memory.js";
import { secretsCopy } from "./i18n/messages/secrets.js";
import { sshProjectCopy } from "./i18n/messages/ssh-projects.js";
import { noteReadStamp, parseReadStamp } from "./read-stamps.js";
import { reachServer } from "./reach-server.js";
export async function apiError(response) {
  if (response.status === 401)
    window.dispatchEvent(new Event("agentpier-login-required"));
  const data = await response.json().catch(() => ({}));
  if (data.messageKey) await serverMessagesReady();
  const error = new Error(
    data.code === "MEMORY_DISCOVERY_CONFIG"
      ? memoryCopy.discoveryError
      : sshProjectCopy.errors[data.code]
        ? sshProjectCopy.errors[data.code]
        : // SECRET_INVALID has one text per field; the server's translated text stays.
          secretsCopy.errors[data.code] ||
          artifactCopy.errors[data.code] ||
          serverProblemText(data, copy.requestFailed(response.status)),
  );
  error.status = response.status;
  error.code = data.code;
  // A stable identifier for callers that branch on the reason, never on text.
  if (typeof data.messageKey === "string") error.messageKey = data.messageKey;
  // Why a request was refused, e.g. a blocked return to a stage (PIPELINE_RETURN_BLOCKED).
  if (typeof data.reason === "string") error.reason = data.reason;
  // The paired Mac whose own simulator limit refused (DEVICE_LIMIT_TOTAL, _RUNNING).
  if (typeof data.place === "string") error.place = data.place;
  // The form field a refused value belongs to, and the header or variable names.
  if (typeof data.field === "string") error.field = data.field;
  if (Array.isArray(data.names))
    error.names = data.names.filter((item) => typeof item === "string");
  // Agents affected by a connection change, named in its confirmation.
  if (data.affected && typeof data.affected === "object") error.affected = data.affected;
  // Agents a dreaming switch names: memory to confirm, or busy right now.
  if (Array.isArray(data.agents))
    error.agents = data.agents
      .filter((agent) => agent && typeof agent.name === "string")
      .map(({ id, name }) => ({ id, name }));
  // The account's open sign-in session behind a refused start (SESSION_LOGIN_OPEN).
  if (typeof data.sessionId === "string") error.sessionId = data.sessionId;
  // A failed Composer launch may already have reserved this order.
  if (typeof data.orderId === "string") error.orderId = data.orderId;
  // The outdated CLI behind a refused launch: { tool, found, required }.
  if (data.updateRequired && typeof data.updateRequired === "object")
    error.updateRequired = data.updateRequired;
  // A CLI of a release line AgentPier does not work with: { tool, found, minimum }.
  if (data.versionUnsupported && typeof data.versionUnsupported === "object")
    error.versionUnsupported = data.versionUnsupported;
  // Confirmations the server still needs, such as raising an agent's shell level.
  if (Array.isArray(data.required))
    error.required = data.required.filter((item) => typeof item === "string");
  return error;
}
export default async function api(path, method = "GET", body, signal) {
  const response = await reachServer(`/api${path}`, {
    method,
    signal,
    headers: body
      ? {
          "Content-Type": "application/json",
        }
      : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw await apiError(response);
  const data = await response.json().catch(() => ({}));
  // When the server began this read (read-stamps.js); a live hook compares pushes.
  return noteReadStamp(data, parseReadStamp(response.headers?.get?.("X-Read-Started")), {
    instance: response.headers?.get?.("X-Read-Instance") ?? null,
    write: method !== "GET",
  });
}
