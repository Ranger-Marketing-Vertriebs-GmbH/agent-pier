// Append-only audit log of the vault: one JSON line per signature ("sign"), per key
// generated, imported or removed ("generate", "import", "remove", with the key's
// fingerprint), per password put stored or refused ("password-put" with the access id
// and revision it named and `outcome` "stored" or "refused") and per removal
// ("password-remove" with the access id and the count), per HTTP token put stored or
// refused ("token-put" with the ref and the host of the origin when they are valid, and
// `outcome` "stored" or "refused") and per token removed ("token-remove" with the ref
// and the host). Only token lines name a host; no line holds a password or a token, and
// requests forwarded with a token are not logged.
import fs from "node:fs";

export function appendAudit(file, { action, uid, instanceId, ...details }) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    action,
    uid,
    instanceId,
    ...details,
  });
  fs.appendFileSync(file, `${line}\n`, { mode: 0o644 });
}
