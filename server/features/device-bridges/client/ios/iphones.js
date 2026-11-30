import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { readConfig, writeConfig } from "../bridge-home.js";
import { devicectl as makeDevicectl } from "./devicectl.js";
import { IPHONE_REQUESTS, iphoneChannels } from "./iphone-channels.js";
import { iphoneOps } from "./iphone-ops.js";
import { IphoneTracker } from "./iphone-tracker.js";
import { IPHONE_WDA_REQUESTS, iphoneWda } from "./iphone-wda.js";
import { runTool } from "./simctl.js";
import { TEAM_ID, paidTeams, teamProblem, xcodeTeams } from "./teams.js";
import { xcodeBase } from "./xcode.js";

/*
 * The real iPhones of a running device bridge on a Mac (`start`,
 * start-command.js), the counterpart of ios.js for the simulators.
 *
 * - `capabilities()` is the hello's `{ "ios-device": { xcode, devicectl, teams,
 *   team, wda, problem } }` on a Mac (bridge-hello.js keeps it bounded), and `{}`
 *   elsewhere or with AGENTPIER_DEVICE_BRIDGE_IOS=off (the stage-2 switch, which
 *   tests of other parts set). The Xcode is xcode.js's: DEVELOPER_DIR, else what
 *   xcode-select names, else /Applications/Xcode.app when that names the Command
 *   Line Tools. `teams` are the paid teams Xcode lists (teams.js), `team` the one
 *   the owner chose (config `iosTeam`), its name null when Xcode does not list it.
 *   `problem`, first that applies: XCODE_MISSING, XCODE_LICENSE,
 *   XCODE_FIRST_LAUNCH, DEVICECTL_FAILED (`list devices` failed twice in a row,
 *   or before it ever worked),
 *   XCODE_NO_ACCOUNT, TEAM_FREE, TEAM_UNKNOWN, TEAM_NOT_SET. `wda` is the UI
 *   driver's state, absent until it is built.
 * - `welcomed(link)` sends the capabilities and the iPhones the tracker finds
 *   (iphone-tracker.js, `{ t: "iphones", list }`) on that link now and at every
 *   change while it lives; the tracker stops with the link. Every read tells a
 *   changed capability, so a team set on the Mac (`ios team`) reaches AgentPier
 *   within a poll. The teams, and an Xcode problem, are looked at again every
 *   `recheckMs` while linked.
 * - `setTeam(id)` is AgentPier's team select (`ios.settings { team }`,
 *   ios-router.js): `id` must be a paid team Xcode lists now, else
 *   DEVICE_BRIDGE_TEAM_UNKNOWN and the config stays; null clears it. It writes the
 *   config, tells the capability and resolves `{ team }`.
 * - `messages` and `open` are the iPhones' `ios.*` operations and `ios` channel
 *   (iphone-channels.js, iphone-ops.js: apps, install, launch, terminate, URLs,
 *   files, crash reports and logs), DEVICE_BRIDGE_IOS_UNAVAILABLE while Xcode has
 *   a problem, and the screen through WebDriverAgent (iphone-wda.js:
 *   `ios.prepare`, `ios.ui.*`, `ios.forget`, `screenshot`, `source`, `video`).
 *   `cache` is the blob cache the installs and pushes read. `driver` is the
 *   phones' UI driver for URLs, `{ openUrl(udid, url) -> Promise<boolean> }` (true:
 *   it opened the URL), by default the running runner of iphone-wda.js. `wda` in
 *   the capability is the UI driver's build (wda-device-build.js), absent until
 *   the first use builds it.
 * - Nothing here logs an account or an email; a team id may be logged. A failed
 *   devicectl call's own description goes to the bridge's log only (devicectl.js),
 *   never to AgentPier.
 */
export const RECHECK_MS = 60_000;

const inert = {
  available: false,
  capabilities: () => ({}),
  messages: {},
  open: () => {
    throw bridgeError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
  },
  setTeam: async () => {
    throw bridgeError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
  },
  welcomed: () => {},
  stop: async () => {},
  stopNow: () => {},
};

