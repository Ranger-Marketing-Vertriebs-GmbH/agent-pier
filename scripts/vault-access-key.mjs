// Install's part of the vault access key (scripts/vault-setup.mjs): for every enrolled
// instance, the key in its data directory (<data>/vault-access/key, made when missing)
// is read as the instance's own user, and its digest goes into the instance's entry,
// so the vault accepts that installation's requests. Root never reads the user's
// folder with its own rights: the read runs with the user's ids (`asUser`) and checks
// every step (no link followed, owner, regular file, exact length and alphabet:
// vault-access-key.js). Neither the key nor its digest is ever printed.
import path from "node:path";
import { ensureAccessKey } from "../server/features/ssh/vault-access-key.js";
import { accessDigest } from "../server/features/ssh/vault-access-wire.js";

// The data directory of `entry` as a real path, or the reason it cannot hold a key.
function dataDirectory(fsImpl, entry) {
  if (typeof entry.dataDir !== "string" || !path.isAbsolute(entry.dataDir))
    return { reason: "no data directory" };
  let real;
  let stat;
  try {
    real = fsImpl.realpathSync(entry.dataDir);
    stat = fsImpl.statSync(real);
  } catch {
    return { reason: "data directory missing" };
  }
  if (!stat.isDirectory()) return { reason: "data directory is not a directory" };
  if (stat.uid !== entry.uid)
    return { reason: `data directory not owned by uid ${entry.uid}` };
  return { real };
}

// The primary group of `uid` (`id -g`), or null.
function groupOf(run, uid) {
  try {
    const gid = Number(String(run("id", ["-g", String(uid)])).trim());
    return Number.isInteger(gid) && gid >= 0 ? gid : null;
  } catch {
    return null;
  }
}

/**
 * Sets `accessDigest` on every entry of `data.instances` whose key can be read; an
 * entry that cannot keeps what it had and gets one line `instance <id>: access key not
 * registered (<reason>)`. Returns `{ registered, skipped }` (counts).
 */
export function registerAccessDigests(options, data, { asUser = options.asUser } = {}) {
  const { fs: fsImpl, run, log } = options;
  let registered = 0;
  let skipped = 0;
  for (const entry of data.instances) {
    if (!entry || typeof entry !== "object") continue;
    const skip = (reason) => {
      skipped += 1;
      log(`instance ${entry.instanceId}: access key not registered (${reason})`);
    };
    if (!Number.isInteger(entry.uid) || entry.uid <= 0) {
      skip("no valid user id");
      continue;
    }
    const { real, reason } = dataDirectory(fsImpl, entry);
    if (!real) {
      skip(reason);
      continue;
    }
    const gid = groupOf(run, entry.uid);
    if (gid === null) {
      skip(`no group for uid ${entry.uid}`);
      continue;
    }
    let key;
    try {
      key = asUser({ uid: entry.uid, gid }, () =>
        ensureAccessKey(real, { uid: entry.uid }),
      );
    } catch (error) {
      // The reason is a fixed word of vault-access-key.js, never the key or a path.
      skip(`key file unusable: ${error?.reason ?? "read-failed"}`);
      continue;
    }
    entry.accessDigest = accessDigest(key);
    registered += 1;
  }
  return { registered, skipped };
}
