import { SNAPSHOT_LIMITS, actionable, line } from "./browser-snapshot.js";

/*
 * What a click at a point lands on, in the words of a snapshot: the role and name of
 * the element there (`button "Publish"`), so that a caller sees when that is not what
 * they meant: a banner over the button, the page behind a dialog, a frame.
 *
 * The topmost node at the point (`DOM.getNodeForLocation`) is looked up in the
 * accessibility tree with what is around it. Named is the nearest element one acts on
 * (a button, a link, a field) that holds the point, else the nearest element the tree
 * knows. The name is what the page says: one line of bounded length, quoted as JSON.
 * Never a value, so nothing a field holds.
 */
const levels = 12;
const text = (field) => (typeof field?.value === "string" ? field.value : "");

const worded = (node) => {
  const role = text(node.role);
  if (role === "RootWebArea" || role === "WebArea") return "the page itself";
  const name = line(text(node.name), SNAPSHOT_LIMITS.text);
  return [line(role, 40) || "generic", name && JSON.stringify(name)]
    .filter(Boolean)
    .join(" ");
};

// The tree's nodes of DOM node `backendNodeId` and around it, from it upwards.
async function chainOf(page, backendNodeId) {
  const { nodes } = await page.send("Accessibility.getPartialAXTree", {
    backendNodeId,
    fetchRelatives: true,
  });
  const list = Array.isArray(nodes) ? nodes : [];
  const byId = new Map(list.map((node) => [String(node.nodeId), node]));
  const parents = new Map();
  for (const node of list)
    for (const child of Array.isArray(node.childIds) ? node.childIds : [])
      if (!parents.has(String(child))) parents.set(String(child), node);
  const chain = [];
  let node = list.find((entry) => entry.backendDOMNodeId === backendNodeId);
  for (let depth = 0; node && depth < 64; depth++) {
    chain.push(node);
    node =
      (node.parentId !== undefined && byId.get(String(node.parentId))) ||
      parents.get(String(node.nodeId));
    if (chain.includes(node)) break;
  }
  return chain;
}

/** The role and name of DOM node `backendNodeId` itself, or null when it has none. */
export async function describedNode(page, backendNodeId) {
  try {
    const chain = await chainOf(page, backendNodeId);
    const own = chain.find((node) => !node.ignored);
    return own ? worded(own) : null;
  } catch {
    return null;
  }
}

/**
 * What lies at `point` (viewport CSS pixels) of `page`: `{ text, nodes }` with the
 * words for it and the DOM nodes (backendNodeId) that hold the point, innermost
 * first; null when it cannot be told.
 */
export async function hitAt(page, point) {
  try {
    // Chromium takes this place in the document's coordinates, not the viewport's.
    const metrics = await page.send("Page.getLayoutMetrics");
    const scrolled = metrics?.cssLayoutViewport ?? {};
    const found = await page.send("DOM.getNodeForLocation", {
      x: Math.round(point.x + (scrolled.pageX ?? 0)),
      y: Math.round(point.y + (scrolled.pageY ?? 0)),
      includeUserAgentShadowDOM: false,
    });
    if (!Number.isInteger(found?.backendNodeId)) return null;
    const chain = await chainOf(page, found.backendNodeId);
    const known = chain.filter((node) => !node.ignored);
    if (!known.length) return null;
    const acted = known.slice(0, levels).find((node) => actionable.has(text(node.role)));
    return {
      text: worded(acted ?? known[0]),
      nodes: chain.map((node) => node.backendDOMNodeId).filter(Number.isInteger),
    };
  } catch {
    return null;
  }
}
