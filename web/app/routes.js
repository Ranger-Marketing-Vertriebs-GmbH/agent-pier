import { readSettingsRoute, settingsRoutePath } from "../features/operations/routes.js";
import { readPipelineRoute, pipelineRoutePath } from "../features/pipelines/routes.js";
import { readExplorerRoute, explorerQuery } from "../features/files/routes.js";
import {
  readProjectsRoute,
  projectsRoute,
  projectsRoutePath,
} from "../features/projects/routes.js";
import {
  agentSettingsQuery,
  readAgentSettingsQuery,
} from "../features/assistants/settings-routes.js";
import { readAccountsQuery } from "../features/accounts/routes.js";
import { readExtensionTab } from "../features/extensions/routes.js";
import { readMcpOAuthResult } from "../features/mcp-servers/oauth-result.js";
import { appPathParts, returnParam, withoutReturnParam } from "./return-to.js";
import { artifactsRoutePath, readArtifactsQuery } from "../features/artifacts/routes.js";
import { inboxRoutePath, readInboxRoute } from "../features/inbox/routes.js";
import {
  connectionsRoutePath,
  readConnectionsQuery,
} from "../features/connections/routes.js";
import { codingRoutePath, readCodingRoute } from "../features/coding/routes.js";
import { agentsHubQuery, readAgentsHubQuery } from "../features/assistants/hub-routes.js";
import { craftRoutePath, readCraftRoute } from "../features/craft/routes.js";
import { devicesRoutePath, readDevicesRoute } from "../features/devices/routes.js";
import { browsersRoutePath, readBrowsersRoute } from "../features/browsers/routes.js";
import { isModPageAddress } from "../lib/mods/mod-paths.js";
import { canonicalRoute, movedRoute } from "./route-redirects.js";
import { screenRoute } from "./route-screens.js";
export { canonicalRoute } from "./route-redirects.js";
export { screenRoute } from "./route-screens.js";
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
export function readRoute(location) {
  let pathname;
  try {
    pathname = decodeURIComponent(location.pathname);
  } catch {
    return {
      view: "missing",
    };
  }
  pathname = pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/" && location.hash?.length > 1) {
    let id;
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch {
      return {
        view: "missing",
      };
    }
    return idPattern.test(id)
      ? {
          view: "workspace",
          sessionId: id,
          mode: null,
        }
      : {
          view: "missing",
        };
  }
  if (pathname === "/")
    return {
      view: "workspace",
      sessionId: "",
    };
  if (pathname === "/agents") {
    const query = new URLSearchParams(location.search);
    if (query.get("new") !== "1") {
      // The hub's tabs; Runtime (the former agent service settings) honours returnTo.
      const hub = readAgentsHubQuery(location.search);
      return {
        view: "agents",
        ...hub,
        ...(hub.agentsTab === "runtime" ? readReturnTo(location.search) : {}),
      };
    }
    // "Add agent for this person" from Settings › Users.
    const forUser = query.get("user");
    if (forUser && idPattern.test(forUser))
      return { view: "agents", creating: true, forUser };
    // "Duplicate" from an agent's settings: the agent the new one starts from.
    const duplicate = query.get("duplicate");
    if (duplicate && idPattern.test(duplicate))
      return { view: "agents", creating: true, duplicate };
    // "Create agent" from an Agency entry: the template and its pinned revision.
    const template = query.get("template"),
      revision = query.get("revision");
    return template && revision
      ? { view: "agents", creating: true, template: { id: template, revision } }
      : { view: "agents", creating: true };
  }
  const agent =
    /^\/agents\/([A-Za-z0-9_-]+)(?:\/(settings|browser|pinboard|chats\/([A-Za-z0-9_-]+)|teams\/([A-Za-z0-9_-]+)))?\/?$/.exec(
      pathname,
    );
  const child = agent?.[3] || agent?.[4];
  if (agent && idPattern.test(agent[1]) && (!child || idPattern.test(child)))
    return {
      view: "agents",
      assistantId: agent[1],
      ...(agent[3]
        ? { conversationId: agent[3], ...readPinboardQuery(location.search) }
        : agent[4]
          ? { teamId: agent[4] }
          : !agent[2]
            ? // The agent's own address leads to its main chat (AgentsPage).
              { agentMain: true }
            : agent[2] === "pinboard"
              ? { pinboard: true }
              : agent[2] === "browser"
                ? {
                    agentBrowser: true,
                    // The chat preview's "Take over" opens the view taking over.
                    ...(new URLSearchParams(location.search).get("takeover") === "1"
                      ? { takeover: true }
                      : {}),
                  }
                : {
                    agentSettings: true,
                    ...readAgentSettingsQuery(location.search),
                    // Opened from the agent's chat, back returns to that chat.
                    ...readReturnTo(location.search, `agent-settings:${agent[1]}`),
                  }),
    };
  if (pathname === "/connections")
    return {
      view: "connections",
      ...readConnectionsQuery(location.search),
      ...readReturnTo(location.search),
      ...readMcpOAuthResult(location.search),
    };
  const coding = readCodingRoute(pathname, location.search);
  if (coding)
    return ["accounts", "mcp"].includes(coding.codingTab)
      ? { ...coding, ...readReturnTo(location.search) }
      : coding;
  // The former Accounts page: its sections moved to Zugänge and Coding.
  if (pathname === "/accounts")
    return movedRoute({
      view: "accounts",
      // A subpage (`section`, optional `item`); `section=mcp-servers` alone opens the
      // central MCP list, as linked from the CLI extensions page.
      ...readAccountsQuery(location.search),
      ...readReturnTo(location.search),
      // An MCP OAuth login's result; the address drops it (see routePath).
      ...readMcpOAuthResult(location.search),
    });
  const order = /^\/control-room(?:\/([A-Za-z0-9][A-Za-z0-9_-]{0,99}))?$/.exec(pathname);
  if (order) {
    if (order[1] === "new") return { view: "control-room", creating: true };
    return order[1]
      ? { view: "control-room", orderId: order[1] }
      : { view: "control-room" };
  }
  const inbox = readInboxRoute(pathname, location.search);
  if (inbox) return inbox;
  if (pathname === "/repositories") return projectsRoute();
  if (pathname === "/files")
    return {
      view: "files",
      ...readExplorerRoute(location.search),
    };
  const projectsRouteResult = readProjectsRoute(pathname, location.search);
  if (projectsRouteResult) return projectsRouteResult;
  const settingsRoute = readSettingsRoute(pathname, location.search);
  if (settingsRoute)
    return settingsRoute.view === "settings"
      ? canonicalRoute({ ...settingsRoute, ...readReturnTo(location.search) })
      : settingsRoute;
  const pipelineRoute = readPipelineRoute(pathname, location.search);
  if (pipelineRoute) return pipelineRoute;
  const craft = readCraftRoute(pathname);
  if (craft) return craft;
  const devices = readDevicesRoute(pathname, location.search);
  if (devices)
    return devices.view === "devices"
      ? { ...devices, ...readReturnTo(location.search, returnPage(devices)) }
      : devices;
  const browsers = readBrowsersRoute(pathname, location.search);
  if (browsers)
    return browsers.view === "browsers"
      ? { ...browsers, ...readReturnTo(location.search, returnPage(browsers)) }
      : browsers;
  const artifacts = /^\/artifacts(?:\/([^/]+))?$/.exec(pathname);
  if (artifacts && (!artifacts[1] || idPattern.test(artifacts[1])))
    return {
      view: "artifacts",
      projectId: artifacts[1] || "",
      ...readArtifactsQuery(location.search),
      ...readReturnTo(location.search, "artifacts"),
    };
  const memory = /^\/memory(?:\/([^/]+))?$/.exec(pathname);
  if (memory && (!memory[1] || idPattern.test(memory[1]))) {
    const query = new URLSearchParams(location.search);
    const rawPage = query.get("page") || "1";
    return projectsRoute({
      projectId: memory[1] || "",
      projectTab: "knowledge",
      query: (query.get("q") || "").slice(0, 300),
      archived: query.get("archived") === "1",
      memoryPage:
        /^[1-9]\d*$/.test(rawPage) &&
        Number.isSafeInteger(Number(rawPage)) &&
        Number(rawPage) <= 100000
          ? Number(rawPage)
          : 1,
    });
  }
  const bus = /^\/agentbus(?:\/(messages)(?:\/([^/]+))?)?$/.exec(pathname);
  if (bus && (!bus[2] || idPattern.test(bus[2]))) {
    const page = new URLSearchParams(location.search).get("page") || "";
    const messagePage =
      bus[1] && /^[1-9]\d*$/.test(page) && Number.isSafeInteger(Number(page))
        ? Number(page)
        : 1;
    return projectsRoute({
      projectId: bus[2] || "",
      projectTab: "agentbus",
      busTab: bus[1] || "status",
      messagePage,
    });
  }
  const profile = /^\/(extensions|plugins)(?:\/([^/]+))?$/.exec(pathname);
  if (profile && (!profile[2] || idPattern.test(profile[2])))
    return movedRoute({
      view: "extensions",
      profileId: profile[2] || "",
      extensionTab:
        profile[1] === "plugins" ? "plugins" : readExtensionTab(location.search),
    });
  // Mods › Documentation and one of its documents (web/features/mods/ModsDocs.jsx);
  // "docs" is no new mod's id (mod-manifest.js); a mod that had it before opens at
  // /mods/docs?mod=1.
  const modsDocs = /^\/mods\/docs(?:\/([^/]+))?$/.exec(pathname);
  if (modsDocs && !modsDocs[1] && new URLSearchParams(location.search).has("mod"))
    return { view: "mods", modId: "docs" };
  if (modsDocs)
    return !modsDocs[1]
      ? { view: "mods", docs: true }
      : /^[a-z][a-z0-9-]{1,30}$/.test(modsDocs[1])
        ? { view: "mods", docs: true, docsTopic: modsDocs[1] }
        : { view: "missing" };
  // The Mods page and one mod beside the list (web/features/mods/ModsPage.jsx).
  const mods = /^\/mods(?:\/([^/]+))?$/.exec(pathname);
  if (mods)
    return !mods[1]
      ? { view: "mods" }
      : /^[a-z][a-z0-9-]{1,30}$/.test(mods[1])
        ? { view: "mods", modId: mods[1] }
        : { view: "missing" };
  // A page a mod registered: /m/<id> and /m/<id>/<up to three segments>.
  const modPage = /^\/m\/([^/]+)((?:\/[^/]+)*)$/.exec(pathname);
  if (modPage) {
    const page = modPage[2].slice(1);
    return isModPageAddress(modPage[1], page)
      ? { view: "mod-page", modId: modPage[1], page }
      : { view: "missing" };
  }
  const split = /^\/views\/([^/]+)$/.exec(pathname);
  if (split)
    return idPattern.test(split[1])
      ? { view: "split", viewId: split[1] }
      : { view: "missing" };
  const session = /^\/sessions\/([^/]+)(?:\/(chat|reader|terminal|files|changes))?$/.exec(
    pathname,
  );
  if (session && idPattern.test(session[1]))
    return {
      view: "workspace",
      sessionId: session[1],
      mode: session[2] === "chat" ? "reader" : session[2] || null,
      ...(session[2] === "files" ? readExplorerRoute(location.search) : {}),
    };
  return {
    view: "missing",
  };
}
// Pages a cross-link may return to, and pages that honour a `returnTo`. The Artifacts
// page is opened from a session's artifact panel and returns only to sessions. Both
// name the page that renders a route (`screenRoute`): the agents hub's Runtime tab
// acts as the agent service settings. Coding honours `returnTo` on its Accounts and
// AgentPier-als-MCP tabs. The Devices area honours it on the list (linked from an
// agent's Access tab) and on a device's live view (/devices/<id>), which is opened from
// a session's or an agent's chat and from a split view, and returns to those as well.
// The Browsers area returns from a browser (/browsers/<id>, its live view) to the same
// origins: a session's chat links its take-over request there. An agent's settings honour it for an agent chat or a split view, where the chat
// header's settings button opens them; from anywhere else their back leads to the hub.
const returnOrigins = new Set([
  "agents",
  "settings",
  "extensions",
  "accounts",
  "connections",
  "coding",
]);
const returnTargets = new Set([
  "settings",
  "accounts",
  "connections",
  "coding",
  "artifacts",
  "devices",
  "browsers",
]);
// The agents hub honours `returnTo` only on its Runtime tab (the former agent service
// settings); the other tabs, the wizard and an agent's chats keep their own navigation.
const agentsRuntime = (route) =>
  route.view === "agents" &&
  route.agentsTab === "runtime" &&
  !route.assistantId &&
  !route.creating;
