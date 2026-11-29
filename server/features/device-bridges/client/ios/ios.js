import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { BlobCache } from "../blob-cache.js";
import { readConfig } from "../bridge-home.js";
import { CreatedSimulators, iosHome } from "./created.js";
import { REQUESTS, iosChannels } from "./ios-channels.js";
import { runTool, simctl as makeSimctl, simulatorSet } from "./simctl.js";
import { simulatorOps } from "./simulator-ops.js";
import { SimulatorTracker } from "./simulator-tracker.js";
import { xcodeStatus } from "./xcode.js";

/*
 * The iOS side of a running device bridge (`start`, start-command.js), the
 * counterpart of android.js: whether this Mac can run simulators (xcode.js), the
 * simulators it finds (simulator-tracker.js) and what AgentPier may do with them
 * (ios-channels.js, simulator-ops.js).
 *
 * - `capabilities()` is the hello's `{ "ios-simulator": { xcode, runtimes,
 *   deviceTypes, wda, problem } }` on a Mac, and `{}` elsewhere or with
 *   AGENTPIER_DEVICE_BRIDGE_IOS=off (the owner's switch, and what tests of other
 *   parts set, so they never reach this Mac's simulators). A failure to look is a
 *   problem (IOS_SETUP_FAILED), never a crash of `start`. `wda` stays
 *   `{ version: null, state: "absent" }` until the UI driver is set up.
 * - `welcomed(link)` sends the capabilities, starts the tracker and sends the
 *   simulators on that link now and at every change while it lives
 *   (`{ t: "simulators", list }`); the tracker stops with the link. A problem seen
 *   at the start (an unaccepted licence) is looked at again at each new link.
 * - The `ios.*` requests and the `ios` channel answer
 *   DEVICE_BRIDGE_IOS_UNAVAILABLE while simulators cannot be served.
 * - Unpairing keeps the simulators this bridge created (created.js).
 * - `stop()` and `stopNow()` end the tracker and what still runs.
 */
/**
 * Whether the owner allowed on this Mac that apps are installed on its simulators
 * and launched (config `simulatorApps`: `agentpier-device-bridge ios apps on`, or
 * `pair --allow-simulator-apps`). A simulator app runs as the owner's user on the
 * Mac, so the consent lives here and not in AgentPier, which the bridge does not
 * trust with it. Off unless the owner said so (SIMULATOR_APPS_DEFAULT).
 */
export const SIMULATOR_APPS_DEFAULT = false;
export const simulatorAppsAllowed = (config) =>
  typeof config?.simulatorApps === "boolean"
    ? config.simulatorApps
    : SIMULATOR_APPS_DEFAULT;

export async function startIos({
  home,
  env = process.env,
  platform = process.platform,
  run = runTool,
  spawn,
  cache: sharedCache = null,
  timers = globalThis,
  pollMs,
  freeBytes,
  log = () => {},
}) {
  const off = env.AGENTPIER_DEVICE_BRIDGE_IOS === "off";
  let status = null;
  const look = async () => {
    try {
      return await xcodeStatus({ run, env, platform });
    } catch (error) {
      log(`Could not look for Xcode (${error?.code || error?.name || "error"}).`);
      return {
        xcode: null,
        runtimes: [],
        deviceTypes: [],
        problem: "IOS_SETUP_FAILED",
        env,
      };
    }
  };
  if (!off) status = await look();
  if (status?.problem) log(`iOS Simulators cannot be served here (${status.problem}).`);

  const capabilities = () =>
    status
      ? {
          "ios-simulator": {
            xcode: status.xcode
              ? { version: status.xcode.version, build: status.xcode.build }
              : null,
            runtimes: status.runtimes,
            deviceTypes: status.deviceTypes,
            wda: { version: null, state: "absent" },
            apps: appsAllowed(),
            problem: status.problem,
          },
        }
      : {};

  // Read at every use: `ios apps on|off` applies to a running bridge at once.
  function appsAllowed() {
    try {
      return simulatorAppsAllowed(readConfig(home));
    } catch {
      return SIMULATOR_APPS_DEFAULT;
    }
  }
  let link = null;
  let parts = null;
  const send = (list) => {
    if (link && !link.mux.closed) link.mux.send({ t: "simulators", list });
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
      parts = {
        tracker,
        ops,
        created,
        ...iosChannels({ ops, tracker, created, appsAllowed }),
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

  return {
    capabilities,
    messages,
    /** Accepts an `ios` channel. */
    open(channel, message) {
      if (!parts) throw unavailable();
      return parts.open(channel, message);
    },
    async welcomed(current) {
      link = current;
      current.ended.then(() => {
        if (link !== current) return;
        link = null;
        parts?.tracker.stop();
      });
      if (!off && status?.problem) {
        const before = JSON.stringify(capabilities());
        status = await look();
        setUp();
        if (link === current && JSON.stringify(capabilities()) !== before)
          current.mux.send({ t: "capabilities", capabilities: capabilities() });
      }
      if (!parts || link !== current) return;
      const list = await parts.tracker.start();
      if (link === current) send(list);
    },
    async stop() {
      parts?.tracker.stop();
      parts?.ops.stopAll();
    },
    stopNow() {
      parts?.tracker.stop();
      parts?.ops.stopAll();
    },
  };
}
