// Mail password records of one vault instance, one file per (account, revision):
// <root>/<accountId>/<revision>.json, mode 0600 in 0700 folders. A record binds the
// password to the IMAP and SMTP servers and user names it may be used with. Errors
// carry a code and never a field value.
import { RecordFiles, validHost, validId } from "./record-files.mjs";

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export const maxMailRecords = 1000;
export const maxMailRevisions = 8;
export const maxMailPasswordBytes = 1024;
export const maxMailUserChars = 320;

const securities = new Set(["tls", "starttls"]);
const userControl = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const passwordControl = /[\0\r\n]/;

const failure = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => failure("VAULT_MAIL_INVALID", "The mail record is invalid");
const conflict = () =>
  failure("VAULT_MAIL_CONFLICT", "A different mail record exists already");
const limit = () =>
  failure("VAULT_MAIL_LIMIT", "The vault holds the most mail records it allows");

// A mail server as stored, or null.
function server(value) {
  if (!value || typeof value !== "object") return null;
  const { host, port, security } = value;
  if (!validHost(host) || !Number.isInteger(port) || port < 1 || port > 65535)
    return null;
  return securities.has(security) ? { host, port, security } : null;
}

function validUser(value) {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= maxMailUserChars &&
    value.isWellFormed() &&
    !userControl.test(value)
  );
}

// The password as text: a string of well-formed UTF-16 or bytes of valid UTF-8,
// 1 to maxMailPasswordBytes bytes long, without NUL, CR or LF.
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
  if (passwordControl.test(text)) return null;
  return Buffer.byteLength(text) <= maxMailPasswordBytes ? text : null;
}

// The record as stored, or null when any field is out of bounds.
function normalized(record) {
  if (!record || typeof record !== "object") return null;
  const { accountId, revision, imapUser, smtpUser } = record;
  if (!validId(accountId) || !validId(revision)) return null;
  const imap = server(record.imap);
  const smtp = server(record.smtp);
  if (!imap || !smtp || !validUser(imapUser) || !validUser(smtpUser)) return null;
  const password = passwordText(record.password);
  if (password === null) return null;
  return { accountId, revision, imap, smtp, imapUser, smtpUser, password };
}

const binding = ({ imap, smtp, imapUser, smtpUser }) => ({
  imap,
  smtp,
  imapUser,
  smtpUser,
});

/**
 * The record a file's text holds when it is the usable record of (accountId,
 * revision), else null.
 */
export function parseMailRecord(text, accountId, revision) {
  if (!validId(accountId) || !validId(revision)) return null;
  let content;
  try {
    content = JSON.parse(text);
  } catch {
    return null;
  }
  if (content?.version !== 1 || typeof content.password !== "string") return null;
  const record = normalized(content);
  if (!record || record.accountId !== accountId || record.revision !== revision)
    return null;
  return record;
}

export class MailFiles extends RecordFiles {
  constructor({ root, maxRecords = maxMailRecords }) {
    super({
      root,
      idField: "accountId",
      maxRecords,
      maxRevisions: maxMailRevisions,
      normalize: normalized,
      binding,
      parse: parseMailRecord,
      errors: { invalid, conflict, limit },
    });
  }
}
