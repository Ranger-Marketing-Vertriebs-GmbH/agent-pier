// What the key vault and the AgentPier server agree on about the vault access key: its
// form and digest, and where each vault door expects it (the agent socket's extension,
// the relay's first line, the forwarder's control header and management path). Every
// keyed form is one a vault of protocol 9 refuses instead of serving. Shared by the
// daemon and the server, so it imports node builtins and vault-token-wire.js only.
// Nothing here puts the key into an error message.
import { createHash, timingSafeEqual } from "node:crypto";
import { VAULT_TOKEN_PATH } from "./vault-token-wire.js";

export const ACCESS_EXTENSION = "access@agentpier.dev";
export const ACCESS_DENIED = "access-denied";
/** How long a vault door waits for the key before it closes the connection. */
export const ACCESS_FIRST_MS = 5000;
/** The first vault protocol that requires the access key. */
export const ACCESS_PROTOCOL = 10;
/** The longest relay first line, newline included. */
export const RELAY_LINE_MAX = 128;

/** 32 random bytes as base64url: 43 characters. */
export const ACCESS_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const relayLinePattern = /^([0-9a-f-]{36}\.[0-9a-f-]{36}) ([A-Za-z0-9_-]{43})$/;
const relayLoginPattern = /^[0-9a-f-]{36}\.[0-9a-f-]{36}$/;
const keyedPathPrefix = "/.vault/access/";
const keyedPathTail = "/tokens";

export const validAccessKey = (value) =>
  typeof value === "string" && ACCESS_KEY_PATTERN.test(value);
export const validAccessDigest = (value) =>
  typeof value === "string" && digestPattern.test(value);

/** Lowercase hex SHA-256 of the key text; a TypeError naming no value otherwise. */
export function accessDigest(key) {
  if (!validAccessKey(key)) throw new TypeError("Invalid vault access key");
  return createHash("sha256").update(key, "ascii").digest("hex");
}

/** Whether `key` hashes to `digest`, compared in constant time; false for bad input. */
export function accessMatches(key, digest) {
  if (!validAccessKey(key) || !validAccessDigest(digest)) return false;
  return timingSafeEqual(Buffer.from(accessDigest(key)), Buffer.from(digest));
}

/** The forwarder's control header value: the key first, then the refs. */
export function keyedControlValue(key, refs) {
  if (!validAccessKey(key)) throw new TypeError("Invalid vault access key");
  if (!Array.isArray(refs) || refs.length === 0)
    throw new TypeError("A keyed control value needs refs");
  return `${key},${refs.join(",")}`;
}

/** `{ key, refs }` (refs: the rest of the value) of a keyed control value, or null. */
export function splitKeyedControl(value) {
  if (typeof value !== "string") return null;
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  const key = value.slice(0, comma);
  const refs = value.slice(comma + 1);
  if (!validAccessKey(key) || refs.length === 0) return null;
  return { key, refs };
}

/** A management path below VAULT_TOKEN_PATH, moved below the keyed prefix. */
export function keyedTokenPath(key, path) {
  if (!validAccessKey(key)) throw new TypeError("Invalid vault access key");
  if (
    typeof path !== "string" ||
    (path !== VAULT_TOKEN_PATH && !path.startsWith(`${VAULT_TOKEN_PATH}/`))
  )
    throw new TypeError("Invalid vault token path");
  return `${keyedPathPrefix}${key}${keyedPathTail}${path.slice(VAULT_TOKEN_PATH.length)}`;
}

/** `{ key, path }` (path below VAULT_TOKEN_PATH) of a keyed management URL, or null. */
export function splitKeyedTokenPath(url) {
  if (typeof url !== "string" || !url.startsWith(keyedPathPrefix)) return null;
  const rest = url.slice(keyedPathPrefix.length);
  const key = rest.slice(0, 43);
  const tail = rest.slice(43);
  if (!validAccessKey(key) || !tail.startsWith(keyedPathTail)) return null;
  const after = tail.slice(keyedPathTail.length);
  if (after !== "" && !after.startsWith("/")) return null;
  return { key, path: `${VAULT_TOKEN_PATH}${after}` };
}

/** The relay's first line: the login, then the key. */
export function relayAccessLine(login, key) {
  if (typeof login !== "string" || !relayLoginPattern.test(login))
    throw new TypeError("Invalid relay login");
  if (!validAccessKey(key)) throw new TypeError("Invalid vault access key");
  return `${login} ${key}\n`;
}

/** `{ login, key }` of a relay first line (without its newline), or null. */
export function parseRelayAccessLine(text) {
  if (typeof text !== "string") return null;
  const match = relayLinePattern.exec(text);
  return match ? { login: match[1], key: match[2] } : null;
}

/** `{ key, rest }` of a line `<key> <rest>`, or null. */
export function splitAccessWord(line) {
  if (typeof line !== "string") return null;
  const space = line.indexOf(" ");
  if (space < 0) return null;
  const key = line.slice(0, space);
  const rest = line.slice(space + 1);
  if (!validAccessKey(key) || rest.length === 0) return null;
  return { key, rest };
}
