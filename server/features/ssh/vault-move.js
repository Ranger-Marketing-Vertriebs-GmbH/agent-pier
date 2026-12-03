// The move of an installation's managed key files into the vault, once it is enrolled:
// run at every server start in vault mode, so an interrupted move finishes on the next.
// Per key: import the file, check that the vault now holds exactly the row's key, mark
// the row `preVault`, and only then delete the file and its legacy copies. A key that
// cannot move (wrong, encrypted, unreadable or lost file) keeps its file and is marked
// `needsAttention`. Never throws: a vault that is down stops the run, and signing names
// that vault anyway.
import fs from "node:fs";
import path from "node:path";
import { privateFile } from "../memory/memory-validation.js";
import { privateKeyPublicLine } from "./ssh-agent-keys.js";
import { privateKeyText, publicKeyValue } from "./ssh-keys.js";

const unreachable = (error) => error?.code === "SSH_VAULT_UNREACHABLE";

// The public key of a stored private key, or null for one the vault cannot take.
function filePublicKey(text) {
  try {
    return publicKeyValue(privateKeyPublicLine(privateKeyText(text)));
  } catch {
    return null;
  }
}

// The key's identity file and the copies older versions kept per host.
function keyFiles(keyStore, row) {
  return [
    path.join(keyStore.identityDirectory(row.id), "identity"),
    ...(row.legacyHostIds || []).map((hostId) => {
      keyStore.identityDirectory(hostId); // Validate persisted identifiers before resolving paths.
      return path.join(keyStore.root, "keys", hostId, "identity");
    }),
  ];
}

/**
 * Moves one key; resolves with "moved", "kept" or null (nothing to do). A vault that is
 * down rejects with SSH_VAULT_UNREACHABLE.
 */
async function moveKey(keyStore, backend, row) {
  const [file, ...legacy] = keyFiles(keyStore, row);
  const expected = publicKeyValue(row.publicKey);
  let text;
  try {
    text = privateFile(file, { missing: true, max: 65536 });
  } catch {
    return "kept";
  }
  if (text === null) {
    if (!(await backend.has({ publicKey: expected }))) return "kept";
    // Moved before; an interrupted run may have left legacy copies.
    const left = legacy.filter((copy) => fs.existsSync(copy));
    for (const copy of left) fs.rmSync(copy, { force: true });
    return left.length ? "moved" : null;
  }
  const publicKey = filePublicKey(text);
  if (publicKey !== expected) return "kept";
  const had = await backend.has({ publicKey });
  let imported;
  try {
    imported = publicKeyValue((await backend.import(privateKeyText(text))).publicKey);
  } catch (error) {
    if (unreachable(error)) throw error;
    imported = null;
  }
  if (imported !== expected) {
    // Only what this run added leaves the vault, and never a key another row names.
    if (!had && imported) await keyStore.discardVaultKey(imported, row.id);
    return "kept";
  }
  if (row.preVault !== true || row.needsAttention)
    await keyStore.mark(row.id, { preVault: true, needsAttention: false });
  for (const copy of [file, ...legacy]) fs.rmSync(copy, { force: true });
  return "moved";
}

/**
 * Moves every managed key file of `keyStore` into the vault `backend`; does nothing
 * for the file backend. Resolves with the ids of the keys moved by this run and of the
 * keys that need the owner; `onChange` is called once when any row changed.
 */
export async function moveKeysToVault({ keyStore, backend, log = console, onChange }) {
  const moved = [];
  const kept = [];
  let changed = false;
  if (backend?.mode !== "vault") return { moved, kept };
  try {
    for (const row of keyStore.raw()) {
      let outcome;
      try {
        outcome = await moveKey(keyStore, backend, row);
      } catch (error) {
        if (unreachable(error)) throw error;
        outcome = "kept";
      }
      if (outcome === "moved") {
        moved.push(row.id);
        changed ||= row.preVault !== true || row.needsAttention === true;
      } else if (outcome === "kept") {
        kept.push(row.id);
        if (row.needsAttention !== true) {
          await keyStore.mark(row.id, { needsAttention: true });
          changed = true;
        }
      }
    }
  } catch (error) {
    log.warn(
      unreachable(error)
        ? "SSH key files stay on disk until the next start: the key vault is not reachable."
        : `SSH key files could not be moved into the key vault (${error?.code || "error"}).`,
    );
  }
  if (changed) {
    try {
      onChange?.();
    } catch {}
  }
  return { moved, kept };
}
