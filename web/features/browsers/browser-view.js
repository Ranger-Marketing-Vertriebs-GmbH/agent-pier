import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";

// What the web app reads of the owner's browsers (server/features/browsers/
// browser-views.js): the value of GET /api/browsers (live topic `browsers`) and of
// GET /api/sessions/:id/browsers (live topic `session.browsers:<id>`). Pure, so the
// rules are tested without a browser.

/** Whether `value` is the browser list this build can show. */
export const validBrowsers = (value) =>
  !!value &&
  Array.isArray(value.browsers) &&
  !!value.host &&
  typeof value.host.available === "boolean";

/** Whether `value` is a session's browser access this build can show. */
export const validSessionAccess = (value) =>
  !!value &&
  Array.isArray(value.browserIds) &&
  Array.isArray(value.inherited) &&
  typeof value.eligible === "boolean";

/**
 * A refusal in words: a stable BROWSER_* code by its translation (never the server's
 * message), anything else as the request reported it.
 */
export function refusalText(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (/^BROWSERS?_[A-Z0-9_]+$/.test(code))
    return Object.hasOwn(copy.errors, code) ? copy.errors[code] : copy.unknownCode(code);
  return error?.message || copy.unknownCode("UNKNOWN");
}

/**
 * Runs `request()` under `key` of `locks` (a Set) and resolves its answer; `changed()`
 * hears the key come and go. A key that runs already is refused with BROWSER_PENDING
 * (and sends nothing), so a change is never dropped without a word.
 */
export async function runLocked(locks, key, request, changed = () => {}) {
  if (locks.has(key))
    throw Object.assign(Error("BROWSER_PENDING"), { code: "BROWSER_PENDING" });
  locks.add(key);
  changed();
  try {
    return await request();
  } finally {
    locks.delete(key);
    changed();
  }
}

/**
 * The live view's words for a session browser, in place of an agent's (the view is
 * AgentBrowserView.jsx, the stream /api/browsers/<id>/stream speaks its protocol).
 * The agent's texts left are neutral or never shown for a session browser: its view
 * is the owner's own (never view-only) and its stream's reasons are `missing`,
 * `service` and `request` (no `noSlot` or `noProfile`).
 */
export const sessionLiveTexts = () => ({
  liveTakeOver: copy.takeOver,
  liveHandBack: copy.handBack,
  liveTakeOverHint: copy.live.takeOverHint,
  liveControlMine: copy.live.controlMine,
  liveControlWarning: copy.live.controlWarning,
  liveStopBody: copy.live.stopBody,
  liveKeyboard: copy.live.keyboard,
  liveFollow: copy.live.follow,
  livePreview: copy.live.picture,
  liveReason: copy.live.reasons,
  liveErrors: { NAVIGATION_BLOCKED: copy.live.navigationBlocked },
  liveHolder: (holder) =>
    holder?.name ? copy.live.holder(holder.name) : copy.live.holderUnnamed,
});

/** The host's problem in words, by its code only (Ruling 7), or "". */
export function hostProblem(host) {
  if (!host || host.available) return "";
  const code = host.problem?.code;
  if (code === "BROWSER_NO_APP") return copy.host.noApp;
  if (code === "BROWSER_START_FAILED") return copy.host.startFailed;
  return copy.host.unknown;
}

/** Whether the host lacks a browser app, so the page offers Install browser. */
export const installOffered = (host) =>
  !!host && (host.installing === true || host.problem?.code === "BROWSER_NO_APP");

/**
 * The status line of `browser`: the owner's hold first (then `holder` may be null,
 * which never means free), the session holding the lease, else running or stopped.
 * `{ text, tone }` with a StatusDot tone.
 */
export function browserStatus(browser) {
  if (browser.held) return { text: copy.status.held, tone: "warning" };
  if (browser.holder)
    return {
      text: browser.holder.name
        ? copy.status.inUse(browser.holder.name)
        : copy.status.inUseUnnamed,
      tone: "working",
    };
  return browser.running
    ? { text: copy.status.running, tone: "ok" }
    : { text: copy.status.stopped, tone: "idle" };
}

/** The browsers a session asks the owner to take over: the menu's hint counts them. */
export const askedBrowsers = (view) =>
  validBrowsers(view)
    ? view.browsers.filter(
        (browser) =>
          Array.isArray(browser?.takeoverRequests) && browser.takeoverRequests.length,
      )
    : [];

/**
 * The menu hint of Browsers: browsers a session asks the owner to take over, else the
 * running ones; null without a valid list.
 */
export function browsersHint(view) {
  if (!validBrowsers(view)) return null;
  const asked = askedBrowsers(view).length;
  if (asked > 0) return { kind: "takeovers", count: asked };
  const running = view.browsers.filter((browser) => browser?.running).length;
  return running > 0 ? { kind: "running", count: running } : null;
}

/**
 * The session dialog's GrantPicker entries: every browser, the project's ones locked
 * as Project managed, an explicit one noted as such, and one that is both offers
 * removing the explicit assignment through `onRemoveExplicit(id)`.
 */
export function browserGrantEntries(
  browsers,
  { selected = [], inherited = [], onRemoveExplicit } = {},
) {
  const managed = new Set(inherited.map((item) => item.id));
  return browsers.map((browser) => {
    const locked = managed.has(browser.id);
    const explicit = selected.includes(browser.id);
    const entry = {
      id: browser.id,
      name: browser.name,
      locked,
      notes: [
        ...(locked ? [copy.session.projectManaged] : []),
        ...(explicit && locked ? [copy.session.explicit] : []),
      ],
    };
    if (locked && explicit && onRemoveExplicit)
      entry.action = {
        label: copy.session.removeExplicit,
        onClick: () => onRemoveExplicit(browser.id),
      };
    return entry;
  });
}

/**
 * The ids of the browsers a session may use now (its saved access, the value of
 * `session.browsers:<id>`): its own and its project's, once each; none while the
 * session cannot be given browsers.
 */
export const sessionBrowserIds = (access) =>
  validSessionAccess(access) && access.eligible
    ? [...new Set([...access.browserIds, ...access.inherited.map((item) => item.id)])]
    : [];

/**
 * The session dialog's live views: each browser of `browsers` the session may use now,
 * in the list's order, with its status and whether session `sessionId` asks the owner
 * to take it over (its row then opens the live view taking control).
 */
export function sessionLiveBrowsers(browsers, access, sessionId) {
  const usable = new Set(sessionBrowserIds(access));
  return (Array.isArray(browsers) ? browsers : [])
    .filter((browser) => usable.has(browser?.id))
    .map((browser) => ({
      id: browser.id,
      name: browser.name,
      status: browserStatus(browser),
      asked: (browser.takeoverRequests ?? []).some(
        (request) => request?.sessionId === sessionId,
      ),
    }));
}

/** The explicit ids of `selected` that still exist in `browsers`. */
export const keptIds = (selected, browsers) => {
  const known = new Set(browsers.map((browser) => browser.id));
  const kept = selected.filter((id) => known.has(id));
  return kept.length === selected.length ? selected : kept;
};