const agentSettingsPage = (route) =>
  route.view === "agents" && !!route.assistantId && route.agentSettings === true;
// An agent's chat: one of its chats, a team's view in its parent chat, or its own
// address, which opens the main chat.
const agentChat = (route) =>
  route.view === "agents" &&
  !!route.assistantId &&
  (!!route.conversationId || !!route.teamId || route.agentMain === true);
const artifactReturnOrigins = new Set(["workspace"]);
const agentSettingsKey = "agent-settings:";
// The page of a route whose origins differ from the common ones: a device's live
// view or a session browser (its detail and live view), or the settings of one agent (the key names the agent).
const returnPage = (route) =>
  (route.view === "devices" && route.deviceId) ||
  (route.view === "browsers" && route.browserId)
    ? "device"
    : agentSettingsPage(route)
      ? agentSettingsKey + route.assistantId
      : route.view;
// Whether `page` may lead back to the route `origin`. A device's live view returns to
// a session, a split view, an agent chat, or an agent's settings (its Access tab
// links the device list, whose rows open the view). An agent's settings return to a
// chat of that agent or to a split view.
const allowedOrigin = (page, origin) => {
  const screen = screenRoute(origin);
  if (page === "device")
    return (
      ["workspace", "split"].includes(screen.view) ||
      agentChat(screen) ||
      agentSettingsPage(screen)
    );
  if (page?.startsWith(agentSettingsKey))
    return (
      screen.view === "split" ||
      (agentChat(screen) && screen.assistantId === page.slice(agentSettingsKey.length))
    );
  return (page === "artifacts" ? artifactReturnOrigins : returnOrigins).has(screen.view);
};
const screenView = (route) => screenRoute(route).view;
const codingReturnTabs = new Set(["accounts", "mcp"]);
const honoursReturnTo = (route) => {
  const screen = screenRoute(route);
  return (
    (returnTargets.has(screen.view) &&
      (screen.view !== "coding" || codingReturnTabs.has(screen.codingTab))) ||
    agentsRuntime(screen) ||
    agentSettingsPage(screen)
  );
};

