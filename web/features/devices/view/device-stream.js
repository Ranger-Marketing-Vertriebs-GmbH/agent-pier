// The owner's stream of one device (`/api/devices/<id>/stream`, device-websocket.js on
// the server) as pure rules: its address, what a message and a closed socket mean for
// the view, and when to connect again. useDeviceStream.js runs them on a socket.

/** The stream's address for device `id`. */
export const deviceStreamAddress = (id, origin = globalThis.location) =>
  `${origin.protocol === "https:" ? "wss:" : "ws:"}//${origin.host}/api/devices/${encodeURIComponent(id)}/stream`;

const statuses = ["live", "starting", "stopping", "stopped", "failed", "busy", "gone"];
const nobody = { held: false, mine: false };

/**
 * The view before the first state arrived. `link` is the socket: `connecting`,
 * `open`, `waiting` (dropped, connecting again), `full` (too many views show the
 * device; trying again later), `paused` (this view was hidden and made room for
 * another one; it connects again when it is shown) or `ended` (the login ended;
 * nothing is tried again).
 */
export const idleStream = Object.freeze({
  link: "connecting",
  state: null,
  error: null,
});

// A state as the view shows it: unknown fields dropped, missing ones filled.
function shownState(state) {
  const screen = state?.screen;
  const control = state?.control;
  return {
    name: typeof state?.name === "string" ? state.name : "",
    status: statuses.includes(state?.status) ? state.status : "failed",
    failure: state?.failure && typeof state.failure === "object" ? state.failure : null,
    screen:
      Number.isInteger(screen?.width) && Number.isInteger(screen?.height)
        ? { width: screen.width, height: screen.height }
        : null,
    control:
      control?.held === true
        ? {
            held: true,
            mine: control.mine === true,
            warning: control.warning === true,
            expiresAt: Number.isFinite(control.expiresAt) ? control.expiresAt : null,
          }
        : nobody,
    takeoverRequests: (Array.isArray(state?.takeoverRequests)
      ? state.takeoverRequests
      : []
    ).filter((request) => request && typeof request === "object"),
  };
}

/**
 * The view after `event`:
 *
 * - `{ type: "open" }`: the socket is up.
 * - `{ type: "state", state }`, `{ type: "error", code }`: the server's messages.
 * - `{ type: "sent" }`: a command went out, so an earlier refusal no longer shows.
 * - `{ type: "unsent" }`: a command could not go out (no connection).
 * - `{ type: "closed", code }`: 1000 after a deleted device (its last state said
 *   `gone`), 1008 a login that ended, 1013 too many views, 4409 a hidden view that
 *   made room for another one, anything else a drop.
 */
export function streamReducer(view, event) {
  switch (event.type) {
    case "open":
      return { ...view, link: "open" };
    case "state":
      return { ...view, link: "open", state: shownState(event.state) };
    case "error":
      return typeof event.code === "string" ? { ...view, error: event.code } : view;
    case "sent":
      return view.error ? { ...view, error: null } : view;
    case "unsent":
      return { ...view, error: "NOT_CONNECTED" };
    case "closed":
      if (event.code === 1000)
        return {
          ...view,
          link: "ended",
          state: { ...shownState(view.state), status: "gone", control: nobody },
        };
      if (event.code === 1008) return { ...view, link: "ended", error: "ENDED" };
      // Whoever held control here no longer does once the socket is gone.
      return {
        ...view,
        link:
          event.code === 1013
            ? "full"
            : waitsUntilShown(event.code)
              ? "paused"
              : "waiting",
        state: view.state && { ...view.state, control: nobody },
      };
    default:
      return view;
  }
}

/**
 * Whether a socket closed with `code` is connected again only when its tab is shown:
 * the server ended this hidden view to make room for another one (4409).
 */
export const waitsUntilShown = (code) => code === 4409;

/** Whether a socket closed with `code` is connected again. */
export const reconnects = (code) => code !== 1000 && code !== 1008;

/**
 * How long to wait before connecting again after the `attempt`-th drop in a row
 * (from 0): 1 s doubling to 15 s; ten seconds when too many views show the device.
 */
export const retryDelay = (attempt, code) =>
  code === 1013 ? 10000 : Math.min(15000, 1000 * 2 ** Math.max(0, attempt));

/** Seconds until a lease that ends at `expiresAt` is over, never negative. */
export const leaseSeconds = (expiresAt, now) =>
  Number.isFinite(expiresAt) ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;

/** `seconds` as minutes and seconds, "9:05". */
export const leaseClock = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
