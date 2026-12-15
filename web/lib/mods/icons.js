// Icon replacements by mods (api.icons.replace): only names Icon.jsx draws, the later
// mod in the owner's order wins. Icon subscribes through `subscribeIcons`, whose
// snapshot `iconsVersion` changes only when the replacements change.
import { iconPaths } from "../../components/icon-paths.js";

const MAX_PATH = 4000;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9 ,.+\-eE]+$/;
const listeners = new Set();
let replacements = new Map();
let version = 0;

/** Throws a TypeError naming `call` and the icon when a replacement is refused. */
export function checkIcon(call, name, pathData) {
  if (typeof name !== "string" || !Object.hasOwn(iconPaths, name))
    throw new TypeError(`${call}: ${name} is not an icon name`);
  if (typeof pathData !== "string" || !pathData)
    throw new TypeError(`${call}: ${name} needs SVG path data`);
  if (pathData.length > MAX_PATH)
    throw new TypeError(
      `${call}: ${name} path data is longer than ${MAX_PATH} characters`,
    );
  if (!PATH_DATA.test(pathData))
    throw new TypeError(
      `${call}: ${name} path data may only hold path commands and numbers`,
    );
}

/** A mod's replacement for `name`, else `fallback` (the built-in path). */
export function iconPath(name, fallback) {
  return replacements.get(name) ?? fallback;
}

/** Applies the registered icon items (owner order); notifies only on a change. */
export function applyIcons(items) {
  const next = new Map(items.map((item) => [item.name, item.pathData]));
  const same =
    next.size === replacements.size &&
    [...next].every(([name, data]) => replacements.get(name) === data);
  if (same) return;
  replacements = next;
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeIcons(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function iconsVersion() {
  return version;
}
