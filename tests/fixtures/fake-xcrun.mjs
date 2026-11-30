// A stand-in for the Mac's simulator tools (tests/helpers/fake-xcode.js puts
// launchers for it in a folder of their own): `xcrun simctl …`, `xcrun xcodebuild …`,
// `xcrun devicectl …` (fake-devicectl.mjs), `xcode-select -p`, `plutil` and
// `defaults read com.apple.dt.Xcode <key>`, as far as the device bridge's iOS side
// calls them. FAKE_XCODE_TOOL says which one a launcher is. Nothing here touches a real
// simulator or the owner's device set.
//
// State lives in $AGENTPIER_FAKE_XCRUN_STATE:
//
//   xcode.json      { version, build, license, firstLaunch, selected } (xcodebuild,
//                   xcode-select; fake-xcodebuild.mjs)
//   runtimes.json   `simctl list -j runtimes` as it is printed
//   devices.json    `simctl list -j devices` as it is printed; dataPath and logPath
//                   lie in the set folder
//   apps-<udid>.json { <bundleId>: { CFBundleIdentifier, CFBundleName,
//                   CFBundleDisplayName, CFBundleExecutable, ApplicationType,
//                   running: pid | null } }
//   logs-<udid>.txt what `log show` prints
//   xcode-defaults.json  Xcode's defaults, `{ <key>: value }` (`defaults read`
//                   prints a key's value as JSON, which the fake plutil passes)
//   behaviour.json  { fail: { <subcommand>: { code, stderr } }, delayMs: { <subcommand>: ms },
//                   defaults: { fail: true } (a `defaults read` that fails) }
//   calls.jsonl     every call: { tool, argv, developerDir, childEnv, env, cwd }
//                   (`childEnv`: the names of DEVICECTL_CHILD_* variables it got;
//                   `env`: the names of all variables beside the launcher's)
//
// simctl refuses to run without `--set <dir>`, so a caller that would reach the
// owner's default set fails its test. It implements `list -j [devices|runtimes]`,
// create, boot, bootstatus, shutdown, erase, delete, install, launch, terminate,
// openurl, listapps (printed as JSON, which the fake plutil passes through),
// get_app_container, `io <udid> screenshot --type=png|jpeg <file>` and
// `spawn <udid> log show …`. Like the real one, every app and IO call needs a
// booted device: "Unable to lookup in current state: Shutdown", exit 149.
//
// Launching WebDriverAgent's runner (WDA_BUNDLE) starts tests/fixtures/fake-wda.mjs
// as a process of its own with the SIMCTL_CHILD_* variables, as the real simctl
// does; its pid is the app's `running`, and terminate and shutdown end it.
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devicectl } from "./fake-devicectl.mjs";
import { xcodebuild } from "./fake-xcodebuild.mjs";

const WDA_BUNDLE = "com.facebook.WebDriverAgentRunner.xctrunner";

