// A provider connection's API key in the key vault: one record of kind "model-key" per
// slot of the connection (connectionSlots: one per upstream origin), and a marker
// `{ vaultRefs: { <slot>: <ref> } }` in provider-connection-secrets/<id>.json instead of
// the key. An older release reads the marker as "no key".
//
// Saving a key puts every record, proves through the vault's list that it holds them
// with their kind and binding, and reaches each upstream through its record (a GET on
// the model-list path; any HTTP status counts) before the store writes the marker. A
// key the vault refuses, an endpoint on plain HTTP or a host the vault cannot reach
// keeps the key a file with that reason beside it. Rotation writes the new records,
// switches the marker, then removes the old records. In file mode, or while new model
// keys stay files (`fileReasonFor("model-key")`), every call is the store's as before.
//
// A managed account's own catalog-provider key (OpenRouter, Z.ai: `accountSlots`) lives
// the same way, its marker in profiles/<id>/secret.json. Vendor keys (Anthropic on
// Claude, OpenAI on Codex and OpenCode) are not the vault's: their saves go to the
// account store untouched, and nothing here reads their files.
//
// Credentials are named `c-<id>` (connections) and `a-<id>` (accounts).
import fs from "node:fs";
import path from "node:path";
import { readJSON } from "../../lib/storage.js";
import { MODEL_KEY_KIND, sameBinding, validRef } from "../ssh/vault-token-wire.js";
import {
  accountSlots,
  connectionSlots,
  credentialName,
  parseCredentialName,
  urlFileReason,
} from "./model-key-slots.js";
import { hasKey } from "./provider-connections.js";

// Vault failures that mean "the vault cannot reach this host", not "the key is bad".
const hostReasons = new Map([
  ["tls", "host-tls"],
  ["unreachable", "host-unreachable"],
  ["timeout", "host-unreachable"],
]);
// How long the reach check through one record may take, and how many credentials the
// start's move handles at once.
const REACH_TIMEOUT_MS = 3000;
const MOVE_CONCURRENCY = 4;

// Errors of the vault and its forwarder (vault-fetch.js, ssh-errors.js), by code.
const vaultError = (error) =>
  typeof error?.code === "string" && /^(SSH_)?VAULT_/.test(error.code);

const vaultFailure = (error) =>
  error?.code === "SSH_VAULT_UNREACHABLE"
    ? "the key vault is not reachable"
    : `the key vault could not be asked (${error?.code || "error"})`;

// The valid refs a secret file's marker names.
function markerRefs(saved) {
  const refs = saved?.vaultRefs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return [];
  return Object.values(refs).filter(validRef);
}

// An exported record's secret, when it is one the store would save as a key.
const exportedKey = (secret) =>
  typeof secret === "string" &&
  secret.length > 0 &&
  secret.length <= 16384 &&
  secret === secret.trim() &&
  !/[\x00-\x1f\x7f]|[^\x00-\xff]/.test(secret)
    ? secret
    : null;

const none = (record) => ({ ...record, keyStorage: null, keyFileReason: null });

export class ModelKeyVault {
  constructor({
    connections,
    accounts = null,
    tokens = null,
    originFor = (origin) => origin,
    log = console,
    moveTimeoutMs = REACH_TIMEOUT_MS,
    fetchSeam = null,
  }) {
    this.connections = connections;
    this.accounts = accounts;
    this.tokens = tokens;
    // Maps a logical origin to the origin stored in its record (identity in production).
    this.originFor = originFor;
    this.log = log;
    this.moveTimeoutMs = moveTimeoutMs;
    // `(ref) => fetchImpl` in place of the backend's vault fetch (tests).
    this.fetchSeam = fetchSeam;
  }

  get vaultMode() {
    return this.tokens?.mode === "vault";
  }

  // New model keys go into the vault: vault mode, and the vault takes the kind.
  get takesKeys() {
    return this.vaultMode && !this.tokens.fileReasonFor(MODEL_KEY_KIND);
  }

