import { onDocument, onElement, pageSilent, pause, refusal } from "./browser-page.js";
import { WAIT_LIMITS } from "./browser-tool-schemas.js";

/*
 * `wait`: waits, at most `timeoutMs`, and answers what it saw.
 *
 * Without `text` it waits until the page has settled: its document has loaded
 * (`loaded`) and no request of the tab has started or ended for `quietMs` (500 ms),
 * counted from the tab's Network events (browser-requests.js). A document counts as
 * complete long before a page has fetched what it shows, so the document alone says
 * little. The answer is `{ settled, loaded, quietMs, pendingRequests }`, with
 * `ignoredRequests` for what runs without counting: streams, and requests older than
 * `longMs` (10 s), so that long polling does not keep a page from ever settling. It
 * looks for at least `dwellMs` first: what the call before set off has to show up.
 *
 * With `text` it waits until the page shows that text, or with `gone` until it no
 * longer does: `{ found, inViewport, snippet }`. Found is text that is rendered and
 * can be seen: not text for screen readers only, transparent text, text clipped away
 * or lying off the page. `covered: true` says that something else lies over it, and
 * `hidden: true` (with `found: false`) that the page holds the text without showing
 * it, and `unjudged: true` that the page holds it but is too large to tell whether it
 * shows it. Both sides are compared with runs of whitespace as one space and without regard
 * to case. `element` looks inside one element only.
 *
 * Both carry `uploads` after an upload in the tab (browser-page-actions.js).
 *
 * The function below runs in the page. It is AgentPier's own and takes its arguments
 * as values; no caller's code ever runs there.
 */
export const WAIT_RULES = Object.freeze({
  quietMs: 500,
  dwellMs: 250,
  longMs: 10000,
  everyMs: 100,
  textEveryMs: 200,
  snippet: 160,
  // How far a page is walked for a text: text nodes, elements, and places judged.
  locate: Object.freeze({ nodes: 50000, elements: 5000, matches: 20 }),
});

