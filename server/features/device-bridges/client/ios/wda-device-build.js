import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { downloadPinned } from "../pinned-fetch.js";
import { extractZip } from "../zip-extract.js";
import { endStray, startXcodebuild } from "./xcodebuild-run.js";

/*
 * WebDriverAgent for the real iPhones of a bridge Mac: built here from the pinned
 * source (devices/ios-manifest.js `wdaSource`) and signed with the Apple team the
 * owner chose on this Mac (iphones.js). A prebuilt runner cannot be signed for a
 * phone without this build anyway.
 *
 * - The source is fetched once per version into `<cache>/wda-source/<version>/`
 *   from the pin's hosts, its size and SHA-256 checked, and unpacked by
 *   zip-extract.js below its one top folder with no links.
 * - One build per key `<version>-<Xcode build>-<team>`, in
 *   `<cache>/wda-device/<key>/`: `build.json { state: "ready", app, xctestrun,
 *   runnerId, devices: [udid], at }` once it is done, the derived data in `dd/`
 *   (never Xcode's own DerivedData), and `build.log`, the last 1 MiB of
 *   xcodebuild's output, which stays on this Mac. Folders of other keys are removed
 *   after a build succeeds.
 * - The bundle id is `dev.agentpier.wda.<team in lower case>`, the runner
 *   `<that>.xctrunner`: Facebook's id cannot be registered by another team. The
 *   build is `xcodebuild build-for-testing -destination id=<udid>
 *   -allowProvisioningUpdates -allowProvisioningDeviceRegistration` with automatic
 *   signing, so the phone it is built for is registered in the team and Xcode's team
 *   profile covers it. A second phone uses the same build; when its install fails
 *   because the profile lacks it, `ensure({ register: true })` builds again for it
 *   (iphone-runner.js), in the same derived data.
 * - Only on demand (`ensure`, the first screen use of an iPhone or `ios.prepare`),
 *   one build at a time per bridge home, behind `wda-device/.lock` (`{ pid,
 *   started }`). A lock whose process no longer runs with that start time (a
 *   crash, a reboot) is taken over; a live one is waited for, and is no failure.
 * - Signing needs the login keychain of the owner's desktop session: a bridge
 *   started over SSH gets "User interaction is not allowed" (or codesign's
 *   errSecInternalComponent), and a key codesign may not use yet makes it wait for
 *   the owner's click on the desktop. Both, and a codesign that prints nothing for
 *   `hangMs` (60 s; our xcodebuild is then ended), are WDA_KEYCHAIN_LOCKED.
 *   "Revoke certificate" / "private key is not installed" / "No signing
 *   certificate" (no Apple Development certificate with its key on this Mac) and
 *   profile or registration errors are WDA_SIGNING_FAILED, "No Accounts" and "No
 *   account for team" XCODE_NO_ACCOUNT,
 *   anything else WDA_BUILD_FAILED, a failed fetch WDA_DOWNLOAD_FAILED.
 * - `capability()` is the hello's `wda: { version, state, problem }`: absent,
 *   downloading, building, ready or failed for the current key. A failed key is
 *   built again only with `ensure({ retry: true })` (the owner's "Try again"), for
 *   a new team or Xcode build, or after the bridge restarts.
 */
export const HANG_MS = 60_000;
export const BUILD_MS = 30 * 60_000;
const BUILD_JSON = "build.json";
const READY = "ready.json";
const LOCK = ".lock";
const APP = "WebDriverAgentRunner-Runner.app";
const XCTESTRUN = /^WebDriverAgentRunner_iphoneos[\w.-]*\.xctestrun$/;
// Xcode's words for what keeps it from signing, first match wins.
const PROBLEMS = [
  [/User interaction is not allowed|errSecInternalComponent/, "WDA_KEYCHAIN_LOCKED"],
  [
    /Revoke certificate|private key is not installed|No signing certificate/i,
    "WDA_SIGNING_FAILED",
  ],
  [/No Accounts|No account for team/i, "XCODE_NO_ACCOUNT"],
  [
    /provisioning profile|No profiles for|not registered|requires a development team|device .*registered|Signing for .* requires/i,
    "WDA_SIGNING_FAILED",
  ],
];
const CODESIGN_LINE = /^\s*(?:CodeSign |Signing Identity:|.*\/usr\/bin\/codesign )/;

/** The bundle id of AgentPier's WebDriverAgent for `team`. */
export const wdaBundleId = (team) => `dev.agentpier.wda.${team.toLowerCase()}`;
/** The runner app's bundle id for `team`, the one installed on a phone. */
export const wdaRunnerId = (team) => `${wdaBundleId(team)}.xctrunner`;

