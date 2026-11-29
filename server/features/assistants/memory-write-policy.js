import {
  flushDates,
  flushRunOf,
  flushSessionAgent,
  flushTarget,
} from "./memory-flushes.js";
import { inheritsFromLead } from "./native-capabilities.js";
import { memoryTarget, ownMemoryTarget } from "./lead-request-writes.js";
import { isShared, memberLevel } from "../users/user-access.js";
import { ownerRun, ownerTurn, userNoteTurn } from "./owner-runs.js";

/**
 * A person's own turn: the owner's, his paired Telegram chat's or a restricted
 * user's in her own chat, never forwarded content. Such a turn may change memory.
 */
export const directOrigin = (origin) =>
  ["owner", "telegram", "user"].includes(origin?.kind) && !origin.forwarded;
/**
 * A direct turn on this agent: a user's turn counts only while she is still one of
 * its users (memberLevel, read live), like her folder access (workspace-calls.js).
 */
export const directTurn = (origin, agent) =>
  directOrigin(origin) && (origin.kind !== "user" || !!memberLevel(agent, origin.userId));
/**
 * The memory step before a summary (long-chats.js): a hidden turn only AgentPier
 * sends, with context kind `memory-step`, never an owner quote. It is no direct turn:
 * it writes the agent's own memory (MEMORY.md and notes below memory/, never the
 * copy of a lead's memory, ownMemoryTarget) and nothing else; on a shared agent its
 * one shared memory, which all its users and the owner read (team-bridge.js noteShared).
 */
export const memoryStep = (context) => context?.kind === "memory-step";
export const memoryStepWrite = (context, { agent, root, path }) =>
  memoryStep(context) && !!agent && ownMemoryTarget(root, agent.runtimeAgentId, path);
/**
 * Whether a bound turn works in the owner's own chat with their agent and is not
 * someone else's content (owner-runs.js ownerTurn): a check-in or reminder counts,
 * a member's result, a memory step or forwarded content does not.
 */
function ownerChatTurn(bridge, attempt, agent, origin) {
  if (origin?.kind === "member-result" || memoryStep(origin)) return false;
  try {
    const { store, ledger } = bridge.assistants;
    const chat = store.getConversation(
      ledger.getRequest(attempt.requestId).conversationId,
    );
    return ownerTurn(agent, chat, origin);
  } catch {
    return false;
  }
}
// The chat a bound turn runs in, or null when it is gone.
function turnChat(bridge, attempt) {
  try {
    const { store, ledger } = bridge.assistants;
    return store.getConversation(ledger.getRequest(attempt.requestId).conversationId);
  } catch {
    return null;
  }
}
/**
 * Whether AgentPier's note in a restricted user's chat (owner-runs.js userNoteTurn:
 * the browser's hand-back) may write `path`: what her own turn writes there, apart
 * from memory (every spelling and link that may reach it, lead-request-writes.js
 * memoryTarget), which needs her own message.
 */
function userNoteWrite(bridge, { attempt, parent, origin }, input) {
  const root = bridge.assistants.runtime?.paths?.workspaces;
  return (
    userNoteTurn(origin, parent, turnChat(bridge, attempt)) &&
    !memoryTarget(root, input.agentId, input.path)
  );
}
/**
 * Whether a native write of this bound turn is admitted: a direct turn, AgentPier's
 * note in a restricted user's chat outside memory (userNoteWrite), any other
 * turn of the owner's own chat that is not someone else's content (ownerChatTurn), a
 * task member's own memory in any turn it works (never the copy of its lead's memory
 * or anything else, member-memory.js), a memory step's own memory, or a task the
 * owner asked for or approved in exactly its own member turn.
 */