// How many origins a chain of cross-links remembers beyond the first: Agent settings →
// Deepgram (Accounts) → Agent service settings leads back to Deepgram, and from
// there back to the agent. Deeper chains drop the oldest origin.
const returnDepth = 1;

// The origin route a `returnTo` value names, rebuilt from its parsed route; an origin
// that honours `returnTo` itself keeps its own origin up to `depth` more levels.
function parseOrigin(value, depth, page) {
  const parts = appPathParts(value);
  if (!parts) return null;
  const origin = readRoute({ ...parts, search: withoutReturnParam(parts.search) });
  if (!allowedOrigin(page, origin)) return null;
  if (depth > 0 && honoursReturnTo(origin)) {
    const inner = parseOrigin(
      new URLSearchParams(parts.search).get(returnParam),
      depth - 1,
      returnPage(origin),
    );
    if (inner) origin.returnTo = routePath(inner);
  }
  return origin;
}

/**
 * `{ returnTo }` with the canonical origin path of a valid `returnTo`, else `{}`.
 * `page` is the page that honours it (its allowed origins): a view, "device" for a
 * device's live view, or "agent-settings:<agent id>".
 */
export function readReturnTo(search, page) {
  const origin = parseOrigin(
    new URLSearchParams(search).get(returnParam),
    returnDepth,
    page,
  );
  return origin ? { returnTo: routePath(origin) } : {};
}