  // The marker sources by credential type: each lists its secret files and reads a
  // credential's secret file and its slots. Accounts count only with a catalog-provider
  // key of their own.
  get sources() {
    const connections = this.connections;
    const sources = {
      connection: {
        files: () =>
          fs
            .readdirSync(connections.directory)
            .filter((file) => file.endsWith(".json"))
            .map((file) => path.join(connections.directory, file)),
        ids: () => connections.records.map((record) => record.id),
        secret: (id) => connections.secret(id),
        write: (id, key, options) => connections.writeSecret(id, key, options),
        slots: (id) => connectionSlots(connections.records.find((r) => r.id === id)),
      },
    };
    const accounts = this.accounts;
    if (!accounts) return sources;
    const own = () => accounts.accounts.filter((account) => accountSlots(account).length);
    const find = (id) => own().find((account) => account.id === id);
    sources.account = {
      files: () =>
        own().map((account) =>
          path.join(accounts.dataDir, "profiles", account.id, "secret.json"),
        ),
      ids: () => own().map((account) => account.id),
      secret: (id) => (find(id) ? accounts.secret(find(id)) : null),
      write: (id, key, options) => accounts.writeSecret(id, key, options),
      slots: (id) => accountSlots(find(id)),
    };
    return sources;
  }

  async createConnection(input = {}) {
    const store = this.connections;
    if (!this.vaultMode) return this.view(store.create(input), "connection");
    // Refused input costs no record.
    const { key, providerId, endpoint } = store.input(input);
    return this.save("connection", key, connectionSlots({ providerId, endpoint }), (o) =>
      store.create(input, o),
    );
  }

  async updateConnection(id, input = {}) {
    const store = this.connections;
    if (!this.vaultMode) return this.view(store.update(id, input), "connection");
    const { key, providerId, endpoint } = store.updateInput(input, id);
    const slots = connectionSlots({ providerId, endpoint });
    return this.saveAgain("connection", id, key, slots, (o) =>
      store.update(id, input, o),
    );
  }

  async removeConnection(id) {
    const old = this.removedRefs(credentialName("connection", id));
    this.connections.remove(id);
    if (old) await this.drop(Object.values(old));
  }

  // The refs a credential being removed leaves behind, in vault mode. An unreadable key
  // file blocks no removal: its records go with the start's reconciliation.
  removedRefs(name) {
    try {
      return this.vaultMode ? this.refs(name) : null;
    } catch {
      return null;
    }
  }

  // An account's key goes into the vault only when it is the account's own
  // catalog-provider key; every other account is the store's as before.
  async createAccount(input = {}) {
    const store = this.accounts;
    if (!this.vaultMode) return this.view(store.create(input), "account");
    const { key, account } = store.input(input);
    return this.save("account", key, accountSlots(account), (o) =>
      store.create(input, o),
    );
  }

  async updateAccount(id, input = {}) {
    const store = this.accounts;
    const update = (options) => store.update(id, input, options);
    if (!this.vaultMode) return this.view(update(), "account");
    const { key, account } = store.input(input, id);
    const slots = accountSlots(account);
    // Neither before nor after a key of the vault's.
    if (!slots.length && !accountSlots(store.find(id)).length)
      return this.view(update(), "account");
    return this.saveAgain("account", id, key, slots, update);
  }

  async removeAccount(id) {
    const old = this.removedRefs(credentialName("account", id));
    this.accounts.remove(id);
    if (old) await this.drop(Object.values(old));
  }

  // Saves through `write(options)`: with the key's records when the vault takes them.
  async save(type, key, slots, write, name = null) {
    const saved =
      key && slots.length && this.takesKeys
        ? await this.withRecords(slots, key, write, { name })
        : write();
    return this.view(saved, type);
  }

  // `save` for a stored credential, then removes the records of a removed, rotated or
  // switched key; none while its marker still names them.
  async saveAgain(type, id, key, slots, write) {
    const name = credentialName(type, id);
    const old = this.refs(name);
    try {
      return await this.save(type, key, slots, write, name);
    } finally {
      await this.dropUnnamed(name, old);
    }
  }

