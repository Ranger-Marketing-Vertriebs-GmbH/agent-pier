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
import {
  dropRecords,
  dropUnnamedRecords,
  fetchToOrigin,
  markerRefs,
  moveRecordSets,
  putRecords,
  recordTakeIn,
} from "../ssh/vault-record-set.js";
import { MODEL_KEY_KIND, sameBinding, validRef } from "../ssh/vault-token-wire.js";
import {
  accountSlots,
  connectionSlots,
  credentialName,
  parseCredentialName,
  urlFileReason,
} from "./model-key-slots.js";
import {
  hasKey,
  keyText,
  readSecretFile,
  secretFileUndo,
} from "./provider-connections.js";

// Vault failures that mean "the vault cannot reach this host", not "the key is bad".
const hostReasons = new Map([
  ["tls", "host-tls"],
  ["unreachable", "host-unreachable"],
  ["timeout", "host-unreachable"],
]);
// How long the reach check through one record may take.
const REACH_TIMEOUT_MS = 3000;

// Errors of the vault and its forwarder (vault-fetch.js, ssh-errors.js), by code.
const vaultError = (error) =>
  typeof error?.code === "string" && /^(SSH_)?VAULT_/.test(error.code);

// An exported record's secret, when it is one the store would save as a key.
const exportedKey = (secret) =>
  keyText(secret) && secret && secret === secret.trim() ? secret : null;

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
        file: (id) => path.join(connections.directory, `${id}.json`),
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
      files: () => own().map((account) => sources.account.file(account.id)),
      file: (id) => path.join(accounts.dataDir, "profiles", id, "secret.json"),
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

  removeConnection(id) {
    return this.removeWith("connection", id, () => this.connections.remove(id));
  }

  // Removes a credential through `remove()`, then its records in vault mode. An
  // unreadable key file blocks no removal: its records go with the start's reconciliation.
  async removeWith(type, id, remove) {
    let old = null;
    try {
      old = this.vaultMode ? this.refs(credentialName(type, id)) : null;
    } catch {}
    remove();
    if (old) await this.drop(Object.values(old));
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

  removeAccount(id) {
    return this.removeWith("account", id, () => this.accounts.remove(id));
  }

  // Saves through `write(options)`: with the key's records when the vault takes them.
  async save(type, key, slots, write) {
    const saved =
      key && slots.length && this.takesKeys
        ? await this.withRecords(slots, key, write)
        : write();
    return this.view(saved, type);
  }

  // `save` for a stored credential, then removes the records of a removed, rotated or
  // switched key; none while its marker still names them. A store write that fails puts
  // the key file back as it was just before it (a save running alongside may have
  // changed it since this one began), so its marker names the records it named then.
  async saveAgain(type, id, key, slots, write) {
    const old = this.refs(credentialName(type, id));
    try {
      return await this.save(type, key, slots, (options) => {
        const undo = secretFileUndo(this.sources[type].file(id));
        try {
          return write(options);
        } catch (error) {
          undo();
          throw error;
        }
      });
    } finally {
      await this.dropUnmarked(old);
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
    if (!this.vaultMode) return { moved: 0, left: 0 };
    let unreadable = 0;
    const entries = [];
    for (const [type, source] of Object.entries(this.sources))
      for (const id of source.ids()) {
        try {
          const key = source.secret(id)?.apiKey;
          const slots = source.slots(id);
          if (!key || !slots.length || urlFileReason(slots)) continue;
          entries.push({ type, id, name: credentialName(type, id), key, slots });
        } catch {
          unreadable += 1; // A secret file that cannot be read stays as it is.
        }
      }
    // Each credential with its own records; a vault that stops answering ends the run
    // and the rest stay files.
    const { reason, ...result } = await moveRecordSets(
      entries,
      async (entry) => {
        await this.withRecords(
          entry.slots,
          entry.key,
          (options) => this.commitMove(entry, options),
          { timeoutMs: this.moveTimeoutMs },
        );
        return Boolean(this.refs(entry.name));
      },
      {
        tokens: this.tokens,
        kind: MODEL_KEY_KIND,
        refusal: (kindReason) =>
          `the key vault takes no new provider keys: ${kindReason}`,
        left: unreadable,
      },
    );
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
    // A store that cannot be read throws, so no record is taken for unused.
    const groups = () => {
      const found = [];
      for (const source of Object.values(this.sources))
        for (const file of source.files()) {
          const refs = markerRefs(readSecretFile(file, null));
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
      takeIn: recordTakeIn({
        exported: exportedKey,
        ownerOf: (ref) => {
          const named = credentials().find(({ source, id }) =>
            markerRefs(secretOf(source, id)).includes(ref),
          );
          return named
            ? {
                refs: markerRefs(secretOf(named.source, named.id)),
                write: (key) => named.source.write(named.id, key),
              }
            : null;
        },
        holdsAlready: (key, record) =>
          credentials().some(
            ({ source, id }) =>
              secretOf(source, id)?.apiKey === key &&
              source
                .slots(id)
                .some((slot) => this.originFor(slot.origin) === record?.origin),
          ),
      }),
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
    return found && this.usable(found.ref, found.entry) !== false
      ? { fetchImpl: this.fetchFor(found.ref, found.entry.origin) }
      : null;
  }

  /**
   * The door's lookup: `{ ref, origin, basePaths }`; "missing" when the marker names no
   * ref for the slot, a ref the vault does not hold, or a record the slot may not use;
   * "no-vault" when the vault has not listed its records and does not answer; or null.
   */
  async target(name, slot) {
    const found = this.slotRef(name, slot);
    if (!found) return null;
    const { ref, entry } = found;
    // Not listed yet (the vault did not answer at the start): ask it once for all lookups.
    if (this.usable(ref, entry) === null)
      await (this.listing ??= this.tokens
        .list()
        .catch(() => {})
        .finally(() => (this.listing = null)));
    const usable = this.usable(ref, entry);
    if (usable === null) return "no-vault";
    if (!usable) return "missing";
    return { ref, origin: entry.origin, basePaths: [...entry.basePaths] };
  }

  // The marker's ref (any value) and the slot of `name`, in vault mode with a marker.
  slotRef(name, slot) {
    if (!this.vaultMode) return null;
    const credential = this.credential(name);
    if (!credential) return null;
    const refs = this.refs(name);
    const entry = credential.source.slots(credential.id).find((s) => s.slot === slot);
    return refs && entry ? { ref: refs[slot], entry } : null;
  }

  // Whether the vault's last list shows `ref` as a record the slot `entry` may use: kind
  // "model-key", bound to the slot's origin and placement. A marker naming any other
  // record (an account's marker sits in a folder its sessions may write) is refused, as
  // the vault itself would send that record's secret to its own origin. Null while the
  // vault has not listed its records.
  usable(ref, entry) {
    if (!validRef(ref)) return false;
    const held = this.tokens.holds(ref);
    if (held !== true) return held;
    const record = this.tokens.record(ref);
    return (
      record?.kind === MODEL_KEY_KIND &&
      sameBinding(record, {
        origin: this.originFor(entry.origin),
        placement: entry.placement,
      })
    );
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
    // from the refs the vault last listed, without asking it), an empty marker, or a
    // record a slot may not use.
    const unusable = (entry) =>
      this.usable(secret.vaultRefs?.[entry.slot], entry) === false;
    if (!secret.apiKey && (!this.vaultMode || slots.some(unusable)))
      return {
        ...record,
        // Outside vault mode no launch can use the marker: no key, nothing to launch.
        ...(this.vaultMode
          ? {}
          : { hasSecret: false, ...(account ? {} : { launchable: false }) }),
        keyStorage: "missing",
        keyFileReason: null,
      };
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
  async withRecords(slots, key, write, { timeoutMs = REACH_TIMEOUT_MS } = {}) {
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
      // A store that saved the marker before failing (a new account whose later step
      // threw) keeps its records; any other new record goes.
      if (vaultRefs) await this.dropUnmarked(vaultRefs);
      throw error;
    }
  }

  // Fills `refs` with one record per slot: "held" when the vault's list proves every
  // record, "refused" when the vault leaves the key a file (outside its limits, or while
  // it takes no model keys), "unproven" when its list lacks a record or shows another
  // binding.
  putAll(slots, key, refs) {
    const bindings = slots.map(({ slot, origin, placement }) => [
      slot,
      { kind: MODEL_KEY_KIND, origin: this.originFor(origin), placement },
    ]);
    return putRecords(this.tokens, bindings, key, refs);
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
    return fetchToOrigin(fetchImpl, this.originFor(origin), origin);
  }

  // Removes the refs of `candidates` no marker of any credential names.
  async dropUnmarked(candidates) {
    if (!candidates) return;
    let named;
    try {
      named = this.tokenStore().markers();
    } catch {
      // A store that cannot be read: keep every candidate, the reconciliation decides.
      return;
    }
    await dropUnnamedRecords(this.tokens, named, candidates);
  }

  // Best effort: a record left behind goes with the start's reconciliation.
  drop(refs) {
    return dropRecords(this.tokens, refs);
  }
}
