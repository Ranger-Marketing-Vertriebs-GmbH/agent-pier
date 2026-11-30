// The live topics of session browsers, owner only. `browsers` carries the value
// GET /api/browsers answers (every browser with its running state, lease holder,
// owner hold, sessions and takeover requests, and the host's state);
// `session.browsers:<session id>` carries GET /api/sessions/:id/browsers, the
// browsers one session may use (browser-views.js). The wiring (browser-wiring.js)
// signals both on every change of the store, the grants, a browser process (started,
// stopped) and the lease (each call, a takeover, a request, a stopped session), when
// a lease runs out, and on every write of the managed browser's install job. Nothing
// is sampled.
import { SESSION_PARAM } from "../requests/live-topics.js";
import { browsersView, sessionBrowserAccess } from "./browser-views.js";

const owner = (principal) => principal?.role === "owner";

/** The `browsers` topic definition for LiveHub#define. */
export function browsersTopic(services) {
  return {
    name: "browsers",
    mode: "state",
    authorize: owner,
    scopeKey: () => "owner",
    read: () => browsersView(services),
  };
}

/** The `session.browsers` topic definition for LiveHub#define. */
export function sessionBrowsersTopic(services) {
  return {
    name: "session.browsers",
    mode: "state",
    param: SESSION_PARAM,
    authorize: owner,
    scopeKey: () => "owner",
    read: async (_principal, id) =>
      sessionBrowserAccess(services, await services.sessions.get(id)),
  };
}

/** Something of the browsers changed: signals both topics on `hub` (services.live). */
export function browsersChanged(hub) {
  hub?.invalidate("browsers");
  hub?.invalidate("session.browsers");
}
