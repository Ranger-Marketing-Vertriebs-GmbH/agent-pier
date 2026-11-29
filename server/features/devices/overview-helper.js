import { fileURLToPath } from "node:url";

/*
 * The wire format of AgentPier's own overview helper (AGENTPIER-509): a small
 * program that runs on a device with `app_process`, as the shell user, and prints
 * the accessibility nodes of the window in front once (its source is
 * android-helper/, the built file `helper/agentpier-overview.dex` beside this one;
 * scripts/build-android-helper.mjs builds it). Everything here is pure; who pushes
 * and runs it is device-overview.js.
 *
 * Why it exists: `uiautomator dump` took 1.9 to 2.1 s for every screen of the pinned
 * emulator, of which 1.0 s is its fixed wait for a second without an accessibility
 * event and 0.8 s the shutdown of its runtime. The helper connects the same
 * UiAutomation, walks the same tree by the same rules and ends at once: 90 to 150 ms
 * without a wait.
 *
 *   CLASSPATH=<file on the device> app_process / --nice-name=agentpier-overview \
 *     dev.agentpier.overview.Overview <protocol> <quietMs> <maxWaitMs>
 *
 *   agentpier-overview <protocol> <bytes>\n
 *   {"settled":true,"waitedMs":0,"nodes":[{…},…],"truncated":false}
 *
 * One header line, then exactly `bytes` bytes of JSON. A node has `bounds` (four
 * numbers, cut to the display) and the attributes of a uiautomator dump under their
 * names there; a text that is empty is left out, a flag is there only when true, and
 * `enabled` only when false. `settled` is false when `maxWaitMs` ended the wait.
 * When the helper cannot answer it prints `agentpier-overview: <reason>` instead
 * (`no-window`, `failed: …`, `usage: …`); `adb exec-out` passes no exit code on, so
 * the header is all that says the answer is one.
 *
 * Helper and server are one unit of one protocol version: the server pushes the file
 * it ships, names the version it speaks, and refuses an answer of any other. What
 * the device sends is untrusted like a dump: every size is bounded here again, and a
 * node is rebuilt from the fields this file knows, as text, so the list is made of
 * it exactly as of a dump (ui-overview.js).
 */
export const HELPER_PROTOCOL = 1;
/** Where the helper lies on a device. */
export const HELPER_REMOTE = "/data/local/tmp/agentpier-overview.dex";
/** The built helper AgentPier ships. */
export const HELPER_FILE = fileURLToPath(
  new URL("./helper/agentpier-overview.dex", import.meta.url),
);
/** The helper's own bounds (Overview.java), and the bytes of an answer read at most. */
export const HELPER_LIMITS = Object.freeze({
  bytes: 4 * 2 ** 20,
  nodes: 5000,
  text: 4096,
  quietMs: 10000,
  maxMs: 60000,
});
/**
 * How long an overview waits for the screen, by the name a caller gives (`wait`):
 * until no accessibility event arrived for `quietMs`, at most `maxMs`.
 *
 * - `none`: the screen as it is at this moment.
 * - `short` (the default): a screen that just changed gets a moment to arrive.
 *   Scrolling reports itself every 100 ms, so 150 ms without an event is a list at
 *   rest; a screen that never rests costs half a second and is read then.
 * - `idle`: what `uiautomator dump` always did, a second of silence within ten.
 */
export const OVERVIEW_WAITS = Object.freeze({
  none: Object.freeze({ quietMs: 0, maxMs: 0 }),
  short: Object.freeze({ quietMs: 150, maxMs: 500 }),
  idle: Object.freeze({ quietMs: 1000, maxMs: 10000 }),
});

/**
 * Chrome's switch that keeps renderer accessibility on, at the level every service
 * but a screen reader gets. Without it Chrome 133 builds a page's accessibility tree
 * when a UiAutomation connects and drops it five seconds later, because no
 * accessibility service is enabled (its "auto-disable"), and it does not build it
 * again for that page: measured, the overview of a web page listed the page for
 * five seconds after its first overview and only Chrome's own toolbar afterwards,
 * with `uiautomator dump` exactly as with the helper.
 */
