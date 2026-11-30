// `xcrun devicectl` as fake-xcrun.mjs answers it, for the device bridge's iPhones
// (client/ios/devicectl.js). Its answers are the real ones of Xcode 26.6 with an
// iPhone 17 Pro Max on iOS 27.2.1 (tests/fixtures/ios/devicectl-*.json, scrubbed),
// with the fields a test changes put in. Nothing here reaches a real phone.
//
// State in $AGENTPIER_FAKE_XCRUN_STATE:
//
//   iphones.json  [{ udid, name, model, productType, deviceType, os, transport:
//                 "wired" | "localNetwork" | null (unplugged), paired, developerMode,
//                 ddi, tunnel: "connected" | ..., locked }] (tests/helpers/fake-xcode.js
//                 `iphone()`)
//   behaviour.json { devicectl: { fail: { "<command words>": { domain, code,
//                 description } }, delayMs: { "<command words>": ms } } }
//
//   An iPhone entry may also hold its apps and what runs on it (fake-xcode.js
//   `iphoneApp()`, `crash()`):
//   apps          [{ bundleId, name, developer: true (built and signed by a
//                 developer: its data container can be copied) | false (an App Store
//                 app), system: false }]
//   running       { <bundleId>: pid }
//   console       { <bundleId>: what the app prints when launched with --console }
//   urls          the URLs launched with --payload-url (into Safari)
//   crashes       [{ path: "Retired/<name>.ips", bugType: "309", modified: ISO,
//                 text, link? }] in the systemCrashLogs domain
//   App data containers are folders: <state>/containers/<udid>/<bundleId>/.
//
// Like the real one it takes `--quiet`, `--timeout <s>` and `--json-output <file>`
// (refused without them, so a caller that forgets one fails its test; `--timeout`
// may be left out with `--console`, which waits for the app) and writes
// `{ info, result | error }` there. It implements `list devices`, `device info
// details|lockState|ddiServices|apps|processes|files -d <udid>`, `device install
// app`, `device process launch|terminate` and `device copy to|from`; `ddiServices`
// mounts the disk image (`ddi` becomes true) and brings the tunnel up (`tunnel`
// becomes "connected"). An unknown or unplugged device is CoreDeviceError 1000; a
// data container of an app that is not installed or not built by a developer is the
// captured CoreDevice.ActionError 3 (the real one does not tell the two apart).
// `device uninstall app -d <udid> <id>` removes AgentPier's runner app.
// `launch --console` prints the app's `console` text and waits until the app no
// longer runs under its pid (terminated, or launched again).
import fs from "node:fs";
import path from "node:path";

const fixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`./ios/devicectl-${name}.json`, import.meta.url)));
const VERSION = fixture("list-devices").info.version;

// The device of the captured list with `entry`'s fields put in.
function deviceOf(entry) {
  const device = structuredClone(fixture("list-devices").result.devices[0]);
  const {
    connectionProperties: connection,
    deviceProperties,
    hardwareProperties,
  } = device;
  hardwareProperties.udid = entry.udid;
  hardwareProperties.marketingName = entry.model ?? hardwareProperties.marketingName;
  hardwareProperties.productType = entry.productType ?? hardwareProperties.productType;
  hardwareProperties.deviceType = entry.deviceType ?? hardwareProperties.deviceType;
  if (entry.reality) hardwareProperties.reality = entry.reality;
  deviceProperties.name = entry.name ?? deviceProperties.name;
  deviceProperties.osVersionNumber = entry.os ?? deviceProperties.osVersionNumber;
  deviceProperties.ddiServicesAvailable = entry.ddi !== false;
  deviceProperties.developerModeStatus =
    entry.developerMode === false ? "disabled" : "enabled";
  connection.pairingState = entry.paired === false ? "unpaired" : "paired";
  if (entry.transport === null) {
    delete connection.transportType;
    connection.tunnelState = "disconnected";
  } else {
    connection.transportType = entry.transport ?? "wired";
    connection.tunnelState = entry.tunnel ?? "connected";
  }
  if (entry.paired === false) {
    delete deviceProperties.developerModeStatus;
    delete deviceProperties.ddiServicesAvailable;
  }
  device.identifier = `11111111-2222-4333-8444-${entry.udid.replace(/\W/g, "").slice(-12)}`;
  return device;
}

