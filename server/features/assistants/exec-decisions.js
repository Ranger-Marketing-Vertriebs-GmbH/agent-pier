import { randomUUID } from "node:crypto";
import { assistantProblem } from "./assistant-validation.js";
import { personalShell } from "./native-capabilities.js";
import { temporaryMember } from "./team-presentation.js";
import { rememberedCommands } from "./exec-remembered.js";
import { chatKey } from "./exec-approvals.js";
import { hostConnection, hostReady, runtimeFor } from "./runtimes/runtime-for.js";

// The owner's decision on an exec approval goes to the Gateway exactly once, for
// the approval id the action was created from. OpenClaw withholds allow-always for
// executables in folders the owner can write to (and for interpreters and inline
// evaluation). AgentPier still offers it: where the plan stored with the request
// allows, it writes program-path entries itself and then resolves allow-once; for
// any other command it resolves allow-once and remembers exactly that command
// (exec-remembered.js). OpenClaw
// refuses its own exact-command entry for such executables (docs/assistant-shell-
// qualification.md (a)).
const allowlistAttempts = 3;

/** Whether OpenClaw withheld allow-always, so AgentPier answers it itself. */
export function allowAlwaysByAgentPier(payload) {
  return !payload?.allowedDecisions?.includes("allow-always");
}

const code = (error) => error?.code || error?.status || "ERROR";

/**
 * Adds `{ id, pattern: <path> }` for each program to the agent's allowlist through
 * the approvals sub-port `approvals` (readAllowlist, writeAllowlist), in one write;
 * each entry allows its program with any arguments. Every allowlisted run changes
 * the base hash, so a stale hash is retried a few times, never more. OpenClaw keeps
 * no command text on entries; the action does. `added` names the entries this call
 * wrote (not part of the recorded result), so a refused answer can take them back.
 */
export async function writeExecAllowlistEntry(approvals, { agentId, paths }) {
  if (typeof agentId !== "string" || !agentId)
    return { written: false, code: "NO_AGENT" };
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    !paths.every((p) => typeof p === "string" && p.startsWith("/"))
  )
    return { written: false, code: "NO_RESOLVED_PATH" };
  let last;
  for (let attempt = 0; attempt < allowlistAttempts; attempt++) {
    try {
      const current = await approvals.readAllowlist();
      const file = current?.file && typeof current.file === "object" ? current.file : {};
      const agents = { ...file.agents },
        agent = { ...agents[agentId] };
      const list = Array.isArray(agent.allowlist) ? agent.allowlist : [];
      const entries = [],
        added = [];
      for (const pattern of paths) {
        const existing = list.find(
          (e) => e?.pattern === pattern && !e.argPattern && !e.source && e.id,
        );
        const entry = existing || { id: randomUUID(), pattern };
        if (!existing) added.push(entry);
        entries.push({ entryId: entry.id, pattern });
      }
      if (added.length) {
        agents[agentId] = { ...agent, allowlist: [...list, ...added] };
        await approvals.writeAllowlist({
          baseHash: current?.hash,
          file: { version: 1, ...file, agents },
        });
      }
      return {
        written: true,
        entries,
        ...(added.length ? { added: added.map((e) => e.id) } : {}),
      };
    } catch (error) {
      last = error;
      if (!approvals.staleAllowlist(error)) break;
    }
  }
  return { written: false, code: String(code(last)).slice(0, 60) };
}

/**
 * Removes exactly the entries `ids` of the agent's allowlist, retrying a stale hash
 * like the write. Returns whether none of them is left.
 */
export async function removeExecAllowlistEntries(approvals, { agentId, ids }) {
  const gone = new Set(ids);
  for (let attempt = 0; attempt < allowlistAttempts; attempt++) {
    try {
      const current = await approvals.readAllowlist();
      const file = current?.file && typeof current.file === "object" ? current.file : {};
      const agent = file.agents?.[agentId];
      const list = Array.isArray(agent?.allowlist) ? agent.allowlist : [];
      if (!list.some((e) => gone.has(e?.id))) return true;
      await approvals.writeAllowlist({
        baseHash: current?.hash,
        file: {
          version: 1,
          ...file,
          agents: {
            ...file.agents,
            [agentId]: { ...agent, allowlist: list.filter((e) => !gone.has(e?.id)) },
          },
        },
      });
      return true;
    } catch (error) {
      if (!approvals.staleAllowlist(error)) return false;
    }
  }
  return false;
}

/**
 * The plan stored when the request arrived (approvals.allowAlwaysPlan,
 * runtimes/openclaw/exec-allowlist-policy.js); an action stored without one is
 * allowed once only.
 */
export function execPlan(payload) {
  return payload?.allowAlwaysPlan?.kind
    ? payload.allowAlwaysPlan
    : { kind: "once", reason: "unresolved" };
}

/**
 * Resolves the approval and makes the action final. The caller has checked
 * origin, revision, state and expiry. `remembered`: AgentPier answers a command the
 * owner always allowed before (exec-approvals.js), recorded as such.
 */
