import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { isLoopbackAddress } from "../helpers/loopback-address.js";
import { typingStep } from "../helpers/typing-step.js";
import { AndroidSdk } from "../../server/features/devices/android-sdk.js";
import { DeviceActions } from "../../server/features/devices/device-actions.js";
import {
  DeviceLiveView,
  FRAME_MS,
} from "../../server/features/devices/device-live-view.js";
import { DeviceOverview } from "../../server/features/devices/device-overview.js";
import { DeviceScrcpy } from "../../server/features/devices/device-scrcpy.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import {
  DeviceTyping,
  PASTE_SETTLE_MS,
} from "../../server/features/devices/device-typing.js";
import { hasAvd, hasSnapshot } from "../../server/features/devices/avd-files.js";
import { hostProblem } from "../../server/features/devices/device-availability.js";
import { DEVICE_PORTS } from "../../server/features/devices/device-paths.js";
import { EmulatorSource } from "../../server/features/devices/emulator-source.js";
import { areaOf } from "../../server/features/devices/host-area.js";
import { overview as overviewOfDump } from "../../server/features/devices/ui-overview.js";
import { tcpListeners } from "../../server/lib/tcp-listeners.js";

// The tests with Google's real emulator and adb. In the first a device is created,
// booted cold, stopped, booted from its snapshot, killed, booted cold again, reset
// and removed, and all the while nothing of the user's own Android setup is touched.
// In the second every device action (device-actions.js) runs once on a real device,
// through the device service, as a session's tools call them; text beyond ASCII is
// typed through the clipboard, and the owner's view shows the device's video and
// operates it with live touches, both with the pinned scrcpy server. The UI overview
// is read by AgentPier's own helper on the device, lists what `uiautomator dump`
// lists, and both are timed.
//
//   node scripts/android-device-assets.mjs --root <data folder>
//   AGENTPIER_ANDROID_CONTRACT_SDK=<data folder> node --test tests/integration/android-devices-contract.test.js
//
// The data folder is a disposable one that holds the installed pinned SDK
// (`<data folder>/devices/sdk`); the device and the processes' home are created in
// it and removed again. It needs a supported host (macOS arm64, or Linux x64 with a
// usable /dev/kvm), about 8 GB of disk and 4 GB of memory. One emulator runs at a
// time. AGENTPIER_ANDROID_CONTRACT_PORT moves the adb server port (and the console
// ports after it) away from AgentPier's own, for a host whose AgentPier runs devices.
const dataDir = process.env.AGENTPIER_ANDROID_CONTRACT_SDK || "";
const problem = hostProblem();
const sdk = dataDir && !problem ? new AndroidSdk({ dataDir }) : null;
const skip = !dataDir
  ? "set AGENTPIER_ANDROID_CONTRACT_SDK to a data folder with the pinned Android SDK"
  : problem
    ? `this host cannot run the emulator (${problem})`
    : !sdk.installed().current
      ? "the data folder does not hold the pinned Android SDK"
      : false;
// CI sets AGENTPIER_ANDROID_CONTRACT_REQUIRED: there a missing prerequisite (KVM
// that is not usable, an SDK that is not the pinned one) fails instead of skipping.
const required = !!process.env.AGENTPIER_ANDROID_CONTRACT_REQUIRED;
const adbPort =
  Number(process.env.AGENTPIER_ANDROID_CONTRACT_PORT) || DEVICE_PORTS.adbServer;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
