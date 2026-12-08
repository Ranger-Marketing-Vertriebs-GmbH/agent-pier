import path from "node:path";
import { privateDatabase } from "../../lib/private-database.js";
import { assistantProblem } from "./assistant-validation.js";

const providers = ["duckduckgo", "perplexity", "brave"];
const keyPattern = /^[\x21-\x7e]{1,1024}$/;
// A model key's copy: at least the 8 characters of a model key, surrounding whitespace
// (a pasted line end) trimmed before it is checked.
const copyPattern = /^[\x21-\x7e]{8,1024}$/;
const trimmed = (value) => (typeof value === "string" ? value.trim() : value);

/** The owner's choice of web search provider for agents; keys never leave this class. */
export class WebSearchSettings {
  constructor({ dataDir, connections }) {
    this.connections = connections;
    this.db = privateDatabase(path.join(dataDir, "assistants"), "web-search.sqlite");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, provider TEXT NOT NULL, connection_id TEXT); CREATE TABLE IF NOT EXISTS credentials(id INTEGER PRIMARY KEY CHECK(id=1), brave_key TEXT NOT NULL); INSERT OR IGNORE INTO settings VALUES (1,0,'duckduckgo',NULL);" +
        // The owner's copy of a key the key vault holds, for Perplexity alone: OpenClaw's
        // plugin refuses the loopback model door. The connection keeps its marker.
        "CREATE TABLE IF NOT EXISTS perplexity_copy(id INTEGER PRIMARY KEY CHECK(id=1), connection_id TEXT NOT NULL, key TEXT NOT NULL);",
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
    const ready =
      row.provider === "duckduckgo" || !!this.keyFor(row.provider, row.connection_id);
    const keyNeeded =
      row.provider === "perplexity" &&
      this.inVault(row.connection_id) &&
      !this.perplexityCopy(row.connection_id);
    return {
      revision: row.revision,
      provider: row.provider,
      ...(row.connection_id ? { connectionId: row.connection_id } : {}),
      hasBraveKey: !!this.braveKey(),
      ready,
      ...(keyNeeded ? { perplexityKeyNeeded: true } : {}),
    };
  }
  /** The compiler's view; the only place a key leaves the store. */
  resolve() {
    const row = this.row();
    return this.resolved(row.provider, this.keyFor(row.provider, row.connection_id));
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
  /** What resolve() would return once `input` is saved; validates like save(). */
  preview(input) {
    const { provider, connectionId, braveKey, perplexityKey } = this.validate(input);
    const key =
      provider === "brave"
        ? braveKey === null
          ? undefined
          : (braveKey ?? this.braveKey())
        : (perplexityKey ?? this.keyFor(provider, connectionId));
    return this.resolved(provider, key);
  }
  resolved(provider, key) {
    if (provider !== "duckduckgo" && !key)
      return { provider, requiresPlugin: true, unavailable: true };
    return { provider, ...(key ? { key } : {}), requiresPlugin: true };
  }
  save(input) {
    const { provider, connectionId, braveKey, perplexityKey } = this.validate(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (typeof braveKey === "string")
        this.db
          .prepare(
            "INSERT INTO credentials VALUES(1,?) ON CONFLICT(id) DO UPDATE SET brave_key=excluded.brave_key",
          )
          .run(braveKey);
      if (braveKey === null) this.db.prepare("DELETE FROM credentials WHERE id=1").run();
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
    return this.get();
  }
  close() {
    this.db.close();
  }
}
