/** English product copy, addressed through the same semantic keys as the German catalog. */
export const settings = Object.freeze({
  invalidSavedPreferences: "Saved settings are invalid.",
  invalidPreferences: "Invalid settings.",
  invalidNetworkConfig:
    "Invalid network configuration: the bind address must be 0.0.0.0 or ::, hosts are names or IPs without scheme, path or port (at most 20).",
  invalidNetworkHost: (host) =>
    `“${host}” is not a valid host: enter a name or an IP address without scheme, port or path, for example agentpier.example.`,
  networkLocked:
    "Over network access, network mode can only be turned off. Change the bind address and host list locally or via Tailscale.",
  restartFailed:
    "The service could not be restarted. Please restart it manually: agentpier service install (in a source checkout npm run service:install or npm start).",
  invalidDefaultAccounts: "Invalid default account selection.",
  defaultAccountRequiresCodingCli: "Default accounts require a coding CLI.",
  nativeDefaultAccountRequired: "Choose an existing native account for the selected CLI.",
});
