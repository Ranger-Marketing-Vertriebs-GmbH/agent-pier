// The HTTP tokens of an installation and the vault at every server start
// (vault-token-wiring.js): in vault mode every token a store still holds as plaintext
// moves into the vault (moveTokensToVault) and then the records no token store names
// are removed (reconcileTokens); in file mode the tokens an administrator exported from the
// vault are written back to their stores (takeInExportedTokens).
//
// The move puts each token under a fresh ref, proves through the vault's list that it
// holds that ref with the token's binding and kind, and only then lets the store
// replace its plaintext with the marker. A crash after the put leaves a record no store
// names: the next start moves the token again under a fresh ref and its reconciliation
// then removes the stray record; a crash after the commit leaves nothing to do. The plaintext is never dropped before
// the vault confirmed the record.
//
// None of the three ever throws, and no log line carries a token. The adapters are the
// stores' `tokenStore()` (token-backend.js).
import fs from "node:fs";
import path from "node:path";
import { vaultFailure } from "./vault-record-set.js";
import {
  OAUTH_KIND,
  OAUTH_RECORD_VERSION,
  oauthRecord,
  sameBinding,
  tokenRecord,
  validRef,
} from "./vault-token-wire.js";

const unreachable = (error) => error?.code === "SSH_VAULT_UNREACHABLE";
// A vault that does not answer or refuses the access key: no further record is tried.
const stopsRun = (error) =>
  unreachable(error) || error?.code === "SSH_VAULT_ACCESS_DENIED";
const MAX_EXPORT_BYTES = 64 * 1024;

// A remove that may fail: a record left behind goes with the next reconciliation.
async function removeQuietly(backend, ref) {
  try {
    await backend.remove(ref);
  } catch {}
}

/**
 * Removes every vault record of a kind an adapter has whose ref that store does not
 * name. A store that cannot be read keeps its records (its kind is `skipped`); records
 * of a kind no adapter has are never touched. Vault mode only. Resolves with
 * `{ removed, skipped }`.
 */
export async function reconcileTokens({ backend, adapters, log = console }) {
  const result = { removed: 0, skipped: [] };
  if (backend?.mode !== "vault") return result;
  try {
    const records = await backend.list();
    for (const adapter of adapters) {
      let named;
      try {
        named = new Set(await adapter.markers());
      } catch (error) {
        result.skipped.push(adapter.kind);
        // A store whose database does not exist (a fresh install, a partial restore)
        // keeps its records without a line at every start.
        if (error?.code !== "TOKEN_STORE_ABSENT")
          log.warn(
            `HTTP token records of kind ${adapter.kind} are kept: their store could not be read.`,
          );
        continue;
      }
      for (const record of records) {
        if (record.kind !== adapter.kind || named.has(record.ref)) continue;
        try {
          await backend.remove(record.ref);
          result.removed += 1;
        } catch (error) {
          if (stopsRun(error)) throw error;
        }
      }
    }
  } catch (error) {
    log.warn(
      unreachable(error)
        ? "Unused HTTP token records stay in the key vault until the next start: the key vault is not reachable."
        : `Unused HTTP token records stay in the key vault until the next start (${error?.code || "error"}).`,
    );
  }
  return result;
}

// Moves one plaintext entry; resolves with true when the store now names the record.
// A vault that does not answer or refuses the access key rejects.
async function moveOne(backend, adapter, { id, origin, placement, secret }) {
  let ref;
  try {
    ref = await backend.put({ kind: adapter.kind, origin, placement }, secret);
  } catch (error) {
    if (stopsRun(error)) throw error;
    return false;
  }
  if (!ref) return false;
  let listed;
  try {
    listed = (await backend.list()).find((record) => record.ref === ref);
  } catch (error) {
    if (stopsRun(error)) throw error;
  }
  if (
    !listed ||
    listed.kind !== adapter.kind ||
    !sameBinding(listed, { origin, placement })
  ) {
    await removeQuietly(backend, ref);
    return false;
  }
  let committed = false;
  try {
    committed = (await adapter.commit(id, ref, secret)) === true;
  } catch {}
  if (!committed) await removeQuietly(backend, ref);
  return committed;
}

async function plaintextOf(adapter) {
  try {
    return await adapter.plaintext();
  } catch {
    return [];
  }
}

/**
 * Moves every token the adapters' stores hold as plaintext into the vault. Nothing is
 * tried while the backend names a file reason (an older vault, no forwarder, this
 * server's own proxy or CA). Vault mode only. Resolves with `{ moved, left, movedKinds }`,
 * `left` counting the tokens that stay plaintext (also those never tried),
 * `movedKinds` the kinds of the adapters with at least one commit; one log line names
 * the tokens left when there are any.
 */
