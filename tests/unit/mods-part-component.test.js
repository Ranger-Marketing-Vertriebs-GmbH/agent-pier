import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Part, { partElement } from "../../web/lib/mods/Part.js";
import { AreaBoundary } from "../../web/lib/mods/ModArea.js";
import { createRegistry } from "../../web/lib/mods/registry.js";

const codex = { id: "s1", tool: "codex" };
const base = () => h("i", null, "default");
const render = (registry, props = {}) =>
  renderToStaticMarkup(
    h(
      Part,
      {
        id: "chat.composer",
        session: codex,
        contract: { a: 1, b: 2 },
        registry,
        ...props,
      },
      base(),
    ),
  );
const add = (registry, modId, mode, component, extra = {}) =>
  registry.add("part", modId, {
    part: "chat.composer",
    mode,
    version: 1,
    component,
    cli: null,
    ...extra,
  });

test("without an override the default renders as is", () => {
  assert.equal(render(createRegistry()), "<i>default</i>");
  const children = base();
  const registry = createRegistry();
  assert.equal(
    partElement(registry.list("part"), "chat.composer", codex, {}, children, registry),
    children,
  );
});

test("a replacement renders instead of the default and gets exactly the contract", () => {
  const registry = createRegistry();
  add(registry, "m", "replace", (props) => h("b", null, Object.keys(props).join(",")));
  assert.equal(render(registry), "<b>a,b</b>");
});

test("wrappers nest in owner order, the first innermost", () => {
  const registry = createRegistry();
  const wrap = (name) => (props) =>
    h(
      "span",
      { "data-w": name, "data-keys": Object.keys(props).join(",") },
      props.children,
    );
  add(registry, "b-mod", "wrap", wrap("b"));
  add(registry, "a-mod", "wrap", wrap("a"));
  registry.setOrder(["a-mod", "b-mod"]);
  assert.equal(
    render(registry),
    '<span data-w="b" data-keys="a,b,children"><span data-w="a" data-keys="a,b,children"><i>default</i></span></span>',
  );
});

test("a skipped version never renders", () => {
  const registry = createRegistry();
  add(registry, "m", "replace", () => h("b", null, "x"), { version: 2 });
  assert.equal(render(registry), "<i>default</i>");
});

test("a cli condition limits an override", () => {
  const registry = createRegistry();
  add(registry, "m", "replace", () => h("b", null, "x"), { cli: ["claude"] });
  assert.equal(render(registry), "<i>default</i>");
});

test("a replacement and a wrapper that throw fall back to what they covered", () => {
  const registry = createRegistry();
  const Bad = () => null;
  const Wrap = () => null;
  add(registry, "r-mod", "replace", Bad);
  add(registry, "w-mod", "wrap", Wrap);
  const children = base();
  const tree = partElement(
    registry.list("part"),
    "chat.composer",
    codex,
    {},
    children,
    registry,
  );
  assert.equal(tree.type, AreaBoundary);
  assert.equal(tree.props.component, Wrap);
  assert.equal(tree.props.where, "part chat.composer");
  const replaced = tree.props.fallback;
  assert.equal(replaced.type, AreaBoundary);
  assert.equal(replaced.props.component, Bad);
  assert.equal(replaced.props.fallback, children);
  // Drive the replacement's boundary by hand: it shows the default and records once.
  const boundary = new AreaBoundary({ ...replaced.props, children: "x" });
  boundary.state = { ...boundary.state, ...AreaBoundary.getDerivedStateFromError() };
  boundary.componentDidCatch(new Error("boom"));
  assert.equal(boundary.render(), children);
  const failures = registry.failures();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].modId, "r-mod");
  assert.equal(failures[0].where, "part chat.composer");
});

// No DOM is installed here, so React cannot mount a throwing override. These tests drive
// the boundary's own static and instance methods and read the tree Part builds; the real
// render with a throwing override is proven by the browser spec.
const partProps = (registry, component, modId = "m") => ({
  component,
  modId,
  where: "part chat.composer",
  registry,
});