export function turnWrite(bridge, { attempt, parent, origin, current }, input) {
  const root = bridge.assistants.runtime?.paths?.workspaces;
  // A memory step changes its memory with write and edit only (memory-step-tools.js).
  if (memoryStep(origin) && !["write", "edit"].includes(input.toolName)) return false;
  return (
    current &&
    (directTurn(origin, parent) ||
      ownerChatTurn(bridge, attempt, parent, origin) ||
      userNoteWrite(bridge, { attempt, parent, origin }, input) ||
      (inheritsFromLead(parent) && ownMemoryTarget(root, input.agentId, input.path)) ||
      memoryStepWrite(origin, { agent: parent, root, path: input.path }) ||
      (origin?.kind === "lead-request" &&
        !!bridge.teams.requests?.mayWrite(
          origin.requestId,
          attempt.id,
          parent.id,
          input.path,
        )))
  );
}
// Refused flush writes are logged once per flush session (bounded): when, which
// flush session and run, never what the flush meant to write.
const logged = new Set();
function diagnose(bridge, input, code) {
  if (logged.has(input.sessionKey)) return;
  if (logged.size > 1000) logged.clear();
  logged.add(input.sessionKey);
  const at = new Date(bridge.now?.() ?? Date.now()).toISOString();
  (bridge.warn || console.warn)(
    `${at} Memory flush write refused for ${input.agentId} (${code}): ${input.path}` +
      ` (session ${input.sessionKey}, run ${input.runId ?? "none"})`,
  );
}

// The flush sources of this agent: each running flush with its decision, or no
// entry when the source is not this agent's.
function sources(bridge, input) {
  return (bridge.assistants.memoryFlushes?.active() || []).flatMap((flush) => {
    const matches = bridge.bound(flush.sessionKey);
    if (matches.length > 1) return [{ flush, allow: false }];
    if (!matches.length) {
      const source = { agentId: input.agentId, sessionKey: flush.sessionKey };
      // A routine's flush writes like the routine itself, on a shared agent too, and
      // the flush of a run of the owner's chat without a turn like their turn.
      if (
        bridge.routineWrite(source) ||
        ownerRun(bridge, { ...source, runId: flush.runId })
      )
        return [{ flush, source, agent: bridge.agentOf(input.agentId), allow: true }];
      return flush.sessionKey.startsWith(`agent:${input.agentId}:`)
        ? [{ flush, allow: false }]
        : [];
    }
    const { attempt, parent, origin, current } = bridge.turn(matches[0], input.agentId);
    if (parent.runtimeAgentId !== input.agentId) return [];
    return [
      {
        flush,
        attempt,
        agent: parent,
        allow:
          current &&
          [attempt.id, attempt.runtimeRunId].includes(flush.runId) &&
          // A task member's own memory takes its flush in any of its turns, and a
          // memory step its own agent's (memoryStep).
          (directTurn(origin, parent) ||
            ownerChatTurn(bridge, attempt, parent, origin) ||
            inheritsFromLead(parent) ||
            memoryStep(origin)),
        step: memoryStep(origin),
      },
    ];
  });
}

/**
 * OpenClaw's pre-compaction memory flush runs in its own internal session
 * (memory-flushes.js); its one write is the append-only day note. It writes for
 * the run it interrupts: a direct turn (directOrigin: the owner, his paired Telegram
 * chat or a restricted user on their agent), any other run of the owner's own chat
 * that is not someone else's content (owner-runs.js), a memory step or a routine's
 * run, of the same agent, never a forwarded, lead-requested or member turn. The key must name the
 * run the hook reports, the note must be today's or yesterday's, and the first flush
 * session that writes owns the flush; anything else, or more than one flush of the
 * agent at a time, is refused. On a shared agent it writes the one shared memory like
 * a saved write: the flushing chat (a routine's: its chat) notes "shared-write".
 */
export function flushWrite(bridge, input) {
  const runId = flushRunOf(input.sessionKey);
  const shape =
    flushSessionAgent(input.sessionKey) === input.agentId &&
    input.toolName === "write" &&
    flushTarget.test(input.path) &&
    !!runId &&
    input.runId === runId;
  if (!shape) return (diagnose(bridge, input, "FLUSH_SHAPE"), false);
  if (!flushDates(bridge.now(), bridge.flushTimeZone?.()).includes(input.path))
    return (diagnose(bridge, input, "FLUSH_DATE"), false);
  const found = sources(bridge, input);
  if (found.length !== 1 || !found[0].allow)
    return (
      diagnose(bridge, input, found.length ? "FLUSH_ORIGIN" : "FLUSH_UNREPORTED"),
      false
    );
  if (!bridge.assistants.memoryFlushes.pin(found[0].flush, input.sessionKey))
    return (diagnose(bridge, input, "FLUSH_SESSION"), false);
  if (isShared(found[0].agent)) noteSharedFlush(bridge, found[0]);
  // A memory step's flush saved its memory too (memory-step.js MemoryStepWrites).
  if (found[0].step) bridge.assistants.memoryStepWrites?.note(found[0].attempt.id);
  return true;
}

