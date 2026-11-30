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
import { browsersChanged } from "../features/browsers/live-topics.js";
import { sharedSource } from "../features/live/shared-source.js";
import { attachBrowserWebSocket } from "../http/browser-websocket.js";
import { browsersRoutes } from "../http/routes/browsers.js";
import { sessionBrowsersRoutes } from "../http/routes/session-browsers.js";
import { sessionBrowserPath } from "../http/socket-access.js";
import { agentAndPrivacyChanges } from "./live-wiring.js";

const failed = (what) => (error) =>
  console.error(`AgentPier could not ${what}: ${error?.code || "unknown error"}`);

/**
 * One BrowserProcess per browser id, made on first use: its folder is the store's
 * and its settings (`settings(id)`) are read at every start. `options` are further
 * BrowserProcess options (tests pass a fake spawn). `changed()` hears every start and
 * stop of one.
 *
 * `stop(id, after)` ends browser `id` for good or for a reset: from its first moment
 * until `after()` (the profile's removal) is done, no start of `id` gets a browser
 * (BROWSER_START_FAILED), and the process stays known, counting as running until it
 * has exited.
 */
export function browserProcesses({ store, settings, options = {}, changed = () => {} }) {
  const processes = new Map();
  // id -> how many stops of it run (a reset may meet a delete).
  const closing = new Map();
  const refuse = (id) => {
    if (closing.has(id))
      throw Object.assign(Error("BROWSER_START_FAILED"), {
        code: "BROWSER_START_FAILED",
      });
  };
  const exiting = (process) => process.running() || process.endings.size > 0;
  return {
    get(id) {
      if (!processes.has(id)) {
        const process = new BrowserProcess({
          ...options,
          directory: store.folder(id),
          // Checked again after the app's detection, which may take a while.
          settings: async () => {
            refuse(id);
            const found = await settings(id);
            refuse(id);
            return found;
          },
        });
        process.on("started", changed);
        process.on("stopped", changed);
        processes.set(id, process);
      }
      return processes.get(id);
    },
    running: (id) => !!processes.get(id)?.running(),
    /** Whether any browser runs or is still exiting (the managed Chromium must stay). */
    anyRunning: () => [...processes.values()].some(exiting),
    /** Ends browser `id`, then runs `after()`; resolves once both are done. */
    async stop(id, after = () => {}) {
      closing.set(id, (closing.get(id) ?? 0) + 1);
      try {
        const process = processes.get(id);
        if (process) {
          await process.stop();
          if (processes.get(id) === process) processes.delete(id);
        }
        await after();
      } finally {
        if (closing.get(id) > 1) closing.set(id, closing.get(id) - 1);
        else closing.delete(id);
      }
    },
    async stopAll() {
      const ids = [...processes.keys()];
      await Promise.all(ids.map((id) => this.stop(id)));
    },
  };
}

/**
 * The launch settings of browser `id`: the host's browser app, and the browser's own
 * headless and private-network switches; null without an app (BROWSER_NO_APP). A
 * visible browser needs an app of its own and a display, as the agents' windows do
 * (detectBrowser's `visible`): it never opens a window on another browser's app such
 * as the owner's Google Chrome (reason "noApp": BROWSER_NO_APP, the owner installs
 * one), nor on a host without a display (reason "noDisplay": BROWSER_NO_DISPLAY, the
 * owner turns on Headless). A headless browser starts on any app.
 */
async function launchSettings(store, detect, id) {
  const browser = store.get(id);
  const app = browser && (await detect());
  if (!app?.executablePath) return null;
  if (!browser.headless && app.visible?.available === false) {
    if (app.visible.reason !== "noDisplay") return null;
    throw Object.assign(Error("BROWSER_NO_DISPLAY"), { code: "BROWSER_NO_DISPLAY" });
  }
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
 * `services.browsers` (all of them, plus `detect()`, `problem()`, `installing()`,
 * `remove(id)` and `reset(id)` for the owner's routes). `config.sessionBrowsers`
 * replaces what tests replace: `detect` (the browser app), `problem` (the host's)
 * and `process` (BrowserProcess options).
 *
 * Every change of the store, the grants, a process and the lease signals the live
 * topics `browsers` and `session.browsers` (features/browsers/live-topics.js), and so
 * does the end of a lease (one timer per browser) and every write of the managed
 * browser's install job.
 */
export function connectBrowsers(services) {
  const { config } = services;
  const options = config.sessionBrowsers ?? {};
  const detect = options.detect ?? (() => services.browserHost.detect());
  const problem = options.problem ?? (() => services.browserHost?.problem() ?? null);
  const changed = () => browsersChanged(services.live);
  const expiries = new Map();
  // A lease ends without a call: the topics hear it when it has run out. The holder's
  // calls extend it unannounced, so the timer looks again when it fires.
  const expire = (browserId) => {
    clearTimeout(expiries.get(browserId));
    expiries.delete(browserId);
    const until = lease.until(browserId);
    if (until === null) return false;
    const timer = setTimeout(
      () => {
        if (!expire(browserId)) changed();
      },
      until - Date.now() + 50,
    );
    timer.unref?.();
    expiries.set(browserId, timer);
    return true;
  };
  const leaseChanged = (browserId) => {
    changed();
    if (browserId) expire(browserId);
  };
  const store = new BrowserStore({ dataDir: config.dataDir, onChange: changed });
  const grants = new SessionBrowserGrants({ dataDir: config.dataDir, store });
  grants.onChange = changed;
  const lease = new BrowserLease({
    onChange: leaseChanged,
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
    changed,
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
  // The owner's takeover of `id` ends at once (the sessions are told, unless the
  // browser is gone), and the sessions' requests for one are dropped.
  function endTakeover(id) {
    liveView.endTakeover(id);
    lease.ownerHandBack(id);
    lease.dismiss(id);
  }
  // The profile folder goes only after the process has exited; no browser starts on
  // it meanwhile (browserProcesses).
  const clear = (id) =>
    processes.stop(id, () => {
      actions.forget(id);
      store.removeFolder(id);
    });
  // The record goes first, so no new call finds the browser.
  async function remove(id) {
    const removed = store.remove(id);
    grants.dropBrowser(id);
    endTakeover(id);
    await clear(id);
    return removed;
  }
  // The profile is cleared; the browser and its assignments stay.
  async function reset(id) {
    endTakeover(id);
    await clear(id);
  }
  // The managed browser's install job decides `host` of the browsers topic.
  const { installer } = services;
  const installing = () =>
    installer?.records?.chromium?.status === "running" ||
    !!services.browserHost?.installing?.();
  if (installer) {
    const previous = installer.onChange;
    installer.onChange = (tool) => {
      previous?.(tool);
      if (tool === "chromium") changed();
    };
  }
  Object.assign(services, {
    browserStore: store,
    sessionBrowserGrants: grants,
    browserLease: lease,
    browserProcesses: processes,
    browserActions: actions,
    sessionBrowserLiveView: liveView,
    browsers: {
      store,
      grants,
      lease,
      processes,
      actions,
      detect,
      problem,
      installing,
      remove,
      reset,
    },
  });
}

/** Mounts the owner's browser routes and a session's browser routes. */
export function mountBrowsers(services, mount) {
  mount(browsersRoutes(services));
  mount(sessionBrowsersRoutes(services));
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