  /**
   * Moves every key the stores still hold as plaintext into the vault, each credential
   * as a save does (its own records, proof, reach check, marker), up to 4 at once. An
   * endpoint on plain HTTP stays a file without counting; a host the vault cannot
   * reach, or whose reach check takes longer than 3 s, keeps its key a file with that
   * reason and is tried again at the next start. A secret file that cannot be read
   * stays. Nothing is tried while new model keys stay files, and nothing more once the
   * vault does not answer. Vault mode only; never throws. Resolves with
   * `{ moved, left }`; one log line, without a name or key, counts the keys left.
   */
  async moveAll() {
    const result = { moved: 0, left: 0 };
    if (!this.vaultMode) return result;
    const entries = [];
    for (const [type, source] of Object.entries(this.sources))
      for (const id of source.ids()) {
        try {
          const key = source.secret(id)?.apiKey;
          const slots = source.slots(id);
          if (!key || !slots.length || urlFileReason(slots)) continue;
          entries.push({ type, id, name: credentialName(type, id), key, slots });
        } catch {
          // A secret file that cannot be read stays as it is.
          result.left += 1;
        }
      }
    let reason = null;
    if (entries.length)
      try {
        await this.tokens.probe();
        const kindReason = this.tokens.fileReasonFor(MODEL_KEY_KIND);
        if (kindReason)
          reason = `the key vault takes no new provider keys: ${kindReason}`;
      } catch (error) {
        reason = vaultFailure(error);
      }
    // Up to MOVE_CONCURRENCY credentials at once, each with its own records; a vault
    // that stops answering ends the run and the rest stay files.
    let next = 0;
    const work = async () => {
      while (next < entries.length && !reason) {
        const entry = entries[next++];
        try {
          await this.withRecords(
            entry.slots,
            entry.key,
            (options) => this.commitMove(entry, options),
            { name: entry.name, timeoutMs: this.moveTimeoutMs },
          );
          if (this.refs(entry.name)) result.moved += 1;
          else result.left += 1;
        } catch (error) {
          result.left += 1;
          if (error?.code === "SSH_VAULT_UNREACHABLE") reason ??= vaultFailure(error);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(MOVE_CONCURRENCY, entries.length) }, work),
    );
    result.left += entries.length - next;
    if (result.left)
      this.log.warn(
        `${result.left} provider ${result.left === 1 ? "key stays" : "keys stay"} plaintext (${
          reason ??
          "refused by the key vault, its host not reachable through the vault, or its file unreadable"
        }).`,
      );
    return result;
  }

  // The move's write: the marker, or the key again with the reason it stays a file;
  // only while the store still holds exactly the key the records carry.
  commitMove({ type, id, key }, options) {
    const source = this.sources[type];
    if (!source.ids().includes(id) || source.secret(id)?.apiKey !== key)
      throw Object.assign(new Error("The provider key changed during the move"), {
        code: "MODEL_KEY_CHANGED",
      });
    source.write(id, key, options);
    return { id };
  }

  /**
   * The adapter of the start's reconciliation, status counts and take-in
   * (token-backend.js), with the refs grouped per credential. There is no `commit`: the
   * move is `moveAll`. `takeIn` writes the key of a marker's record back as
   * `{ apiKey }` and then answers true for every other ref of that marker carrying the
   * same key, for the rest of this adapter's life. A record no marker names whose key a
   * credential holds as plaintext already for its origin (a take-in that ended midway)
   * is taken in as well, so its export file goes.
   */
  tokenStore() {
    const taken = new Map();
    // A store that cannot be read throws, so no record is taken for unused.
    const groups = () => {
      const found = [];
      for (const source of Object.values(this.sources))
        for (const file of source.files()) {
          const refs = markerRefs(readJSON(file, null));
          if (refs.length) found.push(refs);
        }
      return found;
    };
    // A secret file that cannot be read holds nothing here.
    const secretOf = (source, id) => {
      try {
        return source.secret(id);
      } catch {
        return null;
      }
    };
    const credentials = () =>
      Object.entries(this.sources).flatMap(([type, source]) =>
        source.ids().map((id) => ({ type, id, source })),
      );
    return {
      kind: MODEL_KEY_KIND,
      markers: () => groups().flat(),
      markerGroups: groups,
      // One entry per credential, so the counts count credentials; one on plain HTTP is
      // left out, as no start moves it.
      plaintext: () =>
        credentials().flatMap(({ type, id, source }) => {
          const secret = secretOf(source, id)?.apiKey;
          const slots = source.slots(id);
          if (!secret || !slots.length || urlFileReason(slots)) return [];
          const [{ origin, placement }] = slots;
          return [{ id: credentialName(type, id), origin, placement, secret }];
        }),
      settle: () => {},
      takeIn: (ref, secret, record) => {
        const key = exportedKey(secret);
        if (!key) return false;
        if (taken.has(ref)) return taken.get(ref) === key;
        const named = credentials().find(({ source, id }) =>
          markerRefs(secretOf(source, id)).includes(ref),
        );
        if (!named)
          return credentials().some(
            ({ source, id }) =>
              secretOf(source, id)?.apiKey === key &&
              source
                .slots(id)
                .some((slot) => this.originFor(slot.origin) === record?.origin),
          );
        const refs = markerRefs(secretOf(named.source, named.id));
        named.source.write(named.id, key);
        for (const each of refs) taken.set(each, key);
        return true;
      },
    };
  }

