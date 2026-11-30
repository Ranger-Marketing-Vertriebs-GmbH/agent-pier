// Browsers for coding sessions on `services`: the owner's browsers, the sessions'
// grants, the one-session lease, one Chromium per browser and the actions behind the
// session tools (browser-mcp.js), with or without the agents feature.
import { BrowserLiveView } from "../features/assistants/browser-live-view.js";
import { BrowserActions } from "../features/browsers/browser-actions.js";
import { BrowserLease } from "../features/browsers/browser-lease.js";
import { sendBrowserNote } from "../features/browsers/browser-notes.js";
import { BrowserProcess } from "../features/browsers/browser-process.js";
import { BrowserStore } from "../features/browsers/browser-store.js";
import { SessionBrowserGrants } from "../features/browsers/session-browser-grants.js";
import { sessionBrowserAdapter } from "../features/browsers/browser-view-port.js";
import { sharedSource } from "../features/live/shared-source.js";
import { attachBrowserWebSocket } from "../http/browser-websocket.js";
import { sessionBrowserPath } from "../http/socket-access.js";
import { agentAndPrivacyChanges } from "./live-wiring.js";

const failed = (what) => (error) =>
  console.error(`AgentPier could not ${what}: ${error?.code || "unknown error"}`);

/**
 * One BrowserProcess per browser id, made on first use: its folder is the store's
 * and its settings (`settings(id)`) are read at every start. `options` are further
 * BrowserProcess options (tests pass a fake spawn).
 */
export function browserProcesses({ store, settings, options = {} }) {
  const processes = new Map();
  return {
    get(id) {
      if (!processes.has(id))
        processes.set(
          id,
          new BrowserProcess({
            ...options,
            directory: store.folder(id),
            settings: () => settings(id),
          }),
        );
      return processes.get(id);
    },
    running: (id) => !!processes.get(id)?.running(),
    /** Whether any browser runs (the managed Chromium must stay). */
    anyRunning: () => [...processes.values()].some((process) => process.running()),
    /** Ends browser `id` and forgets its process; resolves once it is gone. */
    async stop(id) {
      const process = processes.get(id);
      if (!process) return;
      processes.delete(id);
      await process.stop();
    },
    async stopAll() {
      const ids = [...processes.keys()];
      await Promise.all(ids.map((id) => this.stop(id)));
    },
  };
}

/**
 * The launch settings of browser `id`: the host's browser app, and the browser's own
 * headless and private-network switches; null without an app, or for a visible
 * browser on a host without a display (Linux), which then answers BROWSER_NO_APP.
 */
async function launchSettings(store, detect, id) {
  const browser = store.get(id);
  const app = browser && (await detect());
  if (!app?.executablePath) return null;
  if (!browser.headless && app.visible === false) return null;
  return {
    executablePath: app.executablePath,
    headless: browser.headless,
    allowPrivateNetwork: browser.allowPrivateNetwork,
  };
}

/**
 * Sets `services.browserStore`, `services.sessionBrowserGrants`,
 * `services.browserLease`, `services.browserProcesses`, `services.browserActions`,
 * `services.sessionBrowserLiveView` (the owner's live view and takeover) and
 * `services.browsers` (all of them, plus `detect()`, `remove(id)` and `reset(id)`
 * for the owner's routes). `config.sessionBrowsers` replaces what tests
 * replace: `detect` (the browser app) and `process` (BrowserProcess options).
 */
export function connectBrowsers(services) {
  const { config } = services;
  const options = config.sessionBrowsers ?? {};
  const detect = options.detect ?? (() => services.browserHost.detect());
  const store = new BrowserStore({ dataDir: config.dataDir });
  const grants = new SessionBrowserGrants({ dataDir: config.dataDir, store });
  const lease = new BrowserLease({
    onNote: ({ browserId, sessionIds, kind }) => {
      const browser = store.get(browserId);
      if (!browser) return;
      const at = Date.now();
      for (const sessionId of sessionIds)
        sendBrowserNote(services, sessionId, kind, browser, at);
    },
  });
  const processes = browserProcesses({
    store,
    settings: (id) => launchSettings(store, detect, id),
    options: options.process,
  });
  const actions = new BrowserActions({
    store,
    grants,
    lease,
    processes: (id) => processes.get(id),
    ...(options.lookup && { lookup: options.lookup }),
  });
  // The owner's live view, as the agents' (browser-view-port.js): a take marks the
  // lease, which refuses the sessions and tells them; its end hands it back.
  const view = sessionBrowserAdapter({
    store,
    processes,
    lease,
    sessionName: (id) => grants.session(id)?.name ?? null,
    lookup: options.lookup,
  });
  const liveView = new BrowserLiveView({
    browsers: view,
    onTake: (id) => view.taken(id),
    onRelease: (id, reason) => view.returned(id, reason),
    navigationPolicy: (id) => ({
      allowPrivateNetwork: store.get(id)?.allowPrivateNetwork === true,
    }),
    ...(options.lookup && { lookup: options.lookup }),
  });
  // The record goes first, so no new call finds the browser; the profile folder goes
  // only after its process has exited.
  async function remove(id) {
    const removed = store.remove(id);
    grants.dropBrowser(id);
    await processes.stop(id);
    actions.forget(id);
    store.removeFolder(id);
    return removed;
  }
  // The profile is cleared; the browser and its assignments stay.
  async function reset(id) {
    await processes.stop(id);
    actions.forget(id);
    store.removeFolder(id);
  }
  Object.assign(services, {
    browserStore: store,
    sessionBrowserGrants: grants,
    browserLease: lease,
    browserProcesses: processes,
    browserActions: actions,
    sessionBrowserLiveView: liveView,
    browsers: { store, grants, lease, processes, actions, detect, remove, reset },
  });
}

/**
 * The owner's live views of browsers: the agents' (/api/assistants/:id/browser-stream,
 * while the agent feature runs) and the coding sessions' (/api/browsers/:id/stream,
 * the owner's only). Sets `services.browserWss` and `services.sessionBrowserWss`.
 */
export function attachBrowserViews(server, services, { admit, effective }) {
  services.browserWss = attachBrowserWebSocket(server, {
    live: () => services.assistants?.liveView || null,
    login: services.identity,
    admit,
    effective,
    // Assignments and opt-ins change who may watch (socket-access.js); every open
    // view follows them through one listener per source.
    changes: sharedSource((fanout) => agentAndPrivacyChanges(services, fanout)),
  });
  services.sessionBrowserWss = attachBrowserWebSocket(server, {
    live: () => services.sessionBrowserLiveView || null,
    login: services.identity,
    admit,
    effective,
    path: sessionBrowserPath,
    kind: "session-browser",
  });
}

/** For a shutdown: every session browser view and takeover ends, then every browser. */
export async function shutdownBrowsers(services) {
  try {
    services.sessionBrowserLiveView?.close();
  } catch (error) {
    failed("close the session browser views")(error);
  }
  await services.browserProcesses?.stopAll().catch(failed("stop the session browsers"));
}
