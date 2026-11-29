import { queuedView } from "./queued-dispatch.js";
import { createHash } from "node:crypto";
import { assistantProblem } from "./assistant-validation.js";
import { actionNotes } from "./assistant-action-notifications.js";
import { requestsWithSources, turnKey, withMessageSources } from "./message-source.js";
import { shownTurnText } from "./plain-turn-text.js";
import {
  requestsWithAttachments,
  withAttachments,
  withSharedFiles,
} from "./attachment-history.js";
import { withRoutineResults } from "./routine-results.js";
import { areaResult, eventArea } from "./agent-event-area.js";
import { withMemoryNotes } from "./memory-notes.js";
import { peerNotes } from "./peer-notes.js";
import { talkNotes } from "./session-talk/talk-notes.js";
import { routineMemoryNote, unattendedRemote } from "./routine-run-notes.js";
import { turnKind } from "./goal-turns.js";
import { historyTextLimit } from "./history-text.js";
import { cachedWindow } from "./assistant-store.js";
import { completePage, historyReads, withoutMarks } from "./history-completion.js";
import { confirmFromTranscript } from "./run-confirmation.js";
import { imageResultArtifact } from "./generated-images.js";
import { fileRequest } from "./agent-share-store.js";
import { modelHintShown } from "./model-hints.js";
import { hostConnection, hostReady, runtimeFor } from "./runtimes/runtime-for.js";
// A compaction marker (the history entry's `compaction`, with its token counts) is a
// chat note only where the chat asks for it (`compactions`); every other reader sees
// the turns alone.
const tokenCount = (n) => (Number.isFinite(n) && n >= 0 ? n : null);
function compactionNote(entry) {
  return {
    id: `compaction:${entry.compaction.id}`,
    role: "event",
    event: "compaction",
    tokensBefore: tokenCount(entry.compaction.tokensBefore),
    tokensAfter: tokenCount(entry.compaction.tokensAfter),
    timestamp: entry.timestamp || 0,
    runId: null,
  };
}
/**
 * The chat's messages of a history page, read from each message's normalized
 * `entry` (runtimes/agent-runtime.js sessions): the owner's and the agent's turns,
 * and with `compactions` the compaction markers as notes.
 */
