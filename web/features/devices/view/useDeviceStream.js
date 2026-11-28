import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import api from "../../../lib/api.js";
import { decodeFrame } from "../../assistants/browser/browser-frames.js";
import {
  deviceStreamAddress,
  idleStream,
  reconnects,
  retryDelay,
  streamReducer,
  unopened,
  waitsUntilShown,
} from "./device-stream.js";
import {
  DeviceVideoPlayer,
  canDecodeVideo,
  isVideoMessage,
  parseVideoMessage,
} from "./device-video.js";

const nothing = Object.freeze({ image: "", frame: null, video: false });

// One read of the devices, as `unopened` takes it. A 401 also tells the app that
// the login ended (lib/api.js).
const readDevices = () =>
  api("/devices").then(
    (view) => ({ status: 200, devices: view?.devices }),
    (error) => ({ status: Number.isInteger(error?.status) ? error.status : 0 }),
  );

/**
 * The owner's live view of device `id`: the server's state, the device's screen and
 * the commands (device-stream.js has the rules). The screen is the device's video,
 * decoded onto the canvas the view names (`canvas`), when this page can decode it:
 * in a secure context (HTTPS or localhost) with WebCodecs, which the view tells the
 * server when it connects. Otherwise, while no video runs, and from the moment the
 * decoder fails, it is the latest picture as an object URL (only the newest is
 * kept; nothing is stored). When the device no longer runs, what was shown of it is
 * dropped, so nothing of an earlier run shows when it starts again. The socket tells the server when the tab is
 * hidden or shown, so a hidden view costs the device no frame and counts as no
 * viewer, and connects again after a drop: after 1 s doubling to 15 s, after ten
 * seconds when too many views show the device, when the tab is shown again after
 * the server ended this hidden view to make room for another one, never after the
 * device was deleted, the login ended or the server did not understand the page.
 * A socket that could not open at all says nothing about why (a refused upgrade
 * has no close code): one read of the devices then tells a login that ended and a
 * device that is gone from a server that is merely away, and only the last is
 * tried again.
 *
 * Returns `{ link, state, error, image, video, canvas, frame, send }`: `video` says
 * that the screen is video (the view then renders a canvas and hands it to
 * `canvas`), `image` is the picture otherwise, `frame` is the `{ width, height }`
 * of what is shown, `send(command)` sends one command and is false when there is
 * no connection.
 */
export default function useDeviceStream(id) {
  const [view, dispatch] = useReducer(streamReducer, idleStream);
  const [picture, setPicture] = useState(nothing);
  const socket = useRef(null);
  // The canvas the view renders while the screen is video, and who draws on it.
  const surface = useRef(null);
  const player = useRef(null);
  const canvas = useCallback((element) => {
    surface.current = element;
    player.current?.attach(element);
  }, []);
  useEffect(() => {
    if (!id) return undefined;
    let alive = true,
      retry,
      attempt = 0,
      current = "",
      // Ended while hidden to make room: connected again when the tab is shown.
      paused = false;
    const visible = () => document.visibilityState !== "hidden";
    const tell = (ws) => {
      if (ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "visible", visible: visible() }));
    };
    const forget = () => {
      if (current) URL.revokeObjectURL(current);
      current = "";
      setPicture(nothing);
    };
    const connect = () => {
      const ws = new WebSocket(deviceStreamAddress(id));
      ws.binaryType = "arraybuffer";
      socket.current = ws;
      let opened = false;
      const ask = (wanted) =>
        ws.readyState === WebSocket.OPEN &&
        ws.send(JSON.stringify({ type: "video", wanted }));
      // This connection's decoder, when the page has one.
      const video = canDecodeVideo()
        ? new DeviceVideoPlayer({
            onFrame: (frame) => {
              if (player.current !== video) return;
              if (current) URL.revokeObjectURL(current);
              current = "";
              setPicture({ image: "", frame, video: true });
            },
            // It cannot decode this stream after all: pictures from here on.
            onError: () => {
              if (player.current !== video) return;
              player.current = null;
              ask(false);
              setPicture((shown) => (shown.video ? nothing : shown));
            },
            // It fell behind: anew at a key frame.
            onStall: () => ask(true),
          })
        : null;
      player.current?.close();
      player.current = video;
      video?.attach(surface.current);
      ws.onopen = () => {
        opened = true;
        dispatch({ type: "open" });
        // A view counts as visible when it connects: only a hidden one says so.
        if (!visible()) tell(ws);
        if (video) ask(true);
      };
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          let message;
          try {
            message = JSON.parse(event.data);
          } catch {
            return;
          }
          if (message.type === "state") {
            // A state proves the connection: the next drop starts the backoff anew.
            attempt = 0;
            dispatch({ type: "state", state: message.state });
            // What was shown belongs to a run that is over.
            if (message.state?.status !== "live") {
              player.current?.reset();
              forget();
            }
          }
          if (message.type === "error") dispatch({ type: "error", code: message.code });
          return;
        }
        if (isVideoMessage(event.data)) {
          if (player.current === video) video?.push(parseVideoMessage(event.data));
          return;
        }
        const frame = decodeFrame(event.data);
        if (!frame) return;
        const type =
          typeof frame.header?.mimeType === "string"
            ? frame.header.mimeType
            : "image/png";
        const next = URL.createObjectURL(new Blob([frame.jpeg], { type }));
        if (current) URL.revokeObjectURL(current);
        current = next;
        // A picture while video was shown: the video ended, and starts anew.
        if (player.current === video) video?.reset();
        setPicture({
          image: next,
          frame:
            Number.isInteger(frame.header?.width) &&
            Number.isInteger(frame.header?.height)
              ? { width: frame.header.width, height: frame.header.height }
              : null,
          video: false,
        });
      };
      ws.onclose = (event) => {
        if (socket.current === ws) socket.current = null;
        if (!alive) return;
        const again = () => {
          retry = setTimeout(connect, retryDelay(attempt++, event.code));
        };
        if (!opened && event.code === 1006) {
          // Refused before it opened, or the server is away: ask once which.
          dispatch({ type: "unopened", outcome: "retry" });
          readDevices().then((answer) => {
            if (!alive) return;
            const outcome = unopened(id, answer);
            if (outcome === "retry") return again();
            alive = false;
            dispatch({ type: "unopened", outcome });
          });
          return;
        }
        dispatch({ type: "closed", code: event.code });
        if (!reconnects(event.code)) {
          alive = false;
          return;
        }
        if (waitsUntilShown(event.code) && !visible()) {
          paused = true;
          return;
        }
        again();
      };
    };
    const changed = () => {
      if (paused && visible()) {
        paused = false;
        connect();
      } else if (socket.current) tell(socket.current);
    };
    document.addEventListener("visibilitychange", changed);
    connect();
    return () => {
      alive = false;
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", changed);
      socket.current?.close();
      socket.current = null;
      player.current?.close();
      player.current = null;
      forget();
    };
  }, [id]);
  const send = useCallback((command) => {
    if (socket.current?.readyState !== WebSocket.OPEN) {
      dispatch({ type: "unsent" });
      return false;
    }
    dispatch({ type: "sent" });
    socket.current.send(JSON.stringify(command));
    return true;
  }, []);
  return { ...view, ...picture, canvas, send };
}