// The words of a command and its options: `-d <udid>`, the global flags.
function parse(args) {
  const words = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--quiet") options.quiet = true;
    else if (
      [
        "-d",
        "--device",
        "--timeout",
        "--json-output",
        "--bundle-id",
        "--domain-type",
        "--domain-identifier",
        "--source",
        "--destination",
        "--environment-variables",
        "--payload-url",
        "--pid",
        "--subdirectory",
      ].includes(arg)
    )
      options[arg.replace(/^-+/, "")] = args[++i];
    else if (arg.startsWith("-")) options[arg.replace(/^-+/, "")] = true;
    else words.push(arg);
  }
  return { words, options };
}

export async function devicectl(args, { read, write, fail }) {
  const { words, options } = parse(args);
  // A device command is its first three words; what follows is its argument.
  const command = (words[0] === "device" ? words.slice(0, 3) : words).join(" ");
  const output = options["json-output"];
  if (!options.quiet || (!options.timeout && !options.console) || !output)
    return fail(64, "fake devicectl: --quiet, --timeout and --json-output are required");
  const behaviour = read("behaviour.json", {}).devicectl ?? {};
  const delay = behaviour.delayMs?.[command];
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  const info = (outcome) => ({
    arguments: ["devicectl", ...args],
    commandType: `devicectl.${words.join(".")}`,
    jsonVersion: 3,
    outcome,
    version: VERSION,
  });
  const answer = (result) =>
    fs.writeFileSync(output, JSON.stringify({ info: info("success"), result }));
  const failed = (error, code = 1) => {
    fs.writeFileSync(output, JSON.stringify({ info: info("failed"), error }));
    process.exitCode = code;
  };
  const error = (domain, code, description) => ({
    code,
    domain,
    userInfo: { NSLocalizedDescription: { string: description } },
  });
  const forced = behaviour.fail?.[command];
  if (forced) {
    const top = error(
      forced.domain ?? "com.apple.dt.CoreDeviceError",
      forced.code ?? 1,
      forced.description ?? "forced failure",
    );
    if (forced.underlying)
      top.userInfo.NSUnderlyingError = {
        error: error(
          forced.underlying.domain,
          forced.underlying.code,
          forced.underlying.description,
        ),
      };
    return failed(top);
  }
  const phones = read("iphones.json", []);
  if (command === "list devices") return answer({ devices: phones.map(deviceOf) });
  const udid = options.d ?? options.device;
  const phone = phones.find((entry) => entry.udid === udid);
  if (!phone || phone.transport === null)
    return failed(fixture("err-unknown-device").error);
  // AgentPier's runner app leaves the phone (installed-<udid>.json, which the fake
  // test session fills: fake-xcodebuild-device.mjs).
  if (words.slice(0, 3).join(" ") === "device uninstall app" && words[3]) {
    const installed = read(`installed-${udid}.json`, []);
    write(
      `installed-${udid}.json`,
      installed.filter((bundleId) => bundleId !== words[3]),
    );
    return answer({ uninstalledApplications: [{ bundleID: words[3] }] });
  }
  switch (command) {
    case "device info details":
      return answer(deviceOf(phone));
    case "device info lockState":
      return answer({
        ...fixture("lockstate").result,
        passcodeRequired: phone.locked === true,
      });
    case "device info ddiServices":
      // Targeting the phone brings its CoreDevice tunnel up and mounts the image.
      phone.ddi = true;
      phone.tunnel = "connected";
      write("iphones.json", phones);
      return answer(fixture("ddi").result);
    default:
      return apps(command, {
        words,
        options,
        phone,
        phones,
        write,
        answer,
        failed,
        fail,
      });
  }
}

const STATE = process.env.AGENTPIER_FAKE_XCRUN_STATE;
const notInstalled = () => fixture("err-container-notinstalled").error;
const bundleUrl = (udid, app) =>
  `file:///private/var/containers/Bundle/Application/00000000-0000-4000-8000-${Buffer.from(
    app.bundleId,
  )
    .toString("hex")
    .slice(-12)
    .padStart(12, "0")}/${app.name.replace(/\W/g, "")}.app/`;
const executableOf = (udid, app) =>
  `${bundleUrl(udid, app)}${app.name.replace(/\W/g, "")}`;