export function publicMessages(messages = [], { compactions = false } = {}) {
  const seen = new Set();
  return messages.flatMap((m) => {
    const entry = m?.entry;
    if (!entry || typeof entry !== "object") return [];
    if (
      compactions &&
      typeof entry.compaction?.id === "string" &&
      !seen.has(`compaction:${entry.compaction.id}`)
    ) {
      seen.add(`compaction:${entry.compaction.id}`);
      return [compactionNote(entry)];
    }
    const role = entry.role;
    if (!["user", "assistant"].includes(role)) return [];
    // The runtime's own turns (an exec completion's event turn) are never the owner's.
    if (role === "user" && entry.internal === true) return [];
    // Nor is its own status line (a model fallback's route change) the agent's reply.
    if (entry.status === true) return [];
    const raw = typeof entry.text === "string" ? entry.text : "";
    const text = role === "user" ? shownTurnText(raw) : raw;
    if (!text) return [];
    const id =
      entry.id ||
      createHash("sha256")
        .update(JSON.stringify([role, entry.timestamp || null, text]))
        .digest("hex");
    if (seen.has(id)) return [];
    seen.add(id);
    const key = role === "user" && turnKey(m);
    const image = imageResultArtifact(m);
    return [
      {
        id,
        role,
        text,
        timestamp: entry.timestamp || 0,
        runId: entry.runId || null,
        // Internal: links the turn to its attempt (message-source.js), never served.
        ...(key && { turnKey: key }),
        // Internal: the image a background image turn delivers (imageResults).
        ...(image !== null && { imageArtifact: image }),
      },
    ];
  });
}
// Turns AgentPier itself submits for synthesis carry attributed reports, not owner
// words. The ledger keeps their exact text for audit; the visible history shows a
// compact event in their place.
export const internalKinds = new Set([
  "team-result",
  "coding-result",
  "coding-start",
  "member-result",
  // A sibling's answer in the asking member's chat (peer-requests.js).
  "peer-result",
  "memory-result",
  // The memory step before a summary (memory-write-policy.js memoryStep).
  "memory-step",
  // A lead's note that its member's task chat grew long (member-long-chats.js).
  "member-long-chat",
  "ssh-result",
  "sftp-result",
  // The outcome of an agent mail send its call no longer waited for (agent-mail-sends.js).
  "mail-result",
  // The outcome of the agent's SSH access proposal (agent-ssh-proposals.js).
  "ssh-access-result",
  // AgentPier asks the agent to continue its open work goal (goal-turns.js).
  "goal-continuation",
  // AgentPier tells the agent one of its coding sessions changed (session-wakes.js).
  "coding-session",
  // AgentPier tells the agent that an Android device is its again after the owner's
  // takeover (devices/device-hand-back.js; queued-messages.js queuedOrigins).
  "device-hand-back",
  // The same for the agent's browser (browser-hand-back.js), in the owner's chat and
  // in a restricted user's.
  "browser-hand-back",
]);
function hideInternal(messages, requests, contexts, attempts) {
  const kindFor = (id) => {
    const kind = turnKind(contexts.get(id));
    return internalKinds.has(kind) ? kind : null;
  };
  // How a member's request ended without a result (lead-requests.js deliveryTarget,
  // peer-requests.js target), also when the turn is a goal turn carrying that result.
  const results = new Set(["member-result", "peer-result"]);
  const outcomeOf = (id) => {
    const context = contexts.get(id);
    const result = results.has(context?.kind) ? context : context?.result;
    if (!results.has(result?.kind)) return {};
    return {
      ...(typeof result.outcome === "string" ? { internalOutcome: result.outcome } : {}),
      // All results of a task to a group (member-group-tasks.js), in one turn.
      ...(typeof result.group === "string" ? { internalGroup: result.group } : {}),
    };
  };
  const internal = requests
    .map((r) => [r, kindFor(r.id)])
    .filter(([, kind]) => kind !== null);
  if (!internal.length) return { messages, requests };
  // A turn's delivery key names its request; the text decides only without one.
  const entryOf = (m) => {
    if (m.turnKey && attempts.has(m.turnKey)) {
      const id = attempts.get(m.turnKey);
      const kind = kindFor(id);
      return kind ? [id, kind] : null;
    }
    const found = internal.find(([r]) => m.text === r.text || m.text.endsWith(r.text));
    return found ? [found[0].id, found[1]] : null;
  };
  return {
    messages: messages.map((m) => {
      const entry = m.role === "user" && entryOf(m);
      if (!entry) return m;
      const [id, kind] = entry;
      return {
        id: m.id,
        role: "event",
        event: kind,
        ...outcomeOf(id),
        ...(kind === "goal-continuation" && {
          goalTitle: contexts.get(id).goal.title,
        }),
        timestamp: m.timestamp,
        runId: m.runId,
      };
    }),
    requests: requests.map((r) => {
      const kind = internal.find(([x]) => x === r)?.[1];
      if (!kind) return r;
      const { text: _text, ...rest } = r;
      return { ...rest, internal: kind, ...outcomeOf(r.id) };
    }),
  };
}
// The agent of `conversation`, or null when it is gone (its runtime is then the host's).
function agentOf(service, conversation) {
  try {
    return service.store.getAssistant(conversation.assistantId);
  } catch {
    return null;
  }
}
/**
 * One message of a conversation read on its own with AgentPier's text limit
 * instead of OpenClaw's page default (8000 characters per message); null when
 * the Gateway does not serve it. `role` reads only a message of that role.
 */
