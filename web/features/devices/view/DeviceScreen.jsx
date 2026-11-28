import React, { useEffect, useRef } from "react";
import { LONG_PRESS_MS, gestureCommand, moved } from "./device-pointer.js";

/**
 * The picture of a device's screen, scaled to fit with the device's own proportions.
 * While the owner controls the device (`controlling`), a press on it becomes one
 * input command (device-pointer.js): a tap, a long press once it was held for half a
 * second, or a swipe from where it went down to where it was lifted. Positions are
 * device pixels of `screen`, worked out from the picture's box on the page, so they
 * hold at every size and pixel ratio. Mouse, pen and finger are one pointer; touches
 * on the picture never scroll the page meanwhile (device-view.css). Without control
 * the picture only shows.
 */
export default function DeviceScreen({ image, alt, screen, controlling, input }) {
  const picture = useRef(null);
  const press = useRef(null);
  const end = () => {
    clearTimeout(press.current?.timer);
    press.current = null;
  };
  useEffect(() => end, []);
  // Control that ends in the middle of a press sends nothing for it.
  useEffect(() => {
    if (!controlling) end();
  }, [controlling]);
  const size = screen ? { width: screen.width, height: screen.height } : {};
  if (!controlling)
    return <img className="device-view-picture" src={image} alt={alt} {...size} />;
  const point = (event) => ({
    clientX: event.clientX,
    clientY: event.clientY,
    at: event.timeStamp,
  });
  const send = (start, last) => {
    const command = gestureCommand(
      picture.current.getBoundingClientRect(),
      screen,
      start,
      last,
    );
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
    if (!held.sent) send(held.start, point(event));
  };
  // The browser took the pointer away (a cancel, or only the loss of its capture: a
  // pen out of range, a system gesture): the press ends without a command, so the
  // next one is not blocked by it. After an ordinary lift this finds nothing to end.
  const lost = (event) => press.current?.id === event.pointerId && end();
  return (
    <img
      ref={picture}
      className="device-view-picture controlling"
      src={image}
      alt={alt}
      {...size}
      draggable={false}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={lost}
      onLostPointerCapture={lost}
      onContextMenu={(event) => event.preventDefault()}
    />
  );
}
