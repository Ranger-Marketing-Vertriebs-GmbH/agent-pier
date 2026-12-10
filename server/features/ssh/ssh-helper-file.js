// The manual SSH helper's files in a session's agent folder (ssh-session-config.js
// writes them with the other owner files; server/ssh.mjs reads them inside the
// session): `helper.json` lists every granted SSH host the session agent signs for,
// `helper_known_hosts` pins each one's host key under its own HostKeyAlias. The
// session may read them, never write them, and they hold no secret.
import fs from "node:fs";
import path from "node:path";
import { keyIdPattern } from "./ssh-agent-shared.js";
import { endpoint, publicKeyValue } from "./ssh-keys.js";

export const HELPER_FILE = "helper.json";
export const HELPER_KNOWN_HOSTS = "helper_known_hosts";
const VERSION = 1;
const MAX_BYTES = 256 * 1024;
const accessIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

/** The HostKeyAlias the helper connects to an access under. */
export const helperAlias = (accessId) => `agentpier-helper-${accessId}`;

// A row with fields that fit into ssh arguments and a known_hosts line, or null.
function helperRow(host) {
  try {
    if (!host || host.relay || host.type !== "ssh") return null;
    if (typeof host.accessId !== "string" || !accessIdPattern.test(host.accessId))
      return null;
    if (typeof host.keyId !== "string" || !keyIdPattern.test(host.keyId)) return null;
    const { host: hostName, port, username } = endpoint(host);
    if (!username) return null;
    return {
      accessId: host.accessId,
      host: hostName,
      port,
      username,
      keyId: host.keyId,
      legacy: host.legacy === true,
      interactive: host.interactive === true,
      publicKey: publicKeyValue(host.publicKey),
      hostKey: publicKeyValue(host.hostKey),
    };
  } catch {
    return null;
  }
}

/** The SSH hosts of an owner's host list (agentHosts) the helper may use. */
export function helperHosts(hosts) {
  const seen = new Set();
  return (Array.isArray(hosts) ? hosts : [])
    .map(helperRow)
    .filter((row) => row && !seen.has(row.accessId) && seen.add(row.accessId));
}

/** `helper.json` for `helperHosts(hosts)`: no key, only what the helper connects with. */
export function renderHelperFile(rows) {
  const hosts = rows.map(
    ({ accessId, host, port, username, keyId, legacy, interactive }) => ({
      accessId,
      host,
      port,
      username,
      keyId,
      legacy,
      interactive,
    }),
  );
  return `${JSON.stringify({ version: VERSION, hosts }, null, 2)}\n`;
}

/** `helper_known_hosts`: `agentpier-helper-<accessId> <host key>` per host. */
export function renderHelperKnownHosts(rows) {
  return rows.map((row) => `${helperAlias(row.accessId)} ${row.hostKey}\n`).join("");
}

function validRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const { accessId, host, port, username, keyId, legacy, interactive } = row;
  if (typeof accessId !== "string" || !accessIdPattern.test(accessId)) return false;
  if (typeof keyId !== "string" || !keyIdPattern.test(keyId)) return false;
  if (typeof legacy !== "boolean" || typeof interactive !== "boolean") return false;
  if (typeof username !== "string" || !username) return false;
  try {
    const parsed = endpoint({ host, port, username });
    return parsed.host === host && parsed.port === port && parsed.username === username;
  } catch {
    return false;
  }
}

/**
 * `{ hosts }` of the helper file in `folder`, or null when it is missing, a link,
 * larger than 256 KiB or not of the written shape.
 */
export function readHelperFile(folder) {
  let fd;
  try {
    fd = fs.openSync(
      path.join(folder, HELPER_FILE),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    const value = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (value?.version !== VERSION || !Array.isArray(value.hosts)) return null;
    if (!value.hosts.every(validRow)) return null;
    return {
      hosts: value.hosts.map(
        ({ accessId, host, port, username, keyId, legacy, interactive }) => ({
          accessId,
          host,
          port,
          username,
          keyId,
          legacy,
          interactive,
        }),
      ),
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