const containerOf = (udid, bundleId) => path.join(STATE, "containers", udid, bundleId);

// An app entry as `device info apps` lists it (the captured shape).
function appEntry(udid, app) {
  const [shape] = fixture("apps-all").result.apps;
  return {
    ...shape,
    builtByDeveloper: app.developer !== false && !app.system,
    bundleIdentifier: app.bundleId,
    defaultApp: app.system === true,
    name: app.name,
    removable: !app.system,
    url: app.system
      ? `file:///Applications/${app.name.replace(/\W/g, "")}.app/`
      : bundleUrl(udid, app),
  };
}

// The app and process commands of one phone.
async function apps(
  command,
  { options, words, phone, phones, write, answer, failed, fail },
) {
  const udid = phone.udid;
  phone.apps ??= [];
  phone.running ??= {};
  const save = () => write("iphones.json", phones);
  const reload = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(STATE, "iphones.json"), "utf8")).find(
        (entry) => entry.udid === udid,
      );
    } catch {
      return phone;
    }
  };
  const installed = (bundleId) => phone.apps.find((app) => app.bundleId === bundleId);
  const launchFailed = (bundleId) =>
    failed({
      code: 1,
      domain: "FBSOpenApplicationServiceErrorDomain",
      userInfo: {
        NSLocalizedDescription: {
          string: `The request to open "${bundleId}" failed.`,
        },
      },
    });
  switch (command) {
    case "device info apps": {
      const all = options["include-all-apps"] === true;
      const listed = phone.apps
        .filter((app) => all || (app.developer !== false && !app.system))
        .filter((app) => !options["bundle-id"] || app.bundleId === options["bundle-id"])
        .map((app) => appEntry(udid, app));
      return answer({
        ...fixture("apps").result,
        apps: listed,
        defaultAppsIncluded: all,
      });
    }
    case "device info processes": {
      const base = fixture("processes").result.runningProcesses.slice(0, 3);
      const running = Object.entries(phone.running).map(([bundleId, pid]) => ({
        executable: executableOf(udid, installed(bundleId) ?? { bundleId, name: "Gone" }),
        processIdentifier: pid,
      }));
      return answer({
        ...fixture("processes").result,
        runningProcesses: [...base, ...running],
      });
    }
    case "device install app": {
      const app = words.at(-1);
      let info;
      try {
        info = JSON.parse(fs.readFileSync(path.join(app, "Info.plist"), "utf8"));
      } catch {
        return failed({
          code: 3002,
          domain: "com.apple.dt.CoreDeviceError",
          userInfo: {},
        });
      }
      const entry = {
        bundleId: info.CFBundleIdentifier,
        name: info.CFBundleName ?? info.CFBundleIdentifier,
        developer: true,
      };
      phone.apps = [
        ...phone.apps.filter((each) => each.bundleId !== entry.bundleId),
        entry,
      ];
      save();
      const [shape] = fixture("install-runner").result.installedApplications;
      return answer({
        ...fixture("install-runner").result,
        installedApplications: [
          { ...shape, bundleID: entry.bundleId, installationURL: bundleUrl(udid, entry) },
        ],
      });
    }
    case "device process launch": {
      const bundleId = words.at(-1);
      const app =
        installed(bundleId) ??
        (bundleId === "com.apple.mobilesafari" && {
          bundleId,
          name: "MobileSafari",
          system: true,
        });
      if (!app) return launchFailed(bundleId);
      if (options["payload-url"]) {
        phone.urls = [...(phone.urls ?? []), options["payload-url"]];
      }
      phone.nextPid = (phone.nextPid ?? 2000) + 1;
      const pid = phone.nextPid;
      phone.running[bundleId] = pid;
      save();
      const result = {
        ...fixture("launch-runner").result,
        process: {
          ...fixture("launch-runner").result.process,
          executable: executableOf(udid, app),
          processIdentifier: pid,
        },
      };
      if (!options.console) return answer(result);
      const text = phone.console?.[bundleId];
      if (text) process.stdout.write(text);
      // Waits until the app no longer runs under this pid.
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const now = reload();
        if (now?.running?.[bundleId] !== pid || now?.transport === null) break;
      }
      return answer(result);
    }
    case "device process terminate": {
      const pid = Number(options.pid);
      const name = Object.keys(phone.running).find((key) => phone.running[key] === pid);
      if (!name)
        return failed({
          code: 3,
          domain: "NSPOSIXErrorDomain",
          userInfo: { NSLocalizedDescription: { string: "No such process" } },
        });
      delete phone.running[name];
      save();
      return answer({ deviceIdentifier: fixture("apps").result.deviceIdentifier });
    }
    case "device info files": {
      if (options["domain-type"] === "appDataContainer")
        return containerFiles({ udid, options, installed, answer, failed });
      if (options["domain-type"] !== "systemCrashLogs") return failed(notInstalled());
      const [file] = fixture("crash-files").result.files.filter(
        (entry) => entry.metadata.extendedAttributes.bug_type === "309",
      );
      const folder = fixture("crash-files").result.files.find(
        (entry) => entry.relativePath === "Retired",
      );
      const files = [folder];
      for (const crash of phone.crashes ?? [])
        files.push({
          ...file,
          name: crash.path,
          relativePath: crash.path,
          metadata: {
            ...file.metadata,
            extendedAttributes: crash.bugType ? { bug_type: crash.bugType } : {},
            lastModDate: crash.modified,
            size: Buffer.byteLength(crash.text ?? ""),
          },
          resources: { ...file.resources, isSymbolicLink: crash.link === true },
        });
      return answer({ ...fixture("crash-files").result, files });
    }
    case "device copy to":
    case "device copy from": {
      const domain = options["domain-type"];
      if (command === "device copy from" && domain === "systemCrashLogs") {
        const crash = (phone.crashes ?? []).find(
          (entry) => entry.path === options.source,
        );
        if (!crash) return failed(notInstalled());
        fs.writeFileSync(options.destination, crash.text);
        return answer({ ...fixture("copy-crash").result, source: options.source });
      }
      const app = installed(options["domain-identifier"]);
      if (domain !== "appDataContainer" || !app || app.developer === false || app.system)
        return failed(notInstalled());
      const container = containerOf(udid, app.bundleId);
      fs.mkdirSync(container, { recursive: true });
      if (command === "device copy to") {
        const target = path.join(container, options.destination);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(options.source, target);
      } else {
        const source = path.join(container, options.source);
        let stat;
        try {
          stat = fs.lstatSync(source);
        } catch {
          return failed(notInstalled());
        }
        // Like a copy that keeps what it finds: a link arrives as a link.
        if (stat.isSymbolicLink())
          fs.symlinkSync(fs.readlinkSync(source), options.destination);
        else fs.copyFileSync(source, options.destination);
      }
      return answer({
        ...fixture("copy-crash").result,
        domain,
        source: options.source,
      });
    }
    default:
      return fail(64, `fake devicectl: unsupported ${command}`);
  }
}

