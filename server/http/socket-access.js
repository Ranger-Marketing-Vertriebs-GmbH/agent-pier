import { problem } from "../lib/storage.js";
import { serverMessages } from "../lib/i18n/de.js";

/**
 * Every WebSocket path the server accepts, one per kind. Each attacher matches its
 * upgrades with its pattern here, and the terminal attacher, which refuses every other
 * /api upgrade, skips them all. The first capture group is the target id. An attacher
 * answers every upgrade its pattern matches, so a pattern carries every limit that
 * decides whose the path is (the browser view's id length, a device id's form).
 */
export const terminalPath = /^\/api\/sessions\/([a-zA-Z0-9-]+)\/terminal$/;
export const chatPath = /^\/api\/sessions\/([a-zA-Z0-9_-]+)\/chat-stream$/;
export const agentChatPath = /^\/api\/assistant-conversations\/([^/]+)\/stream$/;
export const browserPath = /^\/api\/assistants\/([A-Za-z0-9_-]{1,100})\/browser-stream$/;
// The owner's view of a coding session's browser (browser-view-port.js).
export const sessionBrowserPath = /^\/api\/browsers\/([A-Za-z0-9_-]{1,100})\/stream$/;
export const devicePath = /^\/api\/devices\/(d-[0-9a-f]{12})\/stream$/;
export const dictationPath = /^\/api\/dictation\/stream$/;
export const livePath = /^\/api\/live$/;
// A device bridge's link (bridge-websocket.js): a machine path outside /api with
// its own token, like the MCP endpoint and agent hooks.
export const bridgePath = /^\/bridge\/connect$/;

export const socketPaths = [
  { kind: "terminal", pattern: terminalPath },
  { kind: "chat", pattern: chatPath },
  { kind: "agent-chat", pattern: agentChatPath },
  { kind: "browser", pattern: browserPath },
  { kind: "session-browser", pattern: sessionBrowserPath },
  { kind: "device", pattern: devicePath },
  { kind: "dictation", pattern: dictationPath },
  { kind: "live", pattern: livePath },
  { kind: "bridge", pattern: bridgePath },
];

/** Whether another attacher than the terminal one handles this upgrade path. */
export const ownSocketPath = (pathname) =>
  socketPaths.some(({ kind, pattern }) => kind !== "terminal" && pattern.test(pathname));

const targets = new WeakMap();

/**
 * The request target of an upgrade as a URL, read once for all attachers; it never
 * throws. A target that is no URL (`//`, `http://[`) is refused with 400 by the first
 * attacher that asks, and every attacher gets null and leaves the request alone.
 */
export function upgradeTarget(req, socket) {
  if (targets.has(req)) return targets.get(req);
  let url = null;
  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  }
  targets.set(req, url);
  return url;
}

const refused = () => problem(serverMessages.http.notFound, 404);

/**
 * The owner's agent chats and browser views under his privacy guard (owner-privacy.js):
 * a user's chat only under her opt-in, then from `since`; a user's own agent's browser
 * only under her opt-in. A target that does not exist passes to the attacher's own 404.
 */
function admitOwner(services, { kind, id }) {
  const privacy = services.ownerPrivacy;
  const store = services.assistants?.store;
  if (!privacy || !store) return {};
  if (kind === "agent-chat") {
    let conversation;
    try {
      conversation = store.getConversation(id);
    } catch {
      return {};
    }
    const { readable, since } = privacy.conversation(conversation);
    if (!readable) throw refused();
    return { since };
  }
  if (kind === "browser") {
    const agent = store.listAssistants().find((a) => a.id === id);
    if (agent && !privacy.agentContent(agent)) throw refused();
    if (agent && services.userScope?.ownerMayWatchBrowser?.(agent) === false)
      throw refused();
    // A user's own agent is hers: under her opt-in the owner watches, never drives.
    if (agent?.userAccess?.mode === "own") return { viewOnly: true };
  }
  return {};
}

/**
 * Decides, after the session check, whether a principal may open a socket, and with
 * what limits (`since` for an agent chat the owner reads under a user's opt-in). A
 * user opens an agent chat she owns, a browser view she may watch, dictation
 * (which uses the owner's speech connection) and the live channel, where every topic
 * passes `userMayWatch` (route-access.js); every other refusal looks like an unknown
 * path. The views of an Android device (`device`) and of a session browser
 * (`session-browser`) are the owner's alone.
 */
export function admitSocket(services, principal, { kind, id } = {}) {
  if (principal?.role === "owner") return admitOwner(services, { kind, id });
  if (principal?.role !== "user") throw refused();
  if (kind === "dictation" || kind === "live") return {};
  const scope = services.userScope;
  if (kind === "agent-chat" && scope?.conversationOf(principal, id)) return {};
  if (kind === "browser" && scope?.mayWatchBrowser(principal, id) === true) return {};
  throw refused();
}
