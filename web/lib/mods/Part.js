import { createElement, Fragment } from "react";

// No JSX here: the unit tests load this file in plain Node.
import { AreaBoundary } from "./ModArea.js";
import { resolvePart, skippedMods } from "./parts.js";
import { modRegistry, useModItems } from "./registry.js";

/**
 * The tree for part `id`: the winning replacement instead of `children` (the host's
 * default rendering), then each applying wrapper around that, the first innermost. Every
 * override sits in a boundary that falls back to what it covered. With nothing applying
 * it is `children` itself.
 */
export function partElement(items, id, session, contract, children, registry) {
  const { replace, wraps } = resolvePart(items, id, session);
  const boundary = (item, fallback, content, key) =>
    createElement(
      AreaBoundary,
      {
        key,
        component: item.component,
        modId: item.modId,
        where: `part ${id}`,
        fallback,
        registry,
      },
      content,
    );
  let inner = children;
  if (replace) {
    inner = boundary(
      replace,
      children,
      createElement(replace.component, contract),
      `replace:${replace.modId}`,
    );
  }
  wraps.forEach((wrap, index) => {
    inner = boundary(
      wrap,
      inner,
      createElement(wrap.component, contract, inner),
      `wrap:${wrap.modId}:${index}`,
    );
  });
  return inner;
}

/**
 * A part of the owner's app that mods may replace or wrap. `children` is the default
 * rendering, `contract` the part's props (an override gets exactly these, a wrapper also
 * `children`). Without an applying override this is `children`, with no extra element.
 * `notice` is a component the host passes; it gets `{ mods, part }` and renders above
 * the part for the mods that have an override written for another version of it.
 */
export default function Part({
  id,
  session = null,
  contract,
  children,
  notice = null,
  registry = modRegistry,
}) {
  const items = useModItems("part", registry);
  const element = partElement(items, id, session, contract, children, registry);
  const mods = notice ? skippedMods(items, id, session) : [];
  if (!mods.length) return element;
  return createElement(
    Fragment,
    null,
    createElement(notice, { mods, part: id }),
    element,
  );
}
