// SFTP password records of one vault instance, one file per (access, revision):
// <root>/<accessId>/<revision>.json, mode 0600 in 0700 folders. A record binds the
// password to the host, port, user name and host key it may be used with. Errors carry
// a code and never a field value.
import ssh2 from "ssh2";
import { pinnedKey } from "../server/features/sftp/sftp-sign-in.js";
import { RecordFiles, validHost, validId } from "./record-files.mjs";

const { utils } = ssh2;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export const maxPasswords = 1000;
export const maxRevisions = 8;
export const maxPasswordBytes = 65536;
export const maxHostKeyBytes = 16384;

const username = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
const hostKeyTypes = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
]);
const bindingFields = ["host", "port", "username", "hostKey"];

const failure = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => failure("VAULT_PASSWORD_INVALID", "The password record is invalid");
const conflict = () =>
  failure("VAULT_PASSWORD_CONFLICT", "A different password record exists already");
const limit = () =>
  failure("VAULT_PASSWORD_LIMIT", "The vault holds the most passwords it allows");

function validHostKey(value) {
  if (typeof value !== "string" || Buffer.byteLength(value) > maxHostKeyBytes)
    return false;
  const pin = pinnedKey(value);
  if (!pin || !hostKeyTypes.has(pin.type)) return false;
  let key;
  try {
    key = utils.parseKey(value);
  } catch {
    return false;
  }
  if (!key || key instanceof Error || Array.isArray(key)) return false;
  return key.type === pin.type && !key.isPrivateKey();
}

// The password as text: a string of well-formed UTF-16 or bytes of valid UTF-8,
// 1 to maxPasswordBytes bytes long.
function passwordText(value) {
  let text = value;
  if (Buffer.isBuffer(value)) {
    try {
      text = strictUtf8.decode(value);
    } catch {
      return null;
    }
  }
  if (typeof text !== "string" || !text || !text.isWellFormed()) return null;
  return Buffer.byteLength(text) <= maxPasswordBytes ? text : null;
}

// The record as stored, or null when any field is out of bounds.
function normalized(record) {
  if (!record || typeof record !== "object") return null;
  const { accessId, revision, host, port, username: user, hostKey } = record;
  if (!validId(accessId) || !validId(revision) || !validHost(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof user !== "string" || !username.test(user) || !validHostKey(hostKey))
    return null;
  const password = passwordText(record.password);
  if (password === null) return null;
  return { accessId, revision, host, port, username: user, hostKey, password };
}

/**
 * The record a file's text holds when it is the usable record of (accessId, revision),
 * else null. Also read by the export (scripts/vault-export-passwords.mjs).
 */
export function parseRecord(text, accessId, revision) {
  if (!validId(accessId) || !validId(revision)) return null;
  let content;
  try {
    content = JSON.parse(text);
  } catch {
    return null;
  }
  if (content?.version !== 1 || typeof content.password !== "string") return null;
  const record = normalized(content);
  if (!record || record.accessId !== accessId || record.revision !== revision)
    return null;
  return record;
}

export class PasswordFiles extends RecordFiles {
  constructor({ root, maxPasswords: most = maxPasswords }) {
    super({
      root,
      idField: "accessId",
      maxRecords: most,
      maxRevisions,
      normalize: normalized,
      binding: (stored) => Object.fromEntries(bindingFields.map((f) => [f, stored[f]])),
      parse: parseRecord,
      errors: { invalid, conflict, limit },
    });
  }
}
