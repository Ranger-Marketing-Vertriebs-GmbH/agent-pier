import { z } from "zod";

/*
 * The arguments of each session browser action (browser-actions.js) as a tool takes
 * them, in one place: the session tools (browser-mcp.js, one tool per action) build
 * their input schemas from these shapes, and BrowserActions#run checks every call
 * against them. A field with one name has one meaning and one set of limits in every
 * action that takes it.
 */
export const BROWSER_ACTIONS = Object.freeze([
  "list",
  "open",
  "tabs",
  "tab_select",
  "tab_close",
  "snapshot",
  "text",
  "screenshot",
  "click",
  "drag",
  "type",
  "key",
  "scroll",
  "select",
  "upload",
  "wait",
  "dialog",
  "back",
  "forward",
  "reload",
  "request_takeover",
]);

/** A screenshot: JPEG, its longer side at most `pixels`, at most `bytes`. */
export const SCREENSHOT_LIMITS = Object.freeze({ bytes: 4 * 2 ** 20, pixels: 1280 });
/** How long a drag moves and holds before it moves, at most and when it is not told. */
export const DRAG_LIMITS = Object.freeze({
  minMs: 50,
  maxMs: 5000,
  defaultMs: 300,
  maxHoldMs: 3000,
});
/** How long `wait` waits at most, and when it is not told. */
export const WAIT_LIMITS = Object.freeze({ maxMs: 30000, defaultMs: 5000 });

// Keys with a name of their own (browser-input.js keyEvent knows their codes).
export const KEY_NAMES = Object.freeze([
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Space",
]);
export const MODIFIERS = Object.freeze({ Alt: 1, Control: 2, Meta: 4, Shift: 8 });
const fraction = z.number().min(0).max(1);
// A named key, or one printable character.
const key = z
  .string()
  .min(1)
  .max(16)
  .refine(
    (value) => KEY_NAMES.includes(value) || /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(value),
    "A key name or one printable character.",
  );

/** The fields, by the name they have in every action that takes them. */
export const browserFields = Object.freeze({
  // A browser's id or its name.
  browser: z.string().min(1).max(100),
  url: z.string().min(1).max(4096),
  newTab: z.boolean(),
  // A tab's id, as `tabs` lists it.
  tab: z.string().min(1).max(200),
  element: z.number().int().min(1).max(10000),
  // A point as fractions of the viewport's width and height.
  x: fraction,
  y: fraction,
  // How many elements of a list, or characters of a text, to skip.
  skip: z.number().int().min(0).max(100_000_000),
  // A distance as a fraction of the viewport's width or height, either way.
  offset: z.number().min(-1).max(1),
  durationMs: z.number().int().min(DRAG_LIMITS.minMs).max(DRAG_LIMITS.maxMs),
  holdMs: z.number().int().min(0).max(DRAG_LIMITS.maxHoldMs),
  text: z.string().min(1).max(10000),
  // Empties the field before typing.
  clear: z.boolean(),
  // Presses Enter after typing.
  submit: z.boolean(),
  key,
  modifiers: z.array(z.enum(Object.keys(MODIFIERS))).max(4),
  direction: z.enum(["up", "down", "left", "right"]),
  // How far to scroll, as a fraction of the viewport's width or height.
  amount: z.number().min(0.05).max(10),
  // The end of a scroll area to go to.
  edge: z.enum(["top", "bottom"]),
  // The option's value or its visible label.
  option: z.string().min(1).max(1000),
  // Paths on the AgentPier host, inside the session's working folder.
  paths: z.array(z.string().min(1).max(4096)).min(1).max(10),
  waitText: z.string().min(1).max(200),
  // A text to look for in a page's text.
  contains: z.string().min(1).max(200),
  // Accept a page's dialog (OK), or dismiss it (Cancel).
  accept: z.boolean(),
  // What a prompt dialog gets as its answer.
  answer: z.string().max(1000),
  // Wait until the text is no longer shown.
  gone: z.boolean(),
  timeoutMs: z.number().int().min(100).max(WAIT_LIMITS.maxMs),
  // Why the owner should take the browser over, in a few words.
  reason: z.string().min(1).max(300),
});

// Per action: the fields it needs, and after them the ones it may take. A field
// whose name in the tool differs from its name in `browserFields` is `tool:field`.
const takes = {
  list: [[], []],
  open: [["browser", "url"], ["newTab"]],
  tabs: [["browser"], []],
  tab_select: [["browser", "tab"], []],
  tab_close: [["browser", "tab"], []],
  snapshot: [["browser"], ["offset:skip", "element"]],
  text: [["browser"], ["element", "contains", "offset:skip"]],
  screenshot: [["browser"], []],
  click: [["browser"], ["element", "x", "y"]],
  drag: [
    ["browser"],
    [
      "element",
      "x",
      "y",
      "toElement:element",
      "toX:x",
      "toY:y",
      "dx:offset",
      "dy:offset",
      "durationMs",
      "holdMs",
    ],
  ],
  type: [
    ["browser", "text"],
    ["element", "clear", "submit"],
  ],
  key: [["browser", "key"], ["modifiers"]],
  scroll: [["browser"], ["direction", "amount", "element", "x", "y", "to:edge"]],
  select: [["browser", "element", "option"], []],
  upload: [
    ["browser", "paths"],
    ["element", "x", "y"],
  ],
  wait: [["browser"], ["text:waitText", "element", "gone", "timeoutMs"]],
  dialog: [["browser", "accept"], ["text:answer"]],
  back: [["browser"], []],
  forward: [["browser"], []],
  reload: [["browser"], []],
  request_takeover: [["browser"], ["reason"]],
};
const split = (entry) => {
  const [name, field = name] = entry.split(":");
  return { name, field };
};

/** `{ required: [name], optional: [name] }` of every action, by the tool's names. */
export const actionFields = Object.freeze(
  Object.fromEntries(
    BROWSER_ACTIONS.map((action) => {
      const [required, optional] = takes[action];
      const names = (list) => list.map((entry) => split(entry).name);
      return [
        action,
        Object.freeze({ required: names(required), optional: names(optional) }),
      ];
    }),
  ),
);

/**
 * The zod shape of `action`'s arguments. `describe` (`{ name: text }`) adds what a
 * caller reads about a field, in its own words.
 */
export function actionShape(action, describe = {}) {
  const [required, optional] = takes[action];
  const field = (entry) => {
    const { name, field: source } = split(entry);
    const schema = browserFields[source];
    return [name, describe[name] ? schema.describe(describe[name]) : schema];
  };
  return {
    ...Object.fromEntries(required.map(field)),
    ...Object.fromEntries(
      optional.map((entry) => {
        const [name, schema] = field(entry);
        return [name, schema.optional()];
      }),
    ),
  };
}

/** The strict schema of every action's arguments. */
export const actionSchemas = Object.freeze(
  Object.fromEntries(
    BROWSER_ACTIONS.map((action) => [action, z.strictObject(actionShape(action))]),
  ),
);

/** Actions that only read. */
export const readOnlyActions = Object.freeze([
  "list",
  "tabs",
  "snapshot",
  "text",
  "screenshot",
  "wait",
]);
/** Actions that close something or hand files to a page. */
export const destructiveActions = Object.freeze(["tab_close", "upload"]);
