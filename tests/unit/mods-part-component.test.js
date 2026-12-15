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
