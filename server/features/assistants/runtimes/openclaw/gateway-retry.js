import { setTimeout as delay } from "node:timers/promises";

// OpenClaw marks some refusals `retryable`, but not every one did nothing: a
// models.authLogout that removed the profiles and then could not rewrite a session
// (an agent database still inspected) answers retryable too, and so do outcomes it
// cannot tell ("suggestion dispatch outcome is unknown"). GatewayClient.call repeats
// a retryable refusal only where repeating cannot run anything twice:
//
// - one the Gateway gave before dispatching the request at all: while it drains for a
//   restart or a suspension (`details.reason`, 2026.11.3, retryAfterMs 1000), while
//   its start has not registered the method's handler yet ("<method> unavailable
//   during gateway startup", `details.reason` "startup-sidecars", retryAfterMs 500;
//   2026.12.18 answers a sessions.send so right after a start that a configuration
//   write reached), or before a plugin or config operation entered
//   (`details.mutationAccepted: false`);
// - one of a read, which changes nothing either way: a models.list that a newer
//   catalog generation superseded (2026.11.2), the auth status or a probe; and a
//   chat.history that OpenClaw 2026.12.18 could not read in one piece (retryAfterMs
//   250, `details` only `{ method }`): the session's run changed during both of its
//   two attempts ("session run changed while reading history", around the end of a
//   run), its history worker was busy, or the transcript projection was rebuilding;
// - a sessions.send with its idempotency key that OpenClaw 2026.11.6 refused because
//   the session changed between the request's authorization and the turn's admission
//   (INVALID_REQUEST "session changed before sessions.send; retry the request",
//   `details.code` SESSION_MUTATION_AUTHORIZATION_CHANGED, no `retryable`; it races
//   the end of an exec completion's run in the same chat). OpenClaw answers it only
//   before its acknowledgement and so before it dispatches the turn
//   (chat-send-input-dispatch.ts: the setup error comes ahead of `startChatDispatch`);
//   a user message it may already have written is keyed `<key>:user`, which the
//   repeat replays instead of appending again. A fresh request is authorized against
//   the current session. Without the key OpenClaw would mint a new run id, so such a
//   send is passed on;
// - a sessions.send with its idempotency key that OpenClaw 2026.12.18 refused because
//   the configuration it compares (the agent's model, its tools, the plugins) changed
//   while it prepared the session, as when settings are saved during a send ("Error:
//   Session preparation changed; retry.", no `retryable`, no `details`). Only two
//   functions of chat-send-session.ts throw that text, and both run inside
//   `prepareAndAdmitChatSend` (chat-send-setup.ts), which `handleChatSendWithStorage`
//   (chat-send-input-dispatch.ts) awaits before it writes the user message
//   (`stageApproved`, `persistGatewayUserTurnTranscript`), acknowledges the send or
//   calls `startChatDispatch`:
//   - `loadChatSendSessionContext`, before the send reserves its run. The error leaves
//     the handler, and the Gateway answers it as UNAVAILABLE;
//   - `withCurrentChatSendSession`, called only by `commitChatWorkAdmission` in
//     `admitChatSend` (chat-send-admission.ts), which clears the reservation
//     and releases the admission before it answers INVALID_REQUEST
//     (`respondChatSendAdmissionError`).
//   So no user message exists yet, nothing is cached under the key, and the repeat is
//   the first to write or run anything. Were a message already written, its key
//   `<key>:user` would replay it as above. Both answers are matched by their whole
//   text: any other plain error may come after the message was written.
//
// This layer alone repeats those; live-patch.js keeps only the control-plane budget
// of config.patch (a retryable refusal without such a reason) and passes the ones
// marked `beforeDispatch` on. A repeat goes out only on the connection that answered
// (a drain usually closes it: the supervisor reconnects, and a request sent before
// the new connection's handshake would break it), and never once that connection
// closed while waiting. Each repeat waits what the Gateway asks, 250 ms to 2 s.
// A list, status or history read may take whatever is left of the caller's timeout; any other
// call, a probe or a write, only goes again with at least `fullShare` of its own
// timeout left, so it ends in an answer, not an ambiguous timeout.
const beforeDispatch = new Set([
  "gateway-restarting",
  "gateway-suspending",
  "startup-sidecars",
]);
export const repeatableReads = new Set([
  "models.list",
  "models.authStatus",
  "models.probe",
  "chat.history",
]);
// Reads that may run in whatever time is left.
const shortReads = new Set(["models.list", "models.authStatus", "chat.history"]);
const fullShare = 0.75;

/** Whether a refusal frame's error says the Gateway did not dispatch the request. */
export const refusedBeforeDispatch = (error) =>
  error?.retryable === true &&
  (beforeDispatch.has(error.details?.reason) ||
    error.details?.mutationAccepted === false);

/** Whether a refusal frame's error says the session changed before the request ran. */
export const refusedSessionChanged = (error) =>
  error?.code === "INVALID_REQUEST" &&
  error.details?.code === "SESSION_MUTATION_AUTHORIZATION_CHANGED";
/** Whether it says the configuration changed while the send prepared its session. */
export const refusedPreparationChanged = (error) =>
  ["UNAVAILABLE", "INVALID_REQUEST"].includes(error?.code) &&
  error.message === "Error: Session preparation changed; retry." &&
  error.details === undefined &&
  error.retryable === undefined;
// Methods whose session-changed or preparation-changed refusal is answered before
// anything is dispatched, when the request carries an idempotency key.
const keyedMethods = new Set(["sessions.send"]);

/**
 * Whether `method` may be sent again after `error` (a GatewayClient rejection);
 * `keyed` says the request carries its idempotency key.
 */
export const repeatable = (method, error, keyed = false) =>
  error?.answered === true &&
  ((error.retryable === true &&
    (error.beforeDispatch === true || repeatableReads.has(method))) ||
    ((error.sessionChanged === true || error.preparationChanged === true) &&
      keyed &&
      keyedMethods.has(method)));

/**
 * Runs `attempt(timeoutMs)` and repeats it while `repeatable` allows, at most
 * `retries` times, all within `timeoutMs` from now; each attempt gets what is left.
 * `current()` says whether the connection that answered still serves; `signal` ends a
 * wait at once (the connection closed). Either way the refusal is passed on. `keyed`
 * says the request carries its idempotency key.
 */
export async function repeating(
  method,
  attempt,
  {
    timeoutMs,
    keyed = false,
    current = () => true,
    signal,
    retries = 10,
    minWaitMs = 250,
    maxWaitMs = 2000,
    sleep = delay,
    now = Date.now,
  },
) {
  const deadline = now() + timeoutMs;
  const floor = shortReads.has(method) ? 0 : timeoutMs * fullShare;
  for (let n = 0; ; n++) {
    try {
      // The first attempt gets the caller's whole budget, not the clock's reading of
      // it a moment later: its TIMEOUT names `timeoutMs` as the caller gave it.
      return await attempt(n === 0 ? timeoutMs : Math.max(1, deadline - now()));
    } catch (error) {
      const asked = Number.isFinite(error?.retryAfterMs) ? error.retryAfterMs : 0;
      const wait = Math.min(maxWaitMs, Math.max(minWaitMs, asked));
      const left = deadline - now() - wait;
      if (!repeatable(method, error, keyed) || n >= retries || left <= 0 || left < floor)
        throw error;
      if (signal?.aborted) throw error;
      try {
        await sleep(wait, undefined, signal ? { signal } : undefined);
      } catch {
        throw error;
      }
      if (!current()) throw error;
    }
  }
}
