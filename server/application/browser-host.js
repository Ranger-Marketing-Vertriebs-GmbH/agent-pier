import path from "node:path";
import { agentBrowserDetection } from "../features/assistants/agent-browser-detection.js";
import { BrowserLaunchCheck } from "../features/assistants/browser-launch-check.js";
import { installChromium } from "../features/tools/chromium-installer.js";
import { hostReady } from "../features/assistants/runtimes/runtime-for.js";

// Diagnostic sentences; the browser shows its own text for each code.
const messages = {
  BROWSER_NO_APP:
    "No browser app of its own is installed; the owner can install one under Browsers.",
  BROWSER_START_FAILED: "No installed browser app starts on this computer.",
};

/**
 * The host's browser app, with or without the agents feature: detection (the managed
 * Chrome for Testing below <dataDir>/clis first), the Linux launch check and the
 * managed browser's installer (**Install browser**). The agent graph uses the same
 * `detection` (agent-browser-detection.js) and session browsers use `detect()`.
 */
export function createBrowserHost({
  dataDir,
  platform = process.platform,
  env = process.env,
  check = new BrowserLaunchCheck({ enabled: platform === "linux" }),
  install = installChromium,
  detection = agentBrowserDetection(path.join(dataDir, "clis"), check, {
    platform,
    env,
  }),
}) {
  const root = path.join(dataDir, "clis");
  let installation = null;
  return {
    detection,
    prepare: () => detection.prepare(),
    /** The app a session browser starts, after the launch check; null without one. */
    async detect() {
      await detection.prepare();
      const found = detection.detect();
      if (!found.available || found.launch?.usable === false) return null;
      const { name, executablePath, visible, managed = false } = found;
      return { name, executablePath, visible, managed };
    },
    /**
     * Why browsers cannot start, as known now: `{ code, message }` or null. Only
     * another browser's app (no app of AgentPier's own for windows, reason "noApp")
     * is BROWSER_NO_APP too: a visible browser never opens on it, and **Install
     * browser** brings one.
     */
    problem() {
      const found = detection.detect();
      const code =
        !found.available || found.visible?.reason === "noApp"
          ? "BROWSER_NO_APP"
          : found.launch?.usable === false
            ? "BROWSER_START_FAILED"
            : null;
      return code && { code, message: messages[code] };
    },
    /**
     * Installs or updates the managed browser; a second call while one runs joins it.
     * `options` passes the installer's own settings (signal, fetch, manifest, …).
     */
    install(onProgress, options = {}) {
      installation ??= Promise.resolve()
        .then(() => install({ platform, env, ...options, root, progress: onProgress }))
        .finally(() => {
          installation = null;
        });
      return installation;
    },
    installing: () => !!installation,
  };
}

/**
 * Whether the managed browser must stay (its removal is refused): an agent browser
 * or a session browser runs (or is still exiting), or the running Gateway was started
 * with it and an agent has a browser profile there. Without one, a later switch-on
 * finds the browser gone and restarts first (web-tools-changes.js).
 */
export function managedBrowserInUse(services) {
  const assistants = services.assistants;
  const runtime = assistants?.runtime;
  const profiles = Object.values(runtime?.webTools?.browserProfiles || {});
  const compiled =
    hostReady(runtime) &&
    profiles.some((profile) => profile.agentId) &&
    runtime.webTools?.browserExecutable;
  return (
    !!assistants?.browsers?.running.size ||
    !!services.browserProcesses?.anyRunning() ||
    (typeof compiled === "string" &&
      compiled.startsWith(path.join(services.config.dataDir, "clis") + path.sep))
  );
}
