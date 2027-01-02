/*
 * What a browser tool tells a coding session when it refuses: one English sentence
 * per stable code that says what happened and what to do next. Coding agents read
 * English; the owner's texts for the same codes are in the web catalogs. A sentence
 * never repeats what Chromium said (a CDP error's message), only the code's own words
 * and the `detail` AgentPier itself put on the refusal. A detail is AgentPier's own
 * wording; two of them quote a bounded piece of the page, as JSON and named as page
 * data: what a click landed on (BROWSER_NOT_FILE_INPUT) and the text of a dialog the
 * page shows (BROWSER_DIALOG_OPEN).
 */
const messages = Object.freeze({
  BROWSER_UNAVAILABLE:
    "Browsers for coding sessions are not available on this host right now (AgentPier is starting or stopping). Try again in a moment.",
  BROWSER_NO_APP:
    "There is no browser app on this host to run the browser with. Ask the owner to install one in AgentPier under Browsers (Install browser), then try again.",
  BROWSER_NO_DISPLAY:
    "This host has no display for a visible browser. Ask the owner to turn on Headless for this browser in AgentPier under Browsers, then try again.",
  BROWSER_SESSION_INELIGIBLE:
    "Browsers are available to the owner's own interactive coding sessions only.",
  BROWSER_NOT_FOUND:
    "There is no such browser for this session: it does not exist, was removed, or is not assigned to this session. Call browsers_list for the browsers you may use.",
  BROWSER_BUSY:
    "Another session is using this browser right now. Wait and try again; the browser is free a few minutes after that session's last call.",
  BROWSER_HELD:
    "The owner is using this browser right now (they took it over); calls are refused until then. Do not retry now: you get a message when the owner hands the browser back. Take a new snapshot then.",
  BROWSER_CLOSED:
    "The browser closed during the call (it crashed or the owner closed it), so the call did not finish. Element numbers are gone; the next call starts the browser again. Take a new snapshot.",
  BROWSER_START_FAILED:
    "The browser could not be started. Try again; if it keeps failing, tell the owner.",
  BROWSER_ELEMENT_STALE:
    "This element number is not from the current snapshot of this browser: none was taken yet, the number is not in it, the page changed, or the browser restarted since. Call browser_snapshot again and use a number from its result.",
  BROWSER_NAVIGATION_BLOCKED:
    "This address may not be opened: only http and https addresses, and no private, loopback or cloud metadata address unless the owner allows private networks for this browser. Nothing was opened.",
  BROWSER_NAVIGATION_FAILED:
    "The page could not be loaded (the address does not resolve, refuses the connection, or failed otherwise). Check the address and try again.",
  BROWSER_PATH_OUTSIDE:
    "A file to upload must lie inside this session's own working folder (its project folder or worktree), and must not be a link out of it. Nothing was uploaded.",
  BROWSER_FILE_NOT_FOUND:
    "There is no regular file at that path in the working folder. Nothing was uploaded.",
  BROWSER_NOT_FILE_INPUT:
    "No file input took the files, so nothing was uploaded. Name the page's file field, or the button or link that opens its file dialog.",
  BROWSER_INPUT_INVALID: "An argument is missing or malformed.",
  BROWSER_CALL_TIMEOUT:
    "The call took too long and was ended. The page may still be loading: take a snapshot to see where it is.",
  BROWSER_CALL_CANCELLED: "The call was cancelled.",
  BROWSER_TAB_UNRESPONSIVE:
    "The tab did not answer in time while the browser itself runs: its page hangs or is very busy (a long script, a large upload). What was sent may still take effect when the page answers again. Wait and try again; if it stays so, browser_reload reloads the tab (a tab that answers nothing is replaced by a new one at the same address), or browser_open with newTab opens another.",
  BROWSER_TAB_CRASHED:
    "The tab's page crashed (the browser itself runs): nothing can be read or done in it. Call browser_reload to load it again, or browser_open with newTab for another tab. Take a new snapshot afterwards.",
  BROWSER_DIALOG_OPEN:
    "The page shows a dialog of its own (an alert, a confirmation, a prompt or the question before leaving the page), and does nothing until it is answered; what this call did may be what opened it. Answer it with browser_dialog (accept true or false, text for a prompt), then go on.",
  BROWSER_CDP_FAILED:
    "The browser refused this or did not answer. Take a new snapshot and try again.",
});

/** Whether `code` is a stable code of the browser feature. */
export const browserCode = (code) =>
  typeof code === "string" && /^BROWSERS?_[A-Z0-9_]+$/.test(code);

function waitFor(ms) {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 90) return `Try again in about ${Math.max(1, seconds)} seconds.`;
  return `Try again in about ${Math.ceil(ms / 60_000)} minutes.`;
}

/**
 * The sentence for the refusal `error` (its `code`, and the `retryAfterMs` or
 * `detail` AgentPier put on it). A code without a sentence of its own names itself.
 */
export function browserToolMessage(error) {
  const code = error?.code;
  const base = Object.hasOwn(messages, code ?? "")
    ? messages[code]
    : `The browser call was refused (${browserCode(code) ? code : "UNKNOWN"}).`;
  const extra = [
    code === "BROWSER_BUSY" &&
      Number.isFinite(error.retryAfterMs) &&
      error.retryAfterMs > 0 &&
      waitFor(error.retryAfterMs),
    typeof error?.detail === "string" && error.detail && `Detail: ${error.detail}`,
  ].filter(Boolean);
  return [base, ...extra].join(" ");
}

/** The codes that have a sentence of their own. */
export const BROWSER_CODES = Object.freeze(Object.keys(messages));