export const CHROME_ACCESSIBILITY = "--force-renderer-accessibility=basic";

const protocolError = (detail) =>
  Object.assign(Error(`overview helper: ${detail}`), {
    code: "OVERVIEW_HELPER_PROTOCOL",
  });
const whole = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;

/** The device shell command that runs the helper once with wait `{ quietMs, maxMs }`. */
export function helperCommand({ quietMs, maxMs } = {}) {
  if (!whole(quietMs, HELPER_LIMITS.quietMs) || !whole(maxMs, HELPER_LIMITS.maxMs))
    throw TypeError("A wait of whole, bounded milliseconds is required.");
  return (
    `CLASSPATH=${HELPER_REMOTE} app_process / --nice-name=agentpier-overview ` +
    `dev.agentpier.overview.Overview ${HELPER_PROTOCOL} ${quietMs} ${maxMs}`
  );
}

const marker = Buffer.from("agentpier-overview");
/**
 * Whether `output` is something the helper printed, an answer or a reason. False
 * for what the device prints when the helper did not start (no file there, a file
 * that is not it).
 */
export function helperRan(output) {
  return Buffer.from(output ?? "")
    .subarray(0, marker.length)
    .equals(marker);
}

const texts = ["text", "resource-id", "class", "package", "content-desc", "hint"];
const flags = [
  "checkable",
  "checked",
  "clickable",
  "focused",
  "scrollable",
  "long-clickable",
  "password",
  "selected",
];
// One node as the attributes of a dump's node; throws for anything else.
function attributes(raw) {
  const bad = () => protocolError("a node is not a node");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad();
  const { bounds } = raw;
  if (
    !Array.isArray(bounds) ||
    bounds.length !== 4 ||
    !bounds.every((value) => Number.isSafeInteger(value))
  )
    throw bad();
  const [left, top, right, bottom] = bounds;
  const node = { bounds: `[${left},${top}][${right},${bottom}]` };
  for (const name of texts) {
    const value = raw[name];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > HELPER_LIMITS.text) throw bad();
    node[name] = value;
  }
  for (const name of flags) {
    if (raw[name] === undefined) continue;
    if (raw[name] !== true) throw bad();
    node[name] = "true";
  }
  if (raw.enabled !== undefined) {
    if (raw.enabled !== false) throw bad();
    node.enabled = "false";
  }
  return node;
}

/**
 * What the helper answered in `output` (the bytes of its standard output):
 * `{ nodes, settled, waitedMs }`, the nodes as `dumpNodes` of ui-overview.js
 * returns them. Throws an error with code OVERVIEW_HELPER_PROTOCOL for anything
 * that is not one whole answer of this protocol version within the bounds, and for
 * an answer the helper itself had to cut.
 */
export function helperAnswer(output) {
  const bytes = Buffer.from(output ?? "");
  const end = bytes.subarray(0, 64).indexOf(0x0a);
  const header = /^agentpier-overview (\d{1,4}) (\d{1,8})$/.exec(
    end < 0 ? "" : bytes.subarray(0, end).toString("latin1"),
  );
  if (!header || Number(header[1]) !== HELPER_PROTOCOL)
    throw protocolError("no header of this protocol version");
  const length = Number(header[2]);
  if (length > HELPER_LIMITS.bytes || bytes.length !== end + 1 + length)
    throw protocolError("the length is not the announced one, or beyond the bound");
  let body;
  try {
    body = JSON.parse(bytes.subarray(end + 1).toString("utf8"));
  } catch {
    throw protocolError("the answer is not JSON");
  }
  if (
    !body ||
    typeof body !== "object" ||
    !Array.isArray(body.nodes) ||
    typeof body.settled !== "boolean" ||
    typeof body.truncated !== "boolean" ||
    !whole(body.waitedMs, 2 * HELPER_LIMITS.maxMs)
  )
    throw protocolError("the answer has another shape");
  if (body.truncated) throw protocolError("the helper truncated the screen");
  if (body.nodes.length > HELPER_LIMITS.nodes) throw protocolError("too many nodes");
  return {
    nodes: body.nodes.map(attributes),
    settled: body.settled,
    waitedMs: body.waitedMs,
  };
}