export async function moveTokensToVault({ backend, adapters, log = console }) {
  const result = { moved: 0, left: 0, movedKinds: [] };
  if (backend?.mode !== "vault") return result;
  let reason = null;
  // Under a file reason nothing is tried, and a restart alone does not change that.
  let fileReason = null;
  try {
    const { tokens: held } = await backend.probe();
    if (backend.fileReason) {
      fileReason = backend.fileReason;
      reason = `the key vault takes no new tokens (${fileReason})`;
      if (Number.isSafeInteger(held)) reason += `; it holds ${tokenCount(held)}`;
    }
  } catch (error) {
    reason = unreachable(error)
      ? "the key vault is not reachable"
      : `the key vault could not be asked (${error?.code || "error"})`;
  }
  for (const adapter of adapters) {
    const entries = await plaintextOf(adapter);
    if (reason) {
      result.left += entries.length;
      continue;
    }
    let committed = false;
    for (const [index, entry] of entries.entries()) {
      try {
        if (await moveOne(backend, adapter, entry)) {
          result.moved += 1;
          committed = true;
        } else result.left += 1;
      } catch (error) {
        // Only a vault that does not answer or refuses the key ends the run.
        reason = vaultFailure(error);
        result.left += entries.length - index;
        break;
      }
    }
    if (committed) {
      if (!result.movedKinds.includes(adapter.kind)) result.movedKinds.push(adapter.kind);
      try {
        await adapter.settle();
      } catch {}
    }
  }
  if (result.left) {
    const left = `${result.left} HTTP ${result.left === 1 ? "token stays" : "tokens stay"} plaintext`;
    const why = reason
      ? `: ${reason}`
      : " (outside the key vault's limits or refused by it)";
    log.warn(`${left}${fileReason ? "" : " until the next start"}${why}.`);
  }
  return result;
}

const tokenCount = (count) => `${count} ${count === 1 ? "token" : "tokens"}`;

// The text of a regular file of this user, without group or other bits, at most
// 64 KiB; null for anything else. The file is opened without following a link.
function exportedText(file) {
  let handle;
  try {
    handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(handle);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      stat.size > MAX_EXPORT_BYTES
    )
      return null;
    return fs.readFileSync(handle, "utf8");
  } catch {
    return null;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

// The record of an export file named `<ref>.json`, or null: an oauth record from
// record version 2 (both tokens, no secret), any other kind as before.
function exportedRecord(folder, name) {
  const ref = name.endsWith(".json") ? name.slice(0, -".json".length) : null;
  if (!validRef(ref)) return null;
  const text = exportedText(path.join(folder, name));
  if (text === null) return null;
  try {
    const content = JSON.parse(text);
    const oauth =
      content?.version === OAUTH_RECORD_VERSION && content.kind === OAUTH_KIND;
    const record = oauth ? oauthRecord(content) : tokenRecord(content);
    return record?.ref === ref ? record : null;
  } catch {
    return null;
  }
}

function removeIfEmpty(folder) {
  try {
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
  } catch {}
}

/**
 * Writes the tokens scripts/vault.mjs export left in `<dataDir>/vault-export/
 * http-tokens/` back to their stores (file mode) and deletes each file taken in. Each
 * adapter gets `takeIn(ref, secret, record)`; an oauth record has no `secret`, its
 * tokens are in `record`. A file
 * that is not usable, whose kind no adapter has or that its store does not take in (as
 * a ref no store names) stays, and its name is logged. The folders go when empty.
 * Resolves with `{ taken, left }`, `left` the names of the files that stay, sorted.
 */
export async function takeInExportedTokens({ dataDir, adapters, log = console }) {
  const result = { taken: 0, left: [] };
  const exportFolder = path.join(dataDir, "vault-export");
  const folder = path.join(exportFolder, "http-tokens");
  let names;
  try {
    names = fs.readdirSync(folder).sort();
  } catch {
    return result;
  }
  for (const name of names) {
    const record = exportedRecord(folder, name);
    const adapter = record && adapters.find((item) => item.kind === record.kind);
    let taken = false;
    if (adapter)
      try {
        taken = (await adapter.takeIn(record.ref, record.secret, record)) === true;
      } catch {}
    if (taken) {
      result.taken += 1;
      try {
        fs.rmSync(path.join(folder, name), { force: true });
      } catch {
        log.warn(
          `The exported HTTP token file ${JSON.stringify(name)} was taken in but could not be deleted; delete it by hand from ${folder}.`,
        );
      }
      continue;
    }
    result.left.push(name);
    log.warn(
      `The exported HTTP token file ${JSON.stringify(name)} was not taken in and stays in ${folder}.`,
    );
  }
  removeIfEmpty(folder);
  removeIfEmpty(exportFolder);
  return result;
}
