// The `--iphone <UDID>` part of scripts/measure-device-bridge.mjs: a real iPhone
// connected to a paired Mac, measured through the disposable AgentPier `services`
// as the owner. It waits for a Mac that can sign for iPhones (its `ios-device`
// capability without a problem, a team chosen) that lists that iPhone as ready,
// adds it, and runs the measurements through DeviceService#call and the iPhone's
// typed bridge operations (the ones the iOS device actions use:
// ios/ios-actions.js), the video through the live view as a visible view.
//
// It touches only what the measurement needs: it taps one point near the top left
// corner (the status bar, where a tap at most scrolls a list to its top), types
// into the field that is focused on the iPhone (open one first, for example a new
// note; without one the typing rows say why), and presses nothing else. It never
// installs, launches or uninstalls an app. At the end it forgets the iPhone again,
// which ends AgentPier's UI driver and removes its app from the phone (as Remove
// does; the disposable AgentPier waits for that, see measure-device-bridge.mjs);
// an iPhone that was already a device stays one. Another driver on the iPhone
// (the Mac's paired bridge, the owner's Appium) stops the measurement.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collect } from "../server/features/devices/ios/ios-stream.js";

const owner = Object.freeze({ kind: "owner" });
const HOME = "/tmp/bridge-measure";

/**
 * What the owner runs on the Mac for the measurement: its paired bridge stops
 * first (both would drive the iPhone with the same UI driver app), a bridge with
 * its own home pairs with this disposable AgentPier and runs in Terminal on the
 * Mac's desktop (signing needs it), and afterwards the home goes and the paired
 * bridge starts again.
 */
export function iphoneInstructions({ code, url, plain }) {
  return (
    `On the Mac, in Terminal on its desktop (signing the UI driver needs it).\n` +
    `First stop its paired bridge: both would drive the iPhone with the same UI driver app.\n` +
    `  agentpier-device-bridge autostart off\n` +
    `Then a bridge with a home of its own:\n` +
    `  export AGENTPIER_DEVICE_BRIDGE_HOME=${HOME}\n` +
    `  agentpier-device-bridge pair ${code} --url ${url}${plain} --no-autostart\n` +
    `  agentpier-device-bridge ios team <TEAM_ID>   (the exact command follows once the Mac lists its teams)\n` +
    `  agentpier-device-bridge start\n` +
    `Afterwards stop it (Ctrl-C), then, in a new Terminal without the export:\n` +
    `  rm -rf ${HOME}\n` +
    `  agentpier-device-bridge autostart on`
  );
}

/** The `ios team` command for the measuring bridge, one per paid team the Mac lists. */
export const teamCommands = (teams = []) =>
  teams.map(
    (team) =>
      `AGENTPIER_DEVICE_BRIDGE_HOME=${HOME} agentpier-device-bridge ios team ${team.id}   # ${team.name}`,
  );

/** Why the measurement stops when another UI driver uses the iPhone. */
export const inUseText = () =>
  "Another UI driver uses this iPhone (DEVICE_IPHONE_DRIVER_IN_USE): most likely the " +
  "Mac's paired bridge, or your own Appium or Xcode UI test. Stop the Mac's paired " +
  "bridge (agentpier-device-bridge autostart off) or the test, then run the " +
  "measurement again.";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const ms = (value) => `${Math.round(value)} ms`;

/**
 * The Mac that can sign for iPhones and lists iPhone `udid`, and that iPhone, from
 * a bridges view; null while there is none (`state` names what is missing).
 */
export function iphoneMac(view, udid) {
  for (const mac of view?.bridges ?? []) {
    const ios = mac.capabilities?.["ios-device"];
    const found = (mac.iphones ?? []).find((entry) => entry.udid === udid);
    if (!mac.online || !ios || !found) continue;
    if (ios.problem || !ios.team)
      return { mac: null, state: ios.problem ?? "TEAM_NOT_SET", teams: ios.teams ?? [] };
    if (found.state !== "ready") return { mac: null, state: found.state };
    return { mac, iphone: found, state: "ready" };
  }
  return { mac: null, state: "not-found" };
}