export async function decideExec(
  w,
  action,
  decision,
  log = (l) => console.warn(l),
  { remembered = false, chat = false } = {},
) {
  // The answer and the allowlist entry it allows go to the runtime that asked: the
  // shared host, or a Hermes agent's own set.
  const asking = w.a.store.getAssistant(action.assistantId);
  if (!hostReady(w.a.runtime, asking)) throw assistantProblem("unavailable", 503);
  const approvals = runtimeFor(asking, w.a.runtime).approvals.on(
    hostConnection(w.a.runtime, asking),
  );
  // Defence in depth: with shell off nothing may be allowed, whatever is pending.
  if (
    decision !== "deny" &&
    personalShell(w.a.store.getAssistant(action.assistantId)) === "off"
  )
    throw assistantProblem("conflict", 409);
  // A task member never gets a lasting allowlist entry: its shell is its lead's,
  // granted for one task, and "Always allow" would outlive it (and a promotion). A
  // card marked once-only (a hook run's) never allows always either.
  if (
    decision === "allow-always" &&
    (action.payload?.onceOnly === true ||
      temporaryMember(w.a.store.getAssistant(action.assistantId)))
  )
    throw assistantProblem("invalid");
  // "Allow for this chat" exists only on a card that offers it (exec-approvals.js
  // chatScoped); the runtime is answered once, AgentPier answers the chat's later
  // runs itself.
  if (decision === "allow-chat" && action.payload?.chatScope !== true)
    throw assistantProblem("invalid");
  const { approvalId } = action.payload;
  const fallback = decision === "allow-always" && allowAlwaysByAgentPier(action.payload);
  const sent = fallback || decision === "allow-chat" ? "allow-once" : decision;
  let uncertain = false;
  // While the decision is in flight the Gateway's resolved echo leaves the action
  // to this path, so the result recorded is the owner's decision.
  w.exec.deciding.add(approvalId);
  try {
    // AgentPier's own entries are written before the answer: OpenClaw 2026.11.13
    // refuses an approved run whose policy read meets an approvals write still in
    // flight ("Exec approval policy is unavailable or changing before execution"),
    // which a write right after the answer did under load. The approval's policy
    // snapshot stays current, since entries are only added. An answer that does not
    // end allowed takes back the entries this call added (`added`).
    const plan = fallback && execPlan(action.payload);
    let allowlist, added;
    if (plan?.kind === "paths") {
      ({ added, ...allowlist } = await writeExecAllowlistEntry(approvals, {
        agentId: action.payload.agentId,
        paths: plan.paths,
      }));
      if (allowlist.written) allowlist.writable = plan.writable || [];
      // The run proceeds either way; the owner sees the failure on the action.
      if (!allowlist.written)
        log(
          `Assistant exec approval ${approvalId}: allowlist entry not written (${allowlist.code}).`,
        );
    }
    try {
      await approvals.resolve({ id: approvalId, decision: sent });
    } catch (error) {
      uncertain = true;
      const problem = error?.answered
        ? // The Gateway no longer has the request: decided elsewhere, expired or
          // cancelled. Reconciling finishes the action from the Gateway's history.
          assistantProblem("conflict", 409)
        : // The Gateway may have resolved it anyway (for example a timed-out reply);
          // reconciling takes the outcome from its list and history.
          assistantProblem("unavailable", 503);
      if (!added) throw problem;
      // With entries of its own at stake, the outcome is reconciled here: they stay
      // (and are recorded) only when the action ended allowed.
      uncertain = false;
      w.exec.deciding.delete(approvalId);
      await w.exec.resync().catch(() => {});
      const ended = w.store.get(action.id);
      if (
        !error?.answered &&
        ended.state === "completed" &&
        ended.result?.decision &&
        ended.result.decision !== "deny"
      ) {
        const next = w.store.patch(action.id, {
          result: { decision, resolvedAs: sent, allowlist },
        });
        w.a.changed?.({ feeds: false });
        return next;
      }
      const agentId = action.payload.agentId;
      if (!(await removeExecAllowlistEntries(approvals, { agentId, ids: added })))
        log(
          `Assistant exec approval ${approvalId}: allowlist entry of a refused answer not removed.`,
        );
      throw problem;
    }
    if (plan && !allowlist)
      allowlist = {
        written: false,
        skipped: plan.reason,
        ...(plan.program ? { program: plan.program.slice(0, 300) } : {}),
        // The exact command, never its program (AGENTPIER-276).
        remembered: rememberedCommands(w.store.db).remember(action.assistantId, {
          hash: action.payload.commandHash,
          command: action.payload.command,
          cwd: action.payload.cwd,
        }),
      };
    if (decision === "allow-chat") w.exec.chatGrants?.add(chatKey(action));
    const next = w.store.patch(action.id, {
      state: decision === "deny" ? "declined" : "completed",
      result: {
        decision,
        ...(fallback ? { resolvedAs: sent, allowlist } : {}),
        ...(remembered ? { by: "remembered" } : {}),
        ...(chat ? { by: "chat" } : {}),
      },
    });
    w.a.changed?.({ feeds: false });
    return next;
  } finally {
    w.exec.deciding.delete(approvalId);
    if (uncertain) w.exec.guard("RESYNC", () => w.exec.resync());
  }
}