  // The source and id of a credential name, or null.
  credential(name) {
    const parsed = parseCredentialName(name);
    const source = parsed && this.sources[parsed.type];
    return source ? { source, id: parsed.id } : null;
  }

  /** The credential's refs by slot, or null when its key is no marker. */
  refs(name) {
    const credential = this.credential(name);
    const refs = credential?.source.secret(credential.id)?.vaultRefs;
    return refs && typeof refs === "object" && !Array.isArray(refs) ? refs : null;
  }

  /**
   * `{ fetchImpl }` for requests to the slot's upstream with the credential's key, or
   * null (file mode, no marker, or no such slot).
   */
  access(name, slot) {
    const found = this.slotRef(name, slot);
    return found ? { fetchImpl: this.fetchFor(found.ref, found.entry.origin) } : null;
  }

  /**
   * The door's lookup: `{ ref, origin, basePaths }`, "missing" when the marker names a
   * ref the vault does not hold, or null.
   */
  target(name, slot) {
    const found = this.slotRef(name, slot);
    if (!found) return null;
    if (this.tokens.holds(found.ref) === false) return "missing";
    const { ref, entry } = found;
    return { ref, origin: entry.origin, basePaths: [...entry.basePaths] };
  }

  // The marker's ref and the slot of `name`, in vault mode.
  slotRef(name, slot) {
    if (!this.vaultMode) return null;
    const credential = this.credential(name);
    if (!credential) return null;
    const ref = this.refs(name)?.[slot];
    const entry = credential.source.slots(credential.id).find((s) => s.slot === slot);
    return validRef(ref) && entry ? { ref, entry } : null;
  }

  /** The public record as the API shows it: where its key lives, and why a file. */
  view(record, type = "connection") {
    // A record the store's view hook (model-vault-wiring.js) already showed.
    if (Object.hasOwn(record, "keyStorage")) return record;
    const account = type === "account";
    const slots = account ? accountSlots(record) : connectionSlots(record);
    // Vendor keys, local and connection-backed accounts have no storage line.
    if (account && !slots.length) return none(record);
    let secret;
    try {
      secret = account
        ? this.accounts.secret(record)
        : this.connections.secret(record.id);
    } catch (error) {
      // An account's unreadable key file shows no line; the account list still loads.
      if (!account) throw error;
      return none(record);
    }
    if (!hasKey(secret)) return none(record);
    // The key must be entered again: a marker outside vault mode (a vault-mode backup
    // restored, the vault removed without an export), or a ref the vault does not hold
    // (restored onto another vault, removed behind the server's back; `holds` answers
    // from the refs the vault last listed, without asking it).
    const held = (ref) => this.tokens.holds(ref) !== false;
    if (this.vaultMode ? !markerRefs(secret).every(held) : !secret.apiKey)
      return { ...record, keyStorage: "missing", keyFileReason: null };
    if (!this.vaultMode) return none(record);
    if (secret.vaultRefs) return { ...record, keyStorage: "vault", keyFileReason: null };
    return {
      ...record,
      keyStorage: "file",
      keyFileReason:
        secret.fileReason ??
        urlFileReason(slots) ??
        this.tokens.fileReasonFor(MODEL_KEY_KIND) ??
        null,
    };
  }

  // Puts the records of `key` for `slots`, proves and reaches them, then lets `write`
  // save the marker, or the key with the reason it stays a file: an endpoint on plain
  // HTTP (`plain-http`, decided before any put), a key the vault refuses
  // (`outside-limits`, unless the vault takes no model keys at all, which `view` names),
  // or a host the vault cannot reach. Records no marker names after a failure are
  // removed again.
  async withRecords(
    slots,
    key,
    write,
    { name = null, timeoutMs = REACH_TIMEOUT_MS } = {},
  ) {
    const plain = urlFileReason(slots);
    if (plain || !slots.length) return write({ fileReason: plain });
    const refs = {};
    let fileReason = null;
    let reached = false;
    try {
      const put = await this.putAll(slots, key, refs);
      if (put === "held") {
        const reach = await this.reach(slots, refs, timeoutMs);
        if (reach.reason) {
          fileReason = reach.reason;
          this.log.warn(
            `A provider key stays a file: the key vault cannot reach its host (${reach.reason}).`,
          );
        } else reached = reach.reached;
      } else if (put === "unproven")
        this.log.warn(
          "A provider key stays a file: the key vault's list did not prove its records.",
        );
      else if (put === "refused" && !this.tokens.fileReasonFor(MODEL_KEY_KIND))
        fileReason = "outside-limits";
    } catch (error) {
      await this.drop(Object.values(refs));
      throw error;
    }
    const vaultRefs = reached ? refs : null;
    if (!vaultRefs) await this.drop(Object.values(refs));
    try {
      return write({ vaultRefs, fileReason });
    } catch (error) {
      if (vaultRefs) await this.dropUnnamed(name, vaultRefs);
      throw error;
    }
  }