// Where `this` (a document, an element, a text node) shows the text `wanted`.
//
// The text is looked for in the text nodes first, which places it exactly however
// long the page is, then, for text that runs across elements, in the innermost
// elements that hold it. Both walks are bounded; when a bound is reached before the
// text was placed, the answer is `unjudged`, never a guess from a larger box.
//
// Seen is what is painted: the text's own rectangles, cut by the boxes that clip it.
// A box clips only what it contains: absolutely or fixed positioned content belongs to
// its containing block, not to the boxes in between (a menu or popover inside a
// clipping box is painted). Where the page's topmost element at the text's place is
// the text's own, it is seen whatever the boxes say.
const LOCATE = `function (wanted, around, bounds) {
  const flat = (value) => String(value ?? "").replace(/\\s+/g, " ").trim();
  const needle = flat(wanted).toLowerCase();
  const doc = this.nodeType === 9 ? this : this.ownerDocument;
  const view = doc.defaultView;
  const root = this.nodeType === 9 ? this.body : this.nodeType === 1 ? this : this.parentElement;
  if (!root || !needle) return { found: false };
  const textOf = (element) =>
    flat(typeof element.innerText === "string" ? element.innerText : element.textContent);
  const has = (element) => textOf(element).toLowerCase().includes(needle);
  // How often the page's text holds it.
  const all = textOf(root).toLowerCase();
  let times = 0;
  for (let at = all.indexOf(needle); at >= 0 && times < 1000; at = all.indexOf(needle, at + 1)) times++;
  if (!times) return { found: false };
  const up = (node) => node.assignedSlot || node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  const inside = (outer, node) => {
    for (let at = node, steps = 0; at && steps < 500; at = up(at), steps++) if (at === outer) return true;
    return false;
  };
  const width = view.innerWidth, height = view.innerHeight;
  const onScreen = (r) => r.right > 1 && r.bottom > 1 && r.left < width - 1 && r.top < height - 1;
  // The page's topmost element at the middle of what the viewport shows of r.
  const topAt = (r) => {
    const x = Math.min(width - 1, Math.max(0, (Math.max(r.left, 0) + Math.min(r.right, width)) / 2));
    const y = Math.min(height - 1, Math.max(0, (Math.max(r.top, 0) + Math.min(r.bottom, height)) / 2));
    let top = doc.elementFromPoint(x, y);
    while (top && top.shadowRoot) {
      const inner = top.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === top) break;
      top = inner;
    }
    return top;
  };
  const large = (r) => r.right - r.left > 1 && r.bottom - r.top > 1;
  // Whether a box with this style is the containing block of fixed positioned content.
  const holdsFixed = (style) =>
    style.transform !== "none" || style.perspective !== "none" || style.filter !== "none" ||
    (style.backdropFilter && style.backdropFilter !== "none") ||
    /paint|layout|strict|content/.test(style.contain) ||
    (style.containerType && style.containerType !== "normal") ||
    /transform|perspective|filter/.test(style.willChange);
  const clipRect = (style, box) => {
    const match = /^rect\\(([^)]*)\\)$/.exec(style.clip);
    if (!match) return null;
    const [top, right, bottom, left] = match[1].split(/[ ,]+/).map((part) => parseFloat(part));
    if (![top, right, bottom, left].every(Number.isFinite)) return null;
    return { left: box.left + left, top: box.top + top, right: box.left + right, bottom: box.top + bottom };
  };
  // What can be seen of the contents of target (a text node, or all of element), in
  // element: { rects, own } with own the element the page shows on top there, if it
  // is the text's own.
  const seen = (element, target) => {
    if (
      typeof element.checkVisibility === "function" &&
      !element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
        checkOpacity: true,
        checkVisibilityCSS: true,
      })
    )
      return { rects: [] };
    const range = doc.createRange();
    range.selectNodeContents(target);
    const raw = [...range.getClientRects()]
      .map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }))
      .filter(large);
    if (!raw.length) return { rects: [] };
    // What the page really shows on top of the text decides first.
    const place = raw.find(onScreen);
    if (place) {
      const top = topAt(place);
      if (top && (inside(element, top) || top === element)) return { rects: raw, own: true };
    }
    let rects = raw;
    const cut = (by) => {
      rects = rects.map((r) => ({
        left: Math.max(r.left, by.left),
        top: Math.max(r.top, by.top),
        right: Math.min(r.right, by.right),
        bottom: Math.min(r.bottom, by.bottom),
      }));
    };
    // "flow": every box on the way contains the content; "absolute" and "fixed":
    // only from the containing block on.
    let mode = "flow";
    for (let node = element, steps = 0; node && steps < 200; node = up(node), steps++) {
      const style = view.getComputedStyle(node);
      const contains =
        node === element || mode === "flow" ||
        (mode === "absolute" ? style.position !== "static" || holdsFixed(style) : holdsFixed(style));
      if (contains) {
        const clips = node !== doc.documentElement && node !== doc.body &&
          (style.overflowX !== "visible" || style.overflowY !== "visible");
        if (clips) cut(node.getBoundingClientRect());
        const positioned = style.position === "absolute" || style.position === "fixed";
        if (positioned) {
          const clip = clipRect(style, node.getBoundingClientRect());
          if (clip) cut(clip);
        }
        mode = style.position === "fixed" ? "fixed" : style.position === "absolute" ? "absolute" : "flow";
      }
    }
    // More than a dot, and not left of or above where the page begins.
    return {
      rects: rects.filter((r) => large(r) && r.right + view.scrollX > 0 && r.bottom + view.scrollY > 0),
    };
  };
  const snippetOf = (element) => {
    const text = textOf(element);
    const lower = text.toLowerCase();
    const source = lower.length === text.length ? text : lower;
    const at = lower.indexOf(needle);
    if (at < 0) return "";
    const pad = Math.max(0, Math.floor((around - needle.length) / 2));
    const from = Math.max(0, at - pad);
    const to = Math.min(source.length, at + needle.length + pad);
    return (from > 0 ? "…" : "") + source.slice(from, to) + (to < source.length ? "…" : "");
  };
  let best = null;
  const rank = (entry) => (entry.inViewport ? (entry.covered ? 1 : 2) : 0);
  // Judges the text in target (inside element); true once nothing better can come.
  const judge = (element, target) => {
    const { rects, own } = seen(element, target);
    if (!rects.length) return false;
    const shown = rects.find(onScreen);
    let covered = false;
    if (shown && !own) {
      const top = topAt(shown);
      covered = !!top && !inside(element, top) && !inside(top, element);
    }
    const snippet = snippetOf(element) || flat(wanted);
    const found = { found: true, inViewport: !!shown, ...(covered && { covered }), snippet };
    if (!best || rank(found) > rank(best)) best = found;
    return rank(best) === 2;
  };
  let unjudged = false;
  // The text nodes that hold the text by themselves.
  const walker = doc.createTreeWalker(root, 4);
  let nodes = 0, matches = 0, placed = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++nodes > bounds.nodes) { unjudged = true; break; }
    if (node.data.length < needle.length || !flat(node.data).toLowerCase().includes(needle)) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    if (judge(parent, node)) return best;
    // One of the places the page's text has it, unless the node is not rendered.
    if (typeof parent.checkVisibility !== "function" || parent.checkVisibility({ visibilityProperty: true }))
      placed++;
    if (++matches >= bounds.matches) break;
  }
  if (best) return best;
  // Every place was a text node of its own, and none of them is seen.
  if (!unjudged && matches < bounds.matches && placed >= times) return { found: false, hidden: true };
  // The innermost elements that hold it across their children.
  const holders = [];
  let budget = bounds.elements;
  const walk = (element) => {
    let inner = false;
    for (const child of element.children) {
      if (holders.length >= bounds.matches) return true;
      // Out of budget with children unread: this element may or may not be innermost.
      if (budget-- <= 0) return false;
      if (!has(child)) continue;
      inner = true;
      if (!walk(child)) return false;
    }
    if (!inner) holders.push(element);
    return true;
  };
  if (!walk(root)) unjudged = true;
  for (const element of holders) if (judge(element, element)) return best;
  if (best) return best;
  return unjudged ? { found: false, unjudged: true } : { found: false, hidden: true };
}`;

