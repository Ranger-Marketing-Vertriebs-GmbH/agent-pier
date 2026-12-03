// Service definitions of the SSH key vault: a launchd daemon on macOS and a systemd
// unit on Linux. The daemon starts as root, binds its sockets and drops privileges
// itself, so neither definition names a user.
import path from "node:path";
import { serverMessages } from "../server/lib/i18n/de.js";
import { unitQuote, xml } from "./service.mjs";

export const vaultLabel = "dev.agentpier.vault";
const logFile = `/var/log/${vaultLabel}.log`;
const servicePath = "/usr/bin:/bin:/usr/sbin:/sbin";

function argumentsOf({ node, main, enrollment, state, runDir, user }) {
  for (const value of [node, main, enrollment, state, runDir])
    if (typeof value !== "string" || !path.isAbsolute(value))
      throw new Error(serverMessages.scripts.invalidServicePath);
  if (typeof user !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(user))
    throw new Error(serverMessages.scripts.invalidServicePath);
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
  // chown its sockets and to call setuid/setgid.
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
