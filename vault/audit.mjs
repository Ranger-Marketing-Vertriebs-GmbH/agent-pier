// Append-only audit log of vault signatures: one JSON line per use of a key.
import fs from "node:fs";

export function appendAudit(file, { uid, instanceId, fingerprint }) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    uid,
    instanceId,
    fingerprint,
  });
  fs.appendFileSync(file, `${line}\n`, { mode: 0o644 });
}
