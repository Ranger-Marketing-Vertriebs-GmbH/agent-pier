import path from "node:path";
import {
  erasePlaintext,
  settleDatabase,
  withSecureDelete,
} from "../../lib/plaintext-erasure.js";
import { privateDatabase } from "../../lib/private-database.js";
import { assistantProblem } from "../assistants/assistant-validation.js";
import { keyStorageOf } from "../ssh/key-storage-view.js";
import { vaultUnreachable } from "../ssh/ssh-errors.js";
import { DEEPGRAM_KIND, validRef } from "../ssh/vault-token-wire.js";
import { VoiceConnections } from "./voice-connections.js";

const inputKeys = [
  "apiKey",
  "removeApiKey",
  "model",
  "language",
  "dictationSend",
  "revision",
];
const transaction = (db, write) => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

/**
 * The Deepgram connection (dictation, voice notes) and the voice that reads replies.
 * The Deepgram key is a row of `credentials` or, when the vault holds it (`tokens`,
 * token-backend.js, shared with the voice), a row of `deepgram_vault_ref` naming the
 * vault record: never both. The marker has a table of its own, so an older build keeps
 * inserting into `credentials` in its shape. A plaintext key a change removes goes with
 * secure_delete and a settle (plaintext-erasure.js).
 */
export class SpeechConnections {
  constructor({
    dataDir,
    tokens,
    voiceEndpoints,
    deepgramOrigin = "https://api.deepgram.com",
  }) {
    this.deepgramOrigin = deepgramOrigin;
    this.db = privateDatabase(path.join(dataDir, "speech"), "connections.sqlite");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, model TEXT NOT NULL, language TEXT NOT NULL); CREATE TABLE IF NOT EXISTS credentials(id INTEGER PRIMARY KEY CHECK(id=1), api_key TEXT NOT NULL); INSERT OR IGNORE INTO settings(id,revision,model,language) VALUES (1,0,'nova-3','auto'); CREATE TABLE IF NOT EXISTS key_state(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL); INSERT OR IGNORE INTO key_state VALUES (1,0);",
    );
    // Whether a finished dictation sends its message right away (dictation-service.js).
    // A table of its own keeps `settings` in the shape older builds still insert into.
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS dictation(id INTEGER PRIMARY KEY CHECK(id=1), send INTEGER NOT NULL); INSERT OR IGNORE INTO dictation VALUES (1,0); CREATE TABLE IF NOT EXISTS deepgram_vault_ref(id INTEGER PRIMARY KEY CHECK(id=1), ref TEXT NOT NULL);",
    );
    this.leases = 0;
    // The voice that reads replies aloud (talk mode), with its own keys.
    this.voice = new VoiceConnections(this.db, { tokens, endpoints: voiceEndpoints });
  }
  /** The token backend, the voice's (set by the vault's enrollment). */
  get tokens() {
    return this.voice.tokens;
  }
  /** Where the vault may send the Deepgram key: `Authorization: Token <key>`. */
  deepgramBinding() {
    return {
      kind: DEEPGRAM_KIND,
      origin: new URL(this.deepgramOrigin).origin,
      placement: { in: "header", name: "authorization", prefix: "Token " },
    };
  }
  /** The vault ref the Deepgram key is held under, or null. */
  marker() {
    const ref = this.db
      .prepare("SELECT ref FROM deepgram_vault_ref WHERE id=1")
      .get()?.ref;
    return validRef(ref) ? ref : null;
  }
  plaintextKey() {
    return (
      this.db.prepare("SELECT api_key FROM credentials WHERE id=1").get()?.api_key ?? null
    );
  }
  // A marker counts while the vault holds its ref or has not answered yet.
  held(ref) {
    return !!ref && this.tokens.holds(ref) !== false;
  }
  get() {
    const { revision, model, language } = this.db
      .prepare("SELECT * FROM settings WHERE id=1")
      .get();
    const { send } = this.db.prepare("SELECT send FROM dictation WHERE id=1").get();
    const ref = this.marker();
    const { kind, placement } = this.deepgramBinding();
    return {
      id: "deepgram",
      provider: "deepgram",
      revision,
      model,
      language,
      dictationSend: send === 1,
      hasSecret:
        !!this.db.prepare("SELECT 1 FROM credentials WHERE id=1").get() || this.held(ref),
      ...keyStorageOf(this.tokens, { kind, placement, ref, secret: this.plaintextKey() }),
    };
  }
  /** Validates a save of `input` and throws what `save` throws; the values to write. */
  check(input) {
    if (this.leases) throw assistantProblem("active", 409);
    const current = this.get();
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some((k) => !inputKeys.includes(k))
    )
      throw assistantProblem("invalid");
    if (input.revision !== current.revision) throw assistantProblem("conflict", 409);
    const { apiKey, removeApiKey } = input,
      model = input.model ?? current.model,
      language = input.language ?? current.language,
      dictationSend = input.dictationSend ?? current.dictationSend;
    if (
      !/^[a-zA-Z0-9._-]{1,64}$/.test(model) ||
      !/^(auto|[a-z]{2}(?:-[A-Z]{2})?)$/.test(language) ||
      (apiKey !== undefined &&
        (typeof apiKey !== "string" ||
          !apiKey.length ||
          apiKey.length > 1024 ||
          /[^\x21-\x7e]/.test(apiKey))) ||
      (removeApiKey !== undefined && typeof removeApiKey !== "boolean") ||
      typeof dictationSend !== "boolean" ||
      (removeApiKey && apiKey)
    )
      throw assistantProblem("invalid");
    return { apiKey, removeApiKey, model, language, dictationSend };
  }
  /** Saves `input`; with `vaultRef` (withKey) the new key's marker instead of the key. */
  save(input, { vaultRef = null } = {}) {
    const { apiKey, removeApiKey, model, language, dictationSend } = this.check(input);
    if (vaultRef !== null && !validRef(vaultRef)) throw assistantProblem("invalid");
    erasePlaintext(this.db, (erased) =>
      transaction(this.db, () => {
        if ((apiKey || removeApiKey) && this.forget()) erased();
        if (apiKey && vaultRef)
          this.db.prepare("INSERT INTO deepgram_vault_ref VALUES(1,?)").run(vaultRef);
        else if (apiKey)
          this.db.prepare("INSERT INTO credentials VALUES(1,?)").run(apiKey);
        // Counts key changes, so a changed key is told without reading the key.
        if (apiKey || removeApiKey)
          this.db.prepare("UPDATE key_state SET revision=revision+1 WHERE id=1").run();
        const changed = this.db
          .prepare(
            "UPDATE settings SET revision=revision+1,model=?,language=? WHERE id=1 AND revision=?",
          )
          .run(model, language, input.revision);
        this.db
          .prepare("UPDATE dictation SET send=? WHERE id=1")
          .run(dictationSend ? 1 : 0);
        if (!changed.changes) throw assistantProblem("conflict", 409);
      }),
    );
    return this.get();
  }
  // Deletes the plaintext key and the marker; true when a key was deleted.
  forget() {
    const had = !!this.db.prepare("SELECT 1 FROM credentials WHERE api_key<>''").get();
    this.db.prepare("DELETE FROM credentials WHERE id=1").run();
    this.db.prepare("DELETE FROM deepgram_vault_ref WHERE id=1").run();
    return had;
  }
  /**
   * Runs a save (`write(vaultRef)`) with a new `input.apiKey` put into the token
   * backend first: `vaultRef` is its ref, or null to keep it plaintext (file mode, a
   * file reason, outside the vault's limits). Invalid input, and a vault that does not
   * answer or answers no ref (503), reject before anything is written. A ref the stored
   * marker does not name afterwards is removed, best effort: the new one after a write
   * that failed before storing it, the old one once the marker moved away from it.
   */
  async withKey(input, write) {
    const { apiKey } = this.check(input);
    const old = this.marker();
    const vaultRef = apiKey
      ? await this.tokens.put(this.deepgramBinding(), apiKey)
      : null;
    if (vaultRef !== null && !validRef(vaultRef)) throw vaultUnreachable();
    try {
      return await write(vaultRef);
    } catch (error) {
      if (vaultRef && this.marker() !== vaultRef) await this.dropRef(vaultRef);
      throw error;
    } finally {
      if (old && this.marker() !== old) await this.dropRef(old);
    }
  }
  async dropRef(ref) {
    try {
      await this.tokens.remove(ref);
    } catch {
      // The reconciliation removes records nothing names.
    }
  }
  keyRevision() {
    return this.db.prepare("SELECT revision FROM key_state WHERE id=1").get().revision;
  }
  /**
   * A lease on the Deepgram key: `apiKey` for a plaintext key, `vaultRef` and `access`
   * (the vault's forwarder, null when it cannot be used) for a marker the vault holds
   * or has not answered for. Throws `invalid` without a key.
   */
  acquire() {
    const apiKey = this.plaintextKey();
    const ref = apiKey === null ? this.marker() : null;
    if (apiKey === null && !this.held(ref)) throw assistantProblem("invalid");
    let secret = { apiKey };
    if (apiKey === null) {
      let access = null;
      try {
        access = this.tokens.access(ref);
      } catch {
        // A vault that cannot forward: the caller names it.
      }
      secret = { vaultRef: ref, access };
    }
    this.leases++;
    let released = false;
    return {
      ...this.get(),
      ...secret,
      keyRevision: this.keyRevision(),
      release: () => {
        if (!released) {
          released = true;
          this.leases--;
        }
      },
    };
  }
  /** The adapter of the move to the vault and the reconciliation (token-backend.js). */
  tokenStore() {
    const db = this.db;
    const { kind, origin, placement } = this.deepgramBinding();
    return {
      kind,
      markers: () => {
        const ref = this.marker();
        return ref ? [ref] : [];
      },
      plaintext: () => {
        const secret = this.plaintextKey();
        return secret ? [{ id: "deepgram", origin, placement, secret }] : [];
      },
      // With secure_delete, so the page keeps no copy of the removed key.
      commit: (id, ref, secret) => {
        if (id !== "deepgram" || !validRef(ref) || typeof secret !== "string" || !secret)
          return false;
        return withSecureDelete(db, () =>
          transaction(db, () => {
            if (
              db.prepare("DELETE FROM credentials WHERE id=1 AND api_key=?").run(secret)
                .changes !== 1
            )
              return false;
            db.prepare("DELETE FROM deepgram_vault_ref WHERE id=1").run();
            db.prepare("INSERT INTO deepgram_vault_ref VALUES(1,?)").run(ref);
            return true;
          }),
        );
      },
      // The WAL and free pages may still hold what the commits removed.
      settle: () => settleDatabase(db),
      takeIn: (ref, secret) => {
        if (!validRef(ref)) return false;
        return transaction(db, () => {
          if (!db.prepare("DELETE FROM deepgram_vault_ref WHERE ref=?").run(ref).changes)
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