async function until(check, ms, describe) {
  for (const end = Date.now() + contractTimeout(ms); ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(`Gave up waiting for ${describe}.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const run = (command, args) =>
  execFileSync(command, args, { encoding: "utf8", maxBuffer: 16 * 2 ** 20 });

// `roots` and every process below them, by parent or by process group.
function family(roots) {
  const rows = run("ps", ["-A", "-o", "pid=,ppid=,pgid="])
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([pid]) => pid > 0);
  const found = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, parent, group] of rows)
      if (!found.has(pid) && (found.has(parent) || roots.includes(group))) {
        found.add(pid);
        grew = true;
      }
  }
  return [...found];
}

// Every process that runs a program of the SDK folder `sdk`, which is this test's own.
const sdkProcesses = (sdk) =>
  run("ps", ["-A", "-ww", "-o", "pid=,command="])
    .split("\n")
    .filter((line) => line.includes(fs.realpathSync(sdk) + path.sep));

// The TCP sockets processes `pids` listen on: `[{ pid, address, port }]`.
const listeners = (pids) => tcpListeners().filter((row) => pids.includes(row.pid));

// What the user's own Android folder holds: names, sizes and modification times.
function userAndroid() {
  const root = path.join(os.homedir(), ".android");
  const entries = [];
  const visit = (folder) => {
    for (const name of fs.readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      const stat = fs.lstatSync(file);
      entries.push(`${path.relative(root, file)} ${stat.size} ${stat.mtimeMs}`);
      if (stat.isDirectory()) visit(file);
    }
  };
  try {
    visit(root);
  } catch (error) {
    if (error.code === "ENOENT" && !entries.length) return "absent";
    throw error;
  }
  return entries.join("\n");
}

test(
  "a real Android device is created, booted, stopped, restored, reset and removed",
  { skip: required ? false : skip, timeout: contractTimeout(900000) },
  async (t) => {
    assert.equal(skip, false, "the contract is required here");
    const before = userAndroid();
    const source = new EmulatorSource({
      dataDir,
      sdk,
      adbPort,
      consolePorts: { first: adbPort + 2, last: adbPort + 20 },
      bootTimeoutMs: contractTimeout(180000),
    });
    const { paths } = source;
    const record = {
      id: `d-${randomBytes(6).toString("hex")}`,
      image: source.manifest.image.id,
      provisioned: false,
    };
    const seen = new Set();
    t.after(async () => {
      await source.close({ graceMs: 5000 });
      // The emulator's last output outlives the device: CI uploads the logs folder
      // of a failed run, and remove() deletes the device's own log.
      try {
        fs.copyFileSync(
          path.join(paths.logs, `${record.id}.log`),
          path.join(paths.logs, "contract-lifecycle.log"),
        );
      } catch {
        // No start, no log.
      }
      await source.remove(record).catch(() => {});
      for (const pid of seen)
        if (alive(pid))
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Gone meanwhile.
          }
    });
    const log = () => fs.readFileSync(path.join(paths.logs, `${record.id}.log`), "utf8");
    const shell = async (...args) => {
      const answer = await source.exec(record, ["shell", ...args]);
      assert.equal(answer.code, 0, answer.stderr);
      return answer.stdout.trim();
    };
    const timed = async (work) => {
      const from = Date.now();
      const value = await work();
      return [value, (Date.now() - from) / 1000];
    };
    // Our processes right now, remembered for the check at the end.
    const ours = () => {
      const roots = [source.processes.get(record.id)?.pid, source.adb.server?.pid];
      const pids = family(roots.filter(Boolean));
      for (const pid of pids) seen.add(pid);
      return pids;
    };

    // What an earlier, aborted run left behind is not this run's device.
    await source.reclaim([]);
    assert.equal(source.availability(), null);
    await source.create(record);
    assert.equal(hasAvd(paths, record.id), true);
    assert.deepEqual(source.state(record), { state: "stopped", serial: null });

    const [started, coldSeconds] = await timed(() => source.start(record));
    t.diagnostic(`cold boot: ${coldSeconds.toFixed(1)} s`);
    assert.deepEqual(started, { serial: `emulator-${adbPort + 2}`, provisioned: true });
    assert.equal(await shell("getprop", "ro.build.version.sdk"), "36");
    assert.match(await shell("wm", "size"), /720x1600/);
    assert.match(await shell("wm", "density"), /320/);
    assert.match(
      await shell("cat", "/data/local/tmp/chrome-command-line"),
      /--disable-fre .*--force-renderer-accessibility=basic/,
    );
    // Android's note about a pasted clipboard is off (typing uses the clipboard).
    assert.equal(
      await shell("settings", "get", "secure", "clipboard_show_access_notifications"),
      "0",
    );
    assert.doesNotMatch(log(), /GRPC server/i);
    assert.deepEqual(await source.adb.devices(), [
      { serial: started.serial, state: "device" },
    ]);

    // Every listening socket of our processes is on loopback, and none is adb's
    // default port.
    const open = listeners(ours());
    t.diagnostic(
      `listeners: ${[...new Set(open.map((entry) => `${entry.address}:${entry.port}`))].join(", ")}`,
    );
    for (const port of [adbPort, adbPort + 2, adbPort + 3])
      assert.ok(
        open.some((entry) => entry.port === port),
        `port ${port} is listed`,
      );
    for (const entry of open) {
      assert.ok(isLoopbackAddress(entry.address), JSON.stringify(entry));
      assert.notEqual(entry.port, 5037);
    }
    // Files the emulator and adb created are the owner's only.
    for (const folder of [path.join(paths.avd, `${record.id}.avd`), paths.home])
      for (const name of fs.readdirSync(folder, { recursive: true })) {
        const stat = fs.lstatSync(path.join(folder, name));
        if (!stat.isSymbolicLink())
          assert.equal(stat.mode & 0o077, 0, `${folder}/${name}`);
      }

    await shell("touch", "/data/local/tmp/contract-saved");
    const emulator = source.processes.get(record.id);
    const emulatorPid = emulator.pid;
    // What a stop that goes wrong leaves to read (one did on 2026-12-06: 34 s, the
    // grace and four more, and the device unclean): what `emu kill` answered, how
    // the process ended, and when it wrote its snapshot.
    const stopFrom = Date.now();
    const since = (ms) => `${((ms - stopFrom) / 1000).toFixed(1)} s`;
    const adbExec = source.adb.exec;
    source.adb.exec = async (serial, args, options) => {
      let outcome;
      try {
        const answer = await adbExec.call(source.adb, serial, args, options);
        outcome = { code: answer.code, stdout: answer.stdout, stderr: answer.stderr };
        return answer;
      } catch (error) {
        outcome = { error: error.code || error.message };
        throw error;
      } finally {
        if (args[0] === "emu")
          t.diagnostic(`emu kill, ${since(Date.now())}: ${JSON.stringify(outcome)}`);
      }
    };
    const [, stopSeconds] = await timed(() => source.stop(record));
    delete source.adb.exec;
    t.diagnostic(`stop: ${stopSeconds.toFixed(1)} s`);
    const snapshotFolder = path.join(
      paths.avd,
      `${record.id}.avd`,
      "snapshots",
      "default_boot",
    );
    const snapshotTimes = fs.existsSync(snapshotFolder)
      ? fs.readdirSync(snapshotFolder).map((name) => {
          const stat = fs.statSync(path.join(snapshotFolder, name));
          return `${name} created ${since(stat.birthtimeMs)}, written ${since(stat.mtimeMs)}`;
        })
      : [];
    t.diagnostic(
      `stop: the emulator ended with ${JSON.stringify(emulator.result)}, ` +
        `${emulator.signalled ? "after" : "without"} a signal of the source; ` +
        `snapshot files, from the stop's begin: ${snapshotTimes.join("; ") || "none"}`,
    );
    assert.equal(alive(emulatorPid), false);
    assert.equal(hasSnapshot(paths, record.id), true);
    assert.deepEqual(source.state(record), { state: "stopped", serial: null });
    assert.equal(fs.existsSync(source.uncleanFile(record.id)), false);

    record.provisioned = true;
    const [, warmSeconds] = await timed(() => source.start(record));
    t.diagnostic(`boot from the snapshot: ${warmSeconds.toFixed(1)} s`);
    assert.ok(
      warmSeconds < coldSeconds,
      "the snapshot boot is faster than the cold boot",
    );
    assert.match(log(), /Successfully loaded snapshot/);
    assert.equal(
      await shell("ls", "/data/local/tmp/contract-saved"),
      "/data/local/tmp/contract-saved",
    );
    ours();

    // Killed without a snapshot: the next start is a cold boot that keeps what was
    // written, instead of returning to the older snapshot.
    await shell("touch", "/data/local/tmp/contract-unsaved");
    await shell("sync");
    const ended = new Promise((resolve) => {
      source.onExit = (id, result) => resolve({ id, ...result });
    });
    process.kill(-source.processes.get(record.id).pid, "SIGKILL");
    assert.deepEqual(await ended, { id: record.id, code: null, signal: "SIGKILL" });
    source.onExit = null;
    assert.equal(fs.existsSync(source.uncleanFile(record.id)), true);
    const [, recoverSeconds] = await timed(() => source.start(record));
    t.diagnostic(`cold boot after a kill: ${recoverSeconds.toFixed(1)} s`);
    assert.doesNotMatch(log(), /Successfully loaded snapshot/);
    assert.equal(
      await shell("ls", "/data/local/tmp/contract-unsaved"),
      "/data/local/tmp/contract-unsaved",
    );
    ours();

    // Reset stops the device and leaves a factory AVD; remove leaves nothing.
    assert.deepEqual(await source.reset(record), { image: record.image });
    assert.deepEqual(fs.readdirSync(path.join(paths.avd, `${record.id}.avd`)), [
      "config.ini",
    ]);
    await source.remove(record);
    assert.equal(hasAvd(paths, record.id), false);
    assert.equal(fs.existsSync(path.join(paths.avd, `${record.id}.avd`)), false);

    await source.close({ graceMs: 5000 });
    // The emulator leaves a watchdog of its own (`emulator -kill <pid> -sleep 20`)
    // that ends by itself right after it. Then nothing of this SDK runs any more.
    await until(
      () => [...seen].every((pid) => !alive(pid)) && !sdkProcesses(paths.sdk).length,
      30000,
      "every process of the device to end",
    );
    assert.equal(userAndroid(), before, "the user's ~/.android is untouched");
  },
);