/** The route a page opened through a cross-link leads back to, or null. */
export function returnRoute(route) {
  return route?.returnTo
    ? parseOrigin(route.returnTo, returnDepth, returnPage(route))
    : null;
}

/**
 * A cross-link from `origin` (the current route) to `target` in another area: the
 * target carries `returnTo`, so its back arrow leads to exactly this page.
 */
export function crossLinkRoute(target, origin) {
  if (!origin) return target;
  if (
    !honoursReturnTo(target) ||
    (screenView(target) === screenView(origin) &&
      !agentsRuntime(screenRoute(target)) &&
      !agentSettingsPage(screenRoute(target)))
  )
    return target;
  const moved = canonicalRoute(target);
  const { returnTo } = readReturnTo(
    `?${new URLSearchParams({ returnTo: routePath(origin) })}`,
    returnPage(moved),
  );
  return returnTo ? { ...moved, returnTo } : target;
}

function withReturnTo(path, route) {
  if (!route.returnTo || !honoursReturnTo(route)) return path;
  const query = new URLSearchParams({ [returnParam]: route.returnTo });
  return `${path}${path.includes("?") ? "&" : "?"}${query}`;
}

/** The address of a route; a moved page's route gets the address of its new place. */
export function routePath(route) {
  const target = canonicalRoute(route);
  return withReturnTo(basePath(target), target);
}

