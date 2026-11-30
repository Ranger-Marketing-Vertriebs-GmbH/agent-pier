// `xcodebuild` for real iPhones, as fake-xcodebuild.mjs hands it on: WebDriverAgent's
// signed build and the test session that runs it on a phone
// (client/ios/wda-device-build.js, client/ios/iphone-runner.js). Nothing here
// reaches a real Xcode, keychain or phone.
//
//   xcodebuild build-for-testing -project <WebDriverAgent.xcodeproj> -scheme
//     WebDriverAgentRunner -destination id=<udid> -derivedDataPath <dd>
//     [-allowProvisioningUpdates] [-allowProvisioningDeviceRegistration]
//     DEVELOPMENT_TEAM=<team> CODE_SIGN_STYLE=Automatic PRODUCT_BUNDLE_IDENTIFIER=<id>
//       writes <dd>/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app
//       (an Info.plist as JSON) and WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun
//       (JSON: { runnerId, team, devices }, the devices the team's profile covers).
//       With -allowProvisioningDeviceRegistration the destination is registered in
//       the team first (wda-registered.json { <team>: [udid] }).
//   xcodebuild test-without-building -xctestrun <file> -destination id=<udid>
//     -resultBundlePath <dir> -derivedDataPath <dir>
//       runs tests/fixtures/fake-wda.mjs for that phone with the TEST_RUNNER_*
//       variables, as the real test session does, and lives as long as it: SIGTERM
//       ends both; the phone unplugged (iphones.json) ends both with exit 65. The
//       runner app is put on the phone (installed-<udid>.json).
//
// State, beside fake-xcrun.mjs's:
//   wda-build.json   { fail: "<xcodebuild's error text>", hang: true (prints a
//                    CodeSign line and waits, as codesign does for a keychain prompt,
//                    with a stand-in codesign outside its process group whose pid is
//                    in wda-codesign.json), delayMs }
//   wda-session.json { fail: "<text>", once: true (only the next session fails) }
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP = "WebDriverAgentRunner-Runner.app";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function options(args) {
  const named = {};
  const settings = {};
  const flags = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^[A-Z_]+=/.test(arg)) {
      const at = arg.indexOf("=");
      settings[arg.slice(0, at)] = arg.slice(at + 1);
    } else if (
      [
        "-project",
        "-scheme",
        "-destination",
        "-derivedDataPath",
        "-xctestrun",
        "-resultBundlePath",
      ].includes(arg)
    )
      named[arg.slice(1)] = args[++i];
    else flags.add(arg);
  }
  return { named, settings, flags };
}

async function buildForTesting(args, { read, write, out, fail }) {
  const { named, settings, flags } = options(args);
  const behaviour = read("wda-build.json", {});
  if (!named.project || !fs.existsSync(named.project))
    return fail(66, `xcodebuild: error: '${named.project}' does not exist.`);
  const udid = /^id=(.+)$/.exec(named.destination ?? "")?.[1];
  const team = settings.DEVELOPMENT_TEAM;
  const bundleId = settings.PRODUCT_BUNDLE_IDENTIFIER;
  if (!udid || !team || !bundleId || !named.derivedDataPath)
    return fail(64, "fake xcodebuild: destination, team, bundle id and dd are required");
  out(`Command line invocation:\n    xcodebuild ${args.join(" ")}\n`);
  if (behaviour.delayMs) await sleep(behaviour.delayMs);
  if (behaviour.hang) {
    out(
      `CodeSign ${named.derivedDataPath}/Build/Products/Debug-iphoneos/${APP}/Frameworks/WebDriverAgentLib.framework (in target 'WebDriverAgentRunner' from project 'WebDriverAgent')\n`,
    );
    out('    Signing Identity:     "Apple Development: Test Person (ABCDE12345)"\n');
    // A codesign that left our process group (as one started through a helper
    // can): only its command line, which names our derived data, tells it.
    const codesign = spawn(
      process.execPath,
      [
        "-e",
        "setInterval(() => {}, 1 << 30)",
        `${named.derivedDataPath}/Build/Products/Debug-iphoneos/${APP}`,
      ],
      { detached: true, stdio: "ignore" },
    );
    codesign.unref();
    write("wda-codesign.json", { pid: codesign.pid });
    await new Promise(() => setInterval(() => {}, 1 << 30));
  }
  if (behaviour.fail) {
    process.stderr.write(`${behaviour.fail}\n** TEST BUILD FAILED **\n`);
    process.exitCode = 65;
    return;
  }
  const registered = read("wda-registered.json", {});
  if (flags.has("-allowProvisioningDeviceRegistration"))
    registered[team] = [...new Set([...(registered[team] ?? []), udid])];
  write("wda-registered.json", registered);
  const products = path.join(named.derivedDataPath, "Build", "Products");
  const app = path.join(products, "Debug-iphoneos", APP);
  fs.mkdirSync(app, { recursive: true });
  const runnerId = `${bundleId}.xctrunner`;
  fs.writeFileSync(
    path.join(app, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: runnerId,
      CFBundleExecutable: "WebDriverAgentRunner-Runner",
      CFBundleSupportedPlatforms: ["iPhoneOS"],
    }),
  );
  fs.writeFileSync(
    path.join(products, "WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun"),
    JSON.stringify({ runnerId, team, devices: registered[team] ?? [] }),
  );
  out("** TEST BUILD SUCCEEDED **\n");
}

