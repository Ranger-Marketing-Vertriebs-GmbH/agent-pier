// The Browsers area (/browsers): the owner's browsers for coding sessions with the
// list beside the chosen browser's detail (/browsers/<id>), and each browser's live
// view (/browsers/<id>/live), docs/browsers.md.

// A browser's id (server/features/browsers/browser-store.js).
const browserIdentity = /^b-[0-9a-f]{12}$/;

/** The browser list (/browsers). */
export const browsersRoute = () => ({ view: "browsers" });

/** The list with browser `id`'s detail beside it (/browsers/<id>). */
export const browserRoute = (id) => ({ view: "browsers", browserId: id });

/**
 * The route of browser `id`'s live view (/browsers/<id>/live); `take` (?take=1) takes
 * the browser over as soon as its picture is live, starting a stopped browser first:
 * the take-over link a session writes into its chat (BrowserTakeoverLink.jsx). The
 * address drops it once the owner controls the browser, so a reload only watches.
 */
export const browserLiveRoute = (id, { take = false } = {}) => ({
  view: "browsers",
  browserId: id,
  live: true,
  ...(take ? { take: true } : {}),
});

/** The route of a /browsers address, `{ view: "missing" }` for a bad id, else null. */
export function readBrowsersRoute(pathname, search) {
  const match = /^\/browsers(?:\/([^/]+)(\/live)?)?$/.exec(pathname);
  if (!match) return null;
  if (!match[1]) return browsersRoute();
  if (!browserIdentity.test(match[1])) return { view: "missing" };
  if (!match[2]) return browserRoute(match[1]);
  return browserLiveRoute(match[1], {
    take: new URLSearchParams(search).get("take") === "1",
  });
}

export function browsersRoutePath(route) {
  if (!route.browserId) return "/browsers";
  const base = `/browsers/${encodeURIComponent(route.browserId)}`;
  return route.live ? `${base}/live${route.take ? "?take=1" : ""}` : base;
}
