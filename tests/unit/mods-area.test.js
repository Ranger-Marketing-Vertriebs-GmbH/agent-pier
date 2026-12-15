import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ModArea, { AreaBoundary, areaItems } from "../../web/lib/mods/ModArea.js";
import { createRegistry } from "../../web/lib/mods/registry.js";

const tag = (text) => (props) =>
  h(
    "b",
    null,
    `${text}:${props.session ? `${props.session.id}/${props.session.cli}` : "none"}`,
  );
const area = (component, cli = null, name = "session.header") => ({
  area: name,
  component,
  cli,
});
const render = (registry, props) =>
  renderToStaticMarkup(h(ModArea, { name: "session.header", registry, ...props }));
const codex = { id: "s1", tool: "codex", cwd: "/x", name: "private" };

test("an area nobody contributes to renders an empty string", () => {
  assert.equal(render(createRegistry(), { session: codex }), "");
});

test("contributions render in the owner's order and get only id and cli", () => {
  const registry = createRegistry();
  registry.add("area", "b-mod", area(tag("b")));
  registry.add("area", "a-mod", area(tag("a")));
  registry.add("area", "a-mod", area(tag("other"), null, "sidebar"));
  registry.setOrder(["a-mod", "b-mod"]);
  assert.equal(
    render(registry, { session: codex }),
    "<b>a:s1/codex</b><b>b:s1/codex</b>",
  );
});

test("a contribution that throws renders nothing and is recorded once; a new component resets it", () => {
  // Server rendering has no error boundaries, so the boundary's lifecycle is driven by hand.
  const registry = createRegistry();
  const Broken = () => null;
  const props = { component: Broken, modId: "bad-mod", area: "session.header", registry };
  const boundary = new AreaBoundary({ ...props, children: "child" });
  assert.equal(boundary.render(), "child");
  boundary.state = {
    ...boundary.state,
    ...AreaBoundary.getDerivedStateFromError(new Error("boom")),
  };
  boundary.componentDidCatch(new Error("boom"));
  assert.equal(boundary.render(), null);
  const failures = registry.failures();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].modId, "bad-mod");
  assert.equal(failures[0].where, "area session.header");
  assert.equal(failures[0].message, "boom");
  assert.equal(AreaBoundary.getDerivedStateFromProps(props, boundary.state), null);
  assert.deepEqual(
    AreaBoundary.getDerivedStateFromProps(
      { ...props, component: () => null },
      boundary.state,
    ).failed,
    false,
  );
});

test("a cli condition limits a contribution to sessions of that CLI", () => {
  const registry = createRegistry();
  registry.add("area", "a-mod", area(tag("only"), ["codex"]));
  registry.add("area", "b-mod", area(tag("all")));
  assert.equal(
    render(registry, { session: codex }),
    "<b>only:s1/codex</b><b>all:s1/codex</b>",
  );
  assert.equal(
    render(registry, { session: { id: "s2", tool: "claude" } }),
    "<b>all:s2/claude</b>",
  );
  assert.equal(render(registry, { session: null }), "<b>all:none</b>");
  assert.equal(render(registry, {}), "<b>all:none</b>");
});

test("areaItems keeps what renders for the session; settings has no session", () => {
  const registry = createRegistry();
  registry.add("area", "a-mod", area(tag("a"), ["codex"], "settings"));
  const items = registry.list("area");
  assert.equal(areaItems(items, "settings").length, 0);
  assert.equal(areaItems(items, "settings", codex).length, 1);
  registry.add("area", "b-mod", area(tag("b"), null, "settings"));
  assert.equal(areaItems(registry.list("area"), "settings").length, 1);
});

test("a boundary records a repeated crash of the same component once", () => {
  const registry = createRegistry();
  const props = { component: () => null, modId: "m", area: "sidebar", registry };
  const boundary = new AreaBoundary(props);
  boundary.componentDidCatch(new Error("a"));
  boundary.componentDidCatch(new Error("a"));
  assert.equal(registry.failures().length, 1);
  boundary.props = { ...props, component: () => null };
  boundary.componentDidCatch(new Error("b"));
  assert.equal(registry.failures().length, 2);
});
