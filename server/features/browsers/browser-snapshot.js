/*
 * The snapshot of a page in a session browser: its accessibility tree
 * (`Accessibility.getFullAXTree`) as a short numbered list a coding session can read
 * and act on by number, bounded like a device's UI overview (OVERVIEW_LIMITS,
 * devices/ui-overview.js).
 *
 * Kept is every node that says something (a name or a value) or that can be acted
 * on (focusable, or of a role one clicks); ignored nodes, bare containers, inline
 * text boxes, a text that only repeats its parent's name and nodes without a DOM node
 * are dropped. The tree is walked from its root in document order.
 *
 * One call lists at most `entries` elements and `bytes`. The rest is read in parts:
 * `offset` skips that many elements and the numbers stay absolute (with offset 150 the
 * first line is 151). `within` (a DOM node of the tree) lists only that element and
 * what it contains, numbered from 1 with the element itself as 1; it stays number 1 in
 * every part, so that the next part can name it.
 *
 * Everything in the tree is what the page says, so every name and value is one line
 * of bounded length, quoted as JSON. A password field (the `password` property, which
 * browser-page-actions.js adds from the field's DOM type) shows no value.
 */
export const SNAPSHOT_LIMITS = Object.freeze({ entries: 150, bytes: 16000, text: 120 });

// Roles one acts on even without a name or focus.
export const actionable = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);
const dropped = new Set(["InlineTextBox", "LineBreak", "RootWebArea", "WebArea"]);
// Fields whose text shows as their value; the text nodes inside them are left out.
const fields = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const FLAGS = ["focused", "checked", "disabled", "expanded", "selected", "required"];

export function line(value, max) {
  const flat = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
const text = (field) =>
  field && (typeof field.value === "string" || typeof field.value === "number")
    ? String(field.value)
    : "";
function properties(node) {
  const found = {};
  for (const entry of Array.isArray(node.properties) ? node.properties : [])
    if (entry && typeof entry.name === "string") found[entry.name] = entry.value?.value;
  return found;
}
const yes = (value) => value === true || value === "true";

// The nodes in document order: a walk from every root, then any node it missed.
function ordered(nodes) {
  const list = Array.isArray(nodes) ? nodes.filter((n) => n && n.nodeId != null) : [];
  const byId = new Map(list.map((node) => [String(node.nodeId), node]));
  const parents = new Map();
  for (const node of list)
    for (const child of Array.isArray(node.childIds) ? node.childIds : [])
      if (!parents.has(String(child))) parents.set(String(child), node);
  const seen = new Set();
  const result = [];
  const walk = (start) => {
    const stack = [start];
    while (stack.length) {
      const node = stack.pop();
      const id = String(node.nodeId);
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(node);
      const children = (Array.isArray(node.childIds) ? node.childIds : [])
        .map((child) => byId.get(String(child)))
        .filter(Boolean);
      for (let at = children.length - 1; at >= 0; at--) stack.push(children[at]);
    }
  };
  for (const node of list) if (!parents.has(String(node.nodeId))) walk(node);
  for (const node of list) walk(node);
  return { result, parents, byId };
}

// `start` and what it contains, in document order.
function subtree(start, byId) {
  const seen = new Set();
  const result = [];
  const stack = [start];
  while (stack.length) {
    const node = stack.pop();
    const id = String(node.nodeId);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(node);
    const children = (Array.isArray(node.childIds) ? node.childIds : [])
      .map((child) => byId.get(String(child)))
      .filter(Boolean);
    for (let at = children.length - 1; at >= 0; at--) stack.push(children[at]);
  }
  return result;
}

// Whether a field (fields) holds `node`, a few levels up at most.
function insideField(node, parents) {
  let current = parents.get(String(node.nodeId));
  for (let depth = 0; current && depth < 8; depth++) {
    if (fields.has(text(current.role))) return true;
    current = parents.get(String(current.nodeId));
  }
  return false;
}

/**
 * The snapshot of `axNodes` (the nodes of `Accessibility.getFullAXTree`):
 *
 * - `elements`: the lines, one per element, `<n> <role> "<name>" [value="…"] <flags>`
 *   with flags of `focused checked disabled expanded selected required password`
 * - `targets`: `[{ n, backendNodeId }]` of the listed elements (and of `within`, as 1)
 * - `url` (from `page`) and `title` (`page.title`, else the root's name), `total`
 *   elements found, `shown`, `offset` when one was given, and `truncated` with a
 *   `note` that names the range and the offset of the next part when the list was cut
 *
 * `part`: `{ offset, within }`. Null when `within` is not a node of the tree.
 */
export function snapshotOf(axNodes, given = SNAPSHOT_LIMITS, page = {}, part = {}) {
  const limits = { ...SNAPSHOT_LIMITS, ...given };
  const offset = Number.isInteger(part.offset) && part.offset > 0 ? part.offset : 0;
  const { result, parents, byId } = ordered(axNodes);
  const root = result.find((node) => node.role?.value === "RootWebArea");
  let walked = result;
  let top = null;
  if (part.within !== undefined) {
    top = result.find((node) => !node.ignored && node.backendDOMNodeId === part.within);
    if (!top) return null;
    walked = subtree(top, byId);
  }
  const lines = [];
  const targets = [];
  let total = 0,
    size = 0,
    truncated = false;
  for (const node of walked) {
    const role = text(node.role);
    if (node.ignored || !Number.isInteger(node.backendDOMNodeId)) continue;
    if (node !== top && dropped.has(role)) continue;
    const props = properties(node);
    const name = line(text(node.name), limits.text);
    const password = yes(props.password);
    const value = password ? "" : line(text(node.value), limits.text);
    if (node !== top) {
      if (role === "StaticText") {
        const parent = parents.get(String(node.nodeId));
        if (!name || line(text(parent?.name), limits.text) === name) continue;
        if (insideField(node, parents)) continue;
      }
      if (!name && !value && !yes(props.focusable) && !actionable.has(role)) continue;
    }
    total++;
    const n = total;
    // The element a part is of stays reachable as number 1 in every part.
    if (node === top && offset > 0)
      targets.push({ n, backendNodeId: node.backendDOMNodeId });
    if (n <= offset || truncated) continue;
    const entry = [
      `${n} ${line(role, 40) || "generic"}`,
      name && JSON.stringify(name),
      value && value !== name && `value=${JSON.stringify(value)}`,
      ...FLAGS.filter((flag) => yes(props[flag])),
      password && "password",
    ]
      .filter(Boolean)
      .join(" ");
    const bytes = Buffer.byteLength(entry) + 1;
    if (lines.length >= limits.entries || size + bytes > limits.bytes) {
      truncated = true;
      continue;
    }
    size += bytes;
    lines.push(entry);
    targets.push({ n, backendNodeId: node.backendDOMNodeId });
  }
  const last = offset + lines.length;
  const inside = top ? " inside that element" : "";
  const next = top ? `element 1 and offset ${last}` : `offset ${last}`;
  const note = truncated
    ? `Showing elements ${offset + 1} to ${last} of ${total}${inside}. Call browser_snapshot with ${next} for the next part.`
    : offset >= total && offset > 0
      ? `There are only ${total} elements${inside}; nothing is at offset ${offset}.`
      : "";
  return {
    url: typeof page.url === "string" ? page.url : "",
    title: line(page.title ?? text(root?.name), limits.text),
    elements: lines.join("\n"),
    targets,
    shown: lines.length,
    total,
    ...(offset > 0 && { offset }),
    truncated,
    ...(note && { note }),
  };
}
