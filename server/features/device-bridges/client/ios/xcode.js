import fs from "node:fs";
import path from "node:path";
import { parseXmlPlist } from "./plist-xml.js";
import { runTool, simctl as makeSimctl, simulatorSet, xcodeTools } from "./simctl.js";

/*
 * Whether this computer can run iOS Simulators for AgentPier, as the hello's
 * `ios-simulator` capability tells it (bridge-hello.js keeps it bounded).
 *
 * - Only on macOS; anywhere else the answer is null and the hello has no
 *   `ios-simulator` at all.
 * - The Xcode: DEVELOPER_DIR when the bridge was started with one, otherwise what
 *   `xcode-select -p` names. When that is the Command Line Tools (they have no
 *   simulators) and /Applications/Xcode.app exists, that Xcode is used, through
 *   DEVELOPER_DIR on every later call: nothing is switched for the computer and
 *   nothing needs sudo. Without /Applications/Xcode.app the newest
 *   /Applications/Xcode*.app is used the same way (installedXcodes).
 * - `problem` says why simulators cannot be served: XCODE_MISSING (no Xcode, or one
 *   that does not answer), XCODE_LICENSE (`xcodebuild -license check` fails: the
 *   owner runs `sudo xcodebuild -license accept`), XCODE_FIRST_LAUNCH (Xcode's first
 *   launch was not done: `xcodebuild -runFirstLaunch`), SIMCTL_FAILED (simctl did not
 *   answer) and NO_RUNTIME (no available iOS runtime: Xcode › Settings ›
 *   Components).
 * - `runtimes`: the available iOS runtimes, newest first, at most 8, as
 *   `{ id, name, version }`. `deviceTypes`: what they support of iPhone and iPad, as
 *   `{ id, name, family }`, at most 20 of each family in simctl's order (newest
 *   first), so 40 at most.
 */
export const XCODE_APP = "/Applications/Xcode.app/Contents/Developer";
export const APPLICATIONS = "/Applications";
export const MAX_RUNTIMES = 8;
export const MAX_TYPES_PER_FAMILY = 20;
const FAMILIES = ["iPhone", "iPad"];
const CHECK_TIMEOUT_MS = 30_000;