export async function conversationMessage(service, id, messageId, { role } = {}) {
  const conversation = service.store.getConversation(id);
  // The runtime of the chat's agent: the shared host, or a Hermes agent's own set.
  const agent = agentOf(service, conversation);
  const connection = hostConnection(service.runtime, agent);
  const generation = service.runtime.generation;
  // Like a history page: no read while the runtime is swapped or recovering.
  const unsettled = () =>
    service.maintenance ||
    service.recovering ||
    service.closed ||
    service.runtime.generation !== generation ||
    hostConnection(service.runtime, agent) !== connection;
  if (!hostReady(service.runtime, agent) || typeof messageId !== "string" || unsettled())
    return null;
  const page = await runtimeFor(agent, service.runtime).sessions.on(connection).history({
    sessionKey: conversation.runtimeSessionKey,
    messageId,
    limit: 1,
    maxChars: historyTextLimit,
  });
  if (unsettled()) return null;
  return (
    publicMessages(page?.messages).find(
      (m) => m.id === messageId && (!role || m.role === role),
    )?.text ?? null
  );
}
// Cached messages are flat records of primitive fields.
function sameMessage(a, b) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}
// Single reads of cut messages, per service: running ones and retry delays.
const pageReads = new WeakMap();
function readsOf(service) {
  if (!pageReads.has(service))
    pageReads.set(
      service,
      historyReads({ now: () => (service.now ? service.now() : Date.now()) }),
    );
  return pageReads.get(service);
}
export async function conversationHistory(service, id, { before, limit = 100 } = {}) {
  const conversation = service.store.getConversation(id);
  const offset = before ? Number(before) : 0;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 1000000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw assistantProblem("invalid");
  let messages = service.store.messages(id),
    nextBefore = null,
    stale = true,
    longChat = false;
  const agent = agentOf(service, conversation);
  const connection = hostConnection(service.runtime, agent);
  const maintenanceEpoch = service.maintenanceEpoch || 0;
  const generation = service.runtime.generation;
  // A deleted user's chat never reads its native session back (user-release.js).
  const released = () => service.store.getConversation(id).userReleased;
  if (
    hostReady(service.runtime, agent) &&
    !service.maintenance &&
    !service.recovering &&
    !released()
  ) {
    try {
      const history = await runtimeFor(agent, service.runtime)
        .sessions.on(connection)
        .history({
          sessionKey: conversation.runtimeSessionKey,
          limit,
          offset,
        });
      if (released()) throw assistantProblem("notFound", 404);
      // Generated images on the page join the share store once (generated-images.js).
      service.generatedImages?.scan(conversation, history.messages || []);
      // The page cuts every text at OpenClaw's 8000 characters; cut ones are
      // completed from the cache or read on their own (history-text.js).
      const page = await completePage(
        publicMessages(history.messages, { compactions: true }),
        {
          known: new Map(messages.map((m) => [m.id, m])),
          read: (messageId) => conversationMessage(service, id, messageId),
          reads: readsOf(service),
          scope: id,
        },
      );
      if (
        service.maintenance ||
        service.recovering ||
        service.closed ||
        (service.maintenanceEpoch || 0) !== maintenanceEpoch ||
        service.runtime.generation !== generation ||
        hostConnection(service.runtime, agent) !== connection ||
        released()
      )
        throw assistantProblem("unavailable", 503);
      const merged = new Map(messages.map((m) => [m.id, m]));
      for (const m of page) merged.set(m.id, m);
      const cached = cachedWindow(
        [...merged.values()].sort((a, b) => a.timestamp - b.timestamp),
      );
      // Reconciliation reads every 2 s during a run; an unchanged page writes nothing.
      if (
        cached.length !== messages.length ||
        cached.some((m, i) => !sameMessage(m, messages[i]))
      )
        service.store.cacheMessages(id, cached);
      messages = page;
      stale = false;
      // Unless its person hid the hint at a size not clearly outgrown (long-chats.js).
      longChat =
        offset === 0 &&
        longContext(history.sessionInfo) &&
        !service.longChats?.hidden(conversation, history.sessionInfo.totalTokens);
      // The turn's own message proves a send whose acknowledgement was lost.
      confirmFromTranscript(service, id, page);
      if (history.hasMore)
        nextBefore = String(offset + (history.messages?.length || limit));
    } catch {
      /* Last known history stays available when Gateway connectivity is lost. */
    }
  }
  if (stale) {
    const end = Math.max(0, messages.length - offset);
    messages = messages.slice(Math.max(0, end - limit), end);
    if (end > limit) nextBefore = String(offset + limit);
  }
  const files = service.attachments?.forConversation(id) || new Map();
  const requests = requestsWithAttachments(
    service.ledger
      .requests(id)
      .map((r) => ({ ...r, attempt: service.ledger.attemptFor(r.id) })),
    files,
  );
  // One trusted-context lookup per request and one attempt query per history read.
  const contexts = new Map(
    service.teams ? requests.map((r) => [r.id, service.teams.store.context(r.id)]) : [],
  );
  const attempts = service.ledger.attemptRequests(id);
  // A turn's card note (agent-cards.js turnNote) is the agent's, not the person's.
  messages = withAttachments(
    withoutCardNotes(service, id, withoutMarks(messages)),
    requests,
    {
      attempts,
      byRequest: files,
    },
  );
  const visible = hideInternal(messages, requests, contexts, attempts);
  return {
    ...visible,
    goal: service.teams?.goals?.view(id) ?? null,
    requests: goAheadMarks(
      service,
      requestsWithSources(visible.requests, contexts),
      contexts,
    ),
    // Routine, check-in and hook results show in the chat's event area instead.
    messages: withSharedFiles(
      withMemoryNotes(
        withRoutineResults(
          withRunNotes(
            service,
            conversation,
            imageResults(
              service,
              id,
              withMessageSources(visible.messages, requests, { attempts, contexts }),
            ),
            nextBefore,
          ),
          service.routines?.results.forConversation(id) || [],
          { from: pageStart(nextBefore, messages) },
        ).filter((m) => !areaResult(m)),
        // Members' requests to each other join the lead's chat alike (peer-notes.js).
        [
          // A routine run's own note shows with that run (routine-run-notes.js).
          ...(service.memoryNotes?.forConversation(id) || []).filter(
            (n) => !routineMemoryNote(n),
          ),
          ...peerNotes(service, id),
          ...(service.teams?.goals?.notes(id) ?? []),
        ],
        { from: pageStart(nextBefore, messages) },
      ),
      [
        ...(service.attachments?.sharedFor?.(id) || []),
        ...(service.pinboard?.notesFor(id) || []),
        ...(service.cards?.notesFor(id) || []),
      ],
      { from: pageStart(nextBefore, messages) },
    ),
    events: eventArea(service, conversation),
    queued: queuedView(service, id),
    nextBefore,
    stale,
    // While its person had it summarised (long-chats.js; "memory" while its memory
    // step runs first), or the active attempt's run summarises it (compactions.js).
    compacting:
      service.longChats?.phase(id) || summarising(service, conversation, requests),
    // That memory step saved nothing before the last summary (long-chats.js).
    ...(service.longChats?.memoryNotSaved(id) ? { memoryNotSaved: true } : {}),
    // How a summary ended that outlived its request (long-chats.js).
    ...(service.longChats?.outcome(id)
      ? { compactOutcome: service.longChats.outcome(id) }
      : {}),
    ...(longChat ? { longChat } : {}),
    ...(offset === 0 && modelHintShown(service, conversation) ? { modelHint: true } : {}),
  };
}

