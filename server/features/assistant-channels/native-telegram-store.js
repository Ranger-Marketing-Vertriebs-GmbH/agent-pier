import {
  erasePlaintext,
  settleDatabase,
  withSecureDelete,
} from "../../lib/plaintext-erasure.js";
import { destroyBackupKeys } from "../assistants/backup-credentials.js";
import { assistantProblem, textValue } from "../assistants/assistant-validation.js";
import { keyStorageOf } from "../ssh/key-storage-view.js";
import { vaultUnreachable } from "../ssh/ssh-errors.js";
import { createFileTokenBackend } from "../ssh/token-backend.js";
import { AGENT_TELEGRAM_KIND, validRef } from "../ssh/vault-token-wire.js";
import { telegramApiRoot } from "./telegram-client.js";

export const maxPeople = 50;
const telegramUserId = /^[1-9]\d{0,19}$/;

// A stored bot's token revision; a record saved before revisions existed has none: 1.
const tokenRevisionOf = (record) => record.tokenRevision ?? 1;

/** The token revision a new token of the bot `current` (null: a new bot) gets. */
export const nextTokenRevision = (current) =>
  current ? tokenRevisionOf(current) + 1 : 1;

/**
 * The people an agent's own bot admits: `[{ id, name }]` with numeric Telegram user
 * ids (unique) and a display name the owner chose. Throws on anything else.
 */
export function validPeople(value) {
  if (!Array.isArray(value) || value.length > maxPeople)
    throw assistantProblem("invalid");
  const seen = new Set();
  return value.map((person) => {
    if (
      !person ||
      typeof person !== "object" ||
      Array.isArray(person) ||
      Object.keys(person).some((k) => !["id", "name"].includes(k)) ||
      typeof person.id !== "string" ||
      !telegramUserId.test(person.id) ||
      seen.has(person.id)
    )
      throw assistantProblem("invalid");
    seen.add(person.id);
    return { id: person.id, name: textValue(person.name, 100).trim() };
  });
}

/**
 * The agents' own Telegram bots (one per agent), in the channel database next to the
 * owner's AgentPier bots: one bot id can serve only one of them. Tokens live in their
 * own table, which update backups seal (backup-credentials.js); replacing or removing
 * a token destroys every backup key first.
 *
 * Held by the vault (token-backend.js), a token is a row of `native_telegram_vault_refs`
 * (its marker) instead: never both. As in channel-store.js the marker has its own table
 * without a foreign key, so an older AgentPier keeps working with this database; the
 * marker rows of bots it deleted are dropped when the store opens. A plaintext token a
 * change removes goes with secure_delete and a settle (plaintext-erasure.js).
 */
