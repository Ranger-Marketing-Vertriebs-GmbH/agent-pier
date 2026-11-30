import { historyStep, navigationAllowed } from "../assistants/browser-navigation.js";
import { refusal, settle } from "./browser-page.js";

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
 */
const loadMs = 10000;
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

// Where the current tab is after a navigation: `{ tab, title, url }`.
async function where(call, targetId) {
  const tabs = await call.tabs().tabs();
  const tab = tabs.find((entry) => entry.targetId === targetId);
  return tab ? shown(tab) : { tab: targetId, title: "", url: "" };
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
    const result = await page.send("Page.navigate", { url: input.url });
    await navigated(page, result, call);
    return where(call, tab.targetId);
  },

  async tabs(input, call) {
    const tabs = call.tabs();
    const current = await tabs.currentTab({ create: false });
    return {
      tabs: (await tabs.tabs()).map((tab) =>
        shown(tab, tab.targetId === current?.targetId),
      ),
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
    const page = await call.page(tab);
    await page.send("Page.reload", {});
    await settle(page, { timeoutMs: loadMs, signal: call.signal });
    return where(call, tab.targetId);
  },
});

async function step(call, action) {
  const tab = await call.tab();
  const page = await call.page(tab);
  const entry = historyStep(await page.send("Page.getNavigationHistory"), action);
  if (!entry) return { moved: false, ...(await where(call, tab.targetId)) };
  await page.send("Page.navigateToHistoryEntry", { entryId: entry.id });
  await settle(page, { timeoutMs: loadMs, signal: call.signal });
  return { moved: true, ...(await where(call, tab.targetId)) };
}
