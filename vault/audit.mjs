// Append-only audit log of the vault: one JSON line per signature ("sign") and per key
// generated, imported or removed ("generate", "import", "remove").
import fs from "node:fs";

export function appendAudit(file, { action, uid, instanceId, fingerprint }) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    action,
    uid,
    instanceId,
    fingerprint,
  });
  fs.appendFileSync(file, `${line}\n`, { mode: 0o644 });
}
