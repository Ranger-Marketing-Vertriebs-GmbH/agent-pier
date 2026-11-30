import { refusal } from "../device-registry.js";

/*
 * The UI overview of an iOS Simulator: WebDriverAgent's element tree
 * (`/source?format=json`, `{ value: <tree>, … }`, through the bridge's `source`
 * channel) turned into the attribute shape ui-overview.js numbers for Android
 * (`wdaNodes`), so an agent reads one format and taps by element number on both.
 *
 * A WDA element is `{ type, label, name, value, placeholderValue, rect: { x, y,
 * width, height }, isVisible, isEnabled, isAccessible, children }`, flags as "1"
 * and "0" (or booleans), `type` with or without the `XCUIElementType` prefix and
 * the rect in points. Bounds become screenshot pixels (points times the screen's
 * scale), cut to the screen, so `device_tap`, `device_screenshot` and the overview
 * agree, as on Android. The tree is what the app says: ui-overview.js bounds every
 * text it passes on.
 */
const PREFIX = "XCUIElementType";
const CLICKABLE = new Set([
  "Button",
  "Link",
  "Cell",
  "Switch",
  "Tab",
  "Icon",
  "MenuItem",
  "Key",
  "SegmentedControl",
  "Slider",
  "Stepper",
  "PickerWheel",
]);
const EDITABLE = new Set(["TextField", "SecureTextField", "SearchField", "TextView"]);
const SCROLLABLE = new Set(["ScrollView", "Table", "CollectionView", "WebView"]);
// Accessible, but nothing to act on.
const PLAIN = new Set(["StaticText", "Application", "Window", "Other", "Image"]);
const MAX_NODES = 20000;

const flag = (value) =>
  value === true || value === "1" || value === 1 || value === "true";
const said = (value) =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

/**
 * The nodes of WDA's element tree `tree` in document order, as ui-overview.js
 * `overviewOf` reads them; `screen` is `{ width, height, scale }` (pixels, and
 * pixels per point). Invisible elements are left out, their children not.
 */
export function wdaNodes(tree, { width, height, scale }) {
  const nodes = [];
  const stack = tree && typeof tree === "object" ? [tree] : [];
  while (stack.length && nodes.length < MAX_NODES) {
    const element = stack.pop();
    if (!element || typeof element !== "object") continue;
    const children = Array.isArray(element.children) ? element.children : [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    if (element.isVisible !== undefined && !flag(element.isVisible)) continue;
    const type = said(element.type).replace(PREFIX, "") || "Other";
    const rect = element.rect ?? {};
    const box = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height].map(
      (value) => value * scale,
    );
    if (!box.every(Number.isFinite)) continue;
    const [left, top, right, bottom] = [
      Math.max(0, Math.round(box[0])),
      Math.max(0, Math.round(box[1])),
      Math.min(width, Math.round(box[2])),
      Math.min(height, Math.round(box[3])),
    ];
    const label = said(element.label);
    const text = label || said(element.value);
    const name = said(element.name);
    const value = said(element.value);
    // The app in front names the overview (`package`, as Android's window does),
    // not an element of its own.
    if (type === "Application") {
      nodes.push({ class: type, package: label || name, bounds: "[0,0][0,0]" });
      continue;
    }
    const node = {
      class: type,
      text: type === "Switch" ? label : text,
      ...(name && name !== text && { "content-desc": name }),
      ...(EDITABLE.has(type) &&
        element.placeholderValue && { hint: said(element.placeholderValue) }),
      bounds: `[${left},${top}][${right},${bottom}]`,
    };
    if (
      CLICKABLE.has(type) ||
      (type === "Image" && label) ||
      (flag(element.isAccessible) && !PLAIN.has(type) && !EDITABLE.has(type))
    )
      node.clickable = "true";
    if (EDITABLE.has(type)) node.editable = "true";
    if (type === "SecureTextField") node.password = "true";
    if (SCROLLABLE.has(type)) node.scrollable = "true";
    if (type === "Switch") {
      node.checkable = "true";
      node.checked = value === "1" ? "true" : "false";
    }
    if (element.isEnabled !== undefined && !flag(element.isEnabled))
      node.enabled = "false";
    nodes.push(node);
  }
  return nodes;
}

/** WDA's tree from the bytes of the `source` channel. DEVICE_SCREEN_UNAVAILABLE. */
export function sourceTree(bytes) {
  let answer;
  try {
    answer = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    answer = null;
  }
  const tree = answer?.value;
  if (!tree || typeof tree !== "object")
    throw refusal("DEVICE_SCREEN_UNAVAILABLE", 409, { detail: "no element tree" });
  return tree;
}

/**
 * How long an overview waits for the screen to come to rest (the names of
 * overview-helper.js OVERVIEW_WAITS): `none` reads once, `short` until two reads
 * 250 ms apart are equal (500 ms at most), `idle` until one second without change
 * (10 s at most).
 */
export const IOS_WAITS = Object.freeze({
  none: Object.freeze({ quietMs: 0, maxMs: 0 }),
  short: Object.freeze({ quietMs: 250, maxMs: 500 }),
  idle: Object.freeze({ quietMs: 1000, maxMs: 10000 }),
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reads the screen with `read()` (resolving nodes) until it is at rest as `wait`
 * says; resolves `{ nodes, settled }`, `settled` false when it was still changing
 * when the wait ended. As Android's overview helper waits for the screen and not
 * for its own walk, the wait starts after the first read: a real iPhone's
 * WebDriverAgent takes seconds for one tree, which would otherwise end a short wait
 * before a second look could tell a still screen from a changing one.
 */
export async function settle(read, wait, { now = Date.now, sleep = pause } = {}) {
  const { quietMs, maxMs } = IOS_WAITS[wait] ?? IOS_WAITS.short;
  let nodes = await read();
  if (!maxMs) return { nodes, settled: true };
  let key = JSON.stringify(nodes);
  const start = now();
  let since = start;
  for (;;) {
    if (now() - since >= quietMs) return { nodes, settled: true };
    if (now() - start >= maxMs) return { nodes, settled: false };
    await sleep(Math.min(250, quietMs));
    const next = await read();
    const nextKey = JSON.stringify(next);
    if (nextKey !== key) {
      nodes = next;
      key = nextKey;
      since = now();
    }
  }
}
