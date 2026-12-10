// The move of an installation's managed key files into the vault, once it is enrolled:
// run at every server start in vault mode, so an interrupted move finishes on the next.
// Per key: import the file, prove that the vault now lists exactly the row's key (the
// import's answer alone is not proof), mark the row `preVault`, and only then delete the
// file and those legacy copies that hold the same key. A key that cannot move (wrong,
// encrypted, unreadable or lost file, or a legacy copy holding another key) keeps its
// file and is marked `needsAttention`. Never throws: a vault that is down, or that
// refuses this installation's access key, stops the run without touching a row, and
// signing names that vault anyway.
import fs from "node:fs";
import path from "node:path";
import { privateFile } from "../memory/memory-validation.js";
import { privateKeyPublicLine } from "./ssh-agent-keys.js";
import { privateKeyText, publicKeyValue } from "./ssh-keys.js";

const unreachable = (error) => error?.code === "SSH_VAULT_UNREACHABLE";
const denied = (error) => error?.code === "SSH_VAULT_ACCESS_DENIED";
// Failures that say nothing about one key: the whole run stops.
const stopsRun = (error) => unreachable(error) || denied(error);

// A key file with the checks file-mode signing applies; null when it is missing.
const readKey = (file) => privateFile(file, { missing: true, max: 65536 });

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

// "missing", "same" (holds the row's key) or "foreign" (another or an unreadable key).
function copyState(copy, expected) {
  try {
    const text = readKey(copy);
    if (text === null) return "missing";
    return filePublicKey(text) === expected ? "same" : "foreign";
  } catch {
    return "foreign";
  }
}

// Writes the flags that differ from the row; resolves with whether it wrote.
async function setFlags(keyStore, row, flags) {
  if (Object.entries(flags).every(([name, value]) => (row[name] === true) === value))
    return false;
  await keyStore.mark(row.id, flags);
  return true;
}

/**
 * Imports the key text and proves the vault holds the row's key afterwards; resolves
 * with false when it does not. Removes a differing key only if this import added it.
 */
async function importProven(keyStore, backend, row, text, expected) {
  const had = await backend.has({ publicKey: expected });
  let imported;
  try {
    imported = publicKeyValue((await backend.import(privateKeyText(text))).publicKey);
  } catch (error) {
    if (stopsRun(error)) throw error;
    return false;
  }
  if (imported !== expected) {
    // Never a key another row names (discardVaultKey).
    if (!had) await keyStore.discardVaultKey(imported, row.id);
    return false;
  }
  return backend.has({ publicKey: expected });
}

/**
 * Moves one key; resolves with `{ moved, attention, changed }`. A vault that is down
 * rejects with SSH_VAULT_UNREACHABLE, one that refuses the access key with
 * SSH_VAULT_ACCESS_DENIED.
 */
async function moveKey(keyStore, backend, row) {
  const flag = async () => ({
    attention: true,
    changed: await setFlags(keyStore, row, { needsAttention: true }),
  });
  const [file, ...legacy] = keyFiles(keyStore, row);
  const expected = publicKeyValue(row.publicKey);
  const text = readKey(file);
  if (text !== null) {
    if (filePublicKey(text) !== expected) return flag();
    if (!(await importProven(keyStore, backend, row, text, expected))) return flag();
  } else if (!(await backend.has({ publicKey: expected }))) return flag();
  const states = legacy.map((copy) => copyState(copy, expected));
  const same = legacy.filter((copy, index) => states[index] === "same");
  const attention = states.includes("foreign");
  const changed = await setFlags(keyStore, row, {
    ...(text === null ? {} : { preVault: true }),
    needsAttention: attention,
  });
  if (text !== null) fs.rmSync(file, { force: true });
  for (const copy of same) fs.rmSync(copy, { force: true });
  return { moved: text !== null || same.length > 0, attention, changed };
}

/**
 * Moves every managed key file of `keyStore` into the vault `backend`; does nothing
 * for the file backend. Resolves with the ids of the keys moved by this run and of the
 * keys that need the owner (a key whose legacy copy holds another key is in both);
 * `onChange` is called once when any row changed.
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
        if (stopsRun(error)) throw error;
        outcome = {
          attention: true,
          changed: await setFlags(keyStore, row, { needsAttention: true }),
        };
      }
      if (outcome.moved) moved.push(row.id);
      if (outcome.attention) kept.push(row.id);
      changed ||= outcome.changed;
    }
  } catch (error) {
    log.warn(
      unreachable(error)
        ? "SSH key files stay on disk until the next start: the key vault is not reachable."
        : denied(error)
          ? "SSH key files stay on disk until the next start: the key vault refused this installation's access key."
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