test(
  "every device action works on a real device",
  { skip: required ? false : skip, timeout: contractTimeout(900000) },
  async (t) => {
    assert.equal(skip, false, "the contract is required here");
    const source = new EmulatorSource({
      dataDir,
      sdk,
      adbPort,
      consolePorts: { first: adbPort + 2, last: adbPort + 20 },
      bootTimeoutMs: contractTimeout(180000),
    });
    const service = new DeviceService({ dataDir, sdk, sources: { emulator: source } });
    const scrcpy = new DeviceScrcpy({ devices: service, sdk });
    // Every command of keys with its time: how fast this host's device types.
    const onPiece = ({ characters, ms }) =>
      t.diagnostic(`keys: ${characters} characters in ${ms} ms`);
    const typing = new DeviceTyping({ devices: service, scrcpy, onPiece });
    // Why the overview helper did not answer, if it ever does not.
    const fallbacks = [];
    const screen = new DeviceOverview({
      devices: service,
      log: (text) => fallbacks.push(text),
    });
    const actions = new DeviceActions({ devices: service, dataDir, typing, screen });
    const area = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "device-contract-")),
    );
    const caller = { kind: "session", id: "contract", name: "Contract" };
    const run = (action, input = {}) =>
      actions.run(
        action,
        { device: created?.id, ...input },
        { caller, canCreate: () => true, area: () => areaOf(area) },
      );
    let created = null;
    t.after(async () => {
      if (created)
        await service.remove(created.id, { caller: { kind: "owner" } }).catch(() => {});
      await scrcpy.close();
      await service.shutdown({ graceMs: 8000 });
      fs.rmSync(area, { recursive: true, force: true });
    });
    const timed = async (name, work) => {
      const from = Date.now();
      const value = await work();
      t.diagnostic(`${name}: ${Date.now() - from} ms`);
      return value;
    };
    const refused = (code) => (error) => error.code === code;
    const spread = (values) => {
      const sorted = [...values].sort((x, y) => x - y);
      return `min ${sorted[0]} ms, median ${sorted[sorted.length >> 1]} ms, max ${sorted.at(-1)} ms`;
    };
    const clocked = async (work) => {
      const from = Date.now();
      await work();
      return Date.now() - from;
    };
    // The overview once it shows what `wanted` looks for.
    const overview = (wanted, describe) =>
      until(
        async () => {
          const shown = await run("ui").catch((error) => {
            if (error.code !== "DEVICE_SCREEN_UNAVAILABLE") throw error;
            return null;
          });
          return shown && wanted(shown) ? shown : null;
        },
        60000,
        describe,
      );
    // The overview `uiautomator dump` gives of the same screen, read beside the tools.
    const slowOverview = async () => {
      const answer = await service.adb(
        created.id,
        ["exec-out", "uiautomator", "dump", "/dev/tty"],
        { caller: { kind: "owner" }, start: false, maxBytes: 4 * 2 ** 20 },
      );
      const { targets: _targets, ...shown } = overviewOfDump(answer.stdout) ?? {};
      return shown;
    };
    // Both paths on a screen at rest: the helper before and after uiautomator, so
    // the screen did not change between the three.
    const bothPaths = (wanted, describe) =>
      until(
        async () => {
          const before = await run("ui", { wait: "idle" });
          const dumped = await slowOverview();
          const after = await run("ui", { wait: "none" });
          return wanted(after) && JSON.stringify(before) === JSON.stringify(after)
            ? { fast: after, dumped }
            : null;
        },
        60000,
        describe,
      );
    const numbered = (shown, pattern) =>
      Number(shown.elements.find((entry) => pattern.test(entry)).split(" ")[0]);

    await service.start();
    ({ device: created } = await run("create", {
      name: `Contract ${randomBytes(3).toString("hex")}`,
    }));
    assert.deepEqual(
      [created.state, created.own, created.manage],
      ["stopped", true, true],
    );
    // A number without an overview is refused, and the device is not started for it.
    await assert.rejects(run("tap", { element: 1 }), refused("DEVICE_ELEMENT_STALE"));
    assert.equal(service.device(created.id).state, "stopped");

    // The first action boots the device.
    const shot = await timed("screenshot with the cold boot", () => run("screenshot"));
    assert.deepEqual([shot.mimeType, shot.width, shot.height], ["image/png", 720, 1600]);
    assert.deepEqual([...shot.image.subarray(1, 4)], [0x50, 0x4e, 0x47]);
    t.diagnostic(`screenshot: ${shot.image.length} bytes`);
    assert.equal((await run("list")).devices[0].state, "running");
    const again = await timed("screenshot", () => run("screenshot"));
    assert.equal(again.width, 720);

    // A URL opens in Chrome, whose first-run screens are off.
    assert.deepEqual(
      await timed("open URL", () => run("open_url", { url: "https://example.com/" })),
      { opened: "https://example.com/" },
    );
    // The first overview after the URL waits for a screen at rest by itself. What it
    // shows on a device that has just booted is recorded, not required: Chrome
    // starts for the first time here.
    const first = await timed("first overview after the URL", () =>
      run("ui").catch((error) => ({ elements: [], refused: error.code })),
    );
    t.diagnostic(
      `first overview after the URL: ${first.refused ?? `${first.shown} elements`}, the page ${
        first.elements.some((entry) => /^\d+ WebView\b/.test(entry))
          ? "listed"
          : "not listed"
      }${first.settled === false ? ", not settled" : ""}`,
    );
    // The page itself is part of the overview, and still is well after the five
    // seconds at which Chrome would drop a page's accessibility tree without the
    // switch of the device's first boot (overview-helper.js CHROME_ACCESSIBILITY).
    // (Before the overview whose numbers the taps below use.)
    const web = (shown) => shown.elements.some((entry) => /^\d+ WebView\b/.test(entry));
    await overview(web, "the page in Chrome's overview");
    await new Promise((resolve) => setTimeout(resolve, 7000));
    // (A tree Chrome dropped did not come back for as long as the page stayed.)
    await overview(web, "the page in the overview seven seconds later");
    // And the helper lists of the page exactly what `uiautomator dump` lists.
    const samePage = await bothPaths(web, "a page at rest in Chrome");
    t.diagnostic(`overview of a page in Chrome: ${samePage.fast.shown} elements`);
    assert.deepEqual(samePage.fast, samePage.dumped);
    const field = / EditText#url_bar /;
    const page = await timed("overview of Chrome", () =>
      overview(
        (shown) =>
          shown.package === "com.android.chrome" &&
          shown.elements.some((entry) => field.test(entry)),
        "Chrome with its address bar",
      ),
    );
    assert.ok(page.shown > 0 && page.shown === page.elements.length);
    assert.equal(page.truncated, false);
    await assert.rejects(
      run("open_url", { url: "agentpier-contract-nothing://x" }),
      refused("DEVICE_COMMAND_FAILED"),
    );

    // An input field: Chrome's address bar. Its number is tapped, text is typed
    // and read back from the next overview, character for character.
    const bar = numbered(page, field);
    assert.match(page.elements[bar - 1], /editable/);
    const tapped = await timed("tap by number", () => run("tap", { element: bar }));
    assert.ok(tapped.tapped.x > 0 && tapped.tapped.y > 0);
    // On a device that has just booted Chrome may still load and take the focus back,
    // and what is typed then goes nowhere. The bar is tapped until it holds the focus.
    // (The overview answers within a third of a second, so the focus may still be
    // taken after it was seen: typedIntoBar below tries a step again then.)
    const focusBar = () =>
      until(
        async () => {
          const shown = await run("ui").catch(() => null);
          const entry = shown?.elements.find((line) => field.test(line));
          if (!entry) return false;
          if (/\bfocused\b/.test(entry)) return true;
          await run("tap", { element: Number(entry.split(" ")[0]) });
          return false;
        },
        60000,
        "the address bar to hold the focus",
      );
    await focusBar();
    // The bar with the focus on a screen at rest. When the bar gets the focus Chrome
    // starts a process of its own (`am_proc_start` of a sandboxed process at that
    // moment in every run that recorded it), and keys that arrive meanwhile wait
    // for it. On GitHub's runner the first 10 characters right behind the focus,
    // when Chrome had just come back to the front, took 0.9 to 2.2 s in 18 of 21
    // runs, about 4 s in one (with the first character lost) and more than their
    // 8 s in one. Typed into a screen that had rested for a second they took 0.3
    // to 0.7 s in 7 of 8 runs and 3.7 s in one: the wait takes the usual delay
    // away, not the rare long one, which typedIntoBar below meets.
    const focusedBarAtRest = () =>
      until(
        async () => {
          await focusBar();
          const shown = await run("ui", { wait: "idle" }).catch(() => null);
          return !!shown?.elements.some(
            (line) => field.test(line) && /\bfocused\b/.test(line),
          );
        },
        60000,
        "the address bar to hold the focus on a screen at rest",
      );
    // What the address bar holds, character for character, from the device's own
    // description of its screen (an overview line cuts a long text).
    const ownerCaller = { kind: "owner" };
    const fromXml = (value) =>
      value
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
    const ownerShell = async (args, options = {}) =>
      (
        await service.adb(created.id, args, {
          caller: ownerCaller,
          start: false,
          timeoutMs: 30000,
          maxBytes: 8 * 2 ** 20,
          ...options,
        })
      ).stdout;
    const barText = async () => {
      const shown = await ownerShell([
        "exec-out",
        "uiautomator",
        "dump",
        "/dev/tty",
      ]).catch(() => "");
      // `text` stands right before `resource-id`, in the quotes its value does not
      // hold (the one in use is an entity), and may hold a `>` as it is.
      const found = shown.match(
        / text=(?:"([^"]*)"|'([^']*)') resource-id="[^"]*url_bar"/,
      );
      const held = found?.[1] ?? found?.[2];
      return held === undefined ? null : fromXml(held);
    };
    // What the device says when a typing call did not end in its time: its load
    // and what holds the focus, for the report. Its log is kept beside the
    // emulator's output, which CI uploads when the contract fails.
    const stalled = async () => {
      const said = (command) =>
        ownerShell(["shell", command]).then(
          (out) => out.trim().replace(/\s+/g, " "),
          (error) => `unknown (${error.code})`,
        );
      const load = await said("cat /proc/loadavg");
      const focused = await said("dumpsys window | grep mCurrentFocus");
      const log = await ownerShell(["shell", "logcat -d -v threadtime -t 5000"]).catch(
        () => null,
      );
      if (log)
        fs.writeFileSync(path.join(source.paths.logs, "contract-typing.logcat"), log, {
          mode: 0o600,
        });
      return `device load ${load}; ${focused || "no current focus reported"}`;
    };
    /**
     * One typing step (tests/helpers/typing-step.js): the bar is focused anew
     * (Chrome then selects what it holds, so the text replaces it) and the screen
     * comes to rest, `typeIt()` types, and the bar is read back until it holds
     * `wanted`, character for character (or until `arrived(held)` says so). A
     * step is tried up to four times: when the text went elsewhere because Chrome
     * took the focus back, and when the call answered DEVICE_TEXT_UNCERTAIN because
     * the device did not take a command of keys in its time (Chrome may start
     * another process at the first characters as well, which no wait can
     * foresee). Each such attempt is recorded with what the bar held. No attempt
     * arriving fails the test.
     */
    const typingSteps = [];
    const typedIntoBar = (name, wanted, typeIt, { arrived } = {}) =>
      typingStep({
        name,
        wanted,
        arrived,
        prepare: async () => {
          await run("key", { key: "escape" });
          await focusedBarAtRest();
        },
        type: typeIt,
        read: barText,
        note: (said) => t.diagnostic(said),
        describe: async () => {
          const focused = await ownerShell([
            "shell",
            "dumpsys window | grep mCurrentFocus",
          ])
            .then((out) => out.trim())
            .catch((error) => `unknown (${error.code})`);
          const line = (await run("ui").catch(() => null))?.elements.find((entry) =>
            field.test(entry),
          );
          return `its line: ${line?.slice(0, 300) ?? "none"}; ${
            focused || "no current focus reported"
          }`;
        },
        evidence: stalled,
        onAttempt: (step) => typingSteps.push(step),
        settleMs: contractTimeout(15000),
      });
    const text = "a b %s|100%sure $HOME;`id`\"q\"'x'\\n&<>(){}*?!~# -d";
    // As an overview line quotes it.
    const quoted = (value) => JSON.stringify(value).slice(1, -1);
    const holds = (value) => (shown) =>
      shown.elements.some((entry) => field.test(entry) && entry.includes(quoted(value)));
    assert.deepEqual(
      await typedIntoBar("ASCII as keys", text, () =>
        timed("type", () => run("type", { text })),
      ),
      { typed: text.length, via: "keys" },
    );
    // The overview shows it as the agents and sessions read it.
    await overview(holds(text), "the typed text in the address bar");
    await timed("key", () => run("key", { key: "delete", count: 3 }));
    await overview(
      (shown) => holds(text.slice(0, -3))(shown) && !holds(text)(shown),
      "the text without its last three characters",
    );
    // Text beyond ASCII goes through the device's clipboard and arrives identically.
    // The clipboard holds something of the owner's, which it holds again afterwards.
    const clipboard = (text) =>
      service.call(
        created.id,
        async (transport) => {
          const control = await scrcpy.borrow(created.id, transport, transport.signal);
          try {
            return (await control.session.setClipboard(text, { read: true })).previous;
          } finally {
            control.release();
          }
        },
        { caller: ownerCaller },
      );
    await clipboard("OWNER COPIED THIS");
    const unicode = 'Grüße aus Köln – 你好 😀 "quotes" ñ';
    assert.deepEqual(
      await typedIntoBar("beyond ASCII", unicode, () =>
        timed("type beyond ASCII", () => run("type", { text: unicode })),
      ),
      {
        typed: unicode.length,
        via: "clipboard",
        clipboard: "restored",
      },
    );
    // Ten more, one after another: each must reach the field, none the clipboard's
    // earlier content, whose turn would come if it were set back too early.
    const pieces = Array.from({ length: 10 }, (_, n) => `ü${n}€`);
    await typedIntoBar("ten texts beyond ASCII", pieces.join(""), async () => {
      const took = [];
      for (const piece of pieces)
        took.push(await clocked(() => run("type", { text: piece })));
      t.diagnostic(
        `type beyond ASCII, 10 calls (pause ${PASTE_SETTLE_MS} ms each): ${spread(took)}`,
      );
    });
    assert.equal(await clipboard("OWNER COPIED THIS"), "OWNER COPIED THIS");
    // A long ASCII text: 3,000 characters, far more than Android takes as keys in
    // one go (it drops key events that waited about ten seconds, and `input text`
    // still reports success). It goes through the clipboard and arrives whole.
    const ascii = (length) => {
      let made = "";
      for (let n = 0; made.length < length; n++) made += `${n}.`;
      return made.slice(0, length);
    };
    const long = ascii(3000);
    assert.deepEqual(
      await typedIntoBar("3,000 characters of ASCII", long, () =>
        timed("type 3,000 characters of ASCII", () => run("type", { text: long })),
      ),
      { typed: 3000, via: "clipboard", clipboard: "restored" },
    );
    assert.equal(await clipboard("OWNER COPIED THIS"), "OWNER COPIED THIS");
    // Without scrcpy's server the same function types ASCII as keys, in commands
    // of at most 50 characters, and what it answers as typed arrived.
    const keysOnly = new DeviceTyping({
      devices: service,
      scrcpy: { server: () => null },
      onPiece,
    });
    const sixHundred = ascii(600);
    assert.deepEqual(
      await typedIntoBar("600 characters of ASCII as keys", sixHundred, () =>
        timed("type 600 characters as keys", () =>
          keysOnly.type(created.id, sixHundred, { caller }),
        ),
      ),
      { typed: 600, via: "keys" },
    );
    await assert.rejects(
      keysOnly.type(created.id, ascii(2001), { caller }),
      refused("DEVICE_TEXT_TOO_LONG"),
    );
    // The device's clipboard takes the longest text whole (a field may keep less:
    // Chrome's address bar holds 5,000 characters).
    const longest = ascii(10000);
    await clipboard(longest);
    assert.equal(await clipboard("OWNER COPIED THIS"), longest);
    // A control character is still refused, with nothing typed.
    await assert.rejects(
      run("type", { text: "bell \u0007" }),
      refused("DEVICE_TEXT_UNSUPPORTED"),
    );
    await run("key", { key: "escape" });
    assert.deepEqual(
      (await timed("scroll", () => run("swipe", { scroll: "down" }))).swiped,
      { from: { x: 360, y: 1200 }, to: { x: 360, y: 400 } },
    );
    await run("tap", { x: 360, y: 800, longPress: true });
    await run("key", { key: "home" });

    // Apps: listed, launched by their launcher activity, stopped.
    const all = await timed("list apps", () => run("apps", { all: true }));
    assert.ok(all.packages.includes("com.android.chrome"), String(all.total));
    assert.ok(all.packages.includes("com.android.settings"));
    assert.ok(Array.isArray((await run("apps")).packages));
    assert.deepEqual(await run("app_launch", { package: "com.android.settings" }), {
      launched: "com.android.settings/.Settings",
    });
    await overview(
      (shown) => shown.package === "com.android.settings",
      "the settings in front",
    );
    // The overview on a screen at rest: the helper answers, lists exactly what
    // `uiautomator dump` lists, and is the faster of the two.
    const same = await bothPaths(() => true, "a settings screen at rest");
    assert.equal(same.fast.package, "com.android.settings");
    assert.ok(same.fast.shown > 10, String(same.fast.shown));
    assert.deepEqual(same.fast, same.dumped);
    const answered = { ...screen.counts };
    const tookNone = [];
    const tookShort = [];
    const tookDump = [];
    for (let round = 0; round < 5; round++) {
      tookNone.push(await clocked(() => run("ui", { wait: "none" })));
      tookShort.push(await clocked(() => run("ui", { wait: "short" })));
      tookDump.push(await clocked(slowOverview));
    }
    assert.equal(
      screen.counts.helper - answered.helper,
      10,
      `the helper answered every overview (${fallbacks.join("; ")})`,
    );
    assert.equal(screen.counts.uiautomator, answered.uiautomator);
    t.diagnostic(`overview, helper without a wait: ${spread(tookNone)}`);
    t.diagnostic(`overview, helper with the short wait (default): ${spread(tookShort)}`);
    t.diagnostic(`overview, uiautomator dump: ${spread(tookDump)}`);
    const median = (values) => [...values].sort((x, y) => x - y)[values.length >> 1];
    assert.ok(
      median(tookShort) < median(tookDump),
      `${median(tookShort)} ms against ${median(tookDump)} ms`,
    );
    assert.deepEqual(await run("app_stop", { package: "com.android.settings" }), {
      stopped: "com.android.settings",
    });
    await assert.rejects(
      run("app_launch", { package: "com.agentpier.contract.missing" }),
      refused("DEVICE_COMMAND_FAILED"),
    );

    // Files: a round trip, and an APK. The repository holds no APK, so the device's
    // own Easter egg is pulled and installed again over itself.
    const content = `contract ${randomBytes(8).toString("hex")}\n`;
    fs.writeFileSync(path.join(area, "notes.txt"), content);
    const remote = "/data/local/tmp/agentpier contract's notes.txt";
    assert.deepEqual(
      await timed("push", () => run("push", { path: "notes.txt", devicePath: remote })),
      { pushed: remote, bytes: content.length },
    );
    assert.deepEqual(
      await timed("pull", () => run("pull", { devicePath: remote, path: "back.txt" })),
      { pulled: "back.txt", bytes: content.length },
    );
    assert.equal(fs.readFileSync(path.join(area, "back.txt"), "utf8"), content);
    await assert.rejects(
      run("pull", { devicePath: remote, path: "../escaped.txt" }),
      refused("DEVICE_PATH_OUTSIDE"),
    );
    await assert.rejects(
      run("pull", { devicePath: "/data/local/tmp/agentpier-nothing", path: "x.txt" }),
      refused("DEVICE_FILE_NOT_FOUND"),
    );
    await assert.rejects(
      run("pull", { devicePath: "/data/local/tmp", path: "x.txt" }),
      refused("DEVICE_FILE_NOT_FOUND"),
    );
    const apk = await run("pull", {
      devicePath: "/system/app/EasterEgg/EasterEgg.apk",
      path: "egg.apk",
    });
    assert.ok(apk.bytes > 100000, String(apk.bytes));
    // Byte for byte what the device has: a pull is the output of the device's `cat`.
    const sum = await run("shell", {
      command: "sha256sum /system/app/EasterEgg/EasterEgg.apk",
    });
    assert.equal(
      createHash("sha256")
        .update(fs.readFileSync(path.join(area, "egg.apk")))
        .digest("hex"),
      sum.stdout.split(/\s/)[0],
    );
    assert.deepEqual(await timed("install", () => run("install", { path: "egg.apk" })), {
      installed: "egg.apk",
      bytes: apk.bytes,
    });
    fs.writeFileSync(path.join(area, "broken.apk"), "no package");
    await assert.rejects(run("install", { path: "broken.apk" }), (error) => {
      t.diagnostic(`install of a broken file: ${error.detail}`);
      return error.code === "DEVICE_COMMAND_FAILED";
    });

    // The shell runs inside the device: its exit code, its output, its limits.
    assert.deepEqual(
      await timed("shell", () =>
        run("shell", { command: "getprop ro.build.version.sdk" }),
      ),
      { exitCode: 0, stdout: "36\n", stderr: "", truncated: false },
    );
    assert.deepEqual(await run("shell", { command: "echo out; echo err >&2; exit 7" }), {
      exitCode: 7,
      stdout: "out\n",
      stderr: "err\n",
      truncated: false,
    });
    const flood = await run("shell", { command: "yes" });
    assert.deepEqual(
      [flood.exitCode, flood.stdout.length, flood.truncated],
      [null, 65536, true],
    );
    await assert.rejects(
      run("shell", { command: "sleep 30", timeoutMs: 1000 }),
      refused("DEVICE_ADB_TIMEOUT"),
    );
    // The device still answers after a command was ended.
    assert.equal((await run("shell", { command: "echo alive" })).stdout, "alive\n");

    // Logs: the latest lines, and those of one app.
    const logs = await timed("logs", () => run("logs", { lines: 30 }));
    assert.equal(logs.lines.length, 30);
    for (const entry of logs.lines)
      assert.match(entry, /^\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} /);
    const errors = await run("logs", { priority: "E", lines: 10 });
    for (const entry of errors.lines) assert.match(entry, /^\S+ \S+ +\d+ +\d+ [EF] /);
    const chrome = await run("logs", { package: "com.android.chrome", lines: 5 });
    assert.ok(chrome.lines.length > 0 || /not running/.test(chrome.note), chrome.note);
    assert.deepEqual(await run("logs", { package: "com.agentpier.contract.missing" }), {
      lines: [],
      truncated: false,
      note: "com.agentpier.contract.missing is not running.",
    });

    // The owner's view and takeover: how long a frame takes on this host decides the
    // view's frame cap (device-live-view.js FRAME_MS), so the numbers are reported.
    const capture = () =>
      service.adb(created.id, ["exec-out", "screencap", "-p"], {
        caller: ownerCaller,
        start: false,
        use: false,
        encoding: "buffer",
        maxBytes: 4 * 2 ** 20,
      });
    await run("app_launch", { package: "com.android.settings" });
    await overview((shown) => shown.package === "com.android.settings", "the settings");
    const captures = [];
    let frameBytes = 0;
    for (let n = 0; n < 20; n++)
      captures.push(
        await clocked(async () => {
          const { stdout, code } = await capture();
          assert.equal(code, 0);
          frameBytes = stdout.length;
        }),
      );
    t.diagnostic(`view frame (screencap PNG, ${frameBytes} bytes): ${spread(captures)}`);
    const echo = () => run("shell", { command: "echo fair" });
    const alone = [];
    for (let n = 0; n < 10; n++) alone.push(await clocked(echo));
    const handBacks = [];
    const live = new DeviceLiveView({
      devices: service,
      scrcpy,
      typing,
      onHandBack: (event) => handBacks.push(event),
    });
    t.after(() => live.close());
    const frames = [];
    const states = [];
    const view = live.subscribe(
      created.id,
      {
        state: (state) => states.push(state),
        frame: (bytes) => frames.push({ at: Date.now(), bytes: bytes.length }),
        end() {},
      },
      { holder: "contract-login" },
    );
    await until(() => frames.length > 0, 20000, "the view's first frame");
    assert.deepEqual(states.at(-1).screen, { width: 720, height: 1600 });
    assert.equal(states.at(-1).status, "live");
    assert.equal(service.device(created.id).viewers, 1);
    // A screen that moves: the view delivers frames at its cap, and a tool call
    // meanwhile waits for one frame at most.
    const shared = [];
    const from = Date.now();
    const before = frames.length;
    while (Date.now() - from < 6000) {
      await run("swipe", { scroll: shared.length % 2 ? "up" : "down", durationMs: 200 });
      shared.push(await clocked(echo));
    }
    const seconds = (Date.now() - from) / 1000;
    t.diagnostic(
      `view while the screen moves: ${((frames.length - before) / seconds).toFixed(1)} frames a second (cap ${(1000 / FRAME_MS).toFixed(1)})`,
    );
    t.diagnostic(`tool call (shell echo) without a view: ${spread(alone)}`);
    t.diagnostic(`tool call (shell echo) beside the view: ${spread(shared)}`);
    assert.ok(frames.length - before >= 2, "the view shows a moving screen");
    assert.ok((frames.length - before) / seconds <= 1000 / FRAME_MS + 0.5);
    // A view that asks for video gets the device's own H.264 stream beside the
    // pictures of the first view: the session's size, a config packet and a key
    // frame, then frames while the screen moves.
    const watch = (holder) => {
      const seen = { packets: [], states: [] };
      const opened = Date.now();
      const subscription = live.subscribe(
        created.id,
        {
          state: (state) => seen.states.push(state),
          frame() {},
          video(bytes) {
            seen.packets.push({ at: Date.now() - opened, kind: bytes[0], bytes });
            return true;
          },
          end() {},
        },
        { holder },
      );
      subscription.video(true);
      const first = (kind) => seen.packets.find((packet) => packet.kind === kind);
      return { ...seen, subscription, first };
    };
    const video = watch("contract-login");
    await until(() => video.first(3), 20000, "the video's first key frame");
    const [sized, configured, keyed] = [1, 2, 3].map(video.first);
    assert.ok(sized.at <= configured.at && configured.at <= keyed.at);
    assert.deepEqual(
      [sized.bytes.readUInt32BE(1), sized.bytes.readUInt32BE(5)],
      [720, 1600],
    );
    // H.264 parameter sets and an IDR picture, as Annex B.
    assert.deepEqual([...configured.bytes.subarray(9, 14)], [0, 0, 0, 1, 0x67]);
    assert.deepEqual([...keyed.bytes.subarray(9, 13)], [0, 0, 0, 1]);
    assert.equal(keyed.bytes[13] & 0x1f, 5);
    t.diagnostic(
      `video: first key frame ${keyed.at} ms after the view asked (${keyed.bytes.length} bytes), config ${configured.bytes.subarray(9).toString("hex")}`,
    );
    const moving = video.packets.length;
    const videoFrom = Date.now();
    const besideVideo = [];
    while (Date.now() - videoFrom < 6000) {
      await run("swipe", {
        scroll: besideVideo.length % 2 ? "up" : "down",
        durationMs: 200,
      });
      besideVideo.push(await clocked(echo));
    }
    const videoSeconds = (Date.now() - videoFrom) / 1000;
    const moved = video.packets.slice(moving).filter((packet) => packet.kind >= 3);
    const megabits =
      (moved.reduce((sum, packet) => sum + packet.bytes.length, 0) * 8) /
      videoSeconds /
      1e6;
    t.diagnostic(
      `video while the screen moves: ${(moved.length / videoSeconds).toFixed(1)} frames a second, ${megabits.toFixed(1)} Mbit/s`,
    );
    t.diagnostic(`tool call (shell echo) beside the video: ${spread(besideVideo)}`);
    assert.ok(moved.length >= 30, `${moved.length} frames in ${videoSeconds} s`);
    // A view that joins later asks for a key frame and gets one (RESET_VIDEO).
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const late = watch("contract-other");
    await until(() => late.first(3), 20000, "the joiner's key frame");
    assert.deepEqual(
      [1, 2, 3].map((kind) => late.first(kind).kind),
      [1, 2, 3],
    );
    t.diagnostic(`video: a joiner's key frame after ${late.first(3).at} ms`);
    late.subscription.close();
    // The owner drags the list with a live gesture over the video's control socket.
    const dump = async () =>
      (
        await service.adb(created.id, ["exec-out", "uiautomator", "dump", "/dev/tty"], {
          caller: ownerCaller,
          start: false,
        })
      ).stdout;
    const hierarchy = async () => {
      const shown = await dump();
      return /<hierarchy/.test(shown) ? shown : null;
    };
    const touch = (action, y) =>
      video.subscription.input({ type: "touch", action, x: 360, y });
    await assert.rejects(touch("down", 1200), refused("DEVICE_NOT_HOLDER"));
    video.subscription.take();
    const beforeDrag = await until(hierarchy, 20000, "the list before the drag");
    await touch("down", 1200);
    for (let y = 1150; y >= 500; y -= 50) {
      await touch("move", y);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await touch("up", 500);
    await video.subscription.input({ type: "key", key: "dpad_down" });
    await until(
      async () => {
        const shown = await hierarchy();
        return shown && shown !== beforeDrag;
      },
      20000,
      "the list to have moved under the drag",
    );
    assert.equal(video.subscription.handBack(), true);
    video.subscription.close();
    // Watching was no use of the device; the session's calls were.
    const used = service.device(created.id).lastUsedAt;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(service.device(created.id).lastUsedAt, used);
    // The takeover: the session waits, the owner's input arrives, the hand-back is
    // announced to the session that was refused.
    await assert.rejects(
      view.input({ type: "key", key: "home" }),
      refused("DEVICE_NOT_HOLDER"),
    );
    await run("open_url", { url: "https://example.com/" });
    const urlBar = await overview(
      (shown) => shown.elements.some((entry) => field.test(entry)),
      "Chrome's address bar for the takeover",
    );
    const [, left, top, right, bottom] = urlBar.elements
      .find((entry) => field.test(entry))
      .match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)
      .map(Number);
    // The session gives the bar the focus (see above); the owner then takes the
    // device, taps the bar and types into it, and hands the device back. A typing
    // step like the others: tried again when the focus was elsewhere.
    const typed = 'owner\'s %s "takeover" $HOME;`id`';
    // (No blank in front: Chrome's address bar trims a pasted text.)
    const beyond = "Köln 你好 😀";
    let takeovers = 0;
    await typedIntoBar(
      "the owner's text in a takeover",
      typed.slice(0, -1) + beyond,
      async () => {
        takeovers++;
        view.take();
        // Whatever the owner's input answers, the device is handed back: a text
        // the device did not take in time (DEVICE_TEXT_UNCERTAIN) is typed again
        // in a takeover of its own, as the owner would.
        let handedBack = false;
        try {
          assert.equal(service.device(created.id).held, true);
          await assert.rejects(run("ui"), refused("DEVICE_HELD"));
          const tapMs = await clocked(() =>
            view.input({
              type: "tap",
              x: Math.round((left + right) / 2),
              y: Math.round((top + bottom) / 2),
            }),
          );
          const textMs = await clocked(() => view.input({ type: "text", text: typed }));
          const keyMs = await clocked(() => view.input({ type: "key", key: "delete" }));
          t.diagnostic(
            `takeover input: tap ${tapMs} ms, text ${textMs} ms, key ${keyMs} ms`,
          );
          // The owner's text field types any text as well.
          const beyondMs = await clocked(() =>
            view.input({ type: "text", text: beyond }),
          );
          t.diagnostic(`takeover input: text beyond ASCII ${beyondMs} ms`);
        } finally {
          handedBack = view.handBack();
        }
        assert.equal(handedBack, true);
        assert.equal(service.device(created.id).held, false);
      },
      // The owner's tap puts the cursor into what the bar held, so the text is
      // found in it, character for character.
      { arrived: (held) => held.includes(typed.slice(0, -1) + beyond) },
    );
    // Each takeover was announced to the session that was refused during it.
    assert.deepEqual(
      handBacks.map(({ reason, callers }) => [reason, callers.map((c) => c.id)]),
      Array.from({ length: takeovers }, () => ["owner", ["contract"]]),
    );
    const needed = typingSteps.map(({ name, attempt }) => `${name}: ${attempt}`);
    t.diagnostic(`typing steps and the attempts each needed: ${needed.join("; ")}`);
    await run("key", { key: "escape" });
    await run("key", { key: "home" });
    view.close();
    assert.equal(service.device(created.id).viewers, 0);

    // Stopped and started again, a number of the earlier overview is stale.
    await run("ui");
    await run("tap", { element: 1 });
    assert.equal((await timed("stop", () => run("stop"))).device.state, "stopped");
    await assert.rejects(run("tap", { element: 1 }), refused("DEVICE_ELEMENT_STALE"));
    assert.equal(
      (await timed("start from the snapshot", () => run("start"))).device.state,
      "running",
    );
    await assert.rejects(run("tap", { element: 1 }), refused("DEVICE_ELEMENT_STALE"));
    // The run from the snapshot has the helper again (pushed anew for the run). Its
    // first moments may have no window in front yet.
    const helped = screen.counts.helper;
    await timed("overview after the restart", () =>
      overview((shown) => shown.shown > 0, "a screen after the restart"),
    );
    assert.ok(screen.counts.helper > helped, fallbacks.join("; "));
    t.diagnostic(
      `overviews: ${screen.counts.helper} by the helper, ${screen.counts.uiautomator} by uiautomator` +
        (fallbacks.length ? ` (${fallbacks.join("; ")})` : ""),
    );
    const id = created.id;
    assert.deepEqual(await run("delete"), { deleted: { id, name: created.name } });
    created = null;
    assert.equal(hasAvd(source.paths, id), false);
  },
);
