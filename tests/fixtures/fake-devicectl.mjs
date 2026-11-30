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
// Like the real one it takes `--quiet`, `--timeout <s>` and `--json-output <file>`
// (refused without them, so a caller that forgets one fails its test) and writes
// `{ info, result | error }` there. It implements `list devices`, `device info
// details|lockState|ddiServices -d <udid>`; `ddiServices` mounts the disk image
// (`ddi` becomes true) and brings the tunnel up (`tunnel` becomes "connected"). An unknown or unplugged device is CoreDeviceError 1000.
import fs from "node:fs";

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
    else if (["-d", "--device", "--timeout", "--json-output"].includes(arg))
      options[arg.replace(/^-+/, "")] = args[++i];
    else if (arg.startsWith("-")) options[arg.replace(/^-+/, "")] = true;
    else words.push(arg);
  }
  return { words, options };
}

export async function devicectl(args, { read, write, fail }) {
  const { words, options } = parse(args);
  const command = words.join(" ");
  const output = options["json-output"];
  if (!options.quiet || !options.timeout || !output)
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
  if (forced)
    return failed(
      error(
        forced.domain ?? "com.apple.dt.CoreDeviceError",
        forced.code ?? 1,
        forced.description ?? "forced failure",
      ),
    );
  const phones = read("iphones.json", []);
  if (command === "list devices") return answer({ devices: phones.map(deviceOf) });
  const udid = options.d ?? options.device;
  const phone = phones.find((entry) => entry.udid === udid);
  if (!phone || phone.transport === null)
    return failed(fixture("err-unknown-device").error);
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
      return fail(64, `fake devicectl: unsupported ${command}`);
  }
}