test("the boundary resets on a new component, not on a new fallback", () => {
  const registry = createRegistry();
  const A = () => null;
  const props = partProps(registry, A);
  const boundary = new AreaBoundary(props);
  assert.deepEqual(AreaBoundary.getDerivedStateFromError(new Error("x")), {
    failed: true,
  });
  boundary.state = { ...boundary.state, failed: true };
  assert.equal(AreaBoundary.getDerivedStateFromProps(props, boundary.state), null);
  assert.equal(
    AreaBoundary.getDerivedStateFromProps(
      { ...props, fallback: h("u", null, "other") },
      boundary.state,
    ),
    null,
  );
  const B = () => null;
  assert.deepEqual(
    AreaBoundary.getDerivedStateFromProps({ ...props, component: B }, boundary.state),
    { failed: false, component: B },
  );
});

test("a failure records once per mounted component and again after a reset", () => {
  const registry = createRegistry();
  const A = () => null;
  const boundary = new AreaBoundary(partProps(registry, A, "r-mod"));
  boundary.componentDidCatch(new Error("one"));
  boundary.componentDidCatch(new Error("one"));
  assert.equal(registry.failures().length, 1);
  const B = () => null;
  boundary.props = partProps(registry, B, "r-mod");
  boundary.state = {
    ...boundary.state,
    ...AreaBoundary.getDerivedStateFromProps(boundary.props, boundary.state),
  };
  assert.equal(boundary.state.failed, false);
  boundary.componentDidCatch(new Error("two"));
  const failures = registry.failures();
  assert.equal(failures.length, 2);
  for (const failure of failures) {
    assert.equal(failure.modId, "r-mod");
    assert.equal(failure.where, "part chat.composer");
  }
});

test("each wrapper's fallback is what it covers, by identity", () => {
  const registry = createRegistry();
  const WrapA = () => null;
  const WrapB = () => null;
  add(registry, "a-mod", "wrap", WrapA);
  add(registry, "b-mod", "wrap", WrapB);
  registry.setOrder(["a-mod", "b-mod"]);
  const children = base();
  const outer = partElement(
    registry.list("part"),
    "chat.composer",
    codex,
    {},
    children,
    registry,
  );
  assert.equal(outer.props.component, WrapB);
  const inner = outer.props.fallback;
  assert.equal(inner.props.component, WrapA);
  assert.equal(inner.props.fallback, children);
  assert.equal(outer.props.children.props.children, inner);
});

test("the replacement's fallback is the default children by identity", () => {
  const registry = createRegistry();
  const Rep = () => null;
  add(registry, "r-mod", "replace", Rep);
  const children = base();
  const tree = partElement(
    registry.list("part"),
    "chat.composer",
    codex,
    {},
    children,
    registry,
  );
  assert.equal(tree.props.component, Rep);
  assert.equal(tree.props.fallback, children);
});

test("a skipped override puts the notice above the default, nothing else changes", () => {
  const registry = createRegistry();
  const Notice = ({ mods, part }) =>
    h("u", null, `${part}:${mods.map((mod) => mod.modName).join("|")}`);
  const options = { notice: Notice };
  assert.equal(render(registry, options), "<i>default</i>");
  add(registry, "a", "replace", () => null, { version: 2, modName: "A" });
  add(registry, "a", "wrap", () => null, { version: 2, modName: "A" });
  add(registry, "b", "replace", () => null, {
    version: 2,
    cli: ["claude"],
    modName: "B",
  });
  add(registry, "c", "replace", () => null, { version: 2, cli: ["codex"], modName: "C" });
  assert.equal(render(registry, options), "<u>chat.composer:A|C</u><i>default</i>");
  assert.equal(render(registry), "<i>default</i>");
  // The notice also sits above a replacement that applies.
  add(registry, "d", "replace", () => h("b", null, "x"));
  assert.equal(render(registry, options), "<u>chat.composer:A|C</u><b>x</b>");
});
