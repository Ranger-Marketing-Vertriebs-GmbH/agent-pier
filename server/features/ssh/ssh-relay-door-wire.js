// What a session's ProxyCommand (vault-relay-proxy.js, which keeps its own copy of the
// line format) and the server's relay door (ssh-relay-door.js) agree on: the one line
// the proxy writes before the SSH bytes, `<sessionId>.<token> <accessId>\n`. Builtins
// only.

/** The longest first line the door reads, `\n` included. */
export const DOOR_LINE_MAX = 256;
/** How long the door waits for the first line. */
export const DOOR_FIRST_LINE_MS = 5000;
/** Live door connections one session may hold. */
export const DOOR_PER_SESSION = 4;

const linePattern = /^([A-Za-z0-9][A-Za-z0-9_-]{0,79})\.([a-f0-9]{64}) ([0-9a-f-]{36})$/;

/** The first line for a session's capability `{ sessionId, token }` and an access. */
export function doorLine({ sessionId, token }, accessId) {
  return `${sessionId}.${token} ${accessId}\n`;
}

/** `{ sessionId, token, accessId }` of a first line without its `\n`, or null. */
export function parseDoorLine(text) {
  const match = typeof text === "string" ? linePattern.exec(text) : null;
  return match ? { sessionId: match[1], token: match[2], accessId: match[3] } : null;
}
