import { sessionDeviceEligible } from "../devices/session-device-access.js";

/*
 * What the owner reads of session browsers: the value of `GET /api/browsers` (the
 * live topic `browsers`) and of `GET /api/sessions/:id/browsers` (the live topic
 * `session.browsers:<session id>`), and the check of a `PUT` of the latter.
 *
 *   GET /api/browsers:
 *   {
 *     browsers: [{ id, name, headless, allowPrivateNetwork, projectIds, running,
 *                  holder,            { sessionId, name } of the lease, or null
 *                  held,              the owner holds it (taken over); holder is null
 *                  sessions,          [{ id, name, via: "project" | "session" }]: the
 *                                     running sessions that may use it now
 *                  takeoverRequests   [{ sessionId, name, reason, at }] }],
 *     host: { available, problem: { code } | null, installing }
 *   }
 *
 * `host` says whether a browser app can start here; `problem` is its stable code
 * only (BROWSER_NO_APP, BROWSER_START_FAILED), never the diagnostic sentence, and
 * `installing` that the managed browser is being installed (the tools' job,
 * POST /api/tools/chromium/install).
 *
 *   GET /api/sessions/:id/browsers:
 *   { browserIds, inherited: [{ id, name, projectId }], tools: "ready" | "missing",
 *     eligible }
 *
 * `browserIds` are the owner's explicit grants, `inherited` the browsers of the
 * session's project (owner-started sessions only, as recorded at launch), `tools`
 * whether the session has the AgentPier tools that carry the browser tools, and
 * `eligible` whether it can be given browsers (the same sessions as devices).
 */
const fail = (code, status) => Object.assign(Error(code), { code, status });

/** The host's state for the Browsers page; never a problem's message. */
function hostView(services) {
  const problem = services.browsers.problem();
  return {
    available: !problem,
    problem: problem?.code ? { code: problem.code } : null,
    installing: services.browsers.installing(),
  };
}

/** Each running, eligible session with the browsers it may use now. */
async function eligibleSessions(services) {
  const { grants } = services.browsers;
  const sessions = (await services.sessions.list()).filter((session) =>
    sessionDeviceEligible(services, session),
  );
  return Promise.all(
    sessions.map(async (session) => ({
      session,
      explicit: new Set(grants.get(session).browserIds),
      effective: new Set(await grants.effective(session)),
    })),
  );
}

/** What `GET /api/browsers` answers. */
export async function browsersView(services) {
  const { store, lease, processes } = services.browsers;
  const sessions = await eligibleSessions(services);
  const names = new Map(sessions.map(({ session }) => [session.id, session.name]));
  const nameOf = (id) =>
    names.get(id) ?? services.browsers.grants.session(id)?.name ?? null;
  const browsers = store.list().map((browser) => {
    const { id } = browser;
    const holder = lease.holder(id);
    return {
      id,
      name: browser.name,
      headless: browser.headless,
      allowPrivateNetwork: browser.allowPrivateNetwork,
      projectIds: browser.projectIds,
      running: processes.running(id),
      holder: holder ? { sessionId: holder, name: nameOf(holder) } : null,
      held: lease.held(id),
      sessions: sessions
        .filter(({ effective }) => effective.has(id))
        .map(({ session, explicit }) => ({
          id: session.id,
          name: session.name,
          via: explicit.has(id) ? "session" : "project",
        })),
      takeoverRequests: lease.requests(id).map(({ sessionId, reason, at }) => ({
        sessionId,
        name: nameOf(sessionId),
        reason,
        at,
      })),
    };
  });
  return { browsers, host: hostView(services) };
}

/** One browser as `GET /api/browsers` lists it; BROWSER_NOT_FOUND (404) without it. */
export async function browserView(services, id) {
  const found = (await browsersView(services)).browsers.find((item) => item.id === id);
  if (!found) throw fail("BROWSER_NOT_FOUND", 404);
  return found;
}

/** What `GET /api/sessions/:id/browsers` answers for `session`. */
export function sessionBrowserAccess(services, session) {
  const { grants, store } = services.browsers;
  const { browserIds, inherited } = grants.get(session);
  return {
    browserIds,
    inherited: inherited.map(({ id, projectId }) => ({
      id,
      name: store.get(id)?.name ?? "",
      projectId,
    })),
    tools: services.sessionMcp?.grantFor(session.id) ? "ready" : "missing",
    eligible: sessionDeviceEligible(services, session),
  };
}

/**
 * Stores the explicit browsers `input` (`{ browserIds }`) names for `session` and
 * returns the new value: BROWSER_ASSIGNMENT_INVALID (400) for another shape or an
 * unknown browser, BROWSER_SESSION_INELIGIBLE (409) for browsers given to a session
 * that cannot have them; taking every browser away is always allowed.
 */
export function setSessionBrowserAccess(services, session, input) {
  const { grants } = services.browsers;
  if (!input || typeof input !== "object" || !Array.isArray(input.browserIds))
    throw fail("BROWSER_ASSIGNMENT_INVALID", 400);
  const access = grants.validate(input);
  if (access.browserIds.length && !sessionDeviceEligible(services, session))
    throw fail("BROWSER_SESSION_INELIGIBLE", 409);
  grants.set(session, access);
  return sessionBrowserAccess(services, session);
}