const withoutCardNotes = (service, id, messages) =>
  service.cards ? service.cards.withoutNotes(id, messages) : messages;

/** The share of the model's context window from which a chat counts as long. */
export const longChatShare = 0.6;
/** A chat is long from this many tokens when the session names no window. */
export const longChatTokens = 100000;
/**
 * Whether the session's last model call read a long context (OpenClaw 2026.10.3
 * `sessionInfo`: `totalTokens` is the last prompt's size, current only while
 * `totalTokensFresh`; `contextTokens` is the model's window). Long means
 * `longChatShare` of the window, or `longChatTokens` without a known window.
 */
export function longContext(info) {
  if (info?.totalTokensFresh !== true || !Number.isFinite(info.totalTokens)) return false;
  const window = info.contextTokens;
  return (
    info.totalTokens >=
    (Number.isFinite(window) && window > 0 ? longChatShare * window : longChatTokens)
  );
}
/**
 * The background turn that delivers generated images answers the request that asked
 * for them: the request its copied image is stored under (generated-images.js), or
 * none yet. It carries `imageResult` and that `requestId`, so the owner's opt-in
 * window hides it with the request (owner-privacy.js).
 */
function imageResults(service, id, messages) {
  return messages.map(({ imageArtifact, ...message }) => {
    if (imageArtifact === undefined) return message;
    const row =
      imageArtifact && service.attachments?.shared?.artifact(id, imageArtifact)?.row;
    return { ...message, imageResult: true, requestId: fileRequest(row) };
  });
}
/**
 * A lead's turn handling a member's result changes files like the lead's own work
 * (member-result-writes.js), but never runs what needs the owner's own message (SSH);
 * when it tried (LeadRequests.refusedChange), its request is marked `goAhead`, so the chat offers
 * the owner a one-tap "go ahead" that sends a real owner message.
 */
function goAheadMarks(service, requests, contexts) {
  const teams = service.teams?.store;
  if (!teams) return requests;
  return requests.map((r) => {
    const context = contexts.get(r.id);
    if (r.internal !== "member-result" || context?.kind !== "member-result") return r;
    return teams.find(context.requestId)?.resultWriteRefused
      ? { ...r, goAhead: true }
      : r;
  });
}
// Only the conversation's active attempt (its id is the Gateway run's idempotency key,
// runtimeRunId the run id) can be summarising; a cancelled one never is.
const settled = new Set(["completed", "failed", "cancelled"]);
function summarising(service, conversation, requests) {
  const run = service.compactions?.run(conversation.runtimeSessionKey);
  const attempt = requests.at(-1)?.attempt;
  if (!run || !attempt || attempt.reviewedAt || settled.has(attempt.state)) return false;
  return run === attempt.runtimeRunId || run === attempt.id;
}
const pageStart = (nextBefore, messages) =>
  nextBefore && messages.length ? messages[0].timestamp : -Infinity;
// Coding and SSH run notes join the page they fall into; a routine's or a hook's
// SSH and SFTP runs show in the event area instead (routine-run-notes.js). A page reaches from its first
// message (or the very start when no earlier page exists) to the present; the
// client keeps the newer copy of a note that an older page repeats.
function withRunNotes(service, conversation, messages, nextBefore) {
  const actions = (service.workflows?.store.list(conversation.assistantId) || []).filter(
    (a) => !unattendedRemote(a),
  );
  const from = nextBefore && messages.length ? messages[0].timestamp : -Infinity;
  const talk = talkNotes(
    service.workflows?.sessions?.talk?.store?.forConversation(conversation.id),
    conversation.id,
  );
  const notes = [...actionNotes(actions, conversation.id), ...talk].filter(
    (n) => n.timestamp >= from,
  );
  if (!notes.length) return messages;
  return [...messages, ...notes]
    .map((m, i) => [m, i])
    .sort(([x, i], [y, j]) => x.timestamp - y.timestamp || i - j)
    .map(([m]) => m);
}