  // Fills `refs` with one record per slot: "held" when the vault's list proves every
  // record, "refused" when the vault leaves the key a file (outside its limits, or while
  // it takes no model keys), "unproven" when its list lacks a record or shows another
  // binding.
  async putAll(slots, key, refs) {
    for (const { slot, origin, placement } of slots) {
      const ref = await this.tokens.put(
        { kind: MODEL_KEY_KIND, origin: this.originFor(origin), placement },
        key,
      );
      if (!ref) return "refused";
      refs[slot] = ref;
    }
    const listed = new Map((await this.tokens.list()).map((r) => [r.ref, r]));
    const held = slots.every(({ slot, origin, placement }) => {
      const record = listed.get(refs[slot]);
      return (
        record?.kind === MODEL_KEY_KIND &&
        sameBinding(record, { origin: this.originFor(origin), placement })
      );
    });
    return held ? "held" : "unproven";
  }

  // One GET on each slot's model-list path through its record; any HTTP status counts
  // as reachable. Resolves with `{ reached, reason }`: `reason` names the first slot the
  // vault cannot reach (`host-tls`, `host-unreachable`); any other vault failure leaves
  // the key unproven, a file without a reason, as a list that lacks a record does (one
  // log line names the code). A vault that does not answer, and any error that is not
  // the vault's, rejects.
  async reach(slots, refs, timeoutMs) {
    for (const { slot, origin, reachPath } of slots) {
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const response = await this.fetchFor(refs[slot], origin)(
          `${origin}${reachPath}`,
          { method: "GET", signal },
        );
        await response.body?.cancel().catch(() => {});
      } catch (error) {
        if (error?.code === "SSH_VAULT_UNREACHABLE") throw error;
        if (signal.aborted) return { reached: false, reason: "host-unreachable" };
        if (error?.code === "VAULT_FORWARD_FAILED" && hostReasons.has(error.reason))
          return { reached: false, reason: hostReasons.get(error.reason) };
        // Any other vault failure leaves the key unproven; anything else is a fault.
        if (!vaultError(error)) throw error;
        this.log.warn(
          `A provider key stays a file: its reach check failed (${error.code}${
            error.code === "VAULT_FORWARD_FAILED" ? ` ${error.reason}` : ""
          }).`,
        );
        return { reached: false, reason: null };
      }
    }
    return { reached: true, reason: null };
  }

  // The vault's fetch for `ref`, sending requests for the logical `origin` to the
  // origin its record is bound to.
  fetchFor(ref, origin) {
    const fetchImpl = this.fetchSeam
      ? this.fetchSeam(ref)
      : this.tokens.access(ref).fetchImpl;
    const target = this.originFor(origin);
    if (target === origin) return fetchImpl;
    return (input, init) => {
      const url = new URL(input?.url ?? String(input));
      return fetchImpl(`${target}${url.pathname}${url.search}`, init);
    };
  }

  // Removes the refs of `candidates` the credential's marker does not name (all of them
  // for a credential that was never saved).
  async dropUnnamed(name, candidates) {
    if (!candidates) return;
    let named = {};
    try {
      named = (name && this.refs(name)) || {};
    } catch {
      // An unreadable marker: keep every candidate, the reconciliation decides.
      return;
    }
    const keep = new Set(Object.values(named));
    await this.drop(Object.values(candidates).filter((ref) => !keep.has(ref)));
  }

  // Best effort: a record left behind goes with the start's reconciliation.
  async drop(refs) {
    for (const ref of refs)
      if (validRef(ref)) await this.tokens.remove(ref).catch(() => {});
  }
}
