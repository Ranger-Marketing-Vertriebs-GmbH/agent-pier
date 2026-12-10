// The record set of one stored credential in the key vault, shared by the GitHub tokens
// (github-token-vault.js) and the provider keys (model-key-vault.js): one record per
// origin or slot, a marker `{ vaultRefs: { <key>: <ref> } }` in the credential's secret
// file, put and proven by the vault's list, removed when no marker names them, moved
// from plaintext at the start a few credentials at once, and taken back into the file
// at a switch to file mode.
import { sameBinding, validRef } from "./vault-token-wire.js";

/** How many credentials the start's move handles at once. */
export const MOVE_CONCURRENCY = 4;

/** The log text of a vault failure, without a name or secret. */
export const vaultFailure = (error) =>
  error?.code === "SSH_VAULT_UNREACHABLE"
    ? "the key vault is not reachable"
    : error?.code === "SSH_VAULT_ACCESS_DENIED"
      ? "the key vault refused this installation's access key"
      : `the key vault could not be asked (${error?.code || "error"})`;

/** The valid refs a secret file's marker names. */
export function markerRefs(saved) {
  const refs = saved?.vaultRefs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return [];
  return Object.values(refs).filter(validRef);
}

/**
 * Puts one record of `secret` per `[key, { kind, origin, placement }]` of `bindings`
 * and fills `refs[key]`: "held" when the vault's list proves every record with its kind
 * and binding, "refused" when the vault leaves the secret a file (outside its limits, or
 * while it takes no records of the kind), "unproven" when its list lacks a record or
 * shows another kind or binding.
 */
export async function putRecords(tokens, bindings, secret, refs) {
  for (const [key, binding] of bindings) {
    const ref = await tokens.put(binding, secret);
    if (!ref) return "refused";
    refs[key] = ref;
  }
  const listed = new Map((await tokens.list()).map((r) => [r.ref, r]));
  const held = bindings.every(([key, binding]) => {
    const record = listed.get(refs[key]);
    return record?.kind === binding.kind && sameBinding(record, binding);
  });
  return held ? "held" : "unproven";
}

/** Best effort: a record left behind goes with the start's reconciliation. */
export async function dropRecords(tokens, refs) {
  for (const ref of refs) if (validRef(ref)) await tokens.remove(ref).catch(() => {});
}

/** Removes the refs of `candidates` that `named` (the current marker's refs) lacks. */
export async function dropUnnamedRecords(tokens, named, candidates) {
  if (!candidates) return;
  const keep = new Set(Object.values(named || {}));
  await dropRecords(
    tokens,
    Object.values(candidates).filter((ref) => !keep.has(ref)),
  );
}

/**
 * The vault's fetch for a record bound to `target`, sending requests for the logical
 * `origin` there (identity in production).
 */
export function fetchToOrigin(fetchImpl, target, origin) {
  if (target === origin) return fetchImpl;
  return (input, init) => {
    const url = new URL(input?.url ?? String(input));
    return fetchImpl(`${target}${url.pathname}${url.search}`, init);
  };
}

/**
 * The start's move of plaintext credentials: asks the vault first (`refusal(reason)`
 * names a kind the vault takes no records of), then runs `move(entry)` for up to
 * MOVE_CONCURRENCY entries at once; `move` answers whether the entry moved. A vault
 * that stops answering ends the run and the rest stay. Resolves with
 * `{ moved, left, reason }`, `reason` null when nothing ended the run; `left` starts at
 * the credentials the caller already left (an unreadable file).
 */
export async function moveRecordSets(entries, move, { tokens, kind, refusal, left = 0 }) {
  const result = { moved: 0, left };
  let reason = null;
  if (entries.length)
    try {
      await tokens.probe();
      const kindReason = tokens.fileReasonFor(kind);
      if (kindReason) reason = refusal(kindReason);
    } catch (error) {
      reason = vaultFailure(error);
    }
  let next = 0;
  const work = async () => {
    while (next < entries.length && !reason) {
      const entry = entries[next++];
      try {
        if (await move(entry)) result.moved += 1;
        else result.left += 1;
      } catch (error) {
        result.left += 1;
        // A vault that does not answer or refuses the access key ends the move.
        if (["SSH_VAULT_UNREACHABLE", "SSH_VAULT_ACCESS_DENIED"].includes(error?.code))
          reason ??= vaultFailure(error);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(MOVE_CONCURRENCY, entries.length) }, work),
  );
  result.left += entries.length - next;
  return { ...result, reason };
}

/**
 * The take-in of the reconciliation (token-backend.js `takeIn`): `exported(secret)` is
 * the value the store would save, or null; `ownerOf(ref)` is `{ refs, write(value) }`
 * of the credential whose marker names `ref`, or null; `holdsAlready(value, record)`
 * says whether a credential holds the value as plaintext for the record's origin (a
 * take-in that ended midway). After writing a marker's value back, every other ref of
 * that marker carrying the same value answers true, for the life of the returned
 * function.
 */
export function recordTakeIn({ exported, ownerOf, holdsAlready }) {
  const taken = new Map();
  return (ref, secret, record) => {
    const value = exported(secret);
    if (!value) return false;
    if (taken.has(ref)) return taken.get(ref) === value;
    const owner = ownerOf(ref);
    if (!owner) return holdsAlready(value, record);
    owner.write(value);
    for (const each of owner.refs) taken.set(each, value);
    return true;
  };
}
