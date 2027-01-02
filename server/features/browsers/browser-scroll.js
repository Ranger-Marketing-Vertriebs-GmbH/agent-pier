import { centreOf, onNode, pause, pointIn, refusal, viewportOf } from "./browser-page.js";

/*
 * `scroll`: by the mouse wheel in a direction (`amount` of the viewport, 0.8 when not
 * told) over the page's middle, an element or a point; an element into view; or `to`
 * the top or bottom of the scroll area an element or a point lies in (the page when
 * neither is named).
 *
 * The answer says what happened, measured and not assumed: the scroll positions of
 * the areas under the place (every scrollable box around it, out to the page) are
 * read before and after. `moved` is whether one changed, `atStart` and `atEnd` whether
 * the area that moved (or, when none did, the innermost one that can scroll that way)
 * is at its start or end. A wheel's effect arrives a moment later, and a page may
 * scroll smoothly: the positions are read until they changed and then stand still,
 * within `SCROLL_LIMITS`. What a frame scrolls inside itself cannot be read from the
 * page around it; then the answer has a note instead of a guess.
 *
 * The functions below run in the page. They are AgentPier's own and take their
 * arguments as values; no caller's code ever runs there.
 */
/** How long a scroll waits for the wheel's effect to begin and to come to rest. */
export const SCROLL_LIMITS = Object.freeze({ startMs: 600, restMs: 2000, everyMs: 40 });
export const SCROLL_AMOUNT = 0.8;

// The scroll areas around a place, innermost first and the page last: around `this`
// element, under the point (x, y) of `this` document, or the page alone.
const AREAS = `function (x, y) {
  const doc = this.nodeType === 9 ? this : this.ownerDocument;
  const page = doc.scrollingElement || doc.documentElement;
  let start = null;
  let frame = false;
  if (this.nodeType !== 9) start = this.nodeType === 1 ? this : this.parentElement;
  else if (x !== null) {
    start = doc.elementFromPoint(x, y);
    while (start && start.shadowRoot) {
      const inner = start.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === start) break;
      start = inner;
    }
    frame = !!start && /^(IFRAME|FRAME|EMBED|OBJECT)$/.test(start.tagName);
  }
  const can = (value) => value === "auto" || value === "scroll" || value === "overlay";
  const areas = [];
  for (let node = start, steps = 0; node && node !== page && steps < 500; steps++) {
    if (node.nodeType === 1) {
      const style = getComputedStyle(node);
      if (
        (can(style.overflowY) && node.scrollHeight > node.clientHeight) ||
        (can(style.overflowX) && node.scrollWidth > node.clientWidth)
      )
        areas.push(node);
    }
    const root = node.getRootNode();
    node = node.assignedSlot || node.parentElement || (root && root.host) || null;
  }
  areas.push(page);
  areas.frame = frame;
  return areas;
}`;
// Where each of `this` areas stands: [left, top, furthest left, furthest top].
const MEASURE = `function () {
  return {
    frame: this.frame === true,
    areas: this.map((area) => [
      Math.abs(area.scrollLeft),
      area.scrollTop,
      Math.max(0, area.scrollWidth - area.clientWidth),
      Math.max(0, area.scrollHeight - area.clientHeight),
    ]),
  };
}`;
// Puts the innermost of `this` areas that scrolls up and down at its top or bottom.
const TO = `function (edge) {
  const area = this.find((entry) => entry.scrollHeight > entry.clientHeight) || this[this.length - 1];
  area.scrollTo({ top: edge === "top" ? 0 : area.scrollHeight, behavior: "instant" });
}`;

const invalid = (detail) => refusal("BROWSER_INPUT_INVALID", { detail });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Whether two readings of an area ([left, top, max left, max top]), or of all areas,
// stand at the same position. How far an area can scroll may change without anything
// moving (content that grows): that is no movement.
const sameSpot = (a, b) => a?.[0] === b?.[0] && a?.[1] === b?.[1];
const sameSpots = (a, b) =>
  a.length === b.length && a.every((area, at) => sameSpot(area, b[at]));

