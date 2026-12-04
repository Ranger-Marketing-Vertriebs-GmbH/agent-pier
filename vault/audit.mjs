// Append-only audit log of the vault: one JSON line per signature ("sign"), per key
// generated, imported or removed ("generate", "import", "remove", with the key's
// fingerprint), per password put stored or refused ("password-put" with the access id
// and revision it named and `outcome` "stored" or "refused") and per removal
// ("password-remove" with the access id and the count). A line never names a host or
// holds a password.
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