// The flushing chat of a shared agent's saved flush, keyed as its run's own writes.
function noteSharedFlush(bridge, { attempt, source }) {
  if (attempt)
    return bridge.noteShared(
      `${attempt.id}:shared-write`,
      bridge.assistants.ledger.getRequest(attempt.requestId).conversationId,
    );
  const conversationId = bridge.routineRun(source)?.conversation?.id;
  if (conversationId)
    bridge.noteShared(`${source.sessionKey}:shared-write`, conversationId);
}

// The one conversation a refused flush write belongs to: the reported flush's
// source, or, when the Gateway reported no flush of the agent at all (a changed
// runtime), the agent's single active owner turn. A reported routine or other
// source never falls back to an owner conversation.
function flushTurn(bridge, input) {
  const all = sources(bridge, input);
  if (all.length)
    return all.length === 1 && all[0].attempt
      ? { attempt: all[0].attempt, key: `flush:${all[0].flush.runId}` }
      : null;
  const turns = bridge.assistants.ledger.pending().filter((a) => {
    if (!["pending", "accepted", "running"].includes(a.state)) return false;
    const { parent, origin, current } = bridge.turn(a, input.agentId);
    return (
      current && parent.runtimeAgentId === input.agentId && directTurn(origin, parent)
    );
  });
  return turns.length === 1
    ? { attempt: turns[0], key: `flush:${input.runId || input.sessionKey}` }
    : null;
}

/**
 * Why the write guard tells the agent a write was refused (team-plugin/tool-guard.js
 * writeRefusals), as fields of the policy's answer: in a restricted user's chat
 * `user`, never the owner's text; otherwise none, the owner's.
 */
export function writeRefusal(bridge, input) {
  const bound = flushSessionAgent(input.sessionKey) ? [] : bridge.bound(input.sessionKey);
  const chat = bound.length === 1 ? turnChat(bridge, bound[0]) : null;
  return typeof chat?.userId === "string" ? { reason: "user" } : {};
}

// A memory step writes only its own agent's memory (memoryStepWrite).
const refusalReason = (origin) =>
  memoryStep(origin)
    ? "memory-step"
    : origin?.kind === "lead-request"
      ? origin.peer
        ? "peer-request"
        : "lead-request"
      : origin?.forwarded
        ? "forwarded"
        : ["team-member", "user", "unknown"].includes(origin?.kind) || !origin?.kind
          ? "not-owner"
          : "automatic";

/**
 * A refused write to MEMORY.md or memory/ shows in the turn's chat as a quiet note
 * (memory-notes.js), once per turn and reason, so neither the owner nor the agent's
 * next reply can take it for saved.
 */
export function noteRefusal(bridge, input) {
  const notes = bridge.assistants.memoryNotes;
  if (!notes) return;
  const flush = !!flushSessionAgent(input.sessionKey);
  let target;
  if (flush) target = flushTurn(bridge, input);
  else {
    const bound = bridge.bound(input.sessionKey);
    target = bound.length === 1 ? { attempt: bound[0] } : null;
  }
  if (!target) return;
  const { attempt, parent, origin } = bridge.turn(target.attempt, input.agentId);
  if (parent.runtimeAgentId !== input.agentId || (!flush && directTurn(origin, parent)))
    return;
  const reason = flush ? "flush" : refusalReason(origin);
  const added = notes.record({
    key: target.key || `${attempt.id}:${reason}`,
    conversationId: bridge.assistants.ledger.getRequest(attempt.requestId).conversationId,
    reason,
  });
  if (added) bridge.assistants.changed?.();
}