// The areas around the place as an object of the page, and how to read and end it.
async function watch(page, { backendNodeId, point }) {
  const objectGroup = `agentpier-scroll-${Date.now()}-${Math.random()}`;
  // Also when the call ended meanwhile: the objects are given back either way.
  const release = () =>
    (page.after ?? page)
      .send("Runtime.releaseObjectGroup", { objectGroup })
      .catch(() => {});
  try {
    let objectId;
    if (backendNodeId !== undefined) {
      const { object } = await onNode(page, "DOM.resolveNode", {
        backendNodeId,
        objectGroup,
      });
      objectId = object?.objectId;
      if (!objectId) throw refusal("BROWSER_ELEMENT_STALE");
    } else {
      const { result } = await page.send("Runtime.evaluate", {
        expression: "document",
        objectGroup,
      });
      objectId = result?.objectId;
    }
    if (!objectId) throw refusal("BROWSER_CDP_FAILED");
    const found = await page.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: AREAS,
      arguments: [{ value: point?.x ?? null }, { value: point?.y ?? null }],
      objectGroup,
    });
    const areas = found?.result?.objectId;
    if (found?.exceptionDetails || !areas) throw refusal("BROWSER_CDP_FAILED");
    const call = async (functionDeclaration, args = []) => {
      const { result, exceptionDetails } = await page.send("Runtime.callFunctionOn", {
        objectId: areas,
        functionDeclaration,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
      });
      if (exceptionDetails) throw refusal("BROWSER_CDP_FAILED");
      return result?.value;
    };
    const measure = async () => {
      const value = await call(MEASURE);
      const list = Array.isArray(value?.areas) ? value.areas : null;
      const valid =
        list?.length > 0 &&
        list.every((area) => Array.isArray(area) && area.every(Number.isFinite));
      if (!valid) throw refusal("BROWSER_CDP_FAILED");
      return { frame: value.frame === true, areas: list };
    };
    return { measure, to: (edge) => call(TO, [edge]), release };
  } catch (error) {
    await release();
    throw error;
  }
}

// Reads the positions until they changed from `before` and then stand still.
async function settled(measure, before, limits, signal) {
  const started = Date.now();
  let last = before;
  let moved = false;
  for (;;) {
    await pause(limits.everyMs, signal);
    if (signal?.aborted) return last;
    const now = await measure();
    const waited = Date.now() - started;
    if (!same(now.areas, before.areas)) {
      if (moved && same(now.areas, last.areas)) return now;
      moved = true;
    } else if (waited >= limits.startMs) return now;
    last = now;
    if (waited >= limits.restMs) return now;
  }
}

// What happened between two readings, along `axis` (0: sideways, 1: up and down).
function outcome(before, after, axis) {
  const changed = after.areas.findIndex((area, at) => !sameSpot(area, before.areas[at]));
  const moved = changed >= 0;
  if (!moved && after.frame)
    return {
      note: "The place is inside a frame, whose own scrolling cannot be measured from the page: nothing around the frame moved. Take a screenshot to see.",
    };
  const reach = after.areas.findIndex((area) => area[axis + 2] > 0);
  const area = after.areas[moved ? changed : reach >= 0 ? reach : after.areas.length - 1];
  return {
    moved,
    atStart: area[axis] < 1,
    atEnd: area[axis] >= area[axis + 2] - 1,
  };
}

export const scrollActions = Object.freeze({
  async scroll(input, call) {
    const { direction, to, element, amount } = input;
    const hasPoint = input.x !== undefined || input.y !== undefined;
    if (hasPoint && (input.x === undefined || input.y === undefined))
      throw invalid("A point needs both x and y.");
    if (hasPoint && element !== undefined)
      throw invalid("Name an element number or a point, not both.");
    if (direction && to) throw invalid("Name a direction or to, not both.");
    if (amount !== undefined && !direction)
      throw invalid("amount goes with a direction.");
    if (!direction && !to && element === undefined)
      throw invalid("Name a direction, to, or an element number to scroll into view.");
    const limits = call.limits.scroll ?? SCROLL_LIMITS;

    let page, backendNodeId, point;
    if (element !== undefined) {
      ({ page, backendNodeId } = await call.element(element));
      if (!direction && !to) {
        // Into view: the areas around the element, before and after.
        const around = await watch(page, { backendNodeId });
        try {
          const before = await around.measure();
          await onNode(page, "DOM.scrollIntoViewIfNeeded", { backendNodeId });
          const after = await around.measure();
          return { scrolled: element, moved: !sameSpots(before.areas, after.areas) };
        } finally {
          await around.release();
        }
      }
      if (direction) point = await centreOf(page, backendNodeId);
    } else page = await call.page(await call.tab());
    const viewport = await viewportOf(page);
    const { cssWidth, cssHeight } = viewport;
    if (!(cssWidth > 0) || !(cssHeight > 0)) throw refusal("BROWSER_CDP_FAILED");
    if (hasPoint) point = pointIn(input, viewport);
    if (direction)
      point ??= { x: Math.round(cssWidth / 2), y: Math.round(cssHeight / 2) };

    // A wheel scrolls what lies under its point; `to` the area of the element itself.
    const around = await watch(
      page,
      to && backendNodeId !== undefined ? { backendNodeId } : { point },
    );
    try {
      const before = await around.measure();
      if (to) await around.to(to);
      else {
        const share = amount ?? SCROLL_AMOUNT;
        const step = {
          x: Math.round(cssWidth * share),
          y: Math.round(cssHeight * share),
        };
        const delta = {
          up: [0, -step.y],
          down: [0, step.y],
          left: [-step.x, 0],
          right: [step.x, 0],
        }[direction];
        await page.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          ...point,
          deltaX: delta[0],
          deltaY: delta[1],
          modifiers: 0,
        });
      }
      const after = await settled(around.measure, before, limits, call.signal);
      const axis = direction === "left" || direction === "right" ? 0 : 1;
      return { scrolled: to ?? direction, ...outcome(before, after, axis) };
    } finally {
      await around.release();
    }
  },
});
