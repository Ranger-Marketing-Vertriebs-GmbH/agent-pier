// What the vault's SFTP relay and the server agree on: where the relay socket of an
// instance lives, how a relay login names a password record, and how the relay reports
// a failed back connection (an exit status on the channel plus one stderr line).
// Shared by the daemon and the server, so it imports node builtins only.
import path from "node:path";

/** The longest Unix socket path both macOS (104 bytes with NUL) and Linux take. */
export const MAX_SOCKET_PATH_BYTES = 103;

const identifier = /^[0-9a-f-]{36}$/;
const login = /^([0-9a-f-]{36})\.([0-9a-f-]{36})$/;
const agentSuffix = ".sock";
const relaySuffix = ".relay.sock";

/** The relay socket beside an instance's agent socket, or null when it cannot be one. */
export function relaySocketFor(agentSocket) {
  if (typeof agentSocket !== "string" || !path.isAbsolute(agentSocket)) return null;
  if (!agentSocket.endsWith(agentSuffix)) return null;
  const relay = `${agentSocket.slice(0, -agentSuffix.length)}${relaySuffix}`;
  return Buffer.byteLength(relay) > MAX_SOCKET_PATH_BYTES ? null : relay;
}

/** The relay login of a password record: `<accessId>.<revision>`. */
export function relayLogin(accessId, revision) {
  if (
    typeof accessId !== "string" ||
    typeof revision !== "string" ||
    !identifier.test(accessId) ||
    !identifier.test(revision)
  )
    throw new TypeError("A relay login needs an access id and a revision");
  return `${accessId}.${revision}`;
}

/** The record a relay login names, or null. */
export function parseRelayLogin(name) {
  const match = typeof name === "string" ? login.exec(name) : null;
  return match ? { accessId: match[1], revision: match[2] } : null;
}

/** Exit statuses the relay sends when its back connection fails. */
export const RELAY_EXIT = Object.freeze({
  SFTP_UNREACHABLE: 201,
  SFTP_HOST_KEY_MISMATCH: 202,
  SFTP_AUTH_FAILED: 203,
  SFTP_TIMEOUT: 204,
  SFTP_FAILED: 205,
});

/** The SFTP problem code of a relay exit status; any other status is SFTP_FAILED. */
export function relayProblemCode(status) {
  for (const [code, value] of Object.entries(RELAY_EXIT))
    if (value === status) return code;
  return "SFTP_FAILED";
}

const sentences = {
  SFTP_UNREACHABLE: "The SFTP server cannot be reached.",
  SFTP_HOST_KEY_MISMATCH: "The SFTP server presented a different host key.",
  SFTP_AUTH_FAILED: "The SFTP server refused the user name or password.",
  SFTP_TIMEOUT: "The SFTP server did not answer in time.",
  SFTP_FAILED: "The SFTP connection failed.",
};

/** The stderr line of a failed back connection; an unknown code is SFTP_FAILED. */
export function relayFailureLine(code) {
  const known = Object.hasOwn(sentences, code) ? code : "SFTP_FAILED";
  return `agentpier-vault: ${known}: ${sentences[known]}\r\n`;
}

/**
 * The stderr line answering an `exec` request (legacy scp, `ssh <alias> <command>`,
 * rsync), which the relay refuses.
 */
export const relayExecRefusal =
  "agentpier-vault: This access carries SFTP only: use sftp, or scp -s with OpenSSH before 9.0. Remote commands, shells and rsync are not available.\r\n";