// CPU of one `devicectl list devices` poll (the bridge's tracker runs it every
// 10 s), user and system seconds as /usr/bin/time reports them, on this Mac.
function pollCpu() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "measure-devicectl-"));
  const times = [];
  try {
    for (let round = 0; round < 5; round++) {
      let output = "";
      try {
        execFileSync(
          "/usr/bin/time",
          [
            "-p",
            "/usr/bin/xcrun",
            "devicectl",
            "list",
            "devices",
            "--quiet",
            "--timeout",
            "10",
            "--json-output",
            path.join(folder, `list-${round}.json`),
          ],
          { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" },
        );
      } catch (error) {
        output = String(error.stderr ?? "");
      }
      const user = Number(/^user\s+([\d.]+)/m.exec(output)?.[1]);
      const sys = Number(/^sys\s+([\d.]+)/m.exec(output)?.[1]);
      if (Number.isFinite(user) && Number.isFinite(sys)) times.push((user + sys) * 1000);
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  return times;
}

/** Measures and prints the table; resolves the process's exit code. */
export async function measureIphone(
  services,
  { rounds, videoMs, deadline, udid, over, cpu = false },
) {
  const { devices, deviceBridges: bridges, deviceLiveView: live } = services;
  let ready = iphoneMac(bridges.view(), udid);
  let said = "";
  while (!ready.mac) {
    if (Date.now() > deadline) {
      console.error(`iPhone ${udid} did not become usable (${ready.state}).`);
      return 1;
    }
    if (ready.state !== said) {
      console.log(`Waiting for iPhone ${udid}: ${ready.state}`);
      if (["TEAM_NOT_SET", "TEAM_UNKNOWN"].includes(ready.state) && ready.teams?.length)
        console.log(
          `Choose the Apple team on the Mac:\n  ${teamCommands(ready.teams).join("\n  ")}`,
        );
    }
    said = ready.state;
    await sleep(500);
    ready = iphoneMac(bridges.view(), udid);
  }
  const { mac, iphone } = ready;
  const ios = mac.capabilities["ios-device"];
  console.log(
    `Mac ${mac.name} (${mac.arch}), Xcode ${ios.xcode?.version ?? "?"}, team ${ios.team.id}, ` +
      `${iphone.model || "iPhone"} on iOS ${iphone.os || "?"} over ${iphone.transport ?? "?"}.`,
  );
  const rows = [];
  const timed = async (work) => {
    const started = performance.now();
    const value = await work();
    return [performance.now() - started, value];
  };
  const added = !iphone.deviceId;
  const id = iphone.deviceId
    ? iphone.deviceId
    : (await bridges.addIphone(mac.id, { udid, name: "Measured iPhone" })).id;
  let cleaned = null;
  // Forgets the iPhone this run added, once: at the end and on SIGINT.
  const cleanup = () =>
    (cleaned ??= added
      ? devices.remove(id, { caller: owner }).catch((error) => {
          console.error(`Could not forget the measured iPhone: ${error.code ?? error}`);
        })
      : Promise.resolve());
  const interrupted = () => {
    console.error("Interrupted: forgetting the measured iPhone …");
    cleanup().finally(() => process.exit(130));
  };
  process.once("SIGINT", interrupted);
  try {
    const call = (work) => devices.call(id, work, { caller: owner });
    const ui = (op, args) => call((transport) => transport.ios(op, args));
    const read = async (op, args, max) => {
      const stream = await call((transport) => transport.iosStream(op, args));
      return collect(stream, max);
    };
    // The first screen request builds (once per release, Xcode and team) and
    // starts the runner; the build shows in the capability's `wda.state`.
    let coldMs;
    try {
      [coldMs] = await timed(() => ui("ui.screen", {}));
    } catch (error) {
      if (error.code !== "DEVICE_IPHONE_DRIVER_IN_USE") throw error;
      console.error(inUseText());
      return 1;
    }
    rows.push([
      "first screen request (build if needed, runner start)",
      ms(coldMs),
      "-",
      "",
    ]);
    const [warmMs] = await timed(() => ui("ui.screen", {}));
    rows.push(["screen request, runner up", ms(warmMs), "-", ""]);
    async function measure(name, work, extra) {
      const times = [];
      const notes = [];
      for (let round = 0; round < rounds; round++) {
        let took;
        let note;
        try {
          [took, note] = await timed(work);
        } catch (error) {
          rows.push([name, "-", "-", `refused: ${error.code ?? error.message}`]);
          return;
        }
        times.push(took);
        if (note !== undefined) notes.push(note);
      }
      rows.push([
        name,
        ms(percentile(times, 50)),
        ms(percentile(times, 95)),
        extra?.(notes) ?? "",
      ]);
    }
    const kib = (sizes) => `${Math.round(percentile(sizes, 50) / 1024)} KiB`;
    await measure(
      "UI overview (source)",
      async () => (await read("source", {}, 16 << 20)).buffer.length,
      kib,
    );
    // The status bar's top left corner, in pixels (WebDriverAgent's points times 3).
    const corner = { x: 6, y: 6 };
    await measure("tap (status bar corner)", () => ui("ui.tap", corner));
    await measure("type 30 ASCII", () =>
      ui("ui.type", { text: "abcdefghijklmnopqrstuvwxyz0123" }),
    );
    await measure("type 30 with umlauts", () =>
      ui("ui.type", { text: "äöüßÄÖÜ äöüß grüße ÄÖÜ äöüßxy" }),
    );
    await measure(
      "screenshot (PNG)",
      async () => (await read("screenshot", { type: "png" }, 16 << 20)).buffer.length,
      kib,
    );

    // The live view's JPEG frames, then the owner's tap through the takeover.
    const arrivals = [];
    let bytes = 0;
    const view = live.subscribe(
      id,
      {
        state() {},
        frame(frame) {
          arrivals.push(performance.now());
          bytes += frame.length;
          return true;
        },
        video: () => true,
        drained: () => true,
        end() {},
      },
      { holder: "measurement" },
    );
    view.visible(true);
    await sleep(videoMs);
    const gaps = arrivals.slice(1).map((at, index) => at - arrivals[index]);
    const seconds = videoMs / 1000;
    rows.push([
      `live view ${seconds} s`,
      gaps.length ? ms(percentile(gaps, 50)) : "-",
      gaps.length ? ms(percentile(gaps, 95)) : "-",
      `${(arrivals.length / seconds).toFixed(1)} frames/s, ${Math.round(bytes / seconds / 1024)} KiB/s`,
    ]);
    view.take();
    await measure("owner tap (takeover)", () =>
      view.input({ type: "tap", x: corner.x, y: corner.y }),
    );
    view.handBack();
    view.close();

    if (cpu) {
      const times = pollCpu();
      rows.push([
        "devicectl list devices poll (CPU)",
        times.length ? ms(percentile(times, 50)) : "-",
        times.length ? ms(percentile(times, 95)) : "-",
        "user + system, 5 polls",
      ]);
    }
  } finally {
    await cleanup();
    process.off("SIGINT", interrupted);
  }
  console.log(`\n| ${["What", "p50", "p95", "Notes"].join(" | ")} |`);
  console.log(`| --- | --- | --- | --- |`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
  console.log(`\n${rounds} rounds each, iPhone on ${mac.name} over ${over}.`);
  return 0;
}
