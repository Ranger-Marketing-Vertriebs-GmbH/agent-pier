import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { deviceEligibleSession } from "../devices/session-device-access.js";
import { browserLiveRoute, browserRoute, browsersRoute } from "./routes.js";

// The ⌘K entries of the Browsers area (menu › Browsers; web/app/search-entries.js and
// the quick-open entries build them into the index): the page, "New browser", each
// browser and its live view, and "<session> · Browsers" for every session that can
// be given browsers. "Web browser" and "Session browser" stay aliases of the page.

/** The page action that opens "New browser" (BrowsersArea.jsx takes it). */
export const browserCreateAction = "browser-create";

// Words people type for it, in both languages; not labels, so not in the catalogs.
const words = ["Chrome", "Chromium", "Webbrowser", "Web pages", "Webseiten", "Sign in"];
const createWords = ["Add browser", "Create browser", "Browser anlegen"];

/** The label path of the Browsers page: "Browsers". */
export const browsersPath = (bilingual) => [bilingual(() => copy.area)];

/** "Browsers" (`menu` is the label path "Menu › Work" of its menu entry). */
export const browserPageEntries = (pageEntry, menu) => [
  pageEntry(
    "browsers",
    () => copy.area,
    menu,
    { route: browsersRoute() },
    {
      suggested: true,
      aliases: [() => copy.search.webBrowser, () => copy.search.sessionBrowser],
      extra: words,
    },
  ),
];

/** "New browser": opens the page and its dialog. */
export const browserActionEntries = (action, path) => [
  action(
    "new-browser",
    () => copy.search.newBrowser,
    path,
    { route: browsersRoute(), pending: browserCreateAction },
    { extra: createWords },
  ),
];

/**
 * "<browser>" (its detail, /browsers/<id>) and "<browser> · Live view" (/browsers/
 * <id>/live) for each browser of the list (the live topic `browsers`; empty for
 * nobody). `path` is the label path of the page, `helpers` search-labels.js'
 * `bilingual`, `join` and `same`.
 */
export const browserEntries = (browsers, path, { bilingual, join, same }) =>
  (Array.isArray(browsers) ? browsers : [])
    .filter((browser) => typeof browser?.id === "string" && browser.name)
    .flatMap((browser) => {
      const name = same(browser.name);
      const live = bilingual(() => copy.search.liveView);
      return [
        {
          id: `browser:${browser.id}`,
          group: "pages",
          label: name,
          path: join(path, name),
          target: { route: browserRoute(browser.id) },
          aliases: [],
          extra: ["Browser"],
        },
        {
          id: `browser:${browser.id}:live`,
          group: "pages",
          label: {
            de: `${browser.name} · ${live.de}`,
            en: `${browser.name} · ${live.en}`,
          },
          path: join(path, name, live),
          target: { route: browserLiveRoute(browser.id) },
          aliases: [],
        },
      ];
    });

/**
 * "<session> · Browsers" for every running coding session that can be given browsers
 * (the same sessions as Android devices): it opens the session and its Browsers dialog
 * (page action `session-browsers:<id>`, useSessionActions.jsx). `helpers` are the
 * quick-open entry's `entry`, `folder`, `bilingual`, `join` and `same`.
 */
export function sessionBrowserEntries(
  { sessions = [] } = {},
  { entry, folder, bilingual, join, same },
) {
  const root = bilingual(() => commonCopy.sessions);
  const label = bilingual(() => copy.search.sessionBrowsers);
  return sessions
    .filter((session) => session?.id && session.name && deviceEligibleSession(session))
    .map((session) => {
      const project = session.repositoryName || folder(session.cwd);
      return entry(
        "actions",
        `session:${session.id}:browsers`,
        { de: `${session.name} · ${label.de}`, en: `${session.name} · ${label.en}` },
        project ? join(root, same(project)) : root,
        { session: session.id, pending: `session-browsers:${session.id}` },
        {
          icon: "globe",
          extra: [
            project,
            session.tool,
            "Chrome",
            "assign browser",
            "Browser zuordnen",
          ].filter(Boolean),
        },
      );
    });
}
