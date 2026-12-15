// Design tokens set by mods (api.tokens.set): CSS custom properties of base.css written
// on the document root. The later mod in the owner's order wins; a token no mod sets
// any more is removed, so disabling a mod restores the stylesheet's value.
import { tokenNames } from "./token-names.js";

// keyboard-inset.js owns these on the same element.
const HOST_OWNED = new Set([
  "--keyboard-inset",
  "--visual-viewport-top",
  "--visual-viewport-height",
]);
const KNOWN = new Set(tokenNames);
const MAX_VALUE = 200;
const UNSAFE = /[;{}\\]|url\(|image-set\(/i;

/** Throws a TypeError naming `call` and the token when a name or value is refused. */
export function checkTokens(call, values) {
  for (const [name, value] of Object.entries(values)) {
    if (HOST_OWNED.has(name) || !KNOWN.has(name))
      throw new TypeError(`${call}: ${name} is not a design token mods may set`);
    if (typeof value !== "string")
      throw new TypeError(`${call}: ${name} must be a string`);
    if (value.length > MAX_VALUE)
      throw new TypeError(`${call}: ${name} is longer than ${MAX_VALUE} characters`);
    if (UNSAFE.test(value))
      throw new TypeError(
        `${call}: ${name} must not contain ";", "{", "}", "\\", "url(" or "image-set("`,
      );
  }
}

const applied = new WeakMap();

/** Writes the registered token items (in owner order) on `root`, removing stale ones. */
export function applyTokens(items, root) {
  const next = new Map();
  for (const item of items)
    for (const [name, value] of Object.entries(item.values)) next.set(name, value);
  for (const name of applied.get(root) ?? [])
    if (!next.has(name)) root.style.removeProperty(name);
  for (const [name, value] of next) root.style.setProperty(name, value);
  applied.set(root, new Set(next.keys()));
}
