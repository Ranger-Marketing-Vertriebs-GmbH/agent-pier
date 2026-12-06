import { assistantProblem } from "../assistants/assistant-validation.js";
import {
  erasePlaintext,
  settleDatabase,
  withSecureDelete,
} from "../../lib/plaintext-erasure.js";
import { createFileTokenBackend } from "../ssh/token-backend.js";
import { validRef } from "../ssh/vault-token-wire.js";
import { speechEndpoints } from "./speech-output.js";

// The voices OpenAI's gpt-4o-mini-tts speaks (https://platform.openai.com/docs/guides/text-to-speech).
export const openaiVoices = Object.freeze([
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "nova",
  "onyx",
  "sage",
  "shimmer",
  "verse",
]);
export const voiceProviders = Object.freeze(["openai", "elevenlabs"]);
export const voiceDefaults = Object.freeze({
  provider: "openai",
  openaiVoice: "coral",
  // ElevenLabs' premade voice "George", multilingual.
  elevenlabsVoice: "JBFqnCBsd6RMkjVDRZzb",
});
const inputKeys = [
  "revision",
  "provider",
  "openaiVoice",
  "elevenlabsVoice",
  "openaiApiKey",
  "removeOpenaiApiKey",
  "elevenlabsApiKey",
  "removeElevenlabsApiKey",
];
const validKey = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 1024 &&
  !/[^\x21-\x7e]/.test(value);
// Where the vault puts each provider's key (header names lowercase).
const placements = Object.freeze({
  openai: Object.freeze({ in: "header", name: "authorization", prefix: "Bearer " }),
  elevenlabs: Object.freeze({ in: "header", name: "xi-api-key", prefix: "" }),
});

/**
 * The voice that reads agent replies aloud (speech-output.js): the provider, its voice
 * and one API key per provider. Kept in the speech connection's private database
 * (speech-connections.js) beside the Deepgram key; a key is written and used here but
 * never returned: `get()` only says whether one is stored.
 *
 * A provider's key is a row of `voice_credentials` (the plaintext, two columns as in
 * older builds) or, when it lives in the vault (`tokens`, server/features/ssh/
 * token-backend.js), a row of `voice_vault_refs` naming the vault record; never both.
 * Readings then go through the vault's forwarder, which inserts `Authorization: Bearer
 * <key>` (OpenAI) or `xi-api-key: <key>` (ElevenLabs). An older build sees no key for a
 * provider in the vault.
 */
