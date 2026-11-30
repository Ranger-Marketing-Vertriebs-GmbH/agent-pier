import { execFile } from "node:child_process";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { parseXmlPlist } from "./plist-xml.js";

/*
 * The Mac's simulator tools as the device bridge runs them: `xcrun simctl`,
 * `xcodebuild`, `xcode-select`, `plutil`, `defaults` (Xcode's teams, teams.js) and
 * `sips` (an iPhone's screenshot as a JPEG, iphone-wda.js), always by absolute path
 * and never through a shell.
 *
 * - The tools are `/usr/bin/<name>`. A test sets AGENTPIER_DEVICE_BRIDGE_XCRUN to a
 *   fake `xcrun`; the others are then the files of the same names beside it
 *   (tests/helpers/fake-xcode.js), so one variable swaps them all.
 * - Every call runs with the bridge's environment plus DEVELOPER_DIR when
 *   xcode.js chose an Xcode other than the selected one.
 * - `set` (AGENTPIER_DEVICE_BRIDGE_SIM_SET in tests) adds `--set <dir>` to every
 *   simctl call, so a test never sees the owner's simulators. Production uses the
 *   default set: the owner sees AgentPier's simulators in Simulator.app and Xcode.
 */
const TOOLS = ["xcrun", "xcodebuild", "xcode-select", "plutil", "defaults", "sips"];
const MAX_BUFFER = 8 << 20;
const DEFAULT_TIMEOUT_MS = 30_000;

/** The absolute paths of `{ xcrun, xcodebuild, "xcode-select", plutil, defaults, sips }`. */
export function xcodeTools(env = process.env) {
  const fake = env.AGENTPIER_DEVICE_BRIDGE_XCRUN;
  const folder = fake && path.isAbsolute(fake) ? path.dirname(fake) : "/usr/bin";
  return Object.fromEntries(TOOLS.map((name) => [name, path.join(folder, name)]));
}

/** The simulator set of a test (AGENTPIER_DEVICE_BRIDGE_SIM_SET), or null. */
export function simulatorSet(env = process.env) {
  const set = env.AGENTPIER_DEVICE_BRIDGE_SIM_SET;
  return set && path.isAbsolute(set) ? set : null;
}

/**
 * Runs `file args` and resolves `{ code, stdout, stderr }` (stdout a Buffer with
 * `encoding: "buffer"`); never rejects. `input` is written to its stdin.
 */
export function runTool(
  file,
  args,
  { env, timeoutMs = DEFAULT_TIMEOUT_MS, input, encoding = "utf8" } = {},
) {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { env, timeout: timeoutMs, maxBuffer: MAX_BUFFER, encoding },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (Number.isInteger(error.code) ? error.code : -1) : 0,
          stdout: encoding === "buffer" ? stdout : String(stdout),
          stderr: String(stderr),
        }),
    );
    child.stdin?.on("error", () => {});
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

const failed = (answer) =>
  Object.assign(bridgeError("DEVICE_SIMULATOR_FAILED"), {
    exitCode: answer.code,
    stderr: answer.stderr.slice(0, 2000),
  });

/**
 * The value of property list `text` (any format plutil reads), through
 * `plutil -convert json`, or `-convert xml1` and plist-xml.js when it holds
 * what JSON cannot (data, dates). Rejects with DEVICE_SIMULATOR_FAILED.
 */
export async function readPlist(text, { run = runTool, env = process.env } = {}) {
  const { plutil } = xcodeTools(env);
  const json = await run(plutil, ["-convert", "json", "-o", "-", "-"], {
    env,
    input: text,
  });
  if (json.code === 0)
    try {
      return JSON.parse(json.stdout);
    } catch {}
  const xml = await run(plutil, ["-convert", "xml1", "-o", "-", "-"], {
    env,
    input: text,
  });
  if (xml.code !== 0) throw failed(xml);
  try {
    return parseXmlPlist(xml.stdout);
  } catch {
    throw failed({ code: 0, stderr: "not a property list" });
  }
}

/**
 * simctl for the bridge: `run(args, options)` resolves what `runTool` does,
 * `text(args)` the output, `json(args)` it parsed, and `plist(args)` the output of
 * a command that prints a property list, read by `readPlist`.
 * The last three reject with DEVICE_SIMULATOR_FAILED (`exitCode`, `stderr`) when
 * the call fails or prints something else.
 */
export function simctl({ run = runTool, env = process.env, set = null } = {}) {
  const tools = xcodeTools(env);
  const argv = (args) => [...(set ? ["simctl", "--set", set] : ["simctl"]), ...args];
  const call = (args, options = {}) => run(tools.xcrun, argv(args), { env, ...options });
  const text = async (args, options) => {
    const answer = await call(args, options);
    if (answer.code !== 0) throw failed(answer);
    return answer.stdout;
  };
  const parse = (output) => {
    try {
      return JSON.parse(output);
    } catch {
      throw failed({ code: 0, stderr: "not JSON" });
    }
  };
  return {
    tools,
    set,
    env,
    /** The full argv of a simctl call, for a process the caller spawns itself. */
    argv,
    run: call,
    /** Runs another of the tools (`tools`) with the same environment. */
    exec: (file, args, options = {}) => run(file, args, { env, ...options }),
    text,
    json: async (args, options) => parse(await text(args, options)),
    plist: async (args, options) => readPlist(await text(args, options), { run, env }),
  };
}
