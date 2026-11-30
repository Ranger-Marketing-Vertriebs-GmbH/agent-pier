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
 *   that wrote no answer is DEVICE_IPHONE_FAILED too. `chain` holds the error and
 *   the errors under it (`NSUnderlyingError`, at most MAX_CHAIN) as `{ domain,
 *   code, text }`, for the bridge to tell a refusal it names (a signing refusal,
 *   iphone-ops.js) from the rest; it never leaves the bridge.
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
const MAX_CHAIN = 5;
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
 * `error` and the errors under it, `[{ domain, code, text }]`: devicectl writes an
 * underlying error as `userInfo.NSUnderlyingError`, its value the error itself or
 * `{ error }`. For the bridge only: `text` is devicectl's own words.
 */
export function devicectlChain(error) {
  const chain = [];
  let current = error;
  while (current && typeof current === "object" && chain.length < MAX_CHAIN) {
    chain.push({
      domain: typeof current.domain === "string" ? current.domain.slice(0, 100) : null,
      code: Number.isInteger(current.code) ? current.code : null,
      text: [
        current.userInfo?.NSLocalizedDescription,
        current.userInfo?.NSDebugDescription,
        current.userInfo?.NSLocalizedFailureReason,
      ]
        .map(text)
        .filter(Boolean)
        .join(" ")
        .slice(0, 2000),
    });
    const under = current.userInfo?.NSUnderlyingError;
    current = under?.error ?? under;
  }
  return chain;
}

// devicectl's words about an install that the phone refused for its signature.
const SIGNING =
  /provisioning profile|code ?signature|signing|not signed|0xe8008015|0xe800801c|0xe8008016/i;
/**
 * Whether devicectl failure `error` (devicectl.js, with its `chain`) is the
 * phone's refusal of an app's signature or provisioning profile.
 */
export function signingFailure(error) {
  return (
    Array.isArray(error?.chain) &&
    error.chain.some(
      (link) =>
        (link.domain === "MIInstallerErrorDomain" && [13, 14].includes(link.code)) ||
        SIGNING.test(link.text ?? ""),
    )
  );
}

// devicectl's errors for a path that is not there (Foundation's no such file, and
// POSIX ENOENT), anywhere in its chain. Not seen on a phone yet: a missing file is
// told by the listing before a copy (iphone-ops.js), so this covers a missing
// folder only.
const MISSING_PATH = [
  { domain: "NSCocoaErrorDomain", code: 4 },
  { domain: "NSCocoaErrorDomain", code: 260 },
  { domain: "NSPOSIXErrorDomain", code: 2 },
];
/** Whether devicectl failure `error` says the path it was given is not there. */
export function missingPath(error) {
  return (
    Array.isArray(error?.chain) &&
    error.chain.some((link) =>
      MISSING_PATH.some(
        (entry) => entry.domain === link.domain && entry.code === link.code,
      ),
    )
  );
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
  const failure = Object.assign(
    bridgeError(known?.as ?? "DEVICE_IPHONE_FAILED", known ? undefined : detail),
    { devicectlCode, domain },
  );
  // Kept off the error's own fields: nothing but code and detail is sent, and a
  // log of the error must not carry devicectl's words either.
  Object.defineProperty(failure, "chain", { value: devicectlChain(error) });
  return failure;
}

/**
 * devicectl for the bridge, run with `env` (the Xcode's DEVELOPER_DIR, xcode.js).
 * `json(args, { timeoutS })` resolves the answer's `result`. `child(args)` is the
 * command line of a devicectl process the caller runs itself (`process launch
 * --console`, which lives as long as the app): `{ command, argv, env, answer() }`,
 * with `--quiet --json-output` but no `--timeout` (devicectl would end the console
 * after it); `answer()` reads its answer once it ended, as `json` does, and removes
 * the file.
 */
export function devicectl({ run = runTool, env = process.env, runDir, log = () => {} }) {
  const tools = xcodeTools(env);
  const childEnv = devicectlEnv(env);
  let version = null;
  const answerFile = () => {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    return path.join(runDir, `devicectl-${randomBytes(8).toString("hex")}.json`);
  };
  // The answer in `file` (removed), as the result or a thrown failure.
  const interpret = (args, file, exitCode) => {
    let answer;
    try {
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
  };
  return {
    env: childEnv,
    version: () => version,
    async json(args, { timeoutS = DEFAULT_TIMEOUT_S } = {}) {
      const file = answerFile();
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
      } catch {}
      return interpret(args, file, exitCode);
    },
    child(args) {
      const file = answerFile();
      return {
        command: tools.xcrun,
        argv: ["devicectl", ...args, "--quiet", "--json-output", file],
        env: childEnv,
        answer: (exitCode) => interpret(args, file, exitCode),
        discard: () => fs.rmSync(file, { force: true }),
      };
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
