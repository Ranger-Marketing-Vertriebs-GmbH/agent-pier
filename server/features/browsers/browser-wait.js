import { onDocument, onElement, pause, refusal, tabDown } from "./browser-page.js";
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
 * it. Both sides are compared with runs of whitespace as one space and without regard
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
});

// Where `this` (a document, an element, a text node) shows the text `wanted`.
const LOCATE = `function (wanted, around) {
  const flat = (value) => String(value ?? "").replace(/\\s+/g, " ").trim();
  const needle = flat(wanted).toLowerCase();
  const doc = this.nodeType === 9 ? this : this.ownerDocument;
  const view = doc.defaultView;
  const root = this.nodeType === 9 ? this.body : this.nodeType === 1 ? this : this.parentElement;
  if (!root || !needle) return { found: false };
  const textOf = (element) =>
    flat(typeof element.innerText === "string" ? element.innerText : element.textContent);
  const has = (element) => textOf(element).toLowerCase().includes(needle);
  if (!has(root)) return { found: false };
  // The innermost elements that hold the text.
  const holders = [];
  let budget = 5000;
  const walk = (element) => {
    let inner = false;
    for (const child of element.children) {
      if (budget-- <= 0 || holders.length >= 20) break;
      if (!has(child)) continue;
      inner = true;
      walk(child);
    }
    if (!inner && holders.length < 20) holders.push(element);
  };
  walk(root);
  const up = (node) => node.assignedSlot || node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  const clipping = (value) => value !== "visible";
  // The parts of the element's text that can be seen, as rectangles in the viewport.
  const seen = (element) => {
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
      return [];
    const range = doc.createRange();
    range.selectNodeContents(element);
    let rects = [...range.getClientRects()].map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }));
    for (let node = element, steps = 0; node && steps < 200; node = up(node), steps++) {
      const style = view.getComputedStyle(node);
      if (node !== doc.documentElement && node !== doc.body && (clipping(style.overflowX) || clipping(style.overflowY))) {
        const box = node.getBoundingClientRect();
        rects = rects.map((r) => ({
          left: Math.max(r.left, box.left),
          top: Math.max(r.top, box.top),
          right: Math.min(r.right, box.right),
          bottom: Math.min(r.bottom, box.bottom),
        }));
      }
      if (style.position === "fixed") break;
    }
    // More than a dot, and not left of or above where the page begins.
    return rects.filter(
      (r) => r.right - r.left > 1 && r.bottom - r.top > 1 && r.right + view.scrollX > 0 && r.bottom + view.scrollY > 0,
    );
  };
  const inside = (outer, node) => {
    for (let at = node, steps = 0; at && steps < 500; at = up(at), steps++) if (at === outer) return true;
    return false;
  };
  const snippetOf = (element) => {
    const text = textOf(element);
    const lower = text.toLowerCase();
    const source = lower.length === text.length ? text : lower;
    const at = lower.indexOf(needle);
    const pad = Math.max(0, Math.floor((around - needle.length) / 2));
    const from = Math.max(0, at - pad);
    const to = Math.min(source.length, at + needle.length + pad);
    return (from > 0 ? "…" : "") + source.slice(from, to) + (to < source.length ? "…" : "");
  };
  let best = null;
  for (const element of holders) {
    const rects = seen(element);
    if (!rects.length) continue;
    const width = view.innerWidth, height = view.innerHeight;
    const shown = rects.find((r) => r.right > 1 && r.bottom > 1 && r.left < width - 1 && r.top < height - 1);
    let covered = false;
    if (shown) {
      const x = Math.min(width - 1, Math.max(0, (Math.max(shown.left, 0) + Math.min(shown.right, width)) / 2));
      const y = Math.min(height - 1, Math.max(0, (Math.max(shown.top, 0) + Math.min(shown.bottom, height)) / 2));
      let top = doc.elementFromPoint(x, y);
      while (top && top.shadowRoot) {
        const inner = top.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === top) break;
        top = inner;
      }
      covered = !!top && !inside(element, top) && !inside(top, element);
    }
    const found = { found: true, inViewport: !!shown, ...(covered && { covered }), snippet: snippetOf(element) };
    const rank = (entry) => (entry.inViewport ? (entry.covered ? 1 : 2) : 0);
    if (!best || rank(found) > rank(best)) best = found;
    if (rank(best) === 2) break;
  }
  return best ?? { found: false, hidden: true };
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
    if (tabDown(error) || error?.code === "BROWSER_CLOSED") throw error;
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
    const args = [input.text, rules.snippet];
    const answer =
      backendNodeId === undefined
        ? await onDocument(page, LOCATE, args)
        : await onElement(page, backendNodeId, LOCATE, args);
    if (typeof answer?.found !== "boolean") return null;
    if (!answer.found)
      return { found: false, ...(answer.hidden === true && { hidden: true }) };
    return {
      found: true,
      inViewport: answer.inViewport === true,
      ...(answer.covered === true && { covered: true }),
      snippet: String(answer.snippet ?? "").slice(0, rules.snippet * 3),
    };
  } catch (error) {
    // A page in the middle of loading cannot be asked; an element that is gone is.
    const code = error?.code;
    if (tabDown(error) || code === "BROWSER_CLOSED" || code === "BROWSER_ELEMENT_STALE")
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
      const done = now && (input.gone ? !now.found : now.found);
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
    const answer = input.gone ? { gone: !!last && !last.found, ...seen } : seen;
    return withUploads(answer, call, page.targetId);
  },
});
