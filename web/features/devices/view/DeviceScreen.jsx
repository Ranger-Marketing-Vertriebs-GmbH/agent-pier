import React, { useEffect, useRef } from "react";
import { LONG_PRESS_MS, gestureCommand, moved, touchCommand } from "./device-pointer.js";

/**
 * The device's screen, scaled to fit with the device's own proportions: its video on
 * a canvas (`video`; `canvas` takes the element, useDeviceStream.js draws on it), or
 * the latest picture of the picture stream (`image`). Both are the same box on the
 * page, so positions are worked out alike: device pixels of `screen`, from the
 * element's box on the page, at every size and pixel ratio.
 *
 * While the owner controls the device (`controlling`):
 * - on the video the pointer is the finger on the device: it goes down, moves (at
 *   most one position per animation frame) and lifts as it happens, so a drag
 *   scrolls while it is made and a hold is a long press by itself;
 * - on a picture a press becomes one input command (device-pointer.js): a tap, a
 *   long press once it was held for half a second, or a swipe from where it went
 *   down to where it was lifted.
 *
 * Mouse, pen and finger are one pointer; touches on the screen never scroll the page
 * meanwhile (device-view.css). Without control the screen only shows.
 */
export default function DeviceScreen({
  image,
  video = false,
  canvas,
  alt,
  screen,
  controlling,
  input,
}) {
  const picture = useRef(null);
  const press = useRef(null);
  const live = video && controlling;
  const end = () => {
    clearTimeout(press.current?.timer);
    cancelAnimationFrame(press.current?.frame);
    press.current = null;
  };
  useEffect(() => end, []);
  // Control that ends in the middle of a press sends nothing more for it (the
  // server lifts a finger whose lease ended), and neither does a screen that
  // changes from video to pictures or back.
  useEffect(() => {
    if (!controlling) end();
  }, [controlling]);
  useEffect(() => end, [video]);
  const size = screen ? { width: screen.width, height: screen.height } : {};
  const element = (handlers = {}) =>
    video ? (
      <canvas
        ref={(node) => {
          picture.current = node;
          canvas?.(node);
        }}
        className={`device-view-picture${controlling ? " controlling" : ""}`}
        role="img"
        aria-label={alt}
        {...size}
        {...handlers}
      />
    ) : (
      <img
        ref={picture}
        className={`device-view-picture${controlling ? " controlling" : ""}`}
        src={image}
        alt={alt}
        {...size}
        {...(controlling ? { draggable: false } : {})}
        {...handlers}
      />
    );
  if (!controlling) return element();
  const point = (event) => ({
    clientX: event.clientX,
    clientY: event.clientY,
    at: event.timeStamp,
  });
  const box = () => picture.current.getBoundingClientRect();
  const send = (start, last) => {
    const command = gestureCommand(box(), screen, start, last);
    if (command) input(command);
  };
  const touch = (action, at) => {
    const command = touchCommand(box(), screen, action, at.clientX, at.clientY);
    if (command) input(command);
  };
  const down = (event) => {
    // One pointer at a time, and only its main button.
    if (press.current || event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* A pointer the browser no longer tracks. */
    }
    const start = point(event);
    if (live) {
      press.current = { id: event.pointerId, live: true, last: start, pending: null };
      return touch("down", start);
    }
    press.current = {
      id: event.pointerId,
      start,
      swiping: false,
      // Held without moving: the long press goes out while the finger is still down.
      timer: setTimeout(() => {
        const held = press.current;
        if (!held || held.swiping) return;
        held.sent = true;
        send(start, { ...start, at: start.at + LONG_PRESS_MS });
      }, LONG_PRESS_MS),
    };
  };
  const move = (event) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    event.preventDefault();
    if (held.live) {
      // The newest position, once per frame: a move is superseded by the next.
      held.last = held.pending = point(event);
      held.frame ??= requestAnimationFrame(() => {
        held.frame = null;
        if (press.current !== held || !held.pending) return;
        const at = held.pending;
        held.pending = null;
        touch("move", at);
      });
      return;
    }
    if (!held.swiping && !held.sent && moved(held.start, point(event))) {
      held.swiping = true;
      clearTimeout(held.timer);
    }
  };
  const up = (event) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    event.preventDefault();
    end();
    if (held.live) return touch("up", point(event));
    if (!held.sent) send(held.start, point(event));
  };
  // The browser took the pointer away (a cancel, or only the loss of its capture: a
  // pen out of range, a system gesture): a press on a picture ends without a
  // command, and a finger on the video is lifted where it was, so the next press is
  // not blocked by it. After an ordinary lift this finds nothing to end.
  const lost = (event) => {
    const held = press.current;
    if (held?.id !== event.pointerId) return;
    end();
    if (held.live) touch("up", held.last);
  };
  return element({
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: up,
    onPointerCancel: lost,
    onLostPointerCapture: lost,
    onContextMenu: (event) => event.preventDefault(),
  });
}