/** The team id the owner chose in `config`, or null. */
export const chosenTeam = (config) =>
  typeof config?.iosTeam === "string" && TEAM_ID.test(config.iosTeam)
    ? config.iosTeam
    : null;

export async function startIphones({
  home,
  env = process.env,
  platform = process.platform,
  run = runTool,
  exists,
  xcodes,
  xcode = null,
  manifest = iosManifest,
  cache = null,
  driver = null,
  spawn,
  fetch: fetchImpl = globalThis.fetch,
  wdaPorts,
  wdaStartMs,
  wdaForgetUninstallMs,
  timers = globalThis,
  now,
  pollMs,
  recheckMs = RECHECK_MS,
  log = () => {},
}) {
  if (env.AGENTPIER_DEVICE_BRIDGE_IOS === "off" || platform !== "darwin") return inert;
  const fake = env.AGENTPIER_DEVICE_BRIDGE_XCRUN;
  if (fake !== undefined && fake !== "" && !path.isAbsolute(fake)) {
    log("AGENTPIER_DEVICE_BRIDGE_XCRUN must be an absolute path; no iPhones are served.");
    return inert;
  }
  const look = async () => {
    try {
      return await xcodeBase({
        run,
        env,
        platform,
        ...(exists && { exists }),
        ...(xcodes && { xcodes }),
      });
    } catch (error) {
      log(`Could not look for Xcode (${error?.code || error?.name || "error"}).`);
      return { xcode: null, problem: "XCODE_MISSING", env };
    }
  };
  // What the simulators' side found already (ios.js `xcodeBase`), else our own look.
  let base = xcode ?? (await look());
  // The teams Xcode listed at the last read that worked.
  let teams = (await xcodeTeams({ run, env })) ?? [];
  let link = null;
  let told = null;
  let recheck = null;
  let stopped = false;
  let tracker = null;
  let served = null;
  let ops = null;
  let wda = null;
  // Ends what the bridge's stop must not wait for (the source download, a build).
  const stopping = new AbortController();

  // Read at every use: `ios team` applies to a running bridge.
  const team = () => {
    try {
      return chosenTeam(readConfig(home));
    } catch {
      return null;
    }
  };
  const problem = () => {
    if (base.problem) return base.problem;
    if (!tracker || tracker.failing) return "DEVICECTL_FAILED";
    return teamProblem(teams, team());
  };
  const capabilities = () => {
    const id = team();
    return {
      "ios-device": {
        xcode: base.xcode
          ? { version: base.xcode.version, build: base.xcode.build }
          : null,
        devicectl: tracker?.devicectl.version() ?? null,
        teams: paidTeams(teams),
        team: id
          ? {
              id,
              name: teams.find((entry) => entry.id === id && !entry.free)?.name ?? null,
            }
          : null,
        wda: wda?.build.capability() ?? {
          version: manifest.wdaSource.version,
          state: "absent",
          problem: null,
        },
        problem: problem(),
      },
    };
  };
  const tell = () => {
    if (!link || link.mux.closed) return;
    const text = JSON.stringify(capabilities());
    if (text === told) return;
    told = text;
    link.mux.send({ t: "capabilities", capabilities: capabilities() });
  };
  const send = (list) => {
    if (link && !link.mux.closed) link.mux.send({ t: "iphones", list });
  };
  // The tracker, once this Mac's Xcode can run devicectl; its first read tells
  // whether devicectl works.
  const setUp = () => {
    if (tracker || base.problem) return;
    const runDir = path.join(home.cache, "ios-device-run");
    // Answers an earlier run left (it ended during a call).
    fs.rmSync(runDir, { recursive: true, force: true });
    tracker = new IphoneTracker({
      devicectl: makeDevicectl({ run, env: base.env, runDir, log }),
      onChange: (list) => {
        wda?.listChanged(list);
        send(list);
      },
      onRead: () => tell(),
      timers,
      ...(now && { now }),
      ...(pollMs && { pollMs }),
      log,
    });
    wda = iphoneWda({
      home,
      env,
      xcode: () => base,
      team,
      devicectl: tracker.devicectl,
      tracker,
      manifest,
      fetch: fetchImpl,
      ...(wdaPorts && { ports: wdaPorts }),
      ...(wdaStartMs && { startMs: wdaStartMs }),
      ...(wdaForgetUninstallMs && { forgetUninstallMs: wdaForgetUninstallMs }),
      signal: stopping.signal,
      run,
      runDir: path.join(home.cache, "ios-device-run"),
      onChange: () => tell(),
      onForget: (udid) => ops?.forget(udid),
      log,
    });
    ops = iphoneOps({
      devicectl: tracker.devicectl,
      cache,
      runDir,
      run,
      env: base.env,
      driver: driver ?? { openUrl: (udid, url) => wda.openUrl(udid, url) },
      tracker,
      ...(spawn && { spawn }),
      ...(now && { now }),
      log,
    });
    served = iphoneChannels({ ops, tracker });
    // Not waited for: the link need not wait for devicectl. Its first answer is
    // told in the capability (onRead).
    tracker.refresh().catch(() => {});
  };
  setUp();
  if (base.problem) log(`iPhones cannot be served here (${base.problem}).`);

  const track = async () => {
    const current = link;
    if (!tracker || !current) return;
    const list = await tracker.start();
    if (link === current) send(list);
  };
  // The teams (an account signed in or out in Xcode) and an Xcode problem, again.
  const lookAgain = async () => {
    timers.clearTimeout(recheck);
    recheck = null;
    if (stopped || !link) return;
    teams = (await xcodeTeams({ run, env })) ?? teams;
    if (base.problem) {
      base = await look();
      if (!base.problem) {
        log("iPhones can be served now.");
        setUp();
        await track();
      }
    }
    if (stopped) return;
    tell();
    if (link) {
      recheck = timers.setTimeout(lookAgain, recheckMs);
      recheck?.unref?.();
    }
  };
  const end = () => {
    stopped = true;
    timers.clearTimeout(recheck);
    recheck = null;
    tracker?.stop();
    ops?.stopAll();
    wda?.stop();
    stopping.abort();
  };
  const serving = () => {
    if (!served) throw bridgeError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
    return served;
  };

  return {
    available: true,
    capabilities,
    messages: Object.fromEntries([
      ...IPHONE_REQUESTS.map((type) => [
        type,
        (message) => serving().messages[type](message),
      ]),
      ...IPHONE_WDA_REQUESTS.map((type) => [
        type,
        (message) => {
          serving();
          return wda.messages[type](message);
        },
      ]),
    ]),
    open(channel, message) {
      const all = serving();
      return wda.serves(message?.op)
        ? wda.open(channel, message)
        : all.open(channel, message);
    },
    /**
     * Forgets iPhone `udid` on the bridge's side (`ios.forget`, the owner forgot
     * it): ends the consoles of the apps AgentPier launched on it and drops their
     * lines. Unpairing ends the bridge, which drops them all (`stop`).
     */
    forgetIphone: (udid) => ops?.forget(udid),
    /** The tracker's iPhone `udid`, or null. */
    iphone: (udid) => tracker?.get(udid) ?? null,
    async setTeam(id) {
      teams = (await xcodeTeams({ run, env })) ?? teams;
      if (id !== null) {
        const listed =
          typeof id === "string" &&
          TEAM_ID.test(id) &&
          teams.some((entry) => entry.id === id && !entry.free);
        if (!listed) throw bridgeError("DEVICE_BRIDGE_TEAM_UNKNOWN");
      }
      const config = readConfig(home);
      if (!config) throw bridgeError("DEVICE_BRIDGE_CONFIG_FAILED");
      const { iosTeam: _previous, ...rest } = config;
      writeConfig(home, id === null ? rest : { ...rest, iosTeam: id });
      log(
        id === null
          ? "Apple team cleared from AgentPier."
          : `Apple team set to ${id} from AgentPier.`,
      );
      tell();
      return { team: capabilities()["ios-device"].team };
    },
    async welcomed(current) {
      link = current;
      told = JSON.stringify(capabilities());
      current.ended.then(() => {
        if (link !== current) return;
        link = null;
        timers.clearTimeout(recheck);
        recheck = null;
        tracker?.stop();
      });
      await track();
      await lookAgain();
    },
    async stop() {
      end();
    },
    stopNow: end,
  };
}
