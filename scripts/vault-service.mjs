// Service definitions of the SSH key vault and their control: a launchd daemon on macOS
// and a systemd unit on Linux. The daemon starts as root, binds its sockets and drops
// privileges itself, so neither definition names a user.
import path from "node:path";
import { scriptMessages } from "../server/lib/i18n/scripts.js";
import { unitQuote, xml } from "./service.mjs";

export const vaultLabel = "dev.agentpier.vault";
export const serviceUnit = `${vaultLabel}.service`;
const logFile = `/var/log/${vaultLabel}.log`;
const servicePath = "/usr/bin:/bin:/usr/sbin:/sbin";

function argumentsOf({ node, main, enrollment, state, runDir, user }) {
  for (const value of [node, main, enrollment, state, runDir])
    if (typeof value !== "string" || !path.isAbsolute(value))
      throw new Error(scriptMessages.invalidServicePath);
  if (typeof user !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(user))
    throw new Error(scriptMessages.invalidServicePath);
  return [
    node,
    main,
    "--enrollment",
    enrollment,
    "--state",
    state,
    "--run-dir",
    runDir,
    "--user",
    user,
  ];
}

export function renderLaunchDaemon(options) {
  const args = argumentsOf(options)
    .map((value) => `<string>${xml(value)}</string>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${vaultLabel}</string>
<key>ProgramArguments</key><array>${args}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${servicePath}</string></dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>${logFile}</string>
<key>StandardErrorPath</key><string>${logFile}</string>
<key>Umask</key><integer>63</integer>
</dict></plist>\n`;
}

export function renderSystemdUnit(options) {
  // The ':' prefix disables $ expansion; unitQuote also doubles % for specifiers.
  // No User=, RuntimeDirectory= or capability limits: the daemon needs root to bind and
  // chown its sockets and to call setuid/setgid. No RestrictAddressFamilies=,
  // IPAddressDeny= or PrivateNetwork= either: the SFTP relay and the mail relay open
  // outbound TCP connections to the SFTP and mail servers themselves.
  const command = argumentsOf(options).map(unitQuote).join(" ");
  return `[Unit]
Description=AgentPier key vault
After=local-fs.target

[Service]
Type=exec
ExecStart=:${command}
Restart=always
RestartSec=2
Environment=PATH=${servicePath}
UMask=0077
NoNewPrivileges=yes
ProtectHome=yes
PrivateTmp=yes
ProtectSystem=full

[Install]
WantedBy=multi-user.target
`;
}

const attempt = (run, command, args) => {
  try {
    return run(command, args);
  } catch {
    return null;
  }
};

// launchd may still be tearing down the previous instance after bootout returns.
async function bootstrap({ run, paths, sleep }) {
  for (let tries = 0; ; tries++) {
    try {
      run("launchctl", ["bootstrap", "system", paths.serviceFile]);
      return;
    } catch (error) {
      if (error.status !== 5 || tries >= 24) throw error;
      await sleep(250);
    }
  }
}

// What `systemctl is-active` prints, also when it exits non-zero; "gone" when systemd
// itself cannot answer.
function unitState(run) {
  try {
    return String(run("systemctl", ["is-active", serviceUnit])).trim();
  } catch (error) {
    if (
      error.code === "ENOENT" ||
      /not been booted with systemd/.test(error.stderr ?? "")
    )
      return "gone";
    return String(error.stdout ?? "").trim();
  }
}

/**
 * Stops the vault service. When the stop command fails, the service counts as stopped
 * only when the service manager says so: on Linux `is-active` prints inactive, failed
 * or unknown (or systemd is gone); on macOS `launchctl print` no longer finds the
 * daemon. Anything else (active, activating, deactivating, reloading, loaded) aborts.
 */
export function stopService({ platform, run }) {
  try {
    if (platform === "darwin") run("launchctl", ["bootout", `system/${vaultLabel}`]);
    else run("systemctl", ["stop", serviceUnit]);
  } catch (error) {
    const stopped =
      platform === "darwin"
        ? attempt(run, "launchctl", ["print", `system/${vaultLabel}`]) === null
        : ["inactive", "failed", "unknown", "gone"].includes(unitState(run));
    if (!stopped) throw error;
  }
}

// Checked before install changes anything: without a usable service manager the
// enrollment would name a vault that never starts.
export function requireServiceManager({ platform, run, fs: fsImpl, paths }) {
  if (platform === "darwin") {
    if (attempt(run, "launchctl", ["version"]) === null)
      throw new Error("The key vault needs launchd, but launchctl cannot be run.");
    return;
  }
  let systemd = false;
  try {
    systemd = fsImpl.statSync(paths.systemdDir).isDirectory();
  } catch {
    // Not booted with systemd.
  }
  if (!systemd || attempt(run, "systemctl", ["--version"]) === null)
    throw new Error(
      "The key vault needs systemd as the service manager, and this system was not started with systemd (for example WSL without systemd or a container). Nothing was changed.",
    );
}

export async function startService(options) {
  if (options.platform === "darwin") await bootstrap(options);
  else options.run("systemctl", ["start", serviceUnit]);
}

export async function loadService(options) {
  const { platform, run, paths } = options;
  if (platform !== "darwin") {
    run("systemctl", ["daemon-reload"]);
    run("systemctl", ["enable", serviceUnit]);
    run("systemctl", ["restart", serviceUnit]);
    return;
  }
  run("plutil", ["-lint", paths.serviceFile]);
  stopService(options);
  await bootstrap(options);
}
