import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { runTool, xcodeTools } from "./simctl.js";

/*
 * `xcrun devicectl` as the device bridge runs it for the iPhones of its Mac
 * (Xcode 26.6, CoreDevice 518.33).
 *
 * - Its only stable output is the file `--json-output` names:
 *   `{ info: { outcome: "success" | "failed", version, ... }, result | error:
 *   { code, domain, userInfo } }`. Every call adds `--quiet --timeout <s>
 *   --json-output <runDir>/<random>.json`, reads the file and deletes it. Only the
 *   fields a caller picks leave the bridge: `info.environment` echoes parts of the
 *   bridge's environment, and the devices carry serial numbers and ECIDs.
 * - The child's environment holds no DEVICECTL_CHILD_* variable: devicectl hands
 *   those to every app it launches on the phone.
 * - A failed call throws a bridge error with `devicectlCode` and `domain`:
 *   CoreDeviceError 1000 (the device is unknown: unplugged, or never paired here)
 *   is DEVICE_IPHONE_DISCONNECTED, anything else DEVICE_IPHONE_FAILED with its
 *   domain and code as the detail. The first line of its description goes to the
 *   bridge's own log only: it may name the Mac's paths or the phone's name. A call
 *   that wrote no answer is DEVICE_IPHONE_FAILED too.
 * - `info.version` of the last answer is devicectl's version (`version()`), which
 *   the `ios-device` capability reports.
 *
 * An iPhone's identity is its hardware UDID (`hardwareProperties.udid`, which
 * usbmuxd reports as SerialNumber): `00008150-001234560A38801C` on current
 * phones, 40 hex digits on older ones. A simulator's UDID is a UUID, so the two
 * never overlap (ios-router.js routes by it). `-d` takes it.
 */
export const IPHONE_UDID = /^(?:[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-f]{40})$/;
export const isIphoneUdid = (value) =>
  typeof value === "string" && IPHONE_UDID.test(value);
export const DEFAULT_TIMEOUT_S = 30;
// What the bridge waits beyond devicectl's own timeout before it ends the call.
const MARGIN_MS = 15_000;
const CHILD_PREFIX = "DEVICECTL_CHILD_";
const MAX_DETAIL = 200;
// Errors with a code of their own, by domain and code.
const ERRORS = [
  {
    domain: "com.apple.dt.CoreDeviceError",
    code: 1000,
    as: "DEVICE_IPHONE_DISCONNECTED",
  },
];

/** `env` without the variables devicectl passes on to launched apps. */
export function devicectlEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.startsWith(CHILD_PREFIX)),
  );
}

const text = (value) =>
  typeof value === "string"
    ? value
    : typeof value?.string === "string"
      ? value.string
      : null;

/** The first line of devicectl's description of `error`, for the bridge's log only. */
export function devicectlDescription(error) {
  const description =
    text(error?.userInfo?.NSLocalizedDescription) ??
    text(error?.userInfo?.NSDebugDescription) ??
    "";
  return description
    .split("\n")[0]
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .slice(0, MAX_DETAIL);
}

/**
 * The bridge error for devicectl's `error` object. Its detail is the domain and
 * code only: a description may name the Mac's paths or the phone's name.
 */
export function devicectlFailure(error) {
  const domain = typeof error?.domain === "string" ? error.domain.slice(0, 100) : null;
  const devicectlCode = Number.isInteger(error?.code) ? error.code : null;
  const known = ERRORS.find(
    (entry) => entry.domain === domain && entry.code === devicectlCode,
  );
  const detail = [
    domain && /^[\w.]{1,100}$/.test(domain) ? domain : "devicectl",
    devicectlCode,
  ]
    .filter((part) => part !== null)
    .join(" ");
  return Object.assign(
    bridgeError(known?.as ?? "DEVICE_IPHONE_FAILED", known ? undefined : detail),
    { devicectlCode, domain },
  );
}

/**
 * devicectl for the bridge, run with `env` (the Xcode's DEVELOPER_DIR, xcode.js).
 * `json(args, { timeoutS })` resolves the answer's `result`.
 */
export function devicectl({ run = runTool, env = process.env, runDir, log = () => {} }) {
  const tools = xcodeTools(env);
  const childEnv = devicectlEnv(env);
  let version = null;
  return {
    env: childEnv,
    version: () => version,
    async json(args, { timeoutS = DEFAULT_TIMEOUT_S } = {}) {
      fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
      const file = path.join(runDir, `devicectl-${randomBytes(8).toString("hex")}.json`);
      let answer;
      let exitCode;
      try {
        ({ code: exitCode } = await run(
          tools.xcrun,
          [
            "devicectl",
            ...args,
            "--quiet",
            "--timeout",
            String(timeoutS),
            "--json-output",
            file,
          ],
          { env: childEnv, timeoutMs: timeoutS * 1000 + MARGIN_MS },
        ));
        answer = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        answer = null;
      } finally {
        fs.rmSync(file, { force: true });
      }
      if (!answer || typeof answer !== "object")
        throw bridgeError("DEVICE_IPHONE_FAILED", `devicectl ended with ${exitCode}`);
      if (
        typeof answer.info?.version === "string" &&
        /^[\w.]{1,20}$/.test(answer.info.version)
      )
        version = answer.info.version;
      if (answer.info?.outcome !== "success") {
        const failure = devicectlFailure(answer.error);
        if (failure.code === "DEVICE_IPHONE_FAILED")
          log(
            `devicectl ${args.slice(0, 3).join(" ")} failed (${failure.detail}): ${devicectlDescription(answer.error)}`,
          );
        throw failure;
      }
      return answer.result ?? {};
    },
    /**
     * Throws DEVICE_LOCKED while iPhone `udid` is locked: `lockState`'s
     * `passcodeRequired` is true while the screen is locked and false once the
     * owner unlocked it (probed on iOS 27.2.1).
     */
    async checkUnlocked(udid) {
      const state = await this.json(["device", "info", "lockState", "-d", udid]);
      if (state?.passcodeRequired !== false) throw bridgeError("DEVICE_LOCKED");
    },
  };
}
