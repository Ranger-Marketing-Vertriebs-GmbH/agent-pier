import { WebSocketServer } from "ws";
import { onUpgrade } from "../lib/socket-errors.js";
import { bridgePath, upgradeTarget } from "./socket-access.js";
import { authorizeBridgeTransport, bearer, bridgeOrigin } from "./bridge-endpoint.js";
import { tokenHash } from "../features/device-bridges/bridge-pairing.js";
import { HEADER_BYTES, LIMITS } from "../features/device-bridges/protocol/constants.js";

// The largest frame the protocol allows: a data frame (header and 64 KiB) or a
// control frame. `ws` refuses anything larger before it buffers it.
export const BRIDGE_MAX_PAYLOAD = Math.max(
  HEADER_BYTES + LIMITS.frameBytes,
  LIMITS.controlBytes,
);

function refuse(socket, status, text, body) {
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

/**
 * `/bridge/connect`, a device bridge's link (bridge-hub.js): a machine path with
 * the bridge's own token in `Authorization: Bearer`, under the transport rule of
 * the other bridge paths (bridge-endpoint.js). The token is checked before the
 * upgrade: an unknown one gets `401` with the body DEVICE_BRIDGE_UNAUTHORIZED, a
 * refused transport `403` DEVICE_BRIDGE_FORBIDDEN. `bridges()` is the current
 * `services.deviceBridges` (`{ store, hub }`).
 */
export function attachBridgeWebSocket(server, { bridges, effective }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: BRIDGE_MAX_PAYLOAD });
  const upgrade = (req, socket, head) => {
    const address = upgradeTarget(req, socket);
    if (!address || !bridgePath.test(address.pathname)) return;
    const config = effective();
    let branch;
    try {
      branch = authorizeBridgeTransport(req, config);
    } catch {
      return refuse(socket, 403, "Forbidden", "DEVICE_BRIDGE_FORBIDDEN");
    }
    const current = bridges();
    const token = bearer(req);
    const bridge = token && current ? current.store.byTokenHash(tokenHash(token)) : null;
    if (!bridge) return refuse(socket, 401, "Unauthorized", "DEVICE_BRIDGE_UNAUTHORIZED");
    wss.handleUpgrade(req, socket, head, (ws) =>
      current.hub.accept(ws, bridge, bridgeOrigin(branch, req, config)),
    );
  };
  wss.once("close", onUpgrade(server, upgrade));
  return wss;
}
