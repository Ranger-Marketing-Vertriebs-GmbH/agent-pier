/*
 * The text a page shows, read across its web components. `innerText` stops at a
 * shadow root: a page built from custom elements shows text that `innerText` does
 * not have. `FLAT` is the source of a function that runs in the page (AgentPier's
 * own, no caller's code) and answers helpers that read the tree as it is shown:
 *
 * - an element with an open shadow root shows that root's content, not its own
 *   children;
 * - a slot shows the nodes assigned to it (the light DOM of its host), or its own
 *   children when none is assigned: light DOM appears where its slot is, and once;
 *   light DOM that no slot takes is not shown;
 * - a closed shadow root cannot be read from the page and stays out.
 *
 * `FLAT(bounds)` answers `{ kids, textOf, partial }`:
 * - `kids(node)`: the child nodes of `node` as shown.
 * - `textOf(element)`: its rendered text. An element without a shadow root or slot
 *   inside it answers its `innerText`, exactly as before. Otherwise the text is put
 *   together along the shown tree: text nodes with their whitespace as one space, a
 *   line break around every block, nothing of what is not displayed or not visible,
 *   and `innerText` for every part without components in it.
 * - `partial()`: whether a bound was reached, so that some component's content is
 *   missing from a text: more than `bounds.hosts` shadow roots, or roots nested
 *   deeper than `bounds.depth`.
 */
export const FLAT_LIMITS = Object.freeze({ hosts: 5000, depth: 40 });

export const FLAT = `(function (bounds) {
  // Elements that hold a shadow root or a slot somewhere inside them, per tree read.
  const mixed = new WeakSet();
  const read = new WeakSet();
  let hosts = 0, cut = false;
  const scan = (root) => {
    if (!root || read.has(root)) return;
    read.add(root);
    const shadow = root.nodeType === 11;
    for (const element of root.querySelectorAll("*")) {
      if (!element.shadowRoot && !(shadow && element.localName === "slot")) continue;
      for (let up = element.parentElement; up && !mixed.has(up); up = up.parentElement) mixed.add(up);
    }
  };
  const slot = (node) => node.localName === "slot" && node.getRootNode().nodeType === 11;
  const plain = (element) => {
    scan(element.getRootNode());
    return !element.shadowRoot && !mixed.has(element) && !slot(element);
  };
  const kids = (node) => {
    if (node.nodeType !== 1) return node.childNodes;
    if (node.shadowRoot) return node.shadowRoot.childNodes;
    if (slot(node)) {
      const assigned = node.assignedNodes({ flatten: true });
      if (assigned.length) return assigned;
    }
    return node.childNodes;
  };
  const skipped = new Set(["script", "style", "template", "noscript", "head", "title"]);
  const displayed = (element) =>
    typeof element.checkVisibility !== "function" || element.checkVisibility();
  const build = (node, out, depth, visible) => {
    if (node.nodeType === 3) {
      if (visible) out.push(node.data.replace(/\\s+/g, " "));
      return;
    }
    if (node.nodeType !== 1 || skipped.has(node.localName)) return;
    if (node.localName === "br") return void out.push("\\n");
    // A slot has no box of its own; what it shows is judged by itself.
    // Nor has an element with display: contents: its content is shown in its place.
    const own = slot(node) ? null : getComputedStyle(node);
    const boxless = !own || own.display === "contents";
    if (!boxless && !displayed(node)) return;
    if (own && own.display === "none") return;
    const style = boxless ? null : own;
    const block = !!style && !/^(inline|contents|ruby)/.test(style.display);
    const seen = style ? style.visibility === "visible" : visible;
    if (block) out.push("\\n");
    if (plain(node)) {
      if (seen) out.push(typeof node.innerText === "string" ? node.innerText : "");
    } else if (node.shadowRoot && (++hosts > bounds.hosts || depth >= bounds.depth)) cut = true;
    else {
      if (node.shadowRoot) scan(node.shadowRoot);
      for (const child of kids(node)) build(child, out, depth + 1, seen);
    }
    if (block) out.push("\\n");
  };
  const textOf = (element) => {
    if (!element || element.nodeType !== 1) return "";
    if (plain(element))
      return typeof element.innerText === "string" ? element.innerText : (element.textContent ?? "");
    const out = [];
    build(element, out, 0, true);
    return out
      .join("")
      .replace(/[ \\t]*\\n[ \\t]*/g, "\\n")
      .replace(/\\n{3,}/g, "\\n\\n")
      .replace(/[ \\t]{2,}/g, " ")
      .trim();
  };
  return { kids, textOf, partial: () => cut };
})`;
