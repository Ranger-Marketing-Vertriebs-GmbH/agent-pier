import path from "node:path";
import {
  erasePlaintext,
  settleDatabase,
  withSecureDelete,
} from "../../lib/plaintext-erasure.js";
import { privateDatabase } from "../../lib/private-database.js";
import { GATEWAY_HOLDER } from "../providers/model-access.js";
import { keyStorageOf } from "../ssh/key-storage-view.js";
import { vaultUnreachable } from "../ssh/ssh-errors.js";
import { createFileTokenBackend } from "../ssh/token-backend.js";
import { BRAVE_KIND, validRef } from "../ssh/vault-token-wire.js";
import { assistantProblem } from "./assistant-validation.js";
import { BRAVE_SERVICE, serviceDoor } from "./service-access.js";

const providers = ["duckduckgo", "perplexity", "brave"];
const keyPattern = /^[\x21-\x7e]{1,1024}$/;
// A model key's copy: at least the 8 characters of a model key, surrounding whitespace
// (a pasted line end) trimmed before it is checked.
const copyPattern = /^[\x21-\x7e]{8,1024}$/;
const trimmed = (value) => (typeof value === "string" ? value.trim() : value);

/**
 * The owner's choice of web search provider for agents; keys never leave this class.
 * The Brave key is a row of `credentials` or, when the vault holds it (`tokens`,
 * token-backend.js), a row of `brave_vault_ref` naming the vault record: never both.
 * Agents then reach Brave through the broker's service door (resolve). A plaintext key
 * a change removes goes with secure_delete and a settle (plaintext-erasure.js).
 */