const invalid = (detail) => refusal("BROWSER_INPUT_INVALID", { detail });
const withUploads = (answer, call, tab) => {
  const uploads = call.requests?.uploads(tab);
  return { ...answer, ...(uploads && { uploads }) };
};

// Whether the page's document has loaded; false while it cannot be asked.
async function loadedNow(page) {
  try {
    const answer = await page.send("Runtime.evaluate", {
      expression: 'document.readyState === "complete"',
      returnByValue: true,
    });
    return answer?.result?.value === true;
  } catch (error) {
    if (pageSilent(error) || error?.code === "BROWSER_CLOSED") throw error;
    return false;
  }
}

async function settle(page, call, timeoutMs, rules) {
  const started = Date.now();
  const dwellMs = Math.min(rules.dwellMs, timeoutMs / 2);
  for (;;) {
    const loaded = await loadedNow(page);
    const net = call.requests?.pending(page.targetId, { longMs: rules.longMs }) ?? null;
    const waited = Date.now() - started;
    const settled = loaded && !!net && net.running === 0 && net.quietMs >= rules.quietMs;
    const over = waited + rules.everyMs > timeoutMs || call.signal?.aborted;
    if ((settled && waited >= dwellMs) || over) {
      if (!net) return { loaded, note: "The tab's requests could not be counted." };
      return {
        settled,
        loaded,
        quietMs: Math.round(net.quietMs),
        pendingRequests: net.running,
        ...(net.ignored > 0 && { ignoredRequests: net.ignored }),
      };
    }
    await pause(rules.everyMs, call.signal);
  }
}

// What the page shows of `text` now; null while it cannot be asked.
async function located(input, call, page, backendNodeId, rules) {
  try {
    const args = [input.text, rules.snippet, rules.locate];
    const answer =
      backendNodeId === undefined
        ? await onDocument(page, LOCATE, args)
        : await onElement(page, backendNodeId, LOCATE, args);
    if (typeof answer?.found !== "boolean") return null;
    if (!answer.found)
      return {
        found: false,
        ...(answer.hidden === true && { hidden: true }),
        ...(answer.unjudged === true && { unjudged: true }),
      };
    return {
      found: true,
      inViewport: answer.inViewport === true,
      ...(answer.covered === true && { covered: true }),
      snippet: String(answer.snippet ?? "").slice(0, rules.snippet * 3),
    };
  } catch (error) {
    // A page in the middle of loading cannot be asked; an element that is gone is.
    const code = error?.code;
    if (
      pageSilent(error) ||
      code === "BROWSER_CLOSED" ||
      code === "BROWSER_ELEMENT_STALE"
    )
      throw error;
    return null;
  }
}

export const waitActions = Object.freeze({
  async wait(input, call) {
    const timeoutMs = input.timeoutMs ?? WAIT_LIMITS.defaultMs;
    const rules = { ...WAIT_RULES, ...call.limits.wait };
    if (input.text === undefined) {
      if (input.gone !== undefined || input.element !== undefined)
        throw invalid("gone and element go with a text to wait for.");
      const page = await call.page(await call.tab());
      return withUploads(await settle(page, call, timeoutMs, rules), call, page.targetId);
    }
    if (!input.text.trim()) throw invalid("text needs more than spaces.");
    let page, backendNodeId;
    if (input.element !== undefined)
      ({ page, backendNodeId } = await call.element(input.element));
    else page = await call.page(await call.tab());
    const started = Date.now();
    let last = null;
    for (;;) {
      const now = await located(input, call, page, backendNodeId, rules);
      if (now) last = now;
      const done = now && (input.gone ? !now.found && !now.unjudged : now.found);
      if (
        done ||
        Date.now() - started + rules.textEveryMs > timeoutMs ||
        call.signal?.aborted
      )
        break;
      await pause(rules.textEveryMs, call.signal);
    }
    const seen = last ?? { found: false };
    // Gone is a text the page was asked for and does not show; never a guess.
    const answer = input.gone
      ? { gone: !!last && !last.found && !last.unjudged, ...seen }
      : seen;
    return withUploads(answer, call, page.targetId);
  },
});
