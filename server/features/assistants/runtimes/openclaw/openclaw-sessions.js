import { createGatewaySession, sessionNotCreated } from "./session-create.js";
import { keepChatOpen, reopenRefusedChat } from "./native-chat-archive.js";
import { backgroundMethod } from "../../team-plugin/background-commands.js";
import { chatTitleMethod, titleTimeoutMs } from "../../team-plugin/chat-title.js";
import {
  memoryReviewMethod,
  dreamTimeoutMs,
  memoryReviewTimeoutMs,
} from "../../team-plugin/memory-review.js";
import { openClawUsage } from "./openclaw-usage.js";
import { backgroundCommandRunning, stopBackgroundCommands } from "./background-stop.js";

// Where OpenClaw serves an artifact's bytes once artifacts.download located it.
const mediaPath = "/api/chat/media/outgoing/";
// A generated artifact that is gone for good, at a location AgentPier does not read,
// or too large: `artifactRefusal` names which, and a retry would not change it.
const artifactRefusal = (reason, cause) =>
  Object.assign(new Error(`Artifact ${reason}.`), { artifactRefusal: reason, cause });

// The delivery key OpenClaw 2026.10.3 stores a sessions.send turn with: `<run id>:user`,
// at the top level and in `__openclaw` (message-source.js).
function deliveryKey(message) {
  const key = message.idempotencyKey ?? message.__openclaw?.idempotencyKey;
  if (typeof key !== "string" || !key.endsWith(":user")) return null;
  return key.slice(0, -":user".length) || null;
}

/**
 * The port's history entry (agent-runtime.js sessions `entry`) of one OpenClaw
 * message: its `__openclaw` id and run id, the text of its string content or text
 * blocks (joined by line breaks), its delivery key, whether OpenClaw made the turn
 * itself (provenance `internal_system`: 2026.10.7 shows an exec completion's event
 * turn, 2026.10.3 hid its heartbeat), whether that turn is OpenClaw's resume of work a
 * Gateway restart interrupted (provenance `sourceTool: "restart"`, 2026.11.13: "The
 * Gateway restarted while you were working…"), whether an assistant message ended
 * its run with a final reply (`stopReason: "stop"`), a compaction marker's id and token counts
 * (a system message with `__openclaw.kind: "compaction"`), and whether it is
 * OpenClaw's own status line: after a model fallback it mirrors "Model switched from
 * <provider/model> to <provider/model> (reason)." into the transcript as an assistant
 * message (`openclawDeliveryMirror.kind: "model-fallback"`, 2026.11.6).
 */
export function openClawEntry(message) {
  const m = message && typeof message === "object" ? message : {};
  const meta = m.__openclaw && typeof m.__openclaw === "object" ? m.__openclaw : {};
  const text =
    typeof m.content === "string"
      ? m.content
      : (Array.isArray(m.content) ? m.content : [])
          .filter((c) => c?.type === "text")
          .map((c) => c.text)
          .join("\n");
  return {
    id: meta.id || null,
    role: m.role,
    text,
    timestamp: m.timestamp || 0,
    runId: meta.runId || null,
    turnKey: deliveryKey(m),
    internal: m.role === "user" && m.provenance?.kind === "internal_system",
    resume:
      m.role === "user" &&
      m.provenance?.kind === "internal_system" &&
      m.provenance.sourceTool === "restart",
    ended: m.role === "assistant" && m.stopReason === "stop",
    status: m.openclawDeliveryMirror?.kind === "model-fallback",
    compaction:
      m.role === "system" && meta.kind === "compaction" && typeof meta.id === "string"
        ? { id: meta.id, tokensBefore: meta.tokensBefore, tokensAfter: meta.tokensAfter }
        : null,
  };
}

/** OpenClaw's messages, each with its port `entry` beside its own fields. */
export const withOpenClawEntries = (messages) =>
  Array.isArray(messages)
    ? messages.map((m) =>
        m && typeof m === "object" ? { ...m, entry: openClawEntry(m) } : m,
      )
    : messages;

// A history or get answer whose messages carry their entries.
const withEntries = (answer) =>
  Array.isArray(answer?.messages)
    ? { ...answer, messages: withOpenClawEntries(answer.messages) }
    : answer;

/**
 * The sessions sub-port over the supervisor's current Gateway client
 * (agent-runtime.js documents each method). `on(connection)` binds the same methods
 * to the client behind a handle of host.connection(): the supervisor closes a client
 * it replaces, so once a restart came between, a bound call rejects as a call on that
 * closed client always did (gatewayError UNAVAILABLE, status 503) and the new
 * Gateway receives nothing. `clientOf(connection)` finds that client. Session keys
 * keep OpenClaw's own format (`agent:<runtimeAgentId>:…`); AgentPier stores them as
 * opaque strings. Answers are OpenClaw's own: callers read the fields they always
 * read (`session`, `messages`, `sessionInfo`, …), and every message of get and
 * history carries its `entry` (openClawEntry).
 */
