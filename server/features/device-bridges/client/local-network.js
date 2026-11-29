import net from "node:net";

/*
 * macOS Local Network privacy: a process that launchd started (the LaunchAgent), or
 * that outlived the SSH session it was started from, gets EHOSTUNREACH for every
 * connection to a local network address until the owner allows its program, here
 * "node", in System Settings › Privacy & Security › Local Network. The permission
 * goes with the program's code signature (the official Node is signed by the
 * Node.js Foundation with the identifier "node"), so a Node self-update should keep
 * it (docs/architecture.md).
 *
 * The link (bridge-link.js) asks `localNetworkBlocked` after a failed dial whose
 * token check could not reach AgentPier; the bridge then logs LOCAL_NETWORK_HINT
 * once and notes LOCAL_NETWORK_BLOCKED in state.json, which `status` shows.
 */
export const LOCAL_NETWORK_BLOCKED = "LOCAL_NETWORK_BLOCKED";

const SETTING = "System Settings › Privacy & Security › Local Network";

// 10/8, 172.16/12, 192.168/16, 169.254/16; fc00::/7 and fe80::/10.
function privateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  if (net.isIPv6(address)) return /^(f[cd]|fe[89ab])/i.test(address);
  return false;
}

/** Whether `hostname` (a URL's) is on the local network: a private address or .local. */
export function localHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return privateAddress(host) || host === "local" || host.endsWith(".local");
}

/** Whether a failure to reach `url` with `cause` looks like macOS's block. */
export function localNetworkBlocked({ platform, url, cause }) {
  if (platform !== "darwin" || cause !== "EHOSTUNREACH") return false;
  try {
    return localHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The one-time hint in the log. */
export const localNetworkHint = (url) =>
  `macOS does not let this bridge reach ${url} on the local network. Allow "node" in ` +
  `${SETTING}; the bridge connects by itself once it may. A bridge started from an ` +
  "SSH session loses the local network when that session ends: start it with " +
  "autostart instead.";

/** What `status` says about a problem state.json names. */
export function problemText(code) {
  if (code === LOCAL_NETWORK_BLOCKED)
    return `macOS blocks the local network for this bridge. Allow "node" in ${SETTING}.`;
  return code;
}
