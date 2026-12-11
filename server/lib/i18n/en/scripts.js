/** English operator script output, the default; keyed like de/scripts.js. */
export const scripts = Object.freeze({
  invalidSystemdValue: "Invalid value for the systemd configuration.",
  invalidServicePath: "Invalid absolute service path.",
  serviceNameConflict:
    "The service name is used by another installation. The existing file stays unchanged.",
  unsupportedServicePlatform: (start) =>
    `Service installation supports macOS and Linux with systemd. Run ${start} instead.`,
  userServiceUnavailable:
    "The AgentPier service is not loaded or the systemd user service is not reachable.",
  buildRequired: "Run npm run build first.",
  systemctlUnavailable: (start) =>
    `systemctl --user is not reachable. Linux with systemd and an active user session are required; use ${start} instead.`,
  serviceNotLoaded: "The AgentPier service is not loaded.",
  deploymentHeading: "Your terminal. Everywhere.",
  browserCheckName: (toolName) => `Browser check ${toolName}`,
  httpsPortsOccupied:
    "All intended HTTPS ports are in use. Existing shares stay unchanged.",
  tailscalePortChoice: (host) =>
    `HTTPS port for AgentPier in your tailnet: 443 gives https://${host} (no port in the address), 8443 gives https://${host}:8443.`,
  tailscalePortQuestion: (port) => `Port (443, 8443 or another one) [${port}]: `,
  tailscalePortInvalid: "Enter 443, 8443 or another port from 1 to 65535.",
  tailscalePortTaken: (port) => `Port ${port} is used by another Tailscale share.`,
  tailscaleEarlierShare: (port) =>
    `The earlier AgentPier share on port ${port} stays. Remove it with: tailscale serve --https=${port} off`,
  tailscaleDisconnected:
    "Tailscale is not connected. Sign in with sudo tailscale up, then run the command again.",
  previewServeFailed: (port, reason) =>
    `Preview port ${port} is not shared through Tailscale (${reason === "occupied" ? "used by another share" : reason}).`,
  previewServeCommands: "Set up the share by hand:",
  tailscaleIdentityUnavailable: "Could not determine the Tailscale identity.",
  remoteAccessConfigured: (remoteUrl, service) =>
    `Remote access configured: ${remoteUrl}\nEvery member of your tailnet reaches the sign-in page; the AgentPier login decides who uses AgentPier. Reload the service with ${service}.`,
  serverListening: (port) => `AgentPier is running at http://127.0.0.1:${port}`,
  serverListeningNetwork: (urls) =>
    `Network access active without TLS. Reachable at:\n${urls.map((url) => `  ${url}`).join("\n")}`,
  setupCodeStart: (code, command) =>
    `No owner account yet. Whoever creates it over the network needs the setup code ${code} (${command} shows it again). Directly on this computer none is needed.`,
  setupCodeShown: (code) =>
    `Setup code: ${code}\nEnter it when you create the owner account over the network. Directly on the AgentPier computer and through your own Tailscale account none is needed.`,
  setupCodeUsersExist:
    "There are users but no owner account: create it directly on the AgentPier computer (http://127.0.0.1) or through your own Tailscale account. Over the network that is not possible, not even with a code.",
  setupCodeOwnerExists:
    "The owner account has already been created; there is no setup code anymore.",
  serverListenFailed: (bind, port, code) =>
    `AgentPier could not listen on ${bind}:${port} (${code}). Check the bind address and port.`,
  serviceFileMustBeRegular: "The service file must not be a symlink or directory.",
  absoluteXdgConfigRequired: "XDG_CONFIG_HOME must be an absolute path.",
  invalidServerPort: "AGENTPIER_PORT must be between 1024 and 65535.",
  invalidPortCount: "AGENTPIER_PORT_COUNT must be a whole number of at least 1.",
  portCountWithoutPort: "AGENTPIER_PORT_COUNT is set, but AGENTPIER_PORT is not.",
  devPortBlockTooSmall: (count) =>
    `npm run dev needs two ports from the block, it has only ${count} (AGENTPIER_PORT_COUNT=${count}). Use npm run build && npm start instead.`,
  devPortOutOfRange: (port) =>
    `The Vite port ${port} is above 65535; AGENTPIER_PORT must be lower.`,
  serviceUsage: (service) => `Usage: ${service} install|restart|status|stop`,
  webServiceStopped: "Web service stopped. Terminal sessions keep running in tmux.",
  serviceRestartAsRoot: (service) =>
    `Run "${service} restart" as the user AgentPier runs as, not as root: the service belongs to that user.`,
  webServiceRestarted: "Web service restarted. Terminal sessions keep running in tmux.",
  sshConfigUsage: (command) => `Usage: ${command} remove`,
  sshConfigRemoved: "Removed the AgentPier block from ~/.ssh/config.",
  sshConfigAbsent: "~/.ssh/config contains no AgentPier block.",
  sshConfigRefused: (code) =>
    `~/.ssh/config was not changed (${code}). Remove the block between “# BEGIN AgentPier” and “# END AgentPier” by hand.`,
  tailscaleUrlMissing: "Tailscale URL is missing.",
  userServiceConfigured: (port) =>
    `AgentPier user service configured: http://127.0.0.1:${port}`,
  serviceConfigured: (port) => `AgentPier service configured: http://127.0.0.1:${port}`,
  remoteUsage: (commands, remote) =>
    `Usage: ${remote} <${commands}> [--bind 0.0.0.0|::] [--host <name>]... [--add <name>] [--remove <name>] [--accept-plain-http] [--no-restart]`,
  remoteFlagValueRequired: (flag) => `${flag} needs a value.`,
  remoteStatus: (enabled, bind, dataDir) =>
    `Network access: ${enabled ? `active on ${bind}` : "off"} · data directory ${dataDir}\nReachable addresses while the mode is active:`,
  remotePlainHttpWarning:
    "WARNING: Network access without TLS. Password and content travel unencrypted through the network. No push notifications and no PWA installation. Use only in trusted networks and never forward the port to the internet. The port must not be reachable from the internet over IPv6 or a public address either; check the machine's firewall when in doubt.",
  remoteAcceptRequired: "Pass --accept-plain-http to switch it on.",
  remoteRestartSkipped: "Restart skipped. Changes apply at the next service start.",
  remoteServiceMissing: (service, start) =>
    `No installed service found. Restart manually with ${service} or ${start}.`,
  remoteRestarted: "Service restarted and reachable.",
  remoteUnhealthy: (port) =>
    `The service does not answer on http://127.0.0.1:${port}/api/health after the restart. Check the service status.`,
  remoteHostNotListed: (host) => `${host} is not in the host list.`,
  remoteAuditFailed: "The audit entry could not be written.",
  tailscaleCommandFailed: (command, output) => `tailscale ${command} failed:\n${output}`,
  tailscaleNotInstalled:
    "Tailscale is not installed on this computer. Install it (https://tailscale.com/download), sign in with tailscale up, then run the command again.",
  tailscaleLoginRequired: (url) =>
    `Tailscale needs you to sign in. Open this link, then run the command again:\n${url}`,
});
