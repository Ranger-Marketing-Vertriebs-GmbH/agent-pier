import { target } from "./browser-page-actions.js";
import { centreOf, pause, pointIn, refusal, viewportOf } from "./browser-page.js";
import { DRAG_LIMITS } from "./browser-tool-schemas.js";

/*
 * `drag`: presses the left mouse button on an element (by its number from the last
 * snapshot) or a point (x and y, fractions of what a screenshot shows), holds it
 * `holdMs`, moves it in even steps over `durationMs` to another element (toElement),
 * a point (toX and toY) or by an offset (dx and dy, fractions of the width and height
 * shown), and releases it there. Chromium derives pointer events from these mouse events, so
 * editors and canvases that follow pointerdown, pointermove and pointerup move with
 * it.
 *
 * An HTML5 drag (a draggable element's dragstart) never starts from synthetic mouse
 * events alone: for the length of the drag, Chromium hands it over instead
 * (`Input.setInterceptDrags`, browser-page.js `interceptDrags`), and once it has, the
 * remaining steps go in as drag events (dragenter, dragover) and the drag ends with a
 * drop at the destination. The answer says whether that happened (`html5Drag`); it
 * does not say whether anything on the page accepted the drop.
 *
 * The element to drag from is scrolled into view; the one to drag to is not (it would
 * move the start), so it must already be in the viewport. Both are of the same tab.
 *
 * Drags in one browser run one at a time (browser-page.js `dragTurn`): they would share
 * the page's interception and take each other's drags. However a drag ends, its cleanup
 * (`interceptDrags` `stop`) cancels an HTML5 drag it did not drop, releases the button
 * and turns interception off, so the page keeps taking mouse input.
 */
const outsideViewport = () =>
  refusal("BROWSER_INPUT_INVALID", {
    detail:
      "The element to drag to is outside the viewport. Scroll so that both ends are visible, or name the end by toX and toY.",
  });
const DESTINATION =
  "Name where to drag to: toElement, or both toX and toY, or dx and dy (either may be left out for 0).";

// Which kind of destination `input` names; refused unless exactly one.
function destinationOf(input) {
  const kinds = [
    input.toElement !== undefined && "element",
    (input.toX !== undefined || input.toY !== undefined) && "point",
    (input.dx !== undefined || input.dy !== undefined) && "offset",
  ].filter(Boolean);
  const [kind] = kinds;
  if (
    kinds.length !== 1 ||
    (kind === "point" && (input.toX === undefined || input.toY === undefined))
  )
    throw refusal("BROWSER_INPUT_INVALID", { detail: DESTINATION });
  return kind;
}

/**
 * The points a drag from `from` to `to` over `durationMs` moves through after the
 * press, the last one `to`, and the pause before each: about one step every 20 ms,
 * at least 5 and at most 50 steps.
 */
export function dragPath(from, to, durationMs = DRAG_LIMITS.defaultMs) {
  const steps = Math.min(50, Math.max(5, Math.round(durationMs / 20)));
  const points = Array.from({ length: steps }, (_, at) => {
    const share = (at + 1) / steps;
    return {
      x: Math.round(from.x + (to.x - from.x) * share),
      y: Math.round(from.y + (to.y - from.y) * share),
    };
  });
  return { points, everyMs: durationMs / steps };
}

async function destination(kind, input, call, page, from) {
  const viewport = await viewportOf(page);
  const { cssWidth: width, cssHeight: height } = viewport;
  if (!(width > 0) || !(height > 0)) throw refusal("BROWSER_CDP_FAILED");
  if (kind === "point") {
    const point = pointIn({ x: input.toX, y: input.toY }, viewport);
    if (!point) throw refusal("BROWSER_CDP_FAILED");
    return point;
  }
  if (kind === "offset") {
    const clamp = (value, size) => Math.min(size - 1, Math.max(0, Math.round(value)));
    return {
      x: clamp(from.x + (input.dx ?? 0) * viewport.shown.width, width),
      y: clamp(from.y + (input.dy ?? 0) * viewport.shown.height, height),
    };
  }
  const found = await call.element(input.toElement);
  if (found.page.targetId !== page.targetId)
    throw refusal("BROWSER_ELEMENT_STALE", {
      detail:
        "toElement is of another tab than the start. Take a snapshot of the current tab, or drag from an element of the snapshot's tab.",
    });
  const point = await centreOf(page, found.backendNodeId, { scroll: false });
  if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height)
    throw outsideViewport();
  return point;
}

async function dragOnce(kind, input, call) {
  const { page, point: from } = await target(input, call);
  const to = await destination(kind, input, call, page, from);
  const { points, everyMs } = dragPath(from, to, input.durationMs);
  const mouse = (type, point, extra = {}) =>
    page.send("Input.dispatchMouseEvent", {
      type,
      ...point,
      modifiers: 0,
      button: "left",
      buttons: 1,
      ...extra,
    });
  const drags = await call.interceptDrags(page.sessionId);
  let data = null;
  let entered = false;
  // Where the button is down, while it is: a drag that fails or is cancelled
  // releases it there, so no page is left with the button held.
  let held = null;
  let dropped = false;
  const drag = async (point, type = entered ? "dragOver" : "dragEnter") => {
    await page.send("Input.dispatchDragEvent", { type, ...point, data, modifiers: 0 });
    entered = true;
  };
  try {
    await mouse("mouseMoved", from, { button: "none", buttons: 0 });
    try {
      await mouse("mousePressed", from, { clickCount: 1 });
    } catch (error) {
      // A press that ended the call (a dialog it opened, the call's time) is held
      // all the same; one the browser refused is not.
      if (error?.code !== "BROWSER_CDP_FAILED") held = from;
      throw error;
    }
    held = from;
    if (input.holdMs) await pause(input.holdMs, call.signal);
    for (const point of points) {
      await pause(everyMs, call.signal);
      data ??= drags.data();
      if (data) await drag(point);
      else await mouse("mouseMoved", point);
      held = point;
    }
    // A drag the last move started may be handed over a moment later.
    if (!data) await pause(Math.max(everyMs, 50), call.signal);
    data ??= drags.data();
    if (data) {
      // A drop zone takes a drop only after a dragover at it.
      if (!entered) await drag(to);
      await drag(to);
      await drag(to, "drop");
      dropped = true;
    }
    const sent = page.sent;
    try {
      await mouse("mouseReleased", to, { buttons: 0, clickCount: 1 });
    } finally {
      // A release that went to the page (and opened a dialog there) is not sent twice.
      if (page.sent > sent) held = null;
    }
  } finally {
    // Chromium drops a release sent to a page that shows a dialog (one the press
    // opened): the button is then let go once the dialog is gone.
    const late = held !== null && page.after.late();
    await drags.stop({ at: held ?? to, release: held !== null && !late, dropped });
    if (late)
      page.after.input("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        ...held,
        modifiers: 0,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
  }
  return { dragged: { from, to }, html5Drag: dropped };
}

export const dragActions = Object.freeze({
  async drag(input, call) {
    const kind = destinationOf(input);
    // One drag at a time per browser; the next waits for its turn.
    const endTurn = await call.dragTurn();
    try {
      return await dragOnce(kind, input, call);
    } finally {
      endTurn();
    }
  },
});
