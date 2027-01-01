import { problem } from "../lib/storage.js";
import { requestCopy } from "../lib/i18n/de/requests.js";
import { isCodingCli } from "../features/clis/catalog.js";
import { cliDriver } from "../features/clis/drivers.js";

/** A native request (question, permission, startup dialog) awaits an answer. */
export const requestPendingProblem = () =>
  Object.assign(problem(requestCopy.pendingInput, 409), {
    code: "CHAT_REQUEST_PENDING",
  });

export async function requireChatInput(requests, sessionId) {
  if ((await requests.list(sessionId)).requests.length) throw requestPendingProblem();
}

export function requireCurrentChatInput(requests, sessionId) {
  if (requests.hasPending(sessionId)) throw requestPendingProblem();
}

/**
 * For input typed without the chat's own screen checks: `raw` is the screen it is about
 * to reach, where a question of the CLI would take the text or its Enter as an answer.
 * A sign-in session is there to answer its CLI's screens, the login code included.
 */
export function requireUnblockedScreen(session, raw) {
  if (session.purpose === "login" || !isCodingCli(session.tool)) return;
  const { blockingScreen } = cliDriver(session.tool).tui;
  if (blockingScreen?.(raw, { cwd: session.cwd, started: true, session }))
    throw requestPendingProblem();
}
