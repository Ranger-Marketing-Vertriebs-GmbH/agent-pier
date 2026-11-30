// The owner's stream of one device (`/api/devices/<id>/stream`, device-websocket.js on
// the server) as pure rules: its address, what a message and a closed socket mean for
// the view, and when to connect again. useDeviceStream.js runs them on a socket.

/** The stream's address for device `id`. */
export const deviceStreamAddress = (id, origin = globalThis.location) =>
  `${origin.protocol === "https:" ? "wss:" : "ws:"}//${origin.host}/api/devices/${encodeURIComponent(id)}/stream`;

const statuses = ["live", "starting", "stopping", "stopped", "failed", "busy", "gone"];
// An iPhone's driver also names why its screen does not show (no screenshots).
const drivers = [
  "video",
  "preparing",
  "in-use",
  "failed",
  "starting",
  "locked",
  "trust",
  "automation",
  "needs-usb",
];
const nobody = { held: false, mine: false };

/**
 * The view before the first state arrived. `link` is the socket: `connecting`,
 * `open`, `waiting` (dropped, connecting again), `full` (too many views show the
 * device; trying again later), `paused` (this view was hidden and made room for
 * another one; it connects again when it is shown) or `ended` (the device was
 * deleted, the login ended or the page and the server do not understand each
 * other; nothing is tried again).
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
    // "ios" for a simulator; the keys the device has (null: every key of the view);
    // what shows a simulator's or an iPhone's screen (device-live-view.js
    // `driver`), else null.
    platform: state?.platform === "ios" ? "ios" : "android",
    keys: Array.isArray(state?.keys)
      ? state.keys.filter((key) => typeof key === "string")
      : null,
    driver: drivers.includes(state?.driver) ? state.driver : null,
    status: statuses.includes(state?.status) ? state.status : "failed",
    failure: state?.failure && typeof state.failure === "object" ? state.failure : null,
    // A phone's `{ online, reason }` (its computer may be away), null for an emulator.
    presence:
      state?.presence && typeof state.presence.online === "boolean"
        ? {
            online: state.presence.online,
            reason:
              typeof state.presence.reason === "string" ? state.presence.reason : null,
          }
        : null,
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

// The device is deleted: its view ends.
const gone = (view) => ({
  ...view,
  link: "ended",
  state: { ...shownState(view.state), status: "gone", control: nobody },
});
// Nothing more comes for a reason the view names (`error`), and nobody holds from here.
const ended = (view, error) => ({
  ...view,
  link: "ended",
  error,
  state: view.state && { ...view.state, control: nobody },
});

/**
 * The view after `event`:
 *
 * - `{ type: "open" }`: the socket is up.
 * - `{ type: "state", state }`, `{ type: "error", code }`: the server's messages.
 * - `{ type: "sent" }`: a command went out, so an earlier refusal no longer shows.
 * - `{ type: "unsent" }`: a command could not go out (no connection).
 * - `{ type: "closed", code }`: the server's close codes (device-websocket.js
 *   DEVICE_CLOSE): 1000 after a deleted device (its last state said `gone`), 4401 a
 *   login that ended, 4400 a message the server did not understand, 1013 too many
 *   views, 4409 a hidden view that made room for another one, anything else a drop.
 * - `{ type: "unopened", outcome }`: the socket could not open (a refused upgrade
 *   has no close code of its own) and one read of the devices said why (`unopened`).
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
    case "unopened":
      if (event.outcome === "gone") return gone(view);
      if (event.outcome === "ended") return ended(view, "ENDED");
      return { ...view, link: "waiting" };
    case "closed":
      if (event.code === 1000) return gone(view);
      if (event.code === 4401) return ended(view, "ENDED");
      if (event.code === 4400) return ended(view, "PROTOCOL");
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
export const reconnects = (code) => ![1000, 4400, 4401].includes(code);

/**
 * What a socket that never opened means, from one read of the devices
 * (`GET /api/devices`: its HTTP `status`, 0 when the server was not reached, and
 * the `devices` it listed): "ended" when the login ended (401), "gone" when the
 * device is not there (or the devices are not this login's to see, 404), "retry"
 * for everything else. A refused upgrade arrives without a status, as a drop, and
 * would otherwise be tried again for ever.
 */
export function unopened(id, { status = 0, devices = null } = {}) {
  if (status === 401) return "ended";
  if (status === 404) return "gone";
  if (status !== 200 || !Array.isArray(devices)) return "retry";
  return devices.some((device) => device?.id === id) ? "retry" : "gone";
}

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