export class WebSearchSettings {
  constructor({
    dataDir,
    connections,
    // Set by the vault's enrollment (server/application/assistants.js).
    tokens = createFileTokenBackend(),
    braveOrigin = "https://api.search.brave.com",
  }) {
    Object.assign(this, { connections, tokens, braveOrigin });
    this.db = privateDatabase(path.join(dataDir, "assistants"), "web-search.sqlite");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, provider TEXT NOT NULL, connection_id TEXT); CREATE TABLE IF NOT EXISTS credentials(id INTEGER PRIMARY KEY CHECK(id=1), brave_key TEXT NOT NULL); INSERT OR IGNORE INTO settings VALUES (1,0,'duckduckgo',NULL);" +
        // The owner's copy of a key the key vault holds, for Perplexity alone: OpenClaw's
        // plugin refuses the loopback model door. The connection keeps its marker.
        "CREATE TABLE IF NOT EXISTS perplexity_copy(id INTEGER PRIMARY KEY CHECK(id=1), connection_id TEXT NOT NULL, key TEXT NOT NULL);" +
        // The Brave key's marker: a table of its own, so older builds keep `credentials`.
        "CREATE TABLE IF NOT EXISTS brave_vault_ref(id INTEGER PRIMARY KEY CHECK(id=1), ref TEXT NOT NULL);",
    );
    this.dropStaleCopy();
  }
  /**
   * Deletes a copy whose connection is gone or whose key is no longer a vault marker
   * (taken back into its file, or the provider changed), so a later move into the
   * vault never brings a stale copy back. Runs at start and before every read.
   */
  dropStaleCopy() {
    const row = this.db
      .prepare("SELECT connection_id FROM perplexity_copy WHERE id=1")
      .get();
    if (!row) return;
    let stale;
    try {
      const record = this.connections?.list().find((c) => c.id === row.connection_id);
      stale =
        record?.providerId !== "openrouter" ||
        !this.connections.secret(row.connection_id)?.vaultRefs;
    } catch {
      // An unreadable store decides nothing; the copy stays until it can be read.
      return;
    }
    if (stale) this.forgetConnection(row.connection_id);
  }
  braveKey() {
    return this.db.prepare("SELECT brave_key FROM credentials WHERE id=1").get()
      ?.brave_key;
  }
  /** Where the vault may send the Brave key: its `X-Subscription-Token` header. */
  braveBinding() {
    return {
      kind: BRAVE_KIND,
      origin: new URL(this.braveOrigin).origin,
      placement: { in: "header", name: "x-subscription-token", prefix: "" },
    };
  }
  /** The vault ref the Brave key is held under, or null. */
  braveMarker() {
    const ref = this.db.prepare("SELECT ref FROM brave_vault_ref WHERE id=1").get()?.ref;
    return validRef(ref) ? ref : null;
  }
  // A marker counts while the vault holds its ref or has not answered yet.
  braveHeld() {
    const ref = this.braveMarker();
    return !!ref && this.tokens.holds(ref) !== false;
  }
  /** The key file of a chosen OpenRouter connection, or undefined. */
  perplexitySecret(connectionId) {
    if (!connectionId) return undefined;
    try {
      const record = this.connections?.list().find((c) => c.id === connectionId);
      if (record?.providerId !== "openrouter") return undefined;
      return this.connections.secret(connectionId) || undefined;
    } catch {
      return undefined;
    }
  }
  /** True when the key vault holds the connection's key (its file is a marker). */
  inVault(connectionId) {
    return !!this.perplexitySecret(connectionId)?.vaultRefs;
  }
  perplexityCopy(connectionId) {
    return this.db
      .prepare("SELECT key FROM perplexity_copy WHERE id=1 AND connection_id=?")
      .get(connectionId)?.key;
  }
  /** A plaintext key file's key; with a marker, the owner's copy for web search. */
  perplexityKey(connectionId) {
    this.dropStaleCopy();
    const secret = this.perplexitySecret(connectionId);
    if (secret?.vaultRefs) return this.perplexityCopy(connectionId);
    return secret?.apiKey || undefined;
  }
  /** Keeps the owner's copy of a vault key; only for the chosen Perplexity connection. */
  setPerplexityKey(connectionId, input) {
    const row = this.row();
    const value = trimmed(input);
    if (
      typeof value !== "string" ||
      !copyPattern.test(value) ||
      row.provider !== "perplexity" ||
      !connectionId ||
      row.connection_id !== connectionId ||
      !this.inVault(connectionId)
    )
      throw assistantProblem("invalid");
    this.db
      .prepare(
        "INSERT INTO perplexity_copy VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET connection_id=excluded.connection_id, key=excluded.key",
      )
      .run(connectionId, value);
  }
  /** Deletes the copy kept for `connectionId` (the connection is gone). */
  forgetConnection(connectionId) {
    this.db
      .prepare("DELETE FROM perplexity_copy WHERE connection_id=?")
      .run(connectionId);
  }
  keyFor(provider, connectionId) {
    if (provider === "brave") return this.braveKey();
    if (provider === "perplexity") return this.perplexityKey(connectionId);
    return undefined;
  }
  row() {
    return this.db.prepare("SELECT * FROM settings WHERE id=1").get();
  }
  get() {
    this.dropStaleCopy();
    const row = this.row();
    const hasBraveKey = !!this.braveKey() || this.braveHeld();
    const ready =
      row.provider === "duckduckgo" ||
      (row.provider === "brave"
        ? hasBraveKey
        : !!this.keyFor(row.provider, row.connection_id));
    const keyNeeded =
      row.provider === "perplexity" &&
      this.inVault(row.connection_id) &&
      !this.perplexityCopy(row.connection_id);
    return {
      revision: row.revision,
      provider: row.provider,
      ...(row.connection_id ? { connectionId: row.connection_id } : {}),
      hasBraveKey,
      ready,
      ...(keyNeeded ? { perplexityKeyNeeded: true } : {}),
      ...this.braveStorage(),
    };
  }
  braveStorage() {
    const { kind, placement } = this.braveBinding();
    const { keyStorage, keyFileReason } = keyStorageOf(this.tokens, {
      kind,
      placement,
      ref: this.braveMarker(),
      secret: this.braveKey() ?? null,
    });
    return { braveKeyStorage: keyStorage, braveKeyFileReason: keyFileReason };
  }
  /**
   * The compiler's view for `holder`; the only place a key leaves the store. A Brave
   * key the vault holds answers the holder's door values (`vault: true`), or
   * `unavailable` while the broker does not listen.
   */
  resolve(holder = GATEWAY_HOLDER) {
    const row = this.row();
    if (row.provider === "brave") return this.braveResolved(holder);
    return this.resolved(row.provider, this.keyFor(row.provider, row.connection_id));
  }
  braveResolved(holder) {
    const provider = "brave";
    const key = this.braveKey();
    if (key || !this.braveHeld()) return this.resolved(provider, key);
    // A door that cannot be issued is an absent door: unavailable.
    const door = serviceDoor(this.connections?.serviceAccess, holder);
    if (!door) return { provider, vault: true, requiresPlugin: true, unavailable: true };
    return {
      provider,
      key: door.token,
      baseUrl: door.url(BRAVE_SERVICE),
      vault: true,
      requiresPlugin: true,
    };
  }
  validate(input) {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some(
        (k) =>
          !["revision", "provider", "connectionId", "braveKey", "perplexityKey"].includes(
            k,
          ),
      )
    )
      throw assistantProblem("invalid");
    const { provider, connectionId, braveKey } = input;
    const perplexityKey = trimmed(input.perplexityKey);
    if (
      !providers.includes(provider) ||
      !Number.isInteger(input.revision) ||
      (connectionId !== undefined &&
        (typeof connectionId !== "string" ||
          !connectionId ||
          connectionId.length > 128)) ||
      (braveKey !== undefined &&
        braveKey !== null &&
        (typeof braveKey !== "string" || !keyPattern.test(braveKey))) ||
      // A copy only for a chosen connection whose key the vault holds.
      (perplexityKey !== undefined &&
        (provider !== "perplexity" ||
          typeof perplexityKey !== "string" ||
          !copyPattern.test(perplexityKey) ||
          !this.inVault(connectionId)))
    )
      throw assistantProblem("invalid");
    if (input.revision !== this.row().revision) throw assistantProblem("conflict", 409);
    return { provider, connectionId, braveKey, perplexityKey };
  }
  /**
   * What resolve(holder) would return once `input` is saved; validates like save(). A
   * typed Brave key previews as a file key.
   */
  preview(input, holder = GATEWAY_HOLDER) {
    const { provider, connectionId, braveKey, perplexityKey } = this.validate(input);
    if (provider === "brave")
      return braveKey === undefined
        ? this.braveResolved(holder)
        : this.resolved(provider, braveKey ?? undefined);
    return this.resolved(provider, perplexityKey ?? this.keyFor(provider, connectionId));
  }
  resolved(provider, key) {
    if (provider !== "duckduckgo" && !key)
      return { provider, requiresPlugin: true, unavailable: true };
    return { provider, ...(key ? { key } : {}), requiresPlugin: true };
  }
  /** Saves `input`; with `vaultRef` (withBraveKey) the new key's marker instead. */
  save(input, { vaultRef = null } = {}) {
    const { provider, connectionId, braveKey, perplexityKey } = this.validate(input);
    if (vaultRef !== null && !validRef(vaultRef)) throw assistantProblem("invalid");
    erasePlaintext(this.db, (erased) =>
      this.writeSettings(input, { provider, connectionId, perplexityKey }, () => {
        if (braveKey !== undefined && this.forgetBraveKey()) erased();
        if (typeof braveKey === "string" && vaultRef)
          this.db.prepare("INSERT INTO brave_vault_ref VALUES(1,?)").run(vaultRef);
        else if (typeof braveKey === "string")
          this.db.prepare("INSERT INTO credentials VALUES(1,?)").run(braveKey);
      }),
    );
    return this.get();
  }
  // Deletes the plaintext Brave key and its marker; true when a key was deleted.
  forgetBraveKey() {
    const had = !!this.db.prepare("SELECT 1 FROM credentials WHERE brave_key<>''").get();
    this.db.prepare("DELETE FROM credentials WHERE id=1").run();
    this.db.prepare("DELETE FROM brave_vault_ref WHERE id=1").run();
    return had;
  }
  writeSettings(input, { provider, connectionId, perplexityKey }, writeKey) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      writeKey();
      const changed = this.db
        .prepare(
          "UPDATE settings SET revision=revision+1,provider=?,connection_id=? WHERE id=1 AND revision=?",
        )
        .run(
          provider,
          provider === "perplexity" ? (connectionId ?? null) : null,
          input.revision,
        );
      if (!changed.changes) throw assistantProblem("conflict", 409);
      // A copy belongs to the chosen connection; another choice drops it.
      this.db
        .prepare("DELETE FROM perplexity_copy WHERE connection_id IS NOT ?")
        .run(provider === "perplexity" ? (connectionId ?? null) : null);
      if (perplexityKey !== undefined) this.setPerplexityKey(connectionId, perplexityKey);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  /**
   * Runs a save (`write(vaultRef)`) with a new Brave key put into the token backend
   * first: `vaultRef` is its ref, or null to keep it plaintext (file mode, a file
   * reason, outside the vault's limits). Invalid input, and a vault that does not answer
   * or answers no ref (503), reject before anything is written. A ref the stored marker
   * does not name afterwards is removed, best effort: the new one after a write that
   * failed before storing it, the old one once the marker moved away from it.
   */
  async withBraveKey(input, write) {
    const { braveKey } = this.validate(input);
    const old = this.braveMarker();
    const vaultRef =
      typeof braveKey === "string"
        ? await this.tokens.put(this.braveBinding(), braveKey)
        : null;
    if (vaultRef !== null && !validRef(vaultRef)) throw vaultUnreachable();
    try {
      return await write(vaultRef);
    } catch (error) {
      if (vaultRef && this.braveMarker() !== vaultRef) await this.dropRef(vaultRef);
      throw error;
    } finally {
      if (old && this.braveMarker() !== old) await this.dropRef(old);
    }
  }
  async dropRef(ref) {
    try {
      await this.tokens.remove(ref);
    } catch {
      // The reconciliation removes records nothing names.
    }
  }
  /** The adapter of the move to the vault and the reconciliation (token-backend.js). */
  tokenStore() {
    const db = this.db;
    const { kind, origin, placement } = this.braveBinding();
    const transaction = (operation) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = operation();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    };
    return {
      kind,
      markers: () => {
        const ref = this.braveMarker();
        return ref ? [ref] : [];
      },
      plaintext: () => {
        const secret = this.braveKey();
        return secret ? [{ id: "brave", origin, placement, secret }] : [];
      },
      // With secure_delete, so the page keeps no copy of the removed key.
      commit: (id, ref, secret) => {
        if (id !== "brave" || !validRef(ref) || typeof secret !== "string" || !secret)
          return false;
        return withSecureDelete(db, () =>
          transaction(() => {
            if (
              db.prepare("DELETE FROM credentials WHERE id=1 AND brave_key=?").run(secret)
                .changes !== 1
            )
              return false;
            db.prepare("DELETE FROM brave_vault_ref WHERE id=1").run();
            db.prepare("INSERT INTO brave_vault_ref VALUES(1,?)").run(ref);
            return true;
          }),
        );
      },
      // The WAL and free pages may still hold what the commits removed.
      settle: () => settleDatabase(db),
      takeIn: (ref, secret) => {
        if (!validRef(ref)) return false;
        return transaction(() => {
          if (!db.prepare("DELETE FROM brave_vault_ref WHERE ref=?").run(ref).changes)
            return false;
          // A plaintext key beside the marker was written later (by an older build):
          // it stays, and the exported key is done with.
          db.prepare("INSERT OR IGNORE INTO credentials VALUES(1,?)").run(secret);
          return true;
        });
      },
    };
  }
  close() {
    this.db.close();
  }
}
