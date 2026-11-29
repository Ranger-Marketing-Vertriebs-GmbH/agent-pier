import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LAUNCH_AGENT_LABEL, SYSTEMD_UNIT } from "./bridge-home.js";
import { nodePath } from "./bridge-node.js";

/*
 * Starting the device bridge when the owner logs in: a user LaunchAgent on macOS,
 * a systemd user unit on Linux. Both run `<installed command> start`, restart it
 * only after a failure (an exit other than 0, so an unpaired bridge that exits 0
 * stays stopped) and give it 30 s to stop. `run(command, args)` runs launchctl or
 * systemctl and is replaced in tests, which never touch the real ones.
 *
 * `status()` is "on" while the plist or unit file exists, "off" otherwise, and
 * "unsupported" on any other system. `off({ stop })` removes the file; with `stop`
 * it also stops a running bridge. Without the file it does nothing at all, so a
 * home of its own (AGENTPIER_DEVICE_BRIDGE_HOME) never switches off the autostart of
 * the computer's real installation.
 *
 * A separate home (AGENTPIER_DEVICE_BRIDGE_HOME) has no autostart at all: the
 * LaunchAgent label and the unit name are the computer's, so turning one on, off or
 * restarting it would drive the real installation. There `status()` is
 * "unsupported", `on` and `restart` refuse and `off` does nothing. The bridge itself turns autostart off without
 * `stop` when AgentPier unpaired it: it is exiting anyway, with 0. On macOS it
 * then leaves a detached script (BOOTOUT_LATER) that unloads the job once the
 * bridge has ended, so `launchctl print` no longer lists it.
 */
const fail = (code, message) => Object.assign(new Error(message), { code });

/**
 * The shell script that unloads LaunchAgent job `$1` once it no longer runs: the
 * bridge that AgentPier unpaired cannot boot out its own job while it runs in it
 * (that would stop it before it exited 0), so it leaves this behind, outside its
 * process group, and launchd forgets the job a moment after the exit instead of
 * at the next logout. It waits at most 60 s.
 */
export const BOOTOUT_LATER = [
  "i=0",
  'while [ "$i" -lt 120 ] && launchctl print "$1" 2>/dev/null | grep -q "state = running"; do',
  "  sleep 0.5",
  "  i=$((i + 1))",
  "done",
  'launchctl bootout "$1" 2>/dev/null',
  "exit 0",
].join("\n");

/** Runs `script` with `args` detached from this process (its own session). */
export function detachScript(script, args) {
  const child = spawn("/bin/sh", ["-c", script, "sh", ...args], {
    detached: true,
    stdio: "ignore",
    env: { PATH: "/bin:/usr/bin:/usr/sbin:/sbin" },
  });
  child.on("error", () => {});
  child.unref();
}

export function runCommand(command, args) {
  return new Promise((resolve, reject) =>
    execFile(command, args, { timeout: 30_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    ),
  );
}

const xml = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
// A double-quoted word in a systemd unit: backslash and quote escaped, `%` and `$`
// doubled, since systemd expands specifiers and variables there.
const quoted = (text) =>
  `"${String(text)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", "$$$$")}"`;

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o644 });
  fs.renameSync(temp, file);
}