/** The problem code for xcodebuild output `text` of a failed build. */
export function buildProblem(text) {
  for (const [pattern, problem] of PROBLEMS) if (pattern.test(text)) return problem;
  return "WDA_BUILD_FAILED";
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** When process `pid` started, as `ps` tells it, or null when it is not there. */
export function processStarted(pid) {
  try {
    const text = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return text || null;
  } catch {
    return null;
  }
}

/** What the build lock holds for process `pid`: its pid and start time. */
export const processLock = (pid, started = processStarted) => ({
  pid,
  started: started(pid),
});

// Whether lock file `file` belongs to a process that still runs: the pid and its
// start time must match (after a reboot the pid may be another program's).
function lockHeld(file, started) {
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (
    !Number.isSafeInteger(lock?.pid) ||
    lock.pid <= 1 ||
    typeof lock.started !== "string"
  )
    return false;
  return alive(lock.pid) && started(lock.pid) === lock.started;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

export function wdaDeviceBuild({
  home,
  xcode,
  team,
  manifest = iosManifest,
  fetch: fetchImpl = globalThis.fetch,
  spawn,
  onChange = () => {},
  log = () => {},
  signal,
  hangMs = HANG_MS,
  buildMs = BUILD_MS,
  lockPollMs = 1000,
  processStart = processStarted,
}) {
  const source = manifest.wdaSource;
  const sourceRoot = path.join(home.cache, "wda-source");
  const sourceFolder = path.join(sourceRoot, source.version);
  const project = path.join(sourceFolder, "WebDriverAgent.xcodeproj");
  const root = path.join(home.cache, "wda-device");
  let phase = null;
  // The key that failed and why, until a retry, a new key or a restart.
  let failed = null;
  let running = null;

  // `{ key, team, xcode }` of what a build would be now, or null without a team
  // or an Xcode.
  const current = () => {
    const id = team();
    const base = xcode();
    if (!id || !base?.xcode?.build) return null;
    return { key: `${source.version}-${base.xcode.build}-${id}`, team: id, base };
  };
  const folderOf = (key) => path.join(root, key);
  const builtOf = (key) => {
    const built = readJson(path.join(folderOf(key), BUILD_JSON));
    if (built?.state !== "ready") return null;
    try {
      if (!fs.lstatSync(path.join(built.app, "Info.plist")).isFile()) return null;
      if (!fs.lstatSync(built.xctestrun).isFile()) return null;
    } catch {
      return null;
    }
    return built;
  };
  const set = (next) => {
    if (next === phase) return;
    phase = next;
    onChange();
  };

  const sourceReady = () =>
    readJson(path.join(sourceFolder, READY))?.sha256 === source.sha256 &&
    fs.existsSync(project);

  async function fetchSource() {
    if (sourceReady()) return;
    set("downloading");
    log(`Downloading WebDriverAgent ${source.version}'s source for this Mac's iPhones.`);
    fs.mkdirSync(sourceRoot, { recursive: true, mode: 0o700 });
    const work = fs.mkdtempSync(path.join(sourceRoot, ".download-"));
    try {
      const archive = path.join(work, "source.zip");
      await downloadPinned(fetchImpl, source, source.hosts, archive, {
        code: "WDA_DOWNLOAD_FAILED",
        stop: signal,
      });
      const unpacked = path.join(work, "unpacked");
      await extractZip(archive, unpacked, {
        top: source.top,
        maxFiles: source.files + 16,
        maxBytes: source.expandedBytes,
      });
      const folder = path.join(unpacked, source.top);
      fs.writeFileSync(
        path.join(folder, READY),
        `${JSON.stringify({ version: source.version, sha256: source.sha256 })}\n`,
        { mode: 0o600 },
      );
      fs.rmSync(sourceFolder, { recursive: true, force: true });
      fs.renameSync(folder, sourceFolder);
    } catch (error) {
      throw Object.assign(error, { problem: "WDA_DOWNLOAD_FAILED" });
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    for (const name of fs.readdirSync(sourceRoot))
      if (name !== source.version)
        fs.rmSync(path.join(sourceRoot, name), { recursive: true, force: true });
  }

  // Holds `wda-device/.lock` while `work` runs: one build per bridge home, also
  // across two bridge processes. A lock whose process is gone is taken over.
  async function locked(work) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const file = path.join(root, LOCK);
    const own = JSON.stringify(processLock(process.pid, processStart));
    const waitUntil = Date.now() + buildMs;
    for (;;) {
      try {
        fs.writeFileSync(file, own, { flag: "wx", mode: 0o600 });
        break;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      if (!lockHeld(file, processStart)) {
        // A crashed or rebooted bridge's lock: nobody holds it any more.
        fs.rmSync(file, { force: true });
        continue;
      }
      // Another bridge process builds now: wait for it, then look again.
      if (Date.now() >= waitUntil)
        throw Object.assign(new Error("another build runs"), {
          problem: "WDA_BUILD_FAILED",
        });
      await sleep(lockPollMs);
    }
    try {
      return await work();
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  async function build({ key, team: id, base }, udid, register) {
    const folder = folderOf(key);
    const earlier = readJson(path.join(folder, BUILD_JSON));
    // A new build starts clean; one for another phone builds on the derived data.
    if (!register || earlier?.state !== "ready")
      fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    set("building");
    const derived = path.join(folder, "dd");
    const bundleId = wdaBundleId(id);
    log(`Building WebDriverAgent for iPhones with team ${id}.`);
    // Whether the last line xcodebuild printed is codesign's.
    let signing = false;
    let ended = null;
    const run = startXcodebuild({
      env: base.env,
      cwd: sourceFolder,
      logFile: path.join(folder, "build.log"),
      args: [
        "build-for-testing",
        "-project",
        project,
        "-scheme",
        "WebDriverAgentRunner",
        "-destination",
        `id=${udid}`,
        "-derivedDataPath",
        derived,
        "-allowProvisioningUpdates",
        "-allowProvisioningDeviceRegistration",
        `DEVELOPMENT_TEAM=${id}`,
        "CODE_SIGN_STYLE=Automatic",
        `PRODUCT_BUNDLE_IDENTIFIER=${bundleId}`,
      ],
      onLine: (line) => {
        if (line.trim()) signing = CODESIGN_LINE.test(line);
      },
      ...(spawn && { spawn }),
    });
    const watch = setInterval(
      () => {
        // codesign waits for the owner's click on the desktop, or a keychain that
        // an SSH session cannot unlock: our xcodebuild is ended.
        if (signing && run.quietMs() >= hangMs) {
          ended = "WDA_KEYCHAIN_LOCKED";
          log(
            "codesign waited for the Mac's keychain; the WebDriverAgent build is ended.",
          );
          run.stop();
        } else if (run.quietMs() >= buildMs) {
          ended = "WDA_BUILD_FAILED";
          run.stop();
        }
      },
      Math.min(1000, Math.max(50, Math.floor(hangMs / 4))),
    );
    const stopOnSignal = () => {
      ended ??= "WDA_BUILD_FAILED";
      run.stop();
    };
    signal?.addEventListener("abort", stopOnSignal, { once: true });
    let result;
    try {
      result = await run.exited;
    } finally {
      clearInterval(watch);
      signal?.removeEventListener("abort", stopOnSignal);
    }
    if (ended) {
      // A codesign that left the process group still waits for the keychain.
      const strays = endStray(derived);
      if (strays)
        log(`Ended ${strays} leftover process(es) of the WebDriverAgent build.`);
      throw Object.assign(new Error("build ended"), { problem: ended });
    }
    if (result.code !== 0)
      throw Object.assign(new Error(`xcodebuild ended with ${result.code}`), {
        problem: buildProblem(run.tail()),
      });
    const products = path.join(derived, "Build", "Products");
    const app = path.join(products, "Debug-iphoneos", APP);
    const xctestrun = fs
      .readdirSync(products)
      .filter((name) => XCTESTRUN.test(name))
      .sort()
      .map((name) => path.join(products, name))[0];
    if (!xctestrun || !fs.existsSync(path.join(app, "Info.plist")))
      throw Object.assign(new Error("no products"), { problem: "WDA_BUILD_FAILED" });
    const built = {
      state: "ready",
      app,
      xctestrun,
      runnerId: wdaRunnerId(id),
      devices: [...new Set([...(register ? (earlier?.devices ?? []) : []), udid])],
      at: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(folder, BUILD_JSON), `${JSON.stringify(built)}\n`, {
      mode: 0o600,
    });
    // Builds of other teams, Xcodes and versions are not needed any more.
    for (const name of fs.readdirSync(root))
      if (name !== key && name !== LOCK)
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
    log(`WebDriverAgent for iPhones is built (team ${id}).`);
    return built;
  }

  const product = ({ app, xctestrun, runnerId, devices }) => ({
    app,
    xctestrun,
    runnerId,
    devices,
  });

  return {
    version: source.version,
    /** The current key, or null without a team or an Xcode. */
    key: () => current()?.key ?? null,
    capability() {
      const now = current();
      const of = (state, problem = null) => ({ version: source.version, state, problem });
      if (phase) return of(phase);
      if (!now) return of("absent");
      if (failed?.key === now.key) return of("failed", failed.problem);
      return of(builtOf(now.key) ? "ready" : "absent");
    },
    /** The current key's build when it is there, without building. */
    built() {
      const now = current();
      const built = now && builtOf(now.key);
      return built ? product(built) : null;
    },
    /**
     * The runner built for the current key, built first when needed (with phone
     * `udid` as the destination): `{ app, xctestrun, runnerId, devices }` or
     * `{ problem }`. `register` builds again so that `udid` is registered.
     */
    async ensure({ udid, retry = false, register = false }) {
      if (running) await running.catch(() => {});
      const now = current();
      if (!now) return { problem: "TEAM_NOT_SET" };
      const built = builtOf(now.key);
      if (built && !register) return product(built);
      if (failed?.key === now.key && !retry && !register)
        return { problem: failed.problem };
      if (running) return running;
      failed = null;
      running = (async () => {
        try {
          return product(
            await locked(async () => {
              // Another bridge process may have built it while we waited.
              const ready = builtOf(now.key);
              if (ready && !register) return ready;
              await fetchSource();
              return build(now, udid, register);
            }),
          );
        } catch (error) {
          const problem = error?.problem ?? "WDA_BUILD_FAILED";
          log(`WebDriverAgent for iPhones was not built (${problem}).`);
          failed = { key: now.key, problem };
          return { problem };
        }
      })().finally(() => {
        running = null;
        phase = null;
        onChange();
      });
      return running;
    },
  };
}
