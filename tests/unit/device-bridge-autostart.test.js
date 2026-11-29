import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { autostart } from "../../server/features/device-bridges/client/autostart.js";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";

// Autostart against a temp HOME with launchctl and systemctl recorded, never run:
// nothing here installs a real LaunchAgent or systemd unit.
function fixture(t, platform, { fail = () => false, override = false } = {}) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "bridge-autostart-")),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = override
    ? { HOME: dir, AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own") }
    : { HOME: dir };
  const home = bridgeHome(env, { platform });
  fs.mkdirSync(path.dirname(home.bin), { recursive: true });
  fs.writeFileSync(home.bin, "#!/bin/sh\n", { mode: 0o755 });
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, args]);
    if (fail(command, args))
      throw Object.assign(new Error(`${command} failed`), { code: 1 });
  };
  const auto = autostart({
    platform,
    home,
    env,
    run,
    uid: 501,
    node: "/opt/homebrew/Cellar/node/24.22.1/bin/node",
    sleep: async () => {},
    // Never the real detached script: it would drive the computer's launchd.
    detach: (script, args) => calls.push(["detach", args]),
  });
  return { auto, home, calls, dir };
}

test("on() writes a plist with KeepAlive SuccessfulExit false and boots it out before bootstrapping", async (t) => {
  const { auto, home, calls } = fixture(t, "darwin", {
    fail: (_command, args) => args[0] === "bootout",
  });
  assert.equal(auto.status(), "off");
  await auto.on();
  assert.deepEqual(calls, [
    ["launchctl", ["bootout", "gui/501/dev.agentpier.device-bridge"]],
    ["launchctl", ["bootstrap", "gui/501", home.launchAgent]],
  ]);
  const plist = fs.readFileSync(home.launchAgent, "utf8");
  const entry = (key) =>
    plist.match(new RegExp(`<key>${key}</key>\\s*(<[^]*?>[^<]*(?:</\\w+>)?)`))?.[1];
  assert.match(entry("Label"), /dev\.agentpier\.device-bridge/);
  assert.match(
    plist,
    new RegExp(
      `<key>ProgramArguments</key>\\s*<array>\\s*<string>${home.bin}</string>\\s*<string>start</string>\\s*</array>`,
    ),
  );
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(
    plist,
    /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/,
  );
  assert.match(plist, /<key>ExitTimeOut<\/key>\s*<integer>30<\/integer>/);
  // Background would throttle its I/O (screen and APK streams).
  assert.match(plist, /<key>ProcessType<\/key>\s*<string>Standard<\/string>/);
  assert.match(
    plist,
    new RegExp(`<key>StandardOutPath</key>\\s*<string>${home.log}</string>`),
  );
  assert.match(
    plist,
    new RegExp(`<key>StandardErrorPath</key>\\s*<string>${home.log}</string>`),
  );
  assert.match(
    plist,
    /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/Cellar\/node\/24\.22\.1\/bin:\/opt\/homebrew\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin<\/string>/,
  );
  assert.equal(auto.status(), "on");
  assert.deepEqual(fs.readdirSync(path.dirname(home.launchAgent)), [
    "dev.agentpier.device-bridge.plist",
  ]);
});

test("a bootstrap that fails once (the old job still leaving) is tried again", async (t) => {
  let bootstraps = 0;
  const { auto, calls } = fixture(t, "darwin", {
    fail: (_command, args) => args[0] === "bootstrap" && ++bootstraps === 1,
  });
  await auto.on();
  assert.deepEqual(
    calls.map(([, args]) => args[0]),
    ["bootout", "bootstrap", "bootstrap"],
  );
});

test("off() on macOS removes the plist and stops the agent only when asked", async (t) => {
  const { auto, home, calls } = fixture(t, "darwin");
  await auto.on();
  calls.length = 0;
  await auto.off({ stop: false });
  // From inside the job it is unloaded only after the bridge ended.
  assert.deepEqual(calls, [["detach", ["gui/501/dev.agentpier.device-bridge"]]]);
  assert.equal(fs.existsSync(home.launchAgent), false);
  assert.equal(auto.status(), "off");
  await auto.on();
  calls.length = 0;
  await auto.off({ stop: true });
  assert.deepEqual(calls, [
    ["launchctl", ["bootout", "gui/501/dev.agentpier.device-bridge"]],
  ]);
  await auto.restart();
  assert.deepEqual(calls.at(-1), [
    "launchctl",
    ["kickstart", "-k", "gui/501/dev.agentpier.device-bridge"],
  ]);
});

test("off() without a plist or unit of this home calls neither launchctl nor systemctl", async (t) => {
  for (const platform of ["darwin", "linux"]) {
    const { auto, calls } = fixture(t, platform);
    await auto.off({ stop: true });
    await auto.off({ stop: false });
    assert.deepEqual(calls, [], platform);
  }
});

