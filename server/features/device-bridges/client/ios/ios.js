import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { BlobCache } from "../blob-cache.js";
import { readConfig, writeConfig } from "../bridge-home.js";
import { CreatedSimulators, iosHome } from "./created.js";
import { REQUESTS, iosChannels } from "./ios-channels.js";
import { runTool, simctl as makeSimctl, simulatorSet } from "./simctl.js";
import { simulatorOps } from "./simulator-ops.js";
import { SimulatorTracker } from "./simulator-tracker.js";
import { wdaOps } from "./wda-ops.js";
import { WDA_PORTS, WdaRunners } from "./wda-runner.js";
import { simulatorArch, wdaSetup } from "./wda-setup.js";
import { runtimesOf, xcodeStatus } from "./xcode.js";

/*
 * The iOS side of a running device bridge (`start`, start-command.js), the
 * counterpart of android.js: whether this Mac can run simulators (xcode.js), the
 * simulators it finds (simulator-tracker.js) and what AgentPier may do with them
 * (ios-channels.js, simulator-ops.js), and WebDriverAgent for their screens
 * (wda-setup.js fetches the pinned runner on demand, wda-runner.js runs one per
 * simulator, wda-ops.js answers the UI requests).
 *
 * - `capabilities()` is the hello's `{ "ios-simulator": { xcode, runtimes,
 *   deviceTypes, wda, problem } }` on a Mac, and `{}` elsewhere or with
 *   AGENTPIER_DEVICE_BRIDGE_IOS=off (the owner's switch, and what tests of other
 *   parts set, so they never reach this Mac's simulators). A failure to look is a
 *   problem (IOS_SETUP_FAILED), never a crash of `start`. `wda` is
 *   `{ version, state, problem }` of wda-setup.js (absent until the first use
 *   fetches the runner); its problem (WDA_DOWNLOAD_FAILED, WDA_FAILED) concerns the
 *   screen only, so simctl's operations go on.
 * - `welcomed(link)` sends the capabilities, starts the tracker and sends the
 *   simulators on that link now and at every change while it lives
 *   (`{ t: "simulators", list }`); the tracker stops with the link. A problem seen
 *   at the start (an unaccepted licence) is looked at again at each new link.
 * - The `ios.*` requests and the `ios` channel answer
 *   DEVICE_BRIDGE_IOS_UNAVAILABLE while simulators cannot be served, except
 *   `ios.settings { apps }`, the owner's simulator apps switch in AgentPier: it
 *   writes `simulatorApps` to the config (as `ios apps on|off` does; the last
 *   change wins), tells the new capability and answers `{ apps }`, also while
 *   Xcode has a problem.
 * - Unpairing keeps the simulators this bridge created (created.js).
 * - `stop()` and `stopNow()` end the tracker, the WebDriverAgent runners and what
 *   still runs; a start after a crash ends the runners the last run left.
 */
/**
 * Whether the owner allows on this Mac that apps are installed on its simulators
 * and files copied into them (config `simulatorApps`: `agentpier-device-bridge ios
 * apps off|on`, or `pair --no-simulator-apps`). A simulator app runs as the owner's
 * user on the Mac, so the choice lives here and not in AgentPier, which the bridge
 * does not trust with it. Allowed unless the owner turned it off
 * (SIMULATOR_APPS_DEFAULT).
 */
export const SIMULATOR_APPS_DEFAULT = true;
// Every request the iOS side answers: the simulators' (ios-channels.js) and the
// owner's switch.
export const IOS_REQUESTS = Object.freeze([...REQUESTS, "ios.settings"]);
export const simulatorAppsAllowed = (config) =>
  typeof config?.simulatorApps === "boolean"
    ? config.simulatorApps
    : SIMULATOR_APPS_DEFAULT;

// The problems of the Xcode itself, before anything simulator-specific.
const BASE_PROBLEMS = ["XCODE_MISSING", "XCODE_LICENSE", "XCODE_FIRST_LAUNCH"];
// How often a problem (an unaccepted licence, no runtime) is looked at again.
export const RECHECK_MS = 60_000;
// A test's fake Xcode or simulator set must be named by an absolute path: anything
// else would fall back to the Mac's own tools and simulators.
const overrideUsable = (value) =>
  value === undefined || value === "" || path.isAbsolute(value);

