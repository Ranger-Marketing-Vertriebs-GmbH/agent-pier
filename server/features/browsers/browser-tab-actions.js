import { historyStep, navigationAllowed } from "../assistants/browser-navigation.js";
import {
  TAB_LIMITS,
  pageSilent,
  pause,
  refusal,
  settle,
  tabDown,
} from "./browser-page.js";

/*
 * The actions on a session browser's tabs and history: open, tabs, tab_select,
 * tab_close, back, forward and reload (`(input, call)`, as browser-page-actions.js).
 *
 * `open` checks the address itself first (`navigationAllowed`, with the browser's
 * own private-network setting): only http(s) and about:blank, and a host whose every
 * address is public unless the owner allows private networks. The navigation guard
 * holds every request of the browser to the same rule; a navigation it refused
 * answers BROWSER_NAVIGATION_BLOCKED too. Back and forward follow the tab's history,
 * under the same guard.
 *
 * `open`, `back`, `forward` and `reload` leave the page the caller asked to leave: a
 * question the page puts before that (`beforeunload`) is accepted for them. Any other
 * dialog of a page is the session's to answer (`dialog`, browser-dialogs.js).
 *
 * `tabs` marks a tab that shows a dialog, crashed or gives no sign of life within a
 * second (`state`). `reload` brings such a tab back: a crashed one is reloaded in place; one
 * that answers nothing cannot be reloaded by Chromium (its script never returns), so
 * it is closed and its address opened in a new tab, which becomes the current one;
 * the answer then says `replaced: true`.
 */
const REPLACED =
  "The tab did not answer, so it was closed and its address opened in a new tab: the tab's id changed, its history is gone and so is what the page held unsaved.";
const loadMs = 10000;
// How long a reload or a step in the history gets to begin.
const beginMs = 3000;
// How long a replaced tab gets to be gone.
const closeMs = 5000;
const shown = (tab, current) => ({
  tab: tab.targetId,
  title: String(tab.title).slice(0, 200),
  url: String(tab.url).slice(0, 4096),
  ...(current !== undefined && { current }),
});

async function tabNamed(call, id) {
  const tabs = await call.tabs().tabs();
  const found = tabs.find((tab) => tab.targetId === id);
  if (!found)
    throw refusal("BROWSER_INPUT_INVALID", {
      detail: "There is no tab with that id. Call browser_tabs for the open tabs.",
    });
  return found;
}

// Runs a navigation of tab `tab` that the caller asked for: the page's question before
// it is left (`beforeunload`) is accepted meanwhile (browser-dialogs.js).
async function leaving(call, tab, navigate) {
  const done = call.dialogs?.leaving(tab.targetId);
  try {
    return await navigate();
  } finally {
    done?.();
  }
}

// When the page's document began to load, which tells one document from the next;
// null when the page cannot be asked.
async function documentOf(page) {
  try {
    const { result } = await page.send("Runtime.evaluate", {
      expression: "performance.timeOrigin",
      returnByValue: true,
    });
    return typeof result?.value === "number" ? result.value : null;
  } catch (error) {
    if (pageSilent(error) || error?.code === "BROWSER_CLOSED") throw error;
    return null;
  }
}

// Waits, for `beginMs` at most, until `begun()` says that a navigation took place.
async function until(call, begun) {
  for (const end = Date.now() + beginMs; Date.now() < end && !call.signal?.aborted;) {
    if (await begun()) return;
    await pause(50, call.signal);
  }
}

// Where the current tab is after a navigation: `{ tab, title, url }`.
async function where(call, targetId) {
  const tabs = await call.tabs().tabs();
  const tab = tabs.find((entry) => entry.targetId === targetId);
  const dialog = call.dialogs?.open(targetId);
  return {
    ...(tab ? shown(tab) : { tab: targetId, title: "", url: "" }),
    // The page it arrived at may ask something at once.
    ...(dialog && { state: "dialog", dialog }),
  };
}

async function navigated(page, result, call) {
  const errorText = typeof result?.errorText === "string" ? result.errorText : "";
  if (/ERR_BLOCKED_BY_CLIENT|ERR_BLOCKED_BY_ADMINISTRATOR/.test(errorText))
    throw refusal("BROWSER_NAVIGATION_BLOCKED");
  if (errorText)
    throw refusal("BROWSER_NAVIGATION_FAILED", {
      ...(/^net::ERR_[A-Z0-9_]+$/.test(errorText) && { detail: errorText }),
    });
  await settle(page, { timeoutMs: loadMs, signal: call.signal });
}