test("the Linux unit restarts on failure only", async (t) => {
  const { auto, home, calls } = fixture(t, "linux");
  await auto.on();
  const unit = fs.readFileSync(home.systemdUnit, "utf8");
  assert.match(unit, new RegExp(`^ExecStart="${home.bin}" start$`, "m"));
  assert.match(unit, /^Restart=on-failure$/m);
  assert.match(unit, /^RestartSec=5$/m);
  // A second start that found the bridge running (exit 76) is not restarted.
  assert.match(unit, /^RestartPreventExitStatus=76$/m);
  assert.match(unit, /^WantedBy=default\.target$/m);
  assert.match(
    unit,
    /^Environment="PATH=\/opt\/homebrew\/Cellar\/node\/24\.22\.1\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin"$/m,
  );
  assert.doesNotMatch(unit, /^Restart=always/m);
  assert.deepEqual(calls, [
    ["systemctl", ["--user", "daemon-reload"]],
    ["systemctl", ["--user", "enable", "agentpier-device-bridge.service"]],
    ["systemctl", ["--user", "restart", "agentpier-device-bridge.service"]],
  ]);
  assert.equal(auto.status(), "on");
  calls.length = 0;
  await auto.off({ stop: false });
  assert.deepEqual(calls, [
    ["systemctl", ["--user", "disable", "agentpier-device-bridge.service"]],
    ["systemctl", ["--user", "daemon-reload"]],
  ]);
  assert.equal(auto.status(), "off");
  await auto.on();
  calls.length = 0;
  await auto.off({ stop: true });
  assert.deepEqual(calls[0], [
    "systemctl",
    ["--user", "disable", "--now", "agentpier-device-bridge.service"],
  ]);
});

test("a separate home never drives the real installation", async (t) => {
  for (const platform of ["darwin", "linux"]) {
    const { auto, home, calls } = fixture(t, platform, { override: true });
    assert.equal(auto.status(), "unsupported", platform);
    await assert.rejects(auto.on(), { code: "AUTOSTART_SEPARATE_HOME" });
    await assert.rejects(auto.restart(), { code: "AUTOSTART_SEPARATE_HOME" });
    await auto.off({ stop: true });
    await auto.off({ stop: false });
    // No command at all, so none names the label or unit the computer's own uses.
    assert.deepEqual(calls, [], platform);
    assert.equal(fs.existsSync(home.launchAgent), false);
    assert.equal(fs.existsSync(home.systemdUnit), false);
  }
});

test("autostart needs the installed command, and other systems have none", async (t) => {
  const { auto, home, calls } = fixture(t, "darwin");
  fs.rmSync(home.bin);
  await assert.rejects(auto.on(), { code: "AUTOSTART_NOT_INSTALLED" });
  assert.deepEqual(calls, []);
  const other = autostart({ platform: "win32", home, env: {}, run: async () => {} });
  assert.equal(other.status(), "unsupported");
  await assert.rejects(other.on(), { code: "AUTOSTART_UNSUPPORTED" });
});

test("paths with XML or systemd specials are escaped", async (t) => {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-auto-<&"%$HOME')),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const platform of ["darwin", "linux"]) {
    const env = { HOME: dir };
    const home = bridgeHome(env, { platform });
    fs.mkdirSync(path.dirname(home.bin), { recursive: true });
    fs.writeFileSync(home.bin, "#!/bin/sh\n");
    const auto = autostart({
      platform,
      home,
      env,
      run: async () => {},
      uid: 1,
      node: "/n/node",
    });
    await auto.on();
  }
  const darwin = bridgeHome({ HOME: dir }, { platform: "darwin" });
  const plist = fs.readFileSync(darwin.launchAgent, "utf8");
  assert.ok(plist.includes("bridge-auto-&lt;&amp;&quot;%$HOME"));
  const linux = bridgeHome({ HOME: dir }, { platform: "linux" });
  const unit = fs.readFileSync(linux.systemdUnit, "utf8");
  assert.ok(unit.includes('bridge-auto-<&\\"%%$$HOME'), unit);
});

test("the detached script waits while the job runs, then boots it out", async (t) => {
  const { BOOTOUT_LATER } =
    await import("../../server/features/device-bridges/client/autostart.js");
  const { execFile } = await import("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-bootout-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A stand-in launchctl: "running" for its first two prints, then not.
  const log = path.join(dir, "calls");
  fs.writeFileSync(
    path.join(dir, "launchctl"),
    `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\n` +
      `if [ "$1" = print ]; then n=$(grep -c '^print' ${JSON.stringify(log)}); ` +
      `[ "$n" -le 2 ] && echo "state = running" || echo "state = not running"; fi\n`,
    { mode: 0o755 },
  );
  await new Promise((resolve, reject) =>
    execFile(
      "/bin/sh",
      ["-c", BOOTOUT_LATER, "sh", "gui/501/test.job"],
      { env: { PATH: `${dir}:/bin:/usr/bin` } },
      (error) => (error ? reject(error) : resolve()),
    ),
  );
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
    "print gui/501/test.job",
    "print gui/501/test.job",
    "print gui/501/test.job",
    "bootout gui/501/test.job",
  ]);
});