export class NativeTelegramStore {
  constructor({
    db,
    root,
    // The token backend, read at each use (ChannelService passes the channel store's).
    tokens = () => createFileTokenBackend(),
    apiRoot = telegramApiRoot,
  }) {
    Object.assign(this, { db, root, tokens, apiRoot });
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS native_telegram(assistant_id TEXT PRIMARY KEY, bot_id TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_telegram_credentials(assistant_id TEXT PRIMARY KEY REFERENCES native_telegram(assistant_id), token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_telegram_vault_refs(assistant_id TEXT PRIMARY KEY, ref TEXT NOT NULL);
      DELETE FROM native_telegram_vault_refs WHERE assistant_id NOT IN (SELECT assistant_id FROM native_telegram);`);
  }
  /** Where the vault may send an agent's bot token: the Bot API, the token after `bot`. */
  binding() {
    return {
      kind: AGENT_TELEGRAM_KIND,
      origin: new URL(this.apiRoot).origin,
      placement: { in: "path", prefix: "bot" },
    };
  }
  /** The vault ref an agent's bot token is held under, or null. */
  marker(assistantId) {
    return (
      this.db
        .prepare("SELECT ref FROM native_telegram_vault_refs WHERE assistant_id=?")
        .get(assistantId)?.ref ?? null
    );
  }
  /** The marker of the bot with this Telegram id: undefined without such a bot, or null. */
  botMarker(botId) {
    const row = this.db
      .prepare(
        "SELECT v.ref FROM native_telegram n LEFT JOIN native_telegram_vault_refs v USING(assistant_id) WHERE n.bot_id=?",
      )
      .get(String(botId));
    return row ? (row.ref ?? null) : undefined;
  }
  plaintextToken(assistantId) {
    return (
      this.db
        .prepare("SELECT token FROM native_telegram_credentials WHERE assistant_id=?")
        .get(assistantId)?.token ?? null
    );
  }
  transaction(operation) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  /** The stored bot of an agent without its token, with where it lives; or null. */
  get(assistantId) {
    const row = this.db
      .prepare("SELECT body FROM native_telegram WHERE assistant_id=?")
      .get(assistantId);
    if (!row) return null;
    const { kind, placement } = this.binding();
    return {
      ...JSON.parse(row.body),
      ...keyStorageOf(this.tokens(), {
        kind,
        placement,
        ref: this.marker(assistantId),
        secret: this.plaintextToken(assistantId),
      }),
    };
  }
  list() {
    return this.db
      .prepare("SELECT body FROM native_telegram ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(row.body));
  }
  /**
   * What a Gateway start compiles: every bot with its token (or `vault: true` for a
   * marker the vault holds or has not answered for) and allowed ids. A marker the vault
   * lacks is left out: the token must be entered again.
   */
  compiled() {
    const tokens = this.tokens();
    return this.db
      .prepare(
        "SELECT n.body, c.token, v.ref FROM native_telegram n LEFT JOIN native_telegram_credentials c USING(assistant_id) LEFT JOIN native_telegram_vault_refs v USING(assistant_id) ORDER BY n.rowid",
      )
      .all()
      .filter((row) => row.token !== null || (row.ref && tokens.holds(row.ref) !== false))
      .map((row) => {
        const record = JSON.parse(row.body);
        return {
          assistantId: record.assistantId,
          botId: record.botId,
          ...(row.token !== null ? { token: row.token } : { vault: true }),
          // Tells a replaced token without reading it (telegram-senders.js).
          tokenRevision: tokenRevisionOf(record),
          people: record.people.map((person) => person.id),
        };
      });
  }
  /** Whether one of the agents' own bots uses this Telegram bot id. */
  usesBot(botId) {
    return !!this.db
      .prepare("SELECT 1 FROM native_telegram WHERE bot_id=?")
      .get(String(botId));
  }
  /** Whether the owner's AgentPier bot uses this Telegram bot id. */
  agentPierBot(botId) {
    return !!this.db.prepare("SELECT 1 FROM channels WHERE bot_id=?").get(String(botId));
  }
  // A bot serves one purpose: never the owner's AgentPier bot, never two agents.
  requireFree(botId, assistantId) {
    const other = this.db
      .prepare("SELECT assistant_id FROM native_telegram WHERE bot_id=?")
      .get(String(botId));
    if (this.agentPierBot(botId) || (other && other.assistant_id !== assistantId))
      throw assistantProblem("telegramBotInUse", 409);
  }
  requireRevision(assistantId, revision) {
    const current = this.get(assistantId);
    if (!current) throw assistantProblem("notFound", 404);
    if (!Number.isSafeInteger(revision) || revision !== current.revision)
      throw assistantProblem("conflict", 409);
    return current;
  }
  /**
   * Stores a new bot (`revision` null) or replaces an agent's bot or its people.
   * `identity` ({ id, username, token }) is the verified bot, when its token changes;
   * with `vaultRef` (withToken) its marker is stored instead of the token.
   */
  save(assistantId, { identity, people, vaultRef = null }, revision) {
    textValue(assistantId, 100);
    if (vaultRef !== null && !validRef(vaultRef)) throw assistantProblem("invalid");
    const current =
      revision === null ? null : this.requireRevision(assistantId, revision);
    if (revision === null && this.get(assistantId))
      throw assistantProblem("conflict", 409);
    if (!current && !identity) throw assistantProblem("invalid");
    if (identity) {
      if (
        !Number.isSafeInteger(identity.id) ||
        identity.id <= 0 ||
        !/^[a-zA-Z0-9_]{5,32}$/.test(identity.username)
      )
        throw assistantProblem("invalid");
      textValue(identity.token, 256);
      // Update backups must not keep a replaced bot token readable.
      if (current) destroyBackupKeys(this.root);
    }
    const next = {
      assistantId,
      botId: identity ? String(identity.id) : current.botId,
      username: identity ? identity.username : current.username,
      tokenRevision: identity ? nextTokenRevision(current) : tokenRevisionOf(current),
      people: people === undefined ? current?.people || [] : validPeople(people),
      revision: (current?.revision || 0) + 1,
    };
    return erasePlaintext(this.db, (erased) =>
      this.transaction(() => {
        // Inside the write lock, so a concurrent AgentPier bot setup cannot slip in.
        if (identity) this.requireFree(identity.id, assistantId);
        if (current) {
          const changed = this.db
            .prepare(
              "UPDATE native_telegram SET bot_id=?, revision=?, body=? WHERE assistant_id=? AND revision=?",
            )
            .run(next.botId, next.revision, JSON.stringify(next), assistantId, revision);
          if (!changed.changes) throw assistantProblem("conflict", 409);
        } else
          this.db
            .prepare("INSERT INTO native_telegram VALUES (?,?,?,?)")
            .run(assistantId, next.botId, next.revision, JSON.stringify(next));
        if (identity) {
          if (this.dropCredential(assistantId)) erased();
          if (vaultRef)
            this.db
              .prepare("INSERT INTO native_telegram_vault_refs VALUES (?,?)")
              .run(assistantId, vaultRef);
          else
            this.db
              .prepare("INSERT INTO native_telegram_credentials VALUES (?,?)")
              .run(assistantId, identity.token);
        }
        return next;
      }),
    );
  }
  /** Removes an agent's bot and its token. */
  remove(assistantId, revision) {
    this.requireRevision(assistantId, revision);
    destroyBackupKeys(this.root);
    erasePlaintext(this.db, (erased) =>
      this.transaction(() => {
        if (this.dropCredential(assistantId)) erased();
        this.db
          .prepare("DELETE FROM native_telegram WHERE assistant_id=?")
          .run(assistantId);
      }),
    );
  }
  /**
   * Removes an agent's bot at any revision, for the agent's permanent delete
   * (agent-deletion.js): its row, its token or marker, and the vault record the marker
   * named (best effort: the reconciliation removes what is left). True when a bot was
   * stored.
   */
  async discard(assistantId) {
    const ref = this.marker(assistantId);
    const stored = !!this.db
      .prepare("SELECT 1 FROM native_telegram WHERE assistant_id=?")
      .get(assistantId);
    if (stored) destroyBackupKeys(this.root);
    erasePlaintext(this.db, (erased) =>
      this.transaction(() => {
        if (this.dropCredential(assistantId)) erased();
        this.db
          .prepare("DELETE FROM native_telegram WHERE assistant_id=?")
          .run(assistantId);
      }),
    );
    await this.dropRef(ref);
    return stored;
  }
  // Deletes the bot's plaintext token and marker; true when a token was deleted.
  dropCredential(assistantId) {
    const had = !!this.db
      .prepare(
        "SELECT 1 FROM native_telegram_credentials WHERE assistant_id=? AND token<>''",
      )
      .get(assistantId);
    for (const table of ["native_telegram_credentials", "native_telegram_vault_refs"])
      this.db.prepare(`DELETE FROM ${table} WHERE assistant_id=?`).run(assistantId);
    return had;
  }
  /**
   * Runs a save or removal (`write(vaultRef)`) with a new `token` put into the token
   * backend first: `vaultRef` is its ref, or null to keep it plaintext (file mode, a file
   * reason, outside the vault's limits). A vault that does not answer, or answers no
   * ref, rejects (503) before anything is written. Afterwards each ref the stored marker
   * does not name is removed, best effort: the new one after a write that failed before
   * storing it, the old one whenever the marker moved away from it.
   */
  async withToken(assistantId, token, write) {
    const old = this.marker(assistantId);
    const vaultRef = token ? await this.tokens().put(this.binding(), token) : null;
    if (vaultRef !== null && !validRef(vaultRef)) throw vaultUnreachable();
    try {
      return await write(vaultRef);
    } catch (error) {
      if (vaultRef && this.marker(assistantId) !== vaultRef) await this.dropRef(vaultRef);
      throw error;
    } finally {
      if (old && this.marker(assistantId) !== old) await this.dropRef(old);
    }
  }
  async dropRef(ref) {
    if (!ref) return;
    try {
      await this.tokens().remove(ref);
    } catch (error) {
      // The reconciliation removes records no bot names. The line names neither the
      // ref nor the token, only the failure's code.
      const code = /^[\w-]{1,40}$/.test(error?.code) ? error.code : "unknown";
      console.warn(
        `A Telegram bot's key vault record stays until the next reconciliation (${code}).`,
      );
    }
  }
  /** The adapter of the token backend's move and reconciliation (token-backend.js). */
  tokenStore() {
    const { kind, origin, placement } = this.binding();
    const ofBots = "assistant_id IN (SELECT assistant_id FROM native_telegram)";
    return {
      kind,
      // Only markers of existing bots: an older build may have deleted the bot.
      markers: () =>
        this.db
          .prepare(
            `SELECT ref FROM native_telegram_vault_refs WHERE ${ofBots} ORDER BY rowid`,
          )
          .all()
          .map((row) => row.ref),
      plaintext: () =>
        this.db
          .prepare(
            "SELECT assistant_id, token FROM native_telegram_credentials WHERE token<>'' ORDER BY rowid",
          )
          .all()
          .map((row) => ({ id: row.assistant_id, origin, placement, secret: row.token })),
      commit: (id, ref, secret) => {
        if (!validRef(ref)) throw assistantProblem("invalid");
        // Update backups must not keep the moved bot token readable (as a rotation).
        destroyBackupKeys(this.root);
        // The deleted row's bytes are overwritten; the move settles once afterwards.
        return withSecureDelete(this.db, () =>
          this.transaction(() => {
            if (
              !this.db
                .prepare(
                  "DELETE FROM native_telegram_credentials WHERE assistant_id=? AND token=?",
                )
                .run(id, secret).changes
            )
              return false;
            // A stale marker (an older build rotated the token beside it) gives way.
            this.db
              .prepare("DELETE FROM native_telegram_vault_refs WHERE assistant_id=?")
              .run(id);
            this.db
              .prepare("INSERT INTO native_telegram_vault_refs VALUES (?,?)")
              .run(id, ref);
            return true;
          }),
        );
      },
      settle: () => settleDatabase(this.db),
      takeIn: (ref, secret) =>
        this.transaction(() => {
          const rows = this.db
            .prepare(
              `SELECT assistant_id FROM native_telegram_vault_refs WHERE ref=? AND ${ofBots}`,
            )
            .all(ref);
          for (const { assistant_id: id } of rows) {
            this.db
              .prepare("DELETE FROM native_telegram_vault_refs WHERE assistant_id=?")
              .run(id);
            // A plaintext token beside the marker was written later (by an older
            // build): it stays, and the vault's copy is done with.
            this.db
              .prepare("INSERT OR IGNORE INTO native_telegram_credentials VALUES (?,?)")
              .run(id, secret);
          }
          return rows.length > 0;
        }),
    };
  }
}