export const tabActions = Object.freeze({
  async open(input, call) {
    const allowed = await navigationAllowed(input.url, {
      allowPrivateNetwork: call.browser.allowPrivateNetwork === true,
      ...(call.lookup && { lookup: call.lookup }),
    });
    if (!allowed) throw refusal("BROWSER_NAVIGATION_BLOCKED");
    const tabs = call.tabs();
    const tab = input.newTab ? await tabs.create() : await call.tab();
    const page = await call.page(tab);
    await leaving(call, tab, async () => {
      const result = await page.send("Page.navigate", { url: input.url });
      await navigated(page, result, call);
    });
    return where(call, tab.targetId);
  },

  async tabs(input, call) {
    const tabs = call.tabs();
    const current = await tabs.currentTab({ create: false });
    const list = await tabs.tabs();
    const limits = call.limits.tab ?? TAB_LIMITS;
    // Asked all at once, each for a sign of life; the tabs beyond the limit are not.
    // A tab that shows a dialog is not asked: it would not answer.
    const dialogs = list.map((tab) => call.dialogs?.open(tab.targetId) ?? null);
    const states = await Promise.all(
      list.map((tab, at) =>
        dialogs[at]
          ? "dialog"
          : at < limits.listed
            ? tabs.health(tab.targetId, limits.listedMs).catch(() => "ok")
            : "ok",
      ),
    );
    return {
      tabs: list.map((tab, at) => ({
        ...shown(tab, tab.targetId === current?.targetId),
        ...(states[at] !== "ok" && { state: states[at] }),
        ...(dialogs[at] && { dialog: dialogs[at] }),
      })),
    };
  },

  async tab_select(input, call) {
    const tab = await tabNamed(call, input.tab);
    await call.pipe.send("Target.activateTarget", { targetId: tab.targetId });
    call.tabs().select(tab.targetId);
    return shown(tab);
  },

  async tab_close(input, call) {
    const tab = await tabNamed(call, input.tab);
    await call.pipe.send("Target.closeTarget", { targetId: tab.targetId });
    call.tabs().drop(tab.targetId, true);
    return { closed: tab.targetId };
  },

  async back(input, call) {
    return step(call, "back");
  },

  async forward(input, call) {
    return step(call, "forward");
  },

  async reload(input, call) {
    const tab = await call.tab();
    const tabs = call.tabs();
    const limits = call.limits.tab ?? TAB_LIMITS;
    // A dialog is no hung tab: it is answered, not reloaded away.
    if (call.dialogs?.open(tab.targetId)) throw call.dialogs.refusal(tab.targetId);
    const state = await tabs.health(tab.targetId, limits.aliveMs);
    if (state === "unresponsive") return replace(call, tab);
    const page = await call.page(tab);
    try {
      await leaving(call, tab, async () => {
        const before = state === "ok" ? await documentOf(page) : null;
        await page.send("Page.reload", {});
        if (state === "crashed") tabs.revived(tab.targetId);
        // Chromium answers before the page is left (it may ask first): the reload
        // has begun once the tab shows another document.
        if (before !== null)
          await until(call, async () => (await documentOf(page)) !== before);
        await settle(page, { timeoutMs: loadMs, signal: call.signal });
      });
    } catch (error) {
      // It stopped answering meanwhile, or the crashed page did not come back.
      if (!tabDown(error)) throw error;
      return replace(call, tab);
    }
    return where(call, tab.targetId);
  },
});

// Closes tab `tab`, which answers nothing, and opens its address in a new current tab.
async function replace(call, tab) {
  const tabs = call.tabs();
  // The browser process knows the tab's history without asking its page.
  const history = await call.pipe
    .send("Page.getNavigationHistory", {}, (await tabs.page(tab.targetId)).sessionId)
    .catch(() => null);
  const entry = history?.entries?.[history.currentIndex];
  const url = [entry?.url, tab.url].find((value) => typeof value === "string" && value);
  const { targetId } = await tabs.create();
  await call.pipe.send("Target.closeTarget", { targetId: tab.targetId }).catch(() => {});
  tabs.drop(tab.targetId, true);
  tabs.select(targetId);
  const page = await call.page({ targetId });
  if (url && url !== "about:blank")
    await navigated(page, await page.send("Page.navigate", { url }), call);
  // Chromium ends a tab whose page answers nothing a moment after it was told to.
  let closed = false;
  for (const end = Date.now() + closeMs; !closed && !call.signal?.aborted;) {
    closed = !(await tabs.tabs()).some((entry) => entry.targetId === tab.targetId);
    if (closed || Date.now() > end) break;
    await pause(100, call.signal);
  }
  return {
    ...(await where(call, targetId)),
    replaced: true,
    note: closed ? REPLACED : `${REPLACED} The old tab is still closing.`,
  };
}

async function step(call, action) {
  const tab = await call.tab();
  const page = await call.page(tab);
  const entry = historyStep(await page.send("Page.getNavigationHistory"), action);
  if (!entry) return { moved: false, ...(await where(call, tab.targetId)) };
  await leaving(call, tab, async () => {
    await page.send("Page.navigateToHistoryEntry", { entryId: entry.id });
    // Answered before the page is left: the step is made once the history says so.
    await until(call, async () => {
      const history = await page.send("Page.getNavigationHistory");
      return history?.entries?.[history.currentIndex]?.id === entry.id;
    });
    await settle(page, { timeoutMs: loadMs, signal: call.signal });
  });
  const at = await where(call, tab.targetId);
  // A page that comes back whole from the history is there before the tab's title
  // follows: the history names where the tab is.
  const history = await page.send("Page.getNavigationHistory").catch(() => null);
  const now = history?.entries?.[history.currentIndex];
  return {
    moved: true,
    ...at,
    ...(typeof now?.title === "string" &&
      now.title && { title: now.title.slice(0, 200) }),
    ...(typeof now?.url === "string" && now.url && { url: now.url.slice(0, 4096) }),
  };
}
