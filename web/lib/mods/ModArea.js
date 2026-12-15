import React, { createElement, Fragment } from "react";

// No JSX here: the unit tests load this file in plain Node.
import { recordOnce } from "./record-once.js";
import { modRegistry, useModItems } from "./registry.js";

// Catches what one contribution throws while rendering, records it as that mod's web
// failure (once per mount) and renders its `fallback` (nothing by default) instead; its
// neighbours keep rendering. `where` names the failure; without it, `area <area>`. A
// new component (the mod was updated) clears the failure and renders again.
export class AreaBoundary extends React.Component {
  state = { failed: false, component: this.props.component };

  static getDerivedStateFromProps(props, state) {
    return props.component === state.component
      ? null
      : { failed: false, component: props.component };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    recordOnce(
      this,
      this.props.registry ?? modRegistry,
      this.props.modId,
      this.props.where ?? `area ${this.props.area}`,
      error,
    );
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}

/** The contributions of `items` to area `name` that render for `session` (or none). */
export function areaItems(items, name, session = null) {
  return items.filter(
    (item) =>
      item.area === name &&
      (!item.cli || (session != null && item.cli.includes(session.tool))),
  );
}

/**
 * What mods add to one named area of the owner's app: `session.header`,
 * `composer.toolbar`, `sidebar` or `settings`. Renders nothing while no mod contributes
 * and adds no wrapper, so the contributions sit directly in the surrounding row.
 * A contribution gets `{ session: { id, cli } | null }` and nothing else; one with a
 * `cli` condition renders only for a session of that CLI, never without a session.
 */
export default function ModArea({ name, session = null, registry = modRegistry }) {
  const items = useModItems("area", registry);
  const own = areaItems(items, name, session);
  if (!own.length) return null;
  const given = session ? { id: session.id, cli: session.tool } : null;
  return createElement(
    Fragment,
    null,
    own.map((item, index) =>
      createElement(
        AreaBoundary,
        {
          key: `${item.modId}:${index}`,
          component: item.component,
          modId: item.modId,
          area: name,
          registry,
        },
        createElement(item.component, { session: given }),
      ),
    ),
  );
}