export async function startIos({
  home,
  env = process.env,
  platform = process.platform,
  run = runTool,
  spawn,
  fetch: fetchImpl = globalThis.fetch,
  arch = null,
  manifest = iosManifest,
  wdaPorts = WDA_PORTS,
  wdaStartMs,
  cache: sharedCache = null,
  timers = globalThis,
  pollMs,
  recheckMs = RECHECK_MS,
  freeBytes,
  log = () => {},
}) {
  const off = env.AGENTPIER_DEVICE_BRIDGE_IOS === "off";
  const unusable =
    !overrideUsable(env.AGENTPIER_DEVICE_BRIDGE_XCRUN) ||
    !overrideUsable(env.AGENTPIER_DEVICE_BRIDGE_SIM_SET);
  const setupFailed = () => ({
    xcode: null,
    runtimes: [],
    deviceTypes: [],
    problem: "IOS_SETUP_FAILED",
    env,
  });
  let status = null;
  const look = async () => {
    if (unusable) return setupFailed();
    try {
      return await xcodeStatus({ run, env, platform });
    } catch (error) {
      log(`Could not look for Xcode (${error?.code || error?.name || "error"}).`);
      return setupFailed();
    }
  };
  if (!off) status = await look();
  if (unusable)
    log(
      "AGENTPIER_DEVICE_BRIDGE_XCRUN and AGENTPIER_DEVICE_BRIDGE_SIM_SET must be absolute paths; no simulators are served.",
    );
  if (status?.problem) log(`iOS Simulators cannot be served here (${status.problem}).`);
  const simArch = arch ?? (status ? await simulatorArch({ run }) : null);

  const capabilities = () =>
    status
      ? {
          "ios-simulator": {
            xcode: status.xcode
              ? { version: status.xcode.version, build: status.xcode.build }
              : null,
            runtimes: status.runtimes,
            deviceTypes: status.deviceTypes,
            wda: parts?.setup.capability() ?? {
              version: manifest.wda.version,
              state: "absent",
              problem: null,
            },
            apps: appsAllowed(),
            problem: status.problem,
          },
        }
      : {};

  // Read at every use: `ios apps on|off` applies to a running bridge at once. A
  // config that cannot be read may hold an "off", so it counts as off.
  function appsAllowed() {
    try {
      return simulatorAppsAllowed(readConfig(home));
    } catch {
      return false;
    }
  }
  let link = null;
  let parts = null;
  // Ends what the bridge's stop must not wait for (the runner's download).
  const stopping = new AbortController();
  let told = null;
  let recheck = null;
  let stopped = false;
  const send = (list) => {
    if (link && !link.mux.closed) link.mux.send({ t: "simulators", list });
  };
  // What the capabilities say now, on the current link, when it changed.
  const tell = () => {
    if (!link || link.mux.closed) return;
    const text = JSON.stringify(capabilities());
    if (text === told) return;
    told = text;
    link.mux.send({ t: "capabilities", capabilities: capabilities() });
  };
  // Every poll's answer names the runtimes: a runtime installed or removed in Xcode
  // (and a changed consent) reaches AgentPier within a poll.
  const listed = (answer) => {
    if (!status || status.problem === "IOS_SETUP_FAILED") return;
    const lists = runtimesOf(answer);
    if (!status.problem || status.problem === "NO_RUNTIME")
      status = {
        ...status,
        ...lists,
        problem: lists.runtimes.length ? null : "NO_RUNTIME",
      };
    tell();
  };
  // The simulators' side, once this Mac can serve them.
  const setUp = () => {
    if (parts || !status || status.problem) return parts;
    try {
      const simctl = makeSimctl({ run, env: status.env, set: simulatorSet(env) });
      const created = new CreatedSimulators(path.join(iosHome(home), "created.json"));
      const tracker = new SimulatorTracker({
        simctl,
        created,
        onChange: send,
        onList: listed,
        timers,
        ...(pollMs && { pollMs }),
        log,
      });
      const cache = sharedCache ?? new BlobCache({ dir: path.join(home.cache, "blobs") });
      const runDir = path.join(home.cache, "ios-run");
      // Apps an earlier run left unpacked (it ended during an install).
      fs.rmSync(runDir, { recursive: true, force: true });
      const ops = simulatorOps({
        simctl,
        tracker,
        created,
        cache,
        runDir,
        diagnostics:
          env.AGENTPIER_DEVICE_BRIDGE_DIAGNOSTICS ||
          path.join(env.HOME || os.homedir(), "Library", "Logs", "DiagnosticReports"),
        ...(spawn && { spawn }),
        ...(freeBytes && { freeBytes }),
        log,
      });
      const setup = wdaSetup({
        signal: stopping.signal,
        home,
        manifest,
        arch: simArch,
        fetch: fetchImpl,
        onChange: () => tell(),
        log,
      });
      const runners = new WdaRunners({
        setup,
        simctl,
        tracker,
        home,
        manifest,
        ports: wdaPorts,
        ...(wdaStartMs && { startMs: wdaStartMs }),
        log,
      });
      // Runners an earlier run left (it ended without its stop).
      runners.reclaim();
      const all = { ...ops, ...wdaOps({ runners, setup }) };
      parts = {
        tracker,
        ops,
        created,
        setup,
        runners,
        ...iosChannels({ ops: all, tracker, created, appsAllowed, runners }),
      };
    } catch (error) {
      status = { ...status, problem: "IOS_SETUP_FAILED" };
      log(
        `Could not set up the iOS Simulators (${error?.code || error?.name || "error"}).`,
      );
    }
    return parts;
  };
  setUp();

  // Starts the tracker on the current link and sends its first list.
  const track = async () => {
    const current = link;
    if (!parts || !current) return;
    const list = await parts.tracker.start();
    if (link === current) send(list);
  };
  // A problem is looked at again every `recheckMs` (and at each new link) until
  // it is gone; then the simulators are set up and followed.
  const lookAgain = async () => {
    timers.clearTimeout(recheck);
    recheck = null;
    if (off || stopped || !status?.problem || unusable) return;
    const before = status.problem;
    status = await look();
    if (stopped) return;
    setUp();
    tell();
    if (!status.problem && before) {
      log("iOS Simulators can be served now.");
      await track();
    }
    if (status.problem && !stopped) {
      recheck = timers.setTimeout(lookAgain, recheckMs);
      recheck?.unref?.();
    }
  };
  if (status?.problem && !unusable) {
    recheck = timers.setTimeout(lookAgain, recheckMs);
    recheck?.unref?.();
  }

  const unavailable = () =>
    bridgeError("DEVICE_BRIDGE_IOS_UNAVAILABLE", status?.problem ?? undefined);
  const messages = Object.fromEntries(
    REQUESTS.map((type) => [
      type,
      (message) => {
        if (!parts) throw unavailable();
        return parts.messages[type](message);
      },
    ]),
  );
  // The owner's switch in AgentPier; a running bridge reads the config at every use.
  messages["ios.settings"] = (message) => {
    if (!status) throw unavailable();
    const config = readConfig(home);
    if (!config) throw bridgeError("DEVICE_BRIDGE_CONFIG_FAILED");
    writeConfig(home, { ...config, simulatorApps: message.apps === true });
    log(`Simulator apps turned ${message.apps === true ? "on" : "off"} from AgentPier.`);
    tell();
    return { apps: appsAllowed() };
  };
  const end = () => {
    stopped = true;
    timers.clearTimeout(recheck);
    recheck = null;
    parts?.tracker.stop();
    parts?.ops.stopAll();
    parts?.runners.endAll();
    stopping.abort();
  };

  return {
    capabilities,
    /**
     * The Xcode this side found, as xcode.js `xcodeBase` says it (the iPhones'
     * side takes it instead of asking xcodebuild again), or null when it has none
     * to tell (off a Mac, switched off, or a lookup that failed).
     */
    xcodeBase() {
      if (!status) return null;
      const problem = BASE_PROBLEMS.includes(status.problem) ? status.problem : null;
      if (!status.xcode && !problem) return null;
      return { xcode: status.xcode, problem, env: status.env };
    },
    messages,
    /** Accepts an `ios` channel. */
    open(channel, message) {
      if (!parts) throw unavailable();
      return parts.open(channel, message);
    },
    async welcomed(current) {
      link = current;
      // What the hello said.
      told = JSON.stringify(capabilities());
      current.ended.then(() => {
        if (link !== current) return;
        link = null;
        parts?.tracker.stop();
      });
      if (status?.problem) await lookAgain();
      else await track();
    },
    async stop() {
      end();
    },
    stopNow: end,
  };
}
