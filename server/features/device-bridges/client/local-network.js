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
 * token check could not reach AgentPier; the bridge then logs the hint once and
 * notes LOCAL_NETWORK_BLOCKED in state.json, which `status` shows. The block is
 * only probable: a LAN computer that sleeps gives the same error.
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

/**
 * Whether a failure to reach `url` with `cause` looks like macOS's block: the URL's
 * host, or the address the failed connection went to (`address`, so a name such as
 * agentpier.lan or fritz.box counts), is on the local network. Only probably: a
 * sleeping or absent computer on the LAN gives EHOSTUNREACH too.
 */
export function localNetworkBlocked({ platform, url, cause, address }) {
  if (platform !== "darwin" || cause !== "EHOSTUNREACH") return false;
  if (typeof address === "string" && address) return localHost(address);
  try {
    return localHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The one-time hint in the log. */
export const localNetworkHint = (url) =>
  `Cannot reach ${url} (EHOSTUNREACH): probably blocked by macOS Local Network ` +
  `privacy. Allow "node" in ${SETTING}; the bridge connects by itself once it may. ` +
  "(Or the computer at that address is asleep or gone.) A bridge started from an " +
  "SSH session loses the local network when that session ends: start it with " +
  "autostart instead.";

/** What `status` says about a problem state.json names. */
export function problemText(code) {
  if (code === LOCAL_NETWORK_BLOCKED)
    return `AgentPier is unreachable, probably blocked by macOS Local Network privacy. Allow "node" in ${SETTING}.`;
  return code;
}