// A chat link that opens the agent's pinboard, at a list: `?pinboard=1&list=<id>`.
function readPinboardQuery(search) {
  const query = new URLSearchParams(search);
  if (query.get("pinboard") !== "1") return {};
  const list = query.get("list");
  return {
    pinboard: true,
    ...(list && idPattern.test(list) ? { pinboardList: list } : {}),
  };
}

function pinboardQuery(route) {
  if (!route.pinboard) return "";
  const list = route.pinboardList
    ? `&list=${encodeURIComponent(route.pinboardList)}`
    : "";
  return `?pinboard=1${list}`;
}

function basePath(route) {
  if (route.view === "artifacts") return artifactsRoutePath(route);
  if (route.view === "files") return `/files${explorerQuery(route)}`;
  if (route.view === "control-room") {
    if (route.creating) return "/control-room/new";
    return route.orderId
      ? `/control-room/${encodeURIComponent(route.orderId)}`
      : "/control-room";
  }
  if (route.view === "inbox") return inboxRoutePath(route);
  if (route.view === "agents")
    return route.conversationId
      ? `/agents/${encodeURIComponent(route.assistantId)}/chats/${encodeURIComponent(route.conversationId)}${pinboardQuery(route)}`
      : route.teamId
        ? `/agents/${encodeURIComponent(route.assistantId)}/teams/${encodeURIComponent(route.teamId)}`
        : route.assistantId && route.pinboard
          ? `/agents/${encodeURIComponent(route.assistantId)}/pinboard`
          : route.assistantId && route.agentBrowser
            ? `/agents/${encodeURIComponent(route.assistantId)}/browser${route.takeover ? "?takeover=1" : ""}`
            : route.assistantId && route.agentMain
              ? `/agents/${encodeURIComponent(route.assistantId)}`
              : route.assistantId
                ? `/agents/${encodeURIComponent(route.assistantId)}/settings${agentSettingsQuery(route)}`
                : route.creating
                  ? `/agents?new=1${
                      route.forUser
                        ? `&${new URLSearchParams({ user: route.forUser })}`
                        : ""
                    }${
                      route.duplicate
                        ? `&${new URLSearchParams({ duplicate: route.duplicate })}`
                        : ""
                    }${
                      route.template
                        ? `&${new URLSearchParams({ template: route.template.id, revision: route.template.revision })}`
                        : ""
                    }`
                  : `/agents${agentsHubQuery(route)}`;
  if (route.view === "settings") return settingsRoutePath(route);
  if (route.view === "pipelines") return pipelineRoutePath(route);
  if (route.view === "projects") return projectsRoutePath(route);
  if (route.view === "workspace")
    return route.sessionId
      ? `/sessions/${encodeURIComponent(route.sessionId)}${route.mode ? `/${route.mode === "reader" ? "chat" : route.mode}` : ""}${route.mode === "files" ? explorerQuery(route) : ""}`
      : "/";
  if (route.view === "split") return `/views/${encodeURIComponent(route.viewId)}`;
  if (route.view === "connections") return connectionsRoutePath(route);
  if (route.view === "coding") return codingRoutePath(route);
  if (route.view === "craft") return craftRoutePath(route);
  if (route.view === "devices") return devicesRoutePath(route);
  if (route.view === "browsers") return browsersRoutePath(route);
  if (route.view === "mods" && route.docs)
    return `/mods/docs${route.docsTopic ? `/${route.docsTopic}` : ""}`;
  if (route.view === "mods" && route.modId === "docs") return "/mods/docs?mod=1";
  if (route.view === "mods")
    return route.modId ? `/mods/${encodeURIComponent(route.modId)}` : "/mods";
  if (route.view === "mod-page")
    return `/m/${route.modId}${route.page ? `/${route.page}` : ""}`;
  return `/${route.view}`;
}
export function defaultSessionMode(session, mobile) {
  return session.tool !== "shell" && session.purpose !== "login" && mobile
    ? "reader"
    : "terminal";
}
