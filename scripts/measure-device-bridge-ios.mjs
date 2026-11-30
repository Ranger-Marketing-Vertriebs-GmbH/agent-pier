// The `--ios` part of scripts/measure-device-bridge.mjs: an iOS Simulator of a
// paired Mac, measured through the disposable AgentPier `services` as the owner.
// The calls go through DeviceService#call and the simulator's typed bridge
// operations (the ones the iOS device actions use: ios/ios-actions.js), the video
// through the live view as a visible view. It creates its own simulator unless
// `udid` names a found one, and deletes only the one it created.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { collect } from "../server/features/devices/ios/ios-stream.js";

const owner = Object.freeze({ kind: "owner" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const ms = (value) => `${Math.round(value)} ms`;

// A Mac that is online, whose iOS Simulators are ready, and the simulator to use.
async function waitForMac(bridges, { deadline, udid }) {
  while (Date.now() <= deadline) {
    const mac = bridges.view().bridges.find((entry) => {
      const ios = entry.capabilities?.["ios-simulator"];
      return entry.online && ios && !ios.problem && ios.runtimes.length > 0;
    });
    const found = udid
      ? mac?.simulators.find((simulator) => simulator.udid === udid)
      : mac && { udid: null };
    if (mac && found) return { mac, found };
    await sleep(250);
  }
  return null;
}

// CPU of one `simctl --set <set> list -j` poll (the bridge's tracker reads devices
// and runtimes in one call), user and system seconds as /usr/bin/time reports them.
function pollCpu(set) {
  const times = [];
  for (let round = 0; round < 5; round++) {
    let output = "";
    try {
      execFileSync(
        "/usr/bin/time",
        ["-p", "/usr/bin/xcrun", "simctl", "--set", set, "list", "-j"],
        { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", maxBuffer: 16 << 20 },
      );
    } catch (error) {
      output = String(error.stderr ?? "");
    }
    output ||= "";
    const user = Number(/^user\s+([\d.]+)/m.exec(output)?.[1]);
    const sys = Number(/^sys\s+([\d.]+)/m.exec(output)?.[1]);
    if (Number.isFinite(user) && Number.isFinite(sys)) times.push((user + sys) * 1000);
  }
  return times;
}

/** Measures and prints the table; resolves the process's exit code. */
export async function measureIos(
  services,
  { rounds, videoMs, deadline, udid, simSet, over },
) {
  const { devices, deviceBridges: bridges, deviceLiveView: live } = services;
  const ready = await waitForMac(bridges, { deadline, udid });
  if (!ready) {
    console.error("No paired Mac with ready iOS Simulators arrived.");
    return 1;
  }
  const { mac } = ready;
  const ios = mac.capabilities["ios-simulator"];
  console.log(
    `Mac ${mac.name} (${mac.arch}), Xcode ${ios.xcode?.version ?? "?"}, ${ios.runtimes[0].name}.`,
  );
  const rows = [];
  const timed = async (work) => {
    const started = performance.now();
    const value = await work();
    return [performance.now() - started, value];
  };
  let id = null;
  let created = false;
  try {
    if (udid) {
      ({ id } = await bridges.addSimulator(mac.id, { udid, name: "Measured simulator" }));
    } else {
      const name = `measure-${randomBytes(4).toString("hex")}`;
      const options = devices.sources.simulator.placement(mac.id, {});
      const [createMs, made] = await timed(() =>
        devices.create({
          name,
          creator: { kind: "owner", id: "owner", name: "" },
          source: "simulator",
          options,
        }),
      );
      id = made.id;
      created = true;
      rows.push(["create", ms(createMs), "-", name]);
    }
    const [bootMs] = await timed(() => devices.startDevice(id, { caller: owner }));
    rows.push(["boot", ms(bootMs), "-", ""]);
    const call = (work) => devices.call(id, work, { caller: owner });
    const ui = (op, args) => call((transport) => transport.ios(op, args));
    const read = async (op, args, max) => {
      const stream = await call((transport) => transport.iosStream(op, args));
      return collect(stream, max);
    };
    // The first screen request starts WebDriverAgent's runner (and fetches it).
    const [firstMs, screen] = await timed(() => ui("ui.screen", {}));
    rows.push(["first screen request (WebDriverAgent start)", ms(firstMs), "-", ""]);
    const center = {
      x: Math.round((screen?.width ?? 1206) / 2),
      y: Math.round((screen?.height ?? 2622) / 2),
    };
    async function measure(name, work, extra) {
      const times = [];
      const notes = [];
      for (let round = 0; round < rounds; round++) {
        const [took, note] = await timed(work);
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
      async () => (await read("source", {}, 8 << 20)).buffer.length,
      kib,
    );
    await measure("tap", () => ui("ui.tap", center));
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
      view.input({ type: "tap", x: center.x, y: center.y }),
    );
    view.handBack();
    view.close();

    if (simSet) {
      const cpu = pollCpu(simSet);
      rows.push([
        "simctl list poll (CPU)",
        cpu.length ? ms(percentile(cpu, 50)) : "-",
        cpu.length ? ms(percentile(cpu, 95)) : "-",
        "user + system, 5 polls",
      ]);
    }
  } finally {
    if (id && created)
      await devices.remove(id, { caller: owner }).catch((error) => {
        console.error(`Could not delete the measured simulator: ${error.code ?? error}`);
      });
  }
  console.log(`\n| ${["What", "p50", "p95", "Notes"].join(" | ")} |`);
  console.log(`| --- | --- | --- | --- |`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
  console.log(`\n${rounds} rounds each, iOS Simulator on ${mac.name} over ${over}.`);
  return 0;
}
