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
// Video packets likewise, at a much smaller backlog: about two seconds of the
// video at its 4 Mbit/s. A view that lost a packet starts anew at a key frame
// (features/devices/device-video-stream.js).
const videoBacklog = 1024 * 1024;
// The moves of a live gesture: the page sends at most one per animation frame, and
// more than this is dropped without a word (a move is superseded by the next). A
// finger that goes down or up is an input like any other and counts below.
const moveBurst = 60,
  moveRate = 120;
// Owner input: a short burst, then this many messages a second. Each one is a
// command on the device's queue (the bare adb command of a tap takes 20 to 40 ms;
// through the queue a tap was measured at 118 ms, 30 characters of text at 182 ms
// and a key at 36 ms), not a pointer event, so the bound is far below the agent
// browser's. It is counted per socket: two tabs of the holding login each have
// their own, bounded together by the inputs that may wait (device-takeover.js).
const inputBurst = 20,
  inputRate = 10;
// A view asks for video when it connects, when its decoder fell behind and after
// a pause; each time may start a server on the device or restart the encoder for
// every view. More than a short burst is dropped without a word. Asking for
// pictures (the decoder failed) is always granted.
const videoBurst = 6,
  videoRate = 0.5;
// A view counts as caught up (`drained`) below this backlog: a quarter of what
// drops video packets, and more than a picture that was just written.
const videoDrained = videoBacklog / 4;
const inputTypes = new Set(OWNER_INPUT_TYPES);
/**
 * Why the server closes a view, as the page tells them apart (web
 * features/devices/view/device-stream.js); each goes out with its name as the
 * close reason:
 *
 * - `gone` (1000): the device was deleted, also between the upgrade and the view.
 * - `stopping` (1001): AgentPier stops.
 * - `failed` (1011): the view could not start for a reason of the server's.
 * - `full` (1013): eight views show the device and none can make room.
 * - `protocol` (4400): a binary message, a message that is no JSON or an unknown
 *   `type`: the page and the server do not speak the same protocol.
 * - `ended` (4401): the login ended.
 * - `hidden` (4409): a hidden view made room for another one; the page connects
 *   again when its tab is shown.
 *
 * A message over 8 KiB closes with 1009 (`ws`).
 */
