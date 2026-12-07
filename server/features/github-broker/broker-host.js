// The hosts the GitHub broker's doors reach: a dotted DNS name on port 443. One rule for
// the gh door's Host header and for whether a connection's token may go into the key vault
// (github-token-vault.js); a connection to any other host keeps its token a file.
import net from "node:net";

// A dotted DNS name whose last label starts with a letter: no IP literal in any form the
// resolver accepts (127.1, 0x7f.0.0.1, 2130706433), no single label, no trailing dot.
const DNS_NAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The host a Host header names, lowercase, or null for anything the doors must not reach. */
export function ghTargetHost(value) {
  if (typeof value !== "string") return null;
  let host = value.trim().toLowerCase();
  if (host.endsWith(":443")) host = host.slice(0, -4);
  if (!DNS_NAME.test(host) || net.isIP(host)) return null;
  if (host === "localhost" || host.endsWith(".localhost")) return null;
  return host;
}

/** Whether the broker serves a connection to the origin `host` (`https://<name>`). */
export function brokerServes(host) {
  const url = new URL(host);
  return !url.port && ghTargetHost(url.host) !== null;
}