async function testWithoutBuilding(args, { read, write, out, fail, state }) {
  const { named } = options(args);
  const udid = /^id=(.+)$/.exec(named.destination ?? "")?.[1];
  if (!named.resultBundlePath)
    return fail(64, "fake xcodebuild: -resultBundlePath is required (never DerivedData)");
  if (!named.derivedDataPath)
    return fail(64, "fake xcodebuild: -derivedDataPath is required (never DerivedData)");
  let run;
  try {
    run = JSON.parse(fs.readFileSync(named.xctestrun, "utf8"));
  } catch {
    return fail(66, `xcodebuild: error: Unable to read the xctestrun file.`);
  }
  const phoneOf = () =>
    read("iphones.json", []).find((entry) => entry.udid === udid && entry.transport);
  if (!phoneOf())
    return fail(
      70,
      `xcodebuild: error: Unable to find a destination matching the provided destination specifier:\n\t\t{ id:${udid} }`,
    );
  const env = process.env;
  if (
    env.TEST_RUNNER_USE_IP === undefined ||
    !env.TEST_RUNNER_USE_PORT ||
    !env.TEST_RUNNER_MJPEG_SERVER_PORT
  )
    return fail(64, "fake xcodebuild: the TEST_RUNNER_* variables are required");
  fs.mkdirSync(named.resultBundlePath, { recursive: true });
  out("Writing result bundle at path:\n\t" + named.resultBundlePath + "\n");
  if (!run.devices.includes(udid)) {
    process.stderr.write(
      `Testing failed:\n\tUnable to install "WebDriverAgentRunner-Runner": The provisioning profile for this app does not include this device (0xe8008012).\n** TEST EXECUTE FAILED **\n`,
    );
    process.exitCode = 65;
    return;
  }
  const session = read("wda-session.json", {});
  if (session.fail) {
    if (session.once) write("wda-session.json", {});
    await sleep(50);
    process.stderr.write(
      `Testing failed:\n\t${session.fail}\n** TEST EXECUTE FAILED **\n`,
    );
    process.exitCode = 65;
    return;
  }
  // The runner is (re)installed from the products at every session.
  const installed = read(`installed-${udid}.json`, []);
  write(`installed-${udid}.json`, [...new Set([...installed, run.runnerId])]);
  out("Test Suite 'All tests' started.\n");
  const fixture = fileURLToPath(new URL("./fake-wda.mjs", import.meta.url));
  const child = spawn(
    process.execPath,
    [
      fixture,
      "--udid",
      udid,
      "--state",
      state,
      "--iphone",
      "--parent",
      String(process.pid),
      "--device-port",
      env.TEST_RUNNER_USE_PORT,
      "--device-mjpeg-port",
      env.TEST_RUNNER_MJPEG_SERVER_PORT,
    ],
    {
      env: {
        PATH: env.PATH,
        USE_IP: env.TEST_RUNNER_USE_IP,
        USE_PORT: "0",
        MJPEG_SERVER_PORT: "0",
        ...(env.TEST_RUNNER_WDA_PRODUCT_BUNDLE_IDENTIFIER && {
          WDA_PRODUCT_BUNDLE_IDENTIFIER: env.TEST_RUNNER_WDA_PRODUCT_BUNDLE_IDENTIFIER,
        }),
      },
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  const end = (code) => {
    try {
      child.kill("SIGTERM");
    } catch {}
    process.exit(code);
  };
  process.on("SIGTERM", () => end(0));
  child.once("exit", () => {
    process.stderr.write("Testing failed:\n\tWebDriverAgentRunner-Runner exited\n");
    process.exit(65);
  });
  setInterval(() => {
    if (!fs.existsSync(state)) end(0);
    else if (!phoneOf()) {
      process.stderr.write("Testing failed:\n\tLost connection to the device.\n");
      end(65);
    }
  }, 100);
  await new Promise(() => {});
}

/** Handles `args` when they are a device build or session; false otherwise. */
export async function deviceXcodebuild(args, context) {
  if (args[0] === "build-for-testing") {
    await buildForTesting(args.slice(1), context);
    return true;
  }
  if (args[0] === "test-without-building") {
    await testWithoutBuilding(args.slice(1), context);
    return true;
  }
  return false;
}