export function openClawSessions(supervisor, clientOf) {
  return {
    ...sessionsOver(() => supervisor.client),
    on: (connection) => Object.freeze(sessionsOver(() => clientOf(connection))),
  };
}

// The methods over the client `current()` returns at each call.
function sessionsOver(current) {
  // Same arguments as before the port, so the Gateway sees identical requests.
  const call = async (...args) => current().call(...args);
  // chat.history takes only the parameters given.
  const historyParams = (params) =>
    Object.fromEntries(
      ["sessionKey", "messageId", "limit", "offset", "maxChars"]
        .filter((name) => params[name] !== undefined)
        .map((name) => [name, params[name]]),
    );
  return {
    create: async ({ agentId, label }, options) =>
      createGatewaySession(current(), { agentId, label }, options),
    notCreated: (error) => sessionNotCreated(error),
    send: ({ key, turn, idempotencyKey, onLate }) =>
      call("sessions.send", { key, ...turn, idempotencyKey }, { onLate }),
    abort: ({ key, runId }) => call("sessions.abort", { key, runId }),
    wait: ({ runId, waitMs, timeoutMs }) =>
      call("agent.wait", { runId, timeoutMs: waitMs }, { timeoutMs }),
    describe: ({ key }) => call("sessions.describe", { key }),
    // The session's tokens, cost and context (openclaw-usage.js).
    usage: ({ key }) => openClawUsage(call).session({ key }),
    async list({ agentId, label }) {
      const listed = await call("sessions.list", {});
      return (
        listed.sessions?.filter(
          (s) =>
            s.label === label &&
            (s.agentId === agentId || s.key?.startsWith(`agent:${agentId}:`)),
        ) || []
      );
    },
    get: async ({ key, limit, timeoutMs }) =>
      withEntries(await call("sessions.get", { key, limit }, { timeoutMs })),
    delete: ({ key, deleteTranscript }) =>
      call("sessions.delete", { key, deleteTranscript }),
    keepOpen: async ({ key }) => keepChatOpen(current(), key),
    reopenRefused: async ({ key, error }) => reopenRefusedChat(current(), key, error),
    compact: ({ key, timeoutMs }) => call("sessions.compact", { key }, { timeoutMs }),
    subscribeMessages: ({ key }) => call("sessions.messages.subscribe", { key }),
    history: async (params) =>
      withEntries(await call("chat.history", historyParams(params))),
    // The team plugin's count of the session's background commands, and of an
    // OpenClaw completion run under way (whose agent events carry no mark); then
    // OpenClaw's own process list, which also knows a durable command that a
    // restarted Gateway adopted. A session it cannot list runs none.
    async backgroundRunning({ key }) {
      const answer = await call(backgroundMethod, { sessionKey: key });
      if (answer?.running > 0 || answer?.completing > 0) return true;
      return backgroundCommandRunning(call, key).catch(() => false);
    },
    // Ends the background commands of all the agent's sessions (background-stop.js).
    stopBackground: ({ agentId }) => stopBackgroundCommands(call, agentId),
    // The team plugin's chat title from the agent's own model: `{ title }`, outside
    // any session (team-plugin/chat-title.js).
    title: ({ agentId, message, reply }) =>
      call(
        chatTitleMethod,
        { agentId, message, reply },
        { timeoutMs: titleTimeoutMs + 5000 },
      ),
    // The team plugin's memory review on the agent's own model: `{ text }`, outside
    // any session (team-plugin/memory-review.js); with `maxTokens` a nightly dream.
    reviewMemory: ({ agentId, instructions, input, maxTokens }) =>
      call(
        memoryReviewMethod,
        { agentId, instructions, input, ...(maxTokens && { maxTokens }) },
        { timeoutMs: (maxTokens ? dreamTimeoutMs : memoryReviewTimeoutMs) + 5000 },
      ),
    async downloadArtifact({ sessionKey, artifactId, maxBytes, timeoutMs }) {
      // One connection for both steps: a location names a file of that Gateway.
      const client = current();
      let located;
      try {
        located = await client.call(
          "artifacts.download",
          { sessionKey, artifactId },
          { timeoutMs },
        );
      } catch (error) {
        // The Gateway no longer holds it: that does not change on a retry.
        throw error?.answered && /not.?found/i.test(`${error.code} ${error.message}`)
          ? artifactRefusal("gone", error)
          : error;
      }
      if (typeof located?.url !== "string" || !located.url.startsWith(mediaPath))
        throw artifactRefusal("location");
      return client.download(located.url, { maxBytes }).catch((error) => {
        throw error?.tooLarge ? artifactRefusal("size", error) : error;
      });
    },
  };
}