// `device info files --domain-type appDataContainer [--subdirectory <dir>]`: every
// entry below that folder, recursively, its relativePath the container's. A
// folder that is not there is devicectl's error with Foundation's no-such-file
// under it (assumed: not captured on a phone).
function containerFiles({ udid, options, installed, answer, failed }) {
  const app = installed(options["domain-identifier"]);
  if (!app || app.developer === false || app.system) return failed(notInstalled());
  const container = containerOf(udid, app.bundleId);
  const start = options.subdirectory ?? "";
  if (!fs.existsSync(path.join(container, start)))
    return failed({
      ...notInstalled(),
      userInfo: {
        ...notInstalled().userInfo,
        NSUnderlyingError: {
          error: { code: 4, domain: "NSCocoaErrorDomain", userInfo: {} },
        },
      },
    });
  const [shape] = fixture("crash-files").result.files;
  const files = [];
  const walk = (relative) => {
    for (const name of fs.readdirSync(path.join(container, relative))) {
      const inner = relative ? `${relative}/${name}` : name;
      const stat = fs.lstatSync(path.join(container, inner));
      files.push({
        ...shape,
        name: inner,
        relativePath: inner,
        metadata: { ...shape.metadata, extendedAttributes: {}, size: stat.size },
        resources: {
          ...shape.resources,
          isDirectory: stat.isDirectory(),
          isSymbolicLink: stat.isSymbolicLink(),
        },
      });
      if (stat.isDirectory()) walk(inner);
    }
  };
  walk(start);
  return answer({ ...fixture("crash-files").result, domain: "appDataContainer", files });
}