const state = process.env.AGENTPIER_FAKE_XCRUN_STATE;
const tool = process.env.FAKE_XCODE_TOOL ?? "xcrun";
const file = (name) => path.join(state, name);
const read = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file(name), "utf8"));
  } catch {
    return fallback;
  }
};
// Written whole, then renamed: a fake of another call reading at the same time (a
// console that waits for its app, the tracker's poll) never sees half a file.
const write = (name, value) => {
  const temporary = `${file(name)}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, file(name));
};
const out = (text) => process.stdout.write(text);
const fail = (code, text) => {
  process.stderr.write(`${text}\n`);
  process.exitCode = code;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const argv = process.argv.slice(2);
fs.appendFileSync(
  file("calls.jsonl"),
  `${JSON.stringify({
    tool,
    argv,
    developerDir: process.env.DEVELOPER_DIR ?? null,
    childEnv: Object.keys(process.env).filter((name) =>
      name.startsWith("DEVICECTL_CHILD_"),
    ),
    // Every variable a call got beside the launcher's own (xcodebuild runs with a
    // clean environment).
    env: Object.keys(process.env)
      .filter(
        (name) =>
          ![
            "AGENTPIER_FAKE_XCRUN_STATE",
            "FAKE_XCODE_TOOL",
            "FAKE_ANDROID_STATE",
          ].includes(name),
      )
      .sort(),
    cwd: process.cwd(),
  })}\n`,
);

// The PNG the fake screen shows: the signature, then the device's udid
// (tests/helpers/fake-xcode.js `fakePng`).
const fakePng = (udid) =>
  Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(`fake ${udid}`)]);
// The JPEG it shows: a real one of 1206 x 2622 (tests/fixtures/ios/), with the
// device's udid in a comment segment after its start (fake-xcode.js `fakeJpeg`).
const fakeJpeg = (udid) => {
  const screen = fs.readFileSync(new URL("./ios/screen-1206x2622.jpg", import.meta.url));
  const text = Buffer.from(`fake ${udid}`);
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, 0]);
  head.writeUInt16BE(text.length + 2, 4);
  return Buffer.concat([head, text, screen.subarray(2)]);
};

function readInput(name) {
  return name === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(name, "utf8");
}

function plutil(args) {
  // plutil -convert json -o - <file|->  and  plutil -extract <key> raw|json -o - <file|->
  const source = args.at(-1);
  let value;
  try {
    value = JSON.parse(readInput(source));
  } catch {
    return fail(1, `${source}: Property List error: not a property list`);
  }
  if (args[0] === "-convert" && args[1] === "json") return out(JSON.stringify(value));
  if (args[0] === "-extract") {
    const found = value?.[args[1]];
    if (found === undefined)
      return fail(1, `Could not extract value, error: No value at that key path`);
    return out(args[2] === "raw" ? `${found}\n` : JSON.stringify(found));
  }
  return fail(64, `fake plutil: unsupported ${args.join(" ")}`);
}

// ---- simctl --------------------------------------------------------------------

const behaviour = read("behaviour.json", {});
const devices = () => read("devices.json", { devices: {} });
function find(udid) {
  for (const [runtime, list] of Object.entries(devices().devices))
    for (const device of list) if (device.udid === udid) return { runtime, device };
  return null;
}
function update(udid, change) {
  const all = devices();
  for (const list of Object.values(all.devices))
    for (const device of list) if (device.udid === udid) change(device);
  write("devices.json", all);
}
const apps = (udid) => read(`apps-${udid}.json`, {});
const saveApps = (udid, value) => write(`apps-${udid}.json`, value);
const containerOf = (device, bundleId) =>
  path.join(
    device.dataPath,
    "Containers",
    "Data",
    "Application",
    createHash("sha256").update(bundleId).digest("hex").slice(0, 32).toUpperCase(),
  );

// The fake runner of `udid`: a process of its own, as a simulator app is a process
// of the Mac. Its arguments name the runner's path inside the simulator's folder,
// as the real one's do.
function startWda(set, udid) {
  const fixture = fileURLToPath(new URL("./fake-wda.mjs", import.meta.url));
  const app = path.join(
    set,
    udid,
    "data/Containers/Bundle/Application/FAKE/WebDriverAgentRunner-Runner.app",
    "WebDriverAgentRunner-Runner",
  );
  const env = { PATH: process.env.PATH };
  for (const [name, value] of Object.entries(process.env))
    if (name.startsWith("SIMCTL_CHILD_")) env[name.slice(13)] = value;
  const child = spawn(
    process.execPath,
    [fixture, "--udid", udid, "--state", state, "--app", app],
    { env, detached: true, stdio: "ignore" },
  );
  child.unref();
  return child.pid;
}
function stopWda(app) {
  if (!app?.running) return;
  try {
    process.kill(app.running, "SIGTERM");
  } catch {}
  app.running = null;
}

async function simctl(args) {
  if (args[0] !== "--set" || !args[1])
    return fail(64, "fake simctl: --set <dir> is required (never the default set)");
  const set = args[1];
  const [command, ...rest] = args.slice(2);
  const delay = behaviour.delayMs?.[command];
  if (delay) await sleep(delay);
  const forced = behaviour.fail?.[command];
  if (forced) return fail(forced.code ?? 1, forced.stderr ?? "forced failure");
  const device = (udid) => {
    const found = find(udid);
    if (!found) fail(148, `Invalid device: ${udid}`);
    return found?.device ?? null;
  };
  const booted = (udid) => {
    const found = device(udid);
    if (!found) return null;
    if (found.state !== "Booted") {
      fail(149, `Unable to lookup in current state: ${found.state}`);
      return null;
    }
    return found;
  };
  switch (command) {
    case "list": {
      const what = rest.filter((word) => word !== "-j")[0];
      if (what === "runtimes")
        return out(JSON.stringify(read("runtimes.json", { runtimes: [] }), null, 2));
      if (what === "devices") return out(JSON.stringify(devices(), null, 2));
      if (what === undefined)
        return out(
          JSON.stringify(
            {
              devicetypes: [],
              ...read("runtimes.json", { runtimes: [] }),
              ...devices(),
              pairs: {},
            },
            null,
            2,
          ),
        );
      return fail(64, `fake simctl: list ${what}`);
    }
    case "create": {
      const [name, type, runtime] = rest;
      const known = read("runtimes.json", { runtimes: [] }).runtimes.find(
        (entry) => entry.identifier === runtime && entry.isAvailable,
      );
      if (!known) return fail(148, `Invalid runtime: ${runtime}`);
      if (!known.supportedDeviceTypes.some((entry) => entry.identifier === type))
        return fail(148, `Invalid device type: ${type}`);
      const udid = randomUUID().toUpperCase();
      const dataPath = path.join(set, udid, "data");
      fs.mkdirSync(dataPath, { recursive: true });
      const all = devices();
      (all.devices[runtime] ??= []).push({
        dataPath,
        dataPathSize: 0,
        logPath: path.join(set, "logs", udid),
        udid,
        isAvailable: true,
        deviceTypeIdentifier: type,
        state: "Shutdown",
        name,
      });
      write("devices.json", all);
      return out(`${udid}\n`);
    }
    case "boot": {
      const found = device(rest[0]);
      if (!found) return;
      if (found.state !== "Shutdown")
        return fail(149, `Unable to boot device in current state: ${found.state}`);
      return update(rest[0], (entry) => (entry.state = "Booted"));
    }
    case "bootstatus": {
      const found = device(rest[0]);
      if (!found) return;
      if (found.state === "Booted") return out("Device already booted, nothing to do.\n");
      if (!rest.includes("-b")) return fail(1, "fake simctl: bootstatus waits forever");
      update(rest[0], (entry) => (entry.state = "Booted"));
      return out("Monitoring boot status for fake.\nDevice booted.\n");
    }
    case "shutdown": {
      const found = device(rest[0]);
      if (!found) return;
      if (found.state !== "Booted")
        return fail(149, `Unable to shutdown device in current state: ${found.state}`);
      const list = apps(rest[0]);
      for (const app of Object.values(list)) {
        if (app.CFBundleIdentifier === WDA_BUNDLE) stopWda(app);
        app.running = null;
      }
      saveApps(rest[0], list);
      return update(rest[0], (entry) => (entry.state = "Shutdown"));
    }
    case "erase": {
      const found = device(rest[0]);
      if (!found) return;
      if (found.state !== "Shutdown")
        return fail(
          149,
          `Unable to erase contents and settings in current state: ${found.state}`,
        );
      fs.rmSync(found.dataPath, { recursive: true, force: true });
      fs.mkdirSync(found.dataPath, { recursive: true });
      const kept = Object.fromEntries(
        Object.entries(apps(rest[0])).filter(
          ([, app]) => app.ApplicationType === "System",
        ),
      );
      return saveApps(rest[0], kept);
    }
    case "delete": {
      const found = device(rest[0]);
      if (!found) return;
      const all = devices();
      for (const [runtime, list] of Object.entries(all.devices))
        all.devices[runtime] = list.filter((entry) => entry.udid !== rest[0]);
      write("devices.json", all);
      fs.rmSync(path.dirname(found.dataPath), { recursive: true, force: true });
      return fs.rmSync(file(`apps-${rest[0]}.json`), { force: true });
    }
    case "install": {
      const found = booted(rest[0]);
      if (!found) return;
      let info;
      try {
        info = JSON.parse(fs.readFileSync(path.join(rest[1], "Info.plist"), "utf8"));
      } catch {
        return fail(
          1,
          "An error was encountered processing the command (code=22): Missing bundle ID.",
        );
      }
      const list = apps(rest[0]);
      // Installing an app again ends it, as the real simctl does.
      if (info.CFBundleIdentifier === WDA_BUNDLE) stopWda(list[WDA_BUNDLE]);
      list[info.CFBundleIdentifier] = {
        CFBundleIdentifier: info.CFBundleIdentifier,
        CFBundleName: info.CFBundleName ?? path.basename(rest[1], ".app"),
        CFBundleDisplayName: info.CFBundleDisplayName ?? info.CFBundleName,
        CFBundleExecutable: info.CFBundleExecutable,
        ApplicationType: "User",
        running: null,
        installedFrom: path.basename(rest[1]),
      };
      saveApps(rest[0], list);
      return fs.mkdirSync(containerOf(found, info.CFBundleIdentifier), {
        recursive: true,
      });
    }
    case "launch": {
      const words = rest.filter((word) => !word.startsWith("--"));
      const [udid, bundleId] = words;
      if (!booted(udid)) return;
      const list = apps(udid);
      if (!list[bundleId])
        return fail(
          4,
          `An error was encountered processing the command (domain=FBSOpenApplicationServiceErrorDomain, code=4): The request to open "${bundleId}" failed.`,
        );
      if (list[bundleId].running && !rest.includes("--terminate-running-process"))
        return out(`${bundleId}: ${list[bundleId].running}\n`);
      if (bundleId === WDA_BUNDLE) {
        stopWda(list[bundleId]);
        list[bundleId].running = startWda(set, udid);
      } else list[bundleId].running = 40000 + Math.floor(Math.random() * 20000);
      saveApps(udid, list);
      return out(`${bundleId}: ${list[bundleId].running}\n`);
    }
    case "terminate": {
      const [udid, bundleId] = rest;
      if (!booted(udid)) return;
      const list = apps(udid);
      if (!list[bundleId]?.running)
        return fail(
          3,
          `An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=3): Simulator device failed to terminate ${bundleId}. found nothing to terminate`,
        );
      if (bundleId === WDA_BUNDLE) stopWda(list[bundleId]);
      list[bundleId].running = null;
      return saveApps(udid, list);
    }
    case "openurl": {
      if (!booted(rest[0])) return;
      return fs.appendFileSync(file(`urls-${rest[0]}.txt`), `${rest[1]}\n`);
    }
    case "listapps": {
      if (!booted(rest[0])) return;
      const list = Object.fromEntries(
        Object.entries(apps(rest[0])).map(
          ([id, { running: _running, installedFrom: _from, ...app }]) => [id, app],
        ),
      );
      return out(JSON.stringify(list));
    }
    case "get_app_container": {
      const [udid, bundleId, kind = "app"] = rest;
      const found = booted(udid);
      if (!found) return;
      if (!apps(udid)[bundleId])
        return fail(
          2,
          "An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=2): No such file or directory",
        );
      if (kind === "data") {
        const dir = containerOf(found, bundleId);
        fs.mkdirSync(dir, { recursive: true });
        return out(`${dir}\n`);
      }
      return out(
        `${path.join(path.dirname(found.dataPath), "Bundle", `${bundleId}.app`)}\n`,
      );
    }
    case "io": {
      const [udid, operation, ...more] = rest;
      if (!booted(udid)) return;
      if (operation !== "screenshot") return fail(64, `fake simctl: io ${operation}`);
      // Xcode 26's simctl writes `-` as a file of that name, not to stdout.
      const target = more.at(-1);
      if (!target || !path.isAbsolute(target))
        return fail(64, `fake simctl: screenshot needs an absolute file, not ${target}`);
      const jpeg = more.includes("--type=jpeg");
      return fs.writeFileSync(target, jpeg ? fakeJpeg(udid) : fakePng(udid));
    }
    case "spawn": {
      const [udid, executable, ...more] = rest;
      if (!booted(udid)) return;
      if (executable !== "log" || more[0] !== "show")
        return fail(64, `fake simctl: spawn ${executable}`);
      let text = "";
      try {
        text = fs.readFileSync(file(`logs-${udid}.txt`), "utf8");
      } catch {}
      return out(text);
    }
    default:
      return fail(64, `fake simctl: unsupported ${command}`);
  }
}

// `sips -s format jpeg <in.png> --out <out.jpg>`: the fake PNG of a screen
// (`fake <udid>`) as that screen's fake JPEG.
function sips(args) {
  const [s, format, type, input, flag, output] = args;
  if (s !== "-s" || format !== "format" || type !== "jpeg" || flag !== "--out")
    return fail(64, "fake sips: -s format jpeg <in> --out <out> only");
  const png = fs.readFileSync(input);
  if (!png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return fail(13, "fake sips: not a PNG");
  const udid = png
    .subarray(8)
    .toString()
    .replace(/^fake /, "");
  fs.writeFileSync(output, fakeJpeg(udid));
  return out(`${input}\n  ${output}\n`);
}

async function main() {
  if (tool === "plutil") return plutil(argv);
  if (tool === "sips") return sips(argv);
  if (tool === "xcode-select") {
    if (argv[0] !== "-p") return fail(64, "fake xcode-select: -p only");
    const xcode = read("xcode.json", null);
    if (!xcode?.selected)
      return fail(2, "xcode-select: error: unable to get active developer directory");
    return out(`${xcode.selected}\n`);
  }
  if (tool === "xcodebuild") return xcodebuild(argv, { read, write, out, fail, state });
  if (tool === "defaults") {
    if (argv[0] !== "read" || argv[1] !== "com.apple.dt.Xcode" || !argv[2])
      return fail(64, "fake defaults: read com.apple.dt.Xcode <key> only");
    if (behaviour.defaults?.fail)
      return fail(1, "Could not read the defaults (cfprefsd did not answer)");
    const value = read("xcode-defaults.json", {})[argv[2]];
    if (value === undefined)
      return fail(
        1,
        `The domain/default pair of (com.apple.dt.Xcode, ${argv[2]}) does not exist`,
      );
    return out(JSON.stringify(value));
  }
  // xcrun
  if (argv[0] === "simctl") return simctl(argv.slice(1));
  if (argv[0] === "xcodebuild")
    return xcodebuild(argv.slice(1), { read, write, out, fail, state });
  if (argv[0] === "devicectl") return devicectl(argv.slice(1), { read, write, fail });
  return fail(64, `fake xcrun: unsupported ${argv[0]}`);
}

await main();
