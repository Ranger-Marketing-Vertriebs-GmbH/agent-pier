// Append-only audit log of the vault: one JSON line per signature ("sign"), per key
// generated, imported or removed ("generate", "import", "remove", with the key's
// fingerprint), per password put stored or refused ("password-put" with the access id
// and revision it named and `outcome` "stored" or "refused") and per removal
// ("password-remove" with the access id and the count), per HTTP token put stored or
// refused ("token-put" with the ref and the host of the origin when they are valid, and
// `outcome` "stored" or "refused") and per token removed ("token-remove" with the ref
// and the host). `mail-put`, `mail-remove` and `mail-relay` lines name the account id,
// never a host, user or password. Only token lines name a host; no line holds a password
// or a token, and requests forwarded with a token are not logged.
//
// Any process of an enrolled user can add lines (a refused put, a relay sign-in, a
// refused forwarder request), so the log is bounded (AGENTPIER-528): once a line would
// take `audit.log` past `auditLimit` bytes, it is renamed to `audit.log.1` (replacing
// the older one) and the line starts a new `audit.log`. The newest lines are never
// dropped; at most two files of about `auditLimit` bytes each are kept.
import fs from "node:fs";

/** The size at which `audit.log` is rotated to `audit.log.1`. */
export const auditLimit = 8 * 1024 * 1024;

export function appendAudit(
  file,
  { action, uid, instanceId, ...details },
  { limit = auditLimit } = {},
) {
  const line = `${JSON.stringify({
    time: new Date().toISOString(),
    action,
    uid,
    instanceId,
    ...details,
  })}\n`;
  let size = 0;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile()) size = stat.size;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (size > 0 && size + Buffer.byteLength(line) > limit) {
    // A rotation that fails keeps the line: it goes on the oversized file.
    try {
      fs.renameSync(file, `${file}.1`);
      size = 0;
    } catch {}
  }
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
  const descriptor = fs.openSync(file, flags | fs.constants.O_NOFOLLOW, 0o644);
  try {
    // A new file is readable by every local user whatever the daemon's umask; a mode
    // it cannot set never costs the line.
    if (size === 0)
      try {
        fs.fchmodSync(descriptor, 0o644);
      } catch {}
    fs.writeFileSync(descriptor, line);
  } finally {
    fs.closeSync(descriptor);
  }
}