function plist({ home, node }) {
  const variables = {
    PATH: `${path.dirname(node)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
  };
  const entries = Object.entries(variables)
    .map(
      ([key, value]) =>
        `      <key>${xml(key)}</key>\n      <string>${xml(value)}</string>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${LAUNCH_AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
      <string>${xml(home.bin)}</string>
      <string>start</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <!-- KeepAlive tells no exit codes apart: a copy that found the bridge running
         (exit 76) is started again after ThrottleInterval and so waits for it. -->
    <key>KeepAlive</key>
    <dict>
      <key>SuccessfulExit</key>
      <false/>
    </dict>
    <key>ExitTimeOut</key>
    <integer>30</integer>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>ProcessType</key>
    <string>Standard</string>
    <key>StandardOutPath</key>
    <string>${xml(home.log)}</string>
    <key>StandardErrorPath</key>
    <string>${xml(home.log)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${entries}
    </dict>
  </dict>
</plist>
`;
}

function unit({ home, node }) {
  const lines = [
    "[Unit]",
    "Description=AgentPier device bridge",
    "",
    "[Service]",
    `ExecStart=${quoted(home.bin)} start`,
    "Restart=on-failure",
    "RestartSec=5",
    // A copy that found this home's bridge running (main.js EXIT.running) ends.
    "RestartPreventExitStatus=76",
    "TimeoutStopSec=30",
    `Environment=${quoted(`PATH=${path.dirname(node)}:/usr/local/bin:/usr/bin:/bin`)}`,
  ];
  lines.push("", "[Install]", "WantedBy=default.target", "");
  return lines.join("\n");
}

const needsCommand = (home) => {
  if (!fs.existsSync(home.bin))
    throw fail(
      "AUTOSTART_NOT_INSTALLED",
      `Autostart runs ${home.bin}, which is not installed. Install the bridge with AgentPier's install command first.`,
    );
};
const ignore = async (promise) => {
  try {
    await promise;
  } catch {}
};

/** `{ on(), off({ stop }), restart(), status() }` for `platform`. */
export function autostart({
  platform = process.platform,
  home,
  run = runCommand,
  uid = process.getuid?.(),
  // The bridge's own Node (install.sh), whose folder leads the PATH.
  node = home.node ? nodePath(home) : process.execPath,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  detach = detachScript,
}) {
  if (home.overridden)
    return unsupportedAutostart(
      "AUTOSTART_SEPARATE_HOME",
      "A bridge with its own AGENTPIER_DEVICE_BRIDGE_HOME has no autostart; start it with: agentpier-device-bridge start",
    );
  if (platform === "darwin") {
    const job = `gui/${uid}/${LAUNCH_AGENT_LABEL}`;
    return {
      status: () => (fs.existsSync(home.launchAgent) ? "on" : "off"),
      async on() {
        needsCommand(home);
        // launchd opens the log but does not make its folder.
        fs.mkdirSync(path.dirname(home.log), { recursive: true });
        writeFile(home.launchAgent, plist({ home, node }));
        // A loaded job is replaced, so it restarts on the new files and config.
        await ignore(run("launchctl", ["bootout", job]));
        try {
          await run("launchctl", ["bootstrap", `gui/${uid}`, home.launchAgent]);
        } catch {
          // The old job may still be on its way out.
          await sleep(1000);
          await run("launchctl", ["bootstrap", `gui/${uid}`, home.launchAgent]);
        }
      },
      async off({ stop = true } = {}) {
        if (!fs.existsSync(home.launchAgent)) return;
        if (stop) await ignore(run("launchctl", ["bootout", job]));
        // From inside the job: it is unloaded once this process has ended.
        else detach(BOOTOUT_LATER, [job]);
        fs.rmSync(home.launchAgent, { force: true });
      },
      restart: () => run("launchctl", ["kickstart", "-k", job]),
    };
  }
  if (platform === "linux") {
    const systemctl = (...args) => run("systemctl", ["--user", ...args]);
    return {
      status: () => (fs.existsSync(home.systemdUnit) ? "on" : "off"),
      async on() {
        needsCommand(home);
        writeFile(home.systemdUnit, unit({ home, node }));
        await systemctl("daemon-reload");
        await systemctl("enable", SYSTEMD_UNIT);
        await systemctl("restart", SYSTEMD_UNIT);
      },
      async off({ stop = true } = {}) {
        if (!fs.existsSync(home.systemdUnit)) return;
        await ignore(systemctl("disable", ...(stop ? ["--now"] : []), SYSTEMD_UNIT));
        fs.rmSync(home.systemdUnit, { force: true });
        await ignore(systemctl("daemon-reload"));
      },
      restart: () => systemctl("restart", SYSTEMD_UNIT),
    };
  }
  return unsupportedAutostart(
    "AUTOSTART_UNSUPPORTED",
    "Autostart is available on macOS and Linux.",
  );
}

function unsupportedAutostart(code, message) {
  const refuse = async () => {
    throw fail(code, message);
  };
  return {
    status: () => "unsupported",
    reason: code,
    on: refuse,
    off: async () => {},
    restart: refuse,
  };
}
