// The access check of one vault door of one instance (vault protocol 10): whether a key
// is the installation's, by its digest in the enrollment, and the audit of refusals.
// Refusals are audited as "access-denied" at most once a minute per gate, with the
// number of refusals since the last line; no line or log names what was sent, the key
// or the digest.
import {
  accessMatches,
  validAccessDigest,
} from "../server/features/ssh/vault-access-wire.js";
import { appendAudit } from "./audit.mjs";

/** The shortest time between two access-denied audit lines of one gate. */
export const DENIED_AUDIT_MS = 60_000;
const kinds = new Set(["agent", "relay", "forwarder", "mail"]);

export function createAccessGate({
  digest,
  kind,
  auditFile,
  uid,
  instanceId,
  log = () => {},
  now = Date.now,
}) {
  if (!kinds.has(kind)) throw new TypeError("Unknown vault door");
  const known = validAccessDigest(digest);
  let count = 0;
  let lastLine = null;
  return {
    known,
    accepts: (key) => known && accessMatches(key, digest),
    deny() {
      count += 1;
      const at = now();
      if (lastLine !== null && at - lastLine < DENIED_AUDIT_MS) return;
      lastLine = at;
      const denied = count;
      count = 0;
      try {
        appendAudit(auditFile, {
          action: "access-denied",
          uid,
          instanceId,
          kind,
          count: denied,
        });
      } catch {
        log(`access gate of instance ${instanceId}: cannot write the audit log`);
      }
    },
  };
}