export const DEVICE_CLOSE = Object.freeze({
  gone: 1000,
  stopping: 1001,
  failed: 1011,
  full: 1013,
  protocol: 4400,
  ended: 4401,
  hidden: 4409,
});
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
 * The owner's live view of a device, an Android device or an iOS Simulator
 * (features/devices/device-live-view.js):
 * /api/devices/:id/stream, behind the login and the origin check like the agent
 * browser's stream, for the owner only (socket-access.js); a restricted user gets
 * the 404 of an unknown path, and so does a device that does not exist.
 *
 * The server sends JSON text messages and binary frames:
 *
 *   { type: "state", state }      the snapshot of device-live-view.js with `control`
 *                                 as `{ held, mine, warning, expiresAt }`
 *   <binary>, first byte 00       a picture: 4 bytes header length, the JSON header
 *                                 `{ seq, width, height, mimeType }`, the image (a
 *                                 simulator's video is such pictures, image/jpeg,
 *                                 newest only: ios/ios-live-screen.js)
 *   <binary>, first byte 01 to 04 video, to a view that asked for it: the session's
 *                                 size, the config packet, a key frame or a delta
 *                                 frame (device-video-stream.js has the layout)
 *   { type: "error", code, detail? }   a refused command, by its DEVICE_* code
 *
 * The view sends small JSON text messages (at most 8 KiB each):
 *
 *   { type: "visible", visible }  its tab is shown or hidden; hidden, it gets no
 *                                 frames and is no viewer
 *   { type: "video", wanted }     it can decode video and wants it instead of
 *                                 pictures, or (false, after a decoder error)
 *                                 pictures again; sent again with true, it starts
 *                                 anew at a key frame. A view that never says so
 *                                 gets pictures, as before video existed. Asked
 *                                 for more often than a burst of 6 and one every
 *                                 2 s, video is not granted (no word of it)
 *   { type: "touch", action, x, y }   the holder's finger on the video: "down",
 *                                 "move" or "up" at a device pixel (refused on a
 *                                 simulator, DEVICE_INPUT_INVALID)
 *   { type: "take", move? }       take the device over (`move`: from the owner's
 *                                 other login session)
 *   { type: "extend" }            keep the lease (the answer to its warning)
 *   { type: "handBack" }
 *   { type: "tap" | "swipe" | "text" | "key", ... }   input of the holder
 *                                 (features/devices/device-owner-input.js)
 *
 * Anything else, a binary message or a message that is no JSON closes the socket
 * (4400). Every close has a code of its own (DEVICE_CLOSE): the login ended (4401,
 * which also releases a device this login holds, at once), eight views show the
 * device and none of them is hidden (1013), a hidden view made room for a ninth
 * (4409), AgentPier stops (1001), the device was deleted (1000, after a state with
 * status `gone`).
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
    let moves = moveBurst,
      moved = Date.now();
    const allowMove = () => {
      const now = Date.now();
      moves = Math.min(moveBurst, moves + ((now - moved) / 1000) * moveRate);
      moved = now;
      if (moves < 1) return false;
      moves -= 1;
      return true;
    };
    let videos = videoBurst,
      asked = Date.now();
    const allowVideo = () => {
      const now = Date.now();
      videos = Math.min(videoBurst, videos + ((now - asked) / 1000) * videoRate);
      asked = now;
      if (videos < 1) return false;
      videos -= 1;
      return true;
    };
    const close = (why) => ws.close(DEVICE_CLOSE[why], why);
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
          video: (bytes) => {
            if (!open() || ws.bufferedAmount >= videoBacklog) return false;
            ws.send(bytes, { binary: true });
            return true;
          },
          drained: () => open() && ws.bufferedAmount < videoDrained,
          end: (reason) =>
            close(["gone", "hidden"].includes(reason) ? reason : "stopping"),
        },
        { holder },
      );
    } catch (error) {
      // Closed between the upgrade and here: AgentPier stops.
      if (error?.reason === "DEVICES_SHUTTING_DOWN") return close("stopping");
      if (error?.code === "TOO_MANY_VIEWS") return close("full");
      // Deleted between the upgrade and here; anything else is no fault of the
      // login's or the page's, which tries again.
      return close(error?.code === "DEVICE_NOT_FOUND" ? "gone" : "failed");
    }
    // The login ended: a device it holds is free at once, not after the grace of a
    // view that merely closed.
    const ended = () => {
      subscription.leave();
      close("ended");
    };
    const cleanupLogin = login.watch(auth, ended);
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30000);
    ping.unref();
    ws.on("pong", () => (alive = true));
    ws.on("message", async (data, binary) => {
      try {
        login.require(token);
      } catch {
        return ended();
      }
      let command;
      try {
        if (binary) throw Error("binary");
        command = JSON.parse(String(data));
      } catch {
        return close("protocol");
      }
      const type = command?.type;
      try {
        if (type === "touch" && command.action === "move") {
          if (allowMove()) await subscription.input(command);
          return;
        }
        if (inputTypes.has(type) || type === "touch") {
          // Too fast: refused, never queued. A gesture whose end was refused ends
          // here, so no finger stays on the screen.
          if (!allowInput()) {
            if (type === "touch") subscription.lift();
            return refused({ code: "DEVICE_INPUT_DROPPED" });
          }
          return await subscription.input(command);
        }
        if (type === "visible") subscription.visible(command.visible === true);
        else if (type === "video") {
          const wanted = command.wanted === true;
          if (!wanted || allowVideo()) subscription.video(wanted);
        } else if (type === "take") subscription.take({ move: command.move === true });
        else if (type === "extend") subscription.extend();
        else if (type === "handBack") subscription.handBack();
        else close("protocol");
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