export class VoiceConnections {
  constructor(
    db,
    { tokens = createFileTokenBackend(), endpoints = speechEndpoints } = {},
  ) {
    this.db = db;
    this.tokens = tokens;
    this.endpoints = endpoints;
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS voice_settings(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, provider TEXT NOT NULL, openai_voice TEXT NOT NULL, elevenlabs_voice TEXT NOT NULL);
       INSERT OR IGNORE INTO voice_settings VALUES (1,0,'${voiceDefaults.provider}','${voiceDefaults.openaiVoice}','${voiceDefaults.elevenlabsVoice}');
       CREATE TABLE IF NOT EXISTS voice_credentials(provider TEXT PRIMARY KEY, api_key TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS voice_vault_refs(provider TEXT PRIMARY KEY, ref TEXT NOT NULL);`,
    );
  }
  /** Where the vault puts `provider`'s key: its header at the endpoint's origin. */
  speechBinding(provider) {
    return {
      kind: "speech",
      origin: new URL(this.endpoints[provider]).origin,
      placement: { ...placements[provider] },
    };
  }
  // `provider`'s key or ref, plaintext first; a marker counts while the vault may hold
  // its ref: a vault that has not answered yet keeps it, one that lists no such ref does not.
  credential(provider) {
    const row = this.db
      .prepare("SELECT api_key FROM voice_credentials WHERE provider=?")
      .get(provider);
    if (row?.api_key) return { apiKey: row.api_key };
    const ref = this.marker(provider);
    if (ref && this.tokens.holds(ref) !== false) return { ref };
    return null;
  }
  keys() {
    return new Set(voiceProviders.filter((provider) => this.credential(provider)));
  }
  /** The vault ref `provider`'s marker row names, or null. */
  marker(provider) {
    const row = this.db
      .prepare("SELECT ref FROM voice_vault_refs WHERE provider=?")
      .get(provider);
    return validRef(row?.ref) ? row.ref : null;
  }
  get() {
    const row = this.db.prepare("SELECT * FROM voice_settings WHERE id=1").get();
    const keys = this.keys();
    return {
      revision: row.revision,
      provider: row.provider,
      openaiVoice: row.openai_voice,
      elevenlabsVoice: row.elevenlabs_voice,
      hasOpenaiKey: keys.has("openai"),
      hasElevenlabsKey: keys.has("elevenlabs"),
    };
  }
  /** Whether the chosen provider can speak now, or why not. */
  status() {
    const settings = this.get();
    const ready =
      settings.provider === "openai" ? settings.hasOpenaiKey : settings.hasElevenlabsKey;
    return ready
      ? { available: true, provider: settings.provider }
      : { available: false, provider: settings.provider, reason: "voiceMissing" };
  }
  /**
   * Validates a save of `input` against the stored settings and throws what `save`
   * throws (the revision conflict included): `{ next, writes }`, `writes` as
   * `[provider, key, remove]`.
   */
  check(input) {
    const current = this.get();
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some((key) => !inputKeys.includes(key))
    )
      throw assistantProblem("invalid");
    if (input.revision !== current.revision) throw assistantProblem("conflict", 409);
    const next = {
      provider: input.provider ?? current.provider,
      openaiVoice: input.openaiVoice ?? current.openaiVoice,
      elevenlabsVoice: input.elevenlabsVoice ?? current.elevenlabsVoice,
    };
    const writes = [
      ["openai", input.openaiApiKey, input.removeOpenaiApiKey],
      ["elevenlabs", input.elevenlabsApiKey, input.removeElevenlabsApiKey],
    ];
    if (
      !voiceProviders.includes(next.provider) ||
      !openaiVoices.includes(next.openaiVoice) ||
      !/^[A-Za-z0-9]{8,64}$/.test(next.elevenlabsVoice) ||
      writes.some(
        ([, key, remove]) =>
          (key !== undefined && !validKey(key)) ||
          (remove !== undefined && typeof remove !== "boolean") ||
          (key !== undefined && remove),
      )
    )
      throw assistantProblem("invalid");
    return { next, writes };
  }
  /** `vaultRefs[provider]`: the new key is in the vault under this ref; the row keeps it. */
  save(input, { vaultRefs = {} } = {}) {
    const { next, writes } = this.check(input);
    // A replaced or removed plaintext key goes with secure_delete and a settle of the
    // database, so neither its pages nor its WAL keep a copy (plaintext-erasure.js).
    erasePlaintext(this.db, (erased) => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        for (const [provider, key, remove] of writes) {
          if ((key || remove) && this.forget(provider)) erased();
          if (key && validRef(vaultRefs[provider]))
            this.db
              .prepare("INSERT INTO voice_vault_refs VALUES(?,?)")
              .run(provider, vaultRefs[provider]);
          else if (key)
            this.db
              .prepare("INSERT INTO voice_credentials VALUES(?,?)")
              .run(provider, key);
        }
        const changed = this.db
          .prepare(
            "UPDATE voice_settings SET revision=revision+1,provider=?,openai_voice=?,elevenlabs_voice=? WHERE id=1 AND revision=?",
          )
          .run(next.provider, next.openaiVoice, next.elevenlabsVoice, input.revision);
        if (!changed.changes) throw assistantProblem("conflict", 409);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    });
    return this.get();
  }
  // Both rows of `provider`: the plaintext and the marker; true when a key was deleted.
  // Called inside save's erasePlaintext, so the plaintext goes with secure_delete.
  forget(provider) {
    const deleted = this.db
      .prepare("DELETE FROM voice_credentials WHERE provider=? AND api_key<>''")
      .run(provider).changes;
    this.db.prepare("DELETE FROM voice_credentials WHERE provider=?").run(provider);
    this.db.prepare("DELETE FROM voice_vault_refs WHERE provider=?").run(provider);
    return deleted > 0;
  }
  /**
   * `save` with the token backend: each new key goes to the backend first, the row then
   * keeps its ref (or the key, when the backend leaves it with the store). Records a
   * failed save leaves unnamed are removed again, and so are those of replaced or
   * removed keys (best effort: a record left behind goes with the reconciliation).
   */
  async saveKeys(input) {
    const { writes } = this.check(input);
    const vaultRefs = {};
    let old, saved;
    try {
      for (const [provider, key] of writes)
        if (key) {
          const ref = await this.tokens.put(this.speechBinding(provider), key);
          // Anything but a valid ref leaves the key with the store.
          if (validRef(ref)) vaultRefs[provider] = ref;
          else if (ref) await this.dropToken(ref);
        }
      old = voiceProviders.map((provider) => [provider, this.marker(provider)]);
      saved = this.save(input, { vaultRefs });
    } catch (error) {
      for (const ref of Object.values(vaultRefs)) await this.dropToken(ref);
      throw error;
    }
    for (const [provider, ref] of old)
      if (ref && this.marker(provider) !== ref) await this.dropToken(ref);
    return saved;
  }
  async dropToken(ref) {
    try {
      await this.tokens.remove(ref);
    } catch {
      // Best effort.
    }
  }
  /**
   * The chosen provider with its voice and key (`apiKey`), or with `access` to the
   * vault's forwarder for a key in the vault, for one synthesis; null without key, and
   * for a key in a vault that cannot be used through a forwarder.
   */
  acquire() {
    const settings = this.get();
    const credential = this.credential(settings.provider);
    if (!credential) return null;
    let secret = { apiKey: credential.apiKey };
    if (credential.ref)
      try {
        secret = { access: this.tokens.access(credential.ref) };
      } catch {
        return null;
      }
    return {
      provider: settings.provider,
      voice:
        settings.provider === "openai" ? settings.openaiVoice : settings.elevenlabsVoice,
      ...secret,
    };
  }
  /** The adapter of the move to the vault and the reconciliation (token-backend.js). */
  tokenStore() {
    const voice = this;
    const db = this.db;
    const transaction = (write) => {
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
    return {
      kind: "speech",
      markers() {
        return db
          .prepare("SELECT ref FROM voice_vault_refs")
          .all()
          .map((row) => row.ref)
          .filter(validRef);
      },
      plaintext() {
        return db
          .prepare("SELECT provider, api_key FROM voice_credentials WHERE api_key<>''")
          .all()
          .filter((row) => voiceProviders.includes(row.provider))
          .map((row) => {
            const { origin, placement } = voice.speechBinding(row.provider);
            return { id: row.provider, origin, placement, secret: row.api_key };
          });
      },
      // With secure_delete, so the page keeps no copy of the removed key.
      commit(id, ref, secret) {
        if (!validRef(ref) || typeof secret !== "string" || !secret) return false;
        return withSecureDelete(db, () =>
          transaction(() => {
            const deleted = db
              .prepare("DELETE FROM voice_credentials WHERE provider=? AND api_key=?")
              .run(id, secret).changes;
            if (deleted !== 1) return false;
            db.prepare("DELETE FROM voice_vault_refs WHERE provider=?").run(id);
            db.prepare("INSERT INTO voice_vault_refs VALUES(?,?)").run(id, ref);
            return true;
          }),
        );
      },
      // The WAL and free pages may still hold what the commits removed.
      settle() {
        settleDatabase(db);
      },
      takeIn(ref, secret) {
        if (!validRef(ref)) return false;
        return transaction(() => {
          const row = db
            .prepare("SELECT provider FROM voice_vault_refs WHERE ref=?")
            .get(ref);
          if (!row) return false;
          db.prepare("DELETE FROM voice_vault_refs WHERE provider=?").run(row.provider);
          // A plaintext key beside the marker was written later (by an older build):
          // it stays, and the exported key is done with.
          db.prepare("INSERT OR IGNORE INTO voice_credentials VALUES(?,?)").run(
            row.provider,
            secret,
          );
          return true;
        });
      },
    };
  }
}
