import http from "node:http";
import { createHash } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { OWNER_INPUT_TYPES } from "../features/devices/device-owner-input.js";
import { onUpgrade } from "../lib/socket-errors.js";
import { sessionToken } from "./login.js";
import { authorizeRequest } from "./security.js";
import { devicePath, upgradeTarget } from "./socket-access.js";

// Frames are dropped, never queued, for a view that cannot keep up.
const backlog = 8 * 1024 * 1024;
// Owner input: a short burst, then this many messages a second. Each one is a
// command on the device's queue (the bare adb command of a tap takes 20 to 40 ms;
// through the queue a tap was measured at 118 ms, 30 characters of text at 182 ms
// and a key at 36 ms), not a pointer event, so the bound is far below the agent
// browser's. It is counted per socket: two tabs of the holding login each have
// their own, bounded together by the inputs that may wait (device-takeover.js).
const inputBurst = 20,
  inputRate = 10;
const inputTypes = new Set(OWNER_INPUT_TYPES);
// A hidden view made room for another one: the page connects again when it is shown.
const hiddenClose = 4409;
const stable = /^DEVICES?_[A-Z0-9_]+$/;

/** The view's own state: whether this login session holds the device. */
export function personalDeviceState(state, holder) {
  const { control, ...rest } = state;
  return {
    ...rest,
    control: control
      ? {
          held: true,
          mine: control.holder === holder,
          warning: control.warning,
          expiresAt: control.expiresAt,
        }
      : { held: false, mine: false },
  };
}

/**
 * The owner's live view of an Android device (features/devices/device-live-view.js):
 * /api/devices/:id/stream, behind the login and the origin check like the agent
 * browser's stream, for the owner only (socket-access.js); a restricted user gets
 * the 404 of an unknown path, and so does a device that does not exist.
 *
 * The server sends JSON text messages and binary frames:
 *
 *   { type: "state", state }      the snapshot of device-live-view.js with `control`
 *                                 as `{ held, mine, warning, expiresAt }`
 *   <binary>                      a frame: 4 bytes header length, the JSON header
 *                                 `{ seq, width, height, mimeType }`, the image
 *   { type: "error", code, detail? }   a refused command, by its DEVICE_* code
 *
 * The view sends small JSON text messages (at most 8 KiB each):
 *
 *   { type: "visible", visible }  its tab is shown or hidden; hidden, it gets no
 *                                 frames and is no viewer
 *   { type: "take", move? }       take the device over (`move`: from the owner's
 *                                 other login session)
 *   { type: "extend" }            keep the lease (the answer to its warning)
 *   { type: "handBack" }
 *   { type: "tap" | "swipe" | "text" | "key", ... }   input of the holder
 *                                 (features/devices/device-owner-input.js)
 *
 * Anything else, a binary message or a message that is no JSON closes the socket
 * (1008). It closes with 1013 when eight views show the device and none of them is
 * hidden, 4409 for a hidden view that made room for a ninth (the page connects
 * again when its tab is shown), 1001 when AgentPier stops and 1000 when the device
 * was deleted (after a state with status `gone`).
 */
export function attachDeviceWebSocket(server, { live, login, admit, effective }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
  const upgrade = (req, socket, head) => {
    const url = upgradeTarget(req, socket);
    const match = url?.pathname.match(devicePath);
    if (!match) return;
    try {
      authorizeRequest(req, effective(), true);
      const token = sessionToken(req, login);
      const auth = login.require(token);
      admit(login.principal(auth), { kind: "device", id: match[1] });
      const view = live();
      // No live view, or one that is closed because AgentPier stops.
      if (!view || view.closed) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        return;
      }
      // An unknown device is an unknown path.
      view.devices.device(match[1]);
      wss.handleUpgrade(req, socket, head, (ws) =>
        wss.emit("connection", ws, { id: match[1], token, auth, view }),
      );
    } catch (error) {
      const status = error.status || 403;
      socket.end(
        `HTTP/1.1 ${status} ${http.STATUS_CODES[status] || "Forbidden"}\r\nConnection: close\r\n\r\n`,
      );
    }
  };
  wss.once("close", onUpgrade(server, upgrade));
  wss.on("connection", (ws, { id, token, auth, view }) => {
    let alive = true;
    // The login session holds a takeover lease; never the token itself.
    const holder = createHash("sha256").update(`device-holder\0${token}`).digest("hex");
    let tokens = inputBurst,
      refilled = Date.now();
    const allowInput = () => {
      const now = Date.now();
      tokens = Math.min(inputBurst, tokens + ((now - refilled) / 1000) * inputRate);
      refilled = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    };
    const open = () => ws.readyState === WebSocket.OPEN;
    const send = (message) => open() && ws.send(JSON.stringify(message));
    const refused = (error) =>
      send({
        type: "error",
        code: stable.test(error?.code || "") ? error.code : "DEVICE_COMMAND_FAILED",
        ...(typeof error?.detail === "string" && { detail: error.detail.slice(0, 400) }),
      });
    // Before anything can refuse the view: a message that is too large is an error
    // of this socket, also while a refused view's close is still under way, and an
    // error nobody listens to would end the process.
    ws.on("error", () => ws.close());
    let subscription;
    try {
      subscription = view.subscribe(
        id,
        {
          state: (state) =>
            send({ type: "state", state: personalDeviceState(state, holder) }),
          frame: (bytes) => {
            if (open() && ws.bufferedAmount < backlog) ws.send(bytes, { binary: true });
          },
          end: (reason) =>
            ws.close(reason === "gone" ? 1000 : reason === "hidden" ? hiddenClose : 1001),
        },
        { holder },
      );
    } catch (error) {
      // Closed between the upgrade and here: AgentPier stops.
      if (error?.reason === "DEVICES_SHUTTING_DOWN") return ws.close(1001);
      return ws.close(error?.code === "TOO_MANY_VIEWS" ? 1013 : 1008);
    }
    const cleanupLogin = login.watch(auth, () => ws.close(1008));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30000);
    ping.unref();
    ws.on("pong", () => (alive = true));
    ws.on("message", async (data, binary) => {
      let command;
      try {
        login.require(token);
        if (binary) throw Error("binary");
        command = JSON.parse(String(data));
      } catch {
        return ws.close(1008);
      }
      const type = command?.type;
      try {
        if (inputTypes.has(type)) {
          // Too fast: refused, never queued.
          if (!allowInput()) return refused({ code: "DEVICE_INPUT_DROPPED" });
          return await subscription.input(command);
        }
        if (type === "visible") subscription.visible(command.visible === true);
        else if (type === "take") subscription.take({ move: command.move === true });
        else if (type === "extend") subscription.extend();
        else if (type === "handBack") subscription.handBack();
        else ws.close(1008);
      } catch (error) {
        refused(error);
      }
    });
    ws.on("close", () => {
      clearInterval(ping);
      cleanupLogin();
      subscription.close();
    });
  });
  return wss;
}