const versionKey = (version) =>
  String(version)
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
const newer = (a, b) => {
  const [x, y] = [versionKey(a.version), versionKey(b.version)];
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

/** Whether `runtime` (an entry of `simctl list -j runtimes`) is an iOS runtime. */
export const isIosRuntime = (runtime) =>
  runtime?.platform === "iOS" ||
  (typeof runtime?.identifier === "string" &&
    runtime.identifier.startsWith("com.apple.CoreSimulator.SimRuntime.iOS-"));

/** The bounded runtimes and device types of a `simctl list -j runtimes` answer. */
export function runtimesOf(answer) {
  const available = (Array.isArray(answer?.runtimes) ? answer.runtimes : [])
    .filter(
      (runtime) =>
        isIosRuntime(runtime) &&
        runtime.isAvailable === true &&
        typeof runtime.identifier === "string",
    )
    .sort(newer);
  const runtimes = available.slice(0, MAX_RUNTIMES).map((runtime) => ({
    id: runtime.identifier,
    name: String(runtime.name ?? `iOS ${runtime.version}`),
    version: String(runtime.version ?? ""),
  }));
  const seen = new Set();
  const counts = { iPhone: 0, iPad: 0 };
  const deviceTypes = [];
  for (const runtime of available)
    for (const type of Array.isArray(runtime.supportedDeviceTypes)
      ? runtime.supportedDeviceTypes
      : []) {
      const family = type?.productFamily;
      if (!FAMILIES.includes(family) || typeof type.identifier !== "string") continue;
      if (seen.has(type.identifier) || counts[family] >= MAX_TYPES_PER_FAMILY) continue;
      seen.add(type.identifier);
      counts[family]++;
      deviceTypes.push({ id: type.identifier, name: String(type.name ?? ""), family });
    }
  return { runtimes, deviceTypes };
}

/** `{ version, build }` of `xcodebuild -version`'s output, or null. */
export function parseXcodeVersion(output) {
  const version = /^Xcode (\d+(?:\.\d+)*)/m.exec(output ?? "")?.[1];
  const build = /^Build version (\w+)/m.exec(output ?? "")?.[1];
  return version && build ? { version, build } : null;
}

const isXcode = (dir) => /\.app\/Contents\/Developer\/?$/.test(dir ?? "");

/**
 * The developer folders of the Xcodes in `dir` (`Xcode*.app`, e.g. Xcode-beta.app
 * or Xcode_26.6.app), newest first by the version their version.plist names. A
 * folder without a readable version is no Xcode.
 */
export function installedXcodes({
  dir = APPLICATIONS,
  readdir = fs.readdirSync,
  readFile = fs.readFileSync,
} = {}) {
  let names;
  try {
    names = readdir(dir);
  } catch {
    return [];
  }
  const found = [];
  for (const name of names) {
    if (typeof name !== "string" || !/^Xcode[^/]*\.app$/.test(name)) continue;
    let version = null;
    try {
      version = parseXmlPlist(
        String(readFile(path.join(dir, name, "Contents", "version.plist"), "utf8")),
      ).CFBundleShortVersionString;
    } catch {}
    if (typeof version !== "string" || !/^\d+(?:\.\d+)*$/.test(version)) continue;
    found.push({ version, developerDir: path.join(dir, name, "Contents", "Developer") });
  }
  return found.sort(newer).map((entry) => entry.developerDir);
}

/**
 * The Xcode this Mac offers, before anything simulator- or iPhone-specific:
 * `{ xcode: { version, build, developerDir } | null, problem: null |
 * "XCODE_MISSING" | "XCODE_LICENSE" | "XCODE_FIRST_LAUNCH", env }`, or null off
 * macOS. `env` is the environment every later Xcode call runs with
 * (DEVELOPER_DIR set when it was chosen here). The iPhones' side (iphones.js)
 * needs no more; the simulators' goes on in `xcodeStatus`.
 */
export async function xcodeBase({
  run = runTool,
  env = process.env,
  platform = process.platform,
  exists = fs.existsSync,
  xcodes = installedXcodes,
} = {}) {
  if (platform !== "darwin") return null;
  const tools = xcodeTools(env);
  let developerDir = env.DEVELOPER_DIR || null;
  if (!developerDir) {
    const selected = await run(tools["xcode-select"], ["-p"], { env });
    developerDir = selected.code === 0 ? selected.stdout.trim() : null;
    if (!isXcode(developerDir))
      developerDir = exists(XCODE_APP) ? XCODE_APP : (xcodes()[0] ?? null);
  }
  if (!developerDir) return { xcode: null, problem: "XCODE_MISSING", env };
  const xcodeEnv = { ...env, DEVELOPER_DIR: developerDir };
  const ask = (args) =>
    run(tools.xcodebuild, args, { env: xcodeEnv, timeoutMs: CHECK_TIMEOUT_MS });
  const versionAnswer = await ask(["-version"]);
  const found = versionAnswer.code === 0 ? parseXcodeVersion(versionAnswer.stdout) : null;
  if (!found) return { xcode: null, problem: "XCODE_MISSING", env: xcodeEnv };
  const xcode = { ...found, developerDir };
  const report = (problem) => ({ xcode, problem, env: xcodeEnv });
  if ((await ask(["-license", "check"])).code !== 0) return report("XCODE_LICENSE");
  if ((await ask(["-checkFirstLaunchStatus"])).code !== 0)
    return report("XCODE_FIRST_LAUNCH");
  return report(null);
}

/**
 * `{ xcode: { version, build, developerDir } | null, runtimes, deviceTypes,
 * problem, env }`, or null off macOS (`xcodeBase`, then the runtimes).
 */
export async function xcodeStatus(options = {}) {
  const base = await xcodeBase(options);
  if (!base) return null;
  const none = { runtimes: [], deviceTypes: [] };
  if (base.problem) return { ...base, ...none };
  const { run = runTool, env = process.env } = options;
  let lists;
  try {
    const simulators = makeSimctl({ run, env: base.env, set: simulatorSet(env) });
    lists = runtimesOf(
      await simulators.json(["list", "-j", "runtimes"], { timeoutMs: CHECK_TIMEOUT_MS }),
    );
  } catch {
    return { ...base, ...none, problem: "SIMCTL_FAILED" };
  }
  return { ...base, ...lists, problem: lists.runtimes.length ? null : "NO_RUNTIME" };
}
