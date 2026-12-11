import path from "node:path";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { privateDatabase } from "../../lib/private-database.js";
import {
  erasePlaintext,
  settleDatabase,
  withSecureDelete,
} from "../../lib/plaintext-erasure.js";
import { fencedDatabase } from "../assistants/ledger-fence.js";
import { destroyBackupKeys } from "../assistants/backup-credentials.js";
import { assistantProblem, textValue } from "../assistants/assistant-validation.js";
import { createFileTokenBackend } from "../ssh/token-backend.js";
import { validRef } from "../ssh/vault-token-wire.js";
import { telegramApiRoot } from "./telegram-client.js";
import { keyStorageOf } from "../ssh/key-storage-view.js";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const strangerQuietMs = 86400000;
/**
 * The AgentPier address notices link back to: a plain http(s) origin without
 * credentials, path, query or fragment, or null for no links.
 */
export function appOrigin(value) {
  if (value === null) return null;
  let url;
  try {
    if (typeof value !== "string" || value.length > 512) throw Error();
    url = new URL(value);
  } catch {
    throw assistantProblem("invalid");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw assistantProblem("invalid");
  return url.origin;
}
/** Language of the notices a channel writes: "de" (default) or "en". */
export function channelLanguage(value) {
  if (value === undefined) return "de";
  if (value !== "de" && value !== "en") throw assistantProblem("invalid");
  return value;
}
// A channel's bot token is a row of `channel_credentials` (plaintext), or, held by the
// vault (token-backend.js), a row of `channel_vault_refs` (its marker): never both. The
// marker has its own table, so an older AgentPier, which writes two-column credential
// rows, keeps working with this database and reads a vault channel as one without token.
// The marker table has no foreign key: an older AgentPier deletes a channel without
// knowing it, which a reference to `channels` would refuse; the marker rows it leaves
// are dropped when the store opens. A plaintext token that a change removes goes with
// secure_delete and a settle of the database (plaintext-erasure.js).
export class ChannelStore {
  constructor({ dataDir, tokens = createFileTokenBackend(), apiRoot = telegramApiRoot }) {
    this.tokens = tokens;
    this.apiRoot = apiRoot;
    // Hears every write the channel list shows (ChannelService#written); not the
    // poll offset or the stranger notices, which it does not show.
    this.onWrite = null;
    this.root = path.join(dataDir, "assistants");
    this.db = fencedDatabase(
      privateDatabase(this.root, "channels.sqlite"),
      this.root,
      "channels.sqlite",
    );
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY, bot_id TEXT UNIQUE NOT NULL, assistant_id TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_credentials(id TEXT PRIMARY KEY REFERENCES channels(id), token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_pairing(id TEXT PRIMARY KEY REFERENCES channels(id), digest TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_offsets(id TEXT PRIMARY KEY REFERENCES channels(id), offset INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_strangers(id TEXT NOT NULL REFERENCES channels(id), chat TEXT NOT NULL, notified INTEGER NOT NULL, PRIMARY KEY(id, chat));
      CREATE TABLE IF NOT EXISTS channel_vault_refs(id TEXT PRIMARY KEY, ref TEXT NOT NULL);
      DELETE FROM channel_vault_refs WHERE id NOT IN (SELECT id FROM channels);`);
  }
  /** Where the vault may send a bot token: the Bot API, the token after `bot`. */
  telegramBinding() {
    return {
      kind: "telegram-channel",
      origin: new URL(this.apiRoot).origin,
      placement: { in: "path", prefix: "bot" },
    };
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
  record(id) {
    const row = this.db.prepare("SELECT body FROM channels WHERE id=?").get(id);
    if (!row) throw assistantProblem("notFound", 404);
    return JSON.parse(row.body);
  }
  get(id) {
    const record = this.record(id);
    return {
      ...record,
      language: record.language || "de",
      hasSecret: !!this.secret(id),
      pairingExpiresAt:
        this.db.prepare("SELECT expires FROM channel_pairing WHERE id=?").get(id)
          ?.expires || null,
    };
  }
  list() {
    return this.db
      .prepare("SELECT id FROM channels ORDER BY rowid")
      .all()
      .map((row) => this.get(row.id));
  }
  /**
   * The bot token; `{ ref }` for a token in the vault, unless the vault answered that it
   * lacks it; null without a token.
   */
  secret(id) {
    const token = this.db
      .prepare("SELECT token FROM channel_credentials WHERE id=?")
      .get(id)?.token;
    if (token) return token;
    const ref = this.marker(id);
    return ref && this.tokens.holds(ref) !== false ? { ref } : null;
  }
  /**
   * Where the channel's token is kept, `{ keyStorage, keyFileReason }`
   * (key-storage-view.js): for the owner's channel list, never stored in the record.
   */
  tokenStorage(id) {
    const { kind, placement } = this.telegramBinding();
    const token = this.db
      .prepare("SELECT token FROM channel_credentials WHERE id=?")
      .get(id)?.token;
    return keyStorageOf(this.tokens, {
      kind,
      placement,
      ref: this.marker(id),
      secret: token || null,
    });
  }
  /** The vault ref the channel's token is held under, or null. */
  marker(id) {
    return (
      this.db.prepare("SELECT ref FROM channel_vault_refs WHERE id=?").get(id)?.ref ??
      null
    );
  }
  // Deletes the channel's plaintext token and marker; true when a token was deleted.
  dropCredential(id) {
    const had = !!this.db
      .prepare("SELECT 1 FROM channel_credentials WHERE id=? AND token<>''")
      .get(id);
    for (const table of ["channel_credentials", "channel_vault_refs"])
      this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
    return had;
  }
  // Sets the channel's token or, with `vaultRef`, its marker, and drops the other;
  // `erased` hears that a plaintext token was deleted.
  setCredential(id, token, vaultRef, erased = () => {}) {
    if (this.dropCredential(id)) erased();
    if (vaultRef)
      this.db.prepare("INSERT INTO channel_vault_refs VALUES (?,?)").run(id, vaultRef);
    else this.db.prepare("INSERT INTO channel_credentials VALUES (?,?)").run(id, token);
  }
  create({
    assistantId,
    conversationId,
    botId,
    username,
    token,
    vaultRef = null,
    appUrl = null,
    language,
  }) {
    textValue(assistantId, 100);
    textValue(conversationId, 100);
    textValue(token, 256);
    checkedRef(vaultRef);
    if (
      !Number.isSafeInteger(botId) ||
      botId <= 0 ||
      !/^[a-zA-Z0-9_]{5,32}$/.test(username)
    )
      throw assistantProblem("invalid");
    if (
      this.db
        .prepare("SELECT id FROM channels WHERE bot_id=? OR assistant_id=?")
        .get(String(botId), assistantId)
    )
      throw assistantProblem("conflict", 409);
    const record = {
      id: randomUUID(),
      provider: "telegram",
      assistantId,
      conversationId,
      botId: String(botId),
      username,
      chatId: null,
      userId: null,
      appUrl: appOrigin(appUrl),
      language: channelLanguage(language),
      enabled: false,
      revision: 1,
      diagnostic: null,
    };
    this.transaction(() => {
      // An agent's own bot for other people (native-telegram-store.js) keeps its id.
      if (
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_telegram'",
          )
          .get() &&
        this.db.prepare("SELECT 1 FROM native_telegram WHERE bot_id=?").get(record.botId)
      )
        throw assistantProblem("telegramBotInUse", 409);
      this.db
        .prepare("INSERT INTO channels VALUES (?,?,?,?,?)")
        .run(record.id, record.botId, assistantId, 1, JSON.stringify(record));
      this.setCredential(record.id, token, vaultRef);
      this.db.prepare("INSERT INTO channel_offsets VALUES (?,0)").run(record.id);
    });
    this.onWrite?.(record.id);
    return this.get(record.id);
  }
  write(record, revision) {
    const next = { ...record, revision: revision + 1 };
    if (
      !this.db
        .prepare("UPDATE channels SET body=?,revision=? WHERE id=? AND revision=?")
        .run(JSON.stringify(next), next.revision, record.id, revision).changes
    )
      throw assistantProblem("conflict", 409);
    this.onWrite?.(record.id);
    return this.get(record.id);
  }
  /**
   * Re-points the channel at another chat of its agent, keeping the pairing and the
   * chat: a main-chat restart moves Telegram into the new main chat
   * (main-chat-swap.js).
   */
  moveConversation(id, conversationId) {
    textValue(conversationId, 100);
    const current = this.record(id);
    return this.write({ ...current, conversationId }, current.revision);
  }
  requireRevision(id, revision) {
    const current = this.record(id);
    if (!Number.isSafeInteger(revision) || revision !== current.revision)
      throw assistantProblem("conflict", 409);
    return current;
  }
  update(id, patch, revision) {
    const current = this.requireRevision(id, revision);
    const keys = Object.keys(patch || {});
    if (
      !keys.length ||
      keys.some((key) => !["enabled", "appUrl", "language"].includes(key)) ||
      ("enabled" in patch &&
        (typeof patch.enabled !== "boolean" ||
          (patch.enabled && (!current.chatId || !this.secret(id)))))
    )
      throw assistantProblem("invalid");
    const next = { ...current, ...patch };
    if ("appUrl" in patch) next.appUrl = appOrigin(patch.appUrl);
    if ("language" in patch)
      next.language = channelLanguage(patch.language === null ? "" : patch.language);
    // Changing only the address or language keeps a running pairing intact.
    if (!("enabled" in patch)) return this.write(next, revision);
    return this.transaction(() => {
      this.db.prepare("DELETE FROM channel_pairing WHERE id=?").run(id);
      return this.write({ ...next, diagnostic: null }, revision);
    });
  }
  rotate(id, token, revision, { vaultRef = null } = {}) {
    const current = this.requireRevision(id, revision);
    textValue(token, 256);
    checkedRef(vaultRef);
    // Update backups must not keep a replaced bot token readable.
    destroyBackupKeys(this.root);
    return erasePlaintext(this.db, (erased) =>
      this.transaction(() => {
        this.setCredential(id, token, vaultRef, erased);
        this.db.prepare("DELETE FROM channel_pairing WHERE id=?").run(id);
        return this.write({ ...current, diagnostic: null }, revision);
      }),
    );
  }
  disconnect(id, revision) {
    const current = this.requireRevision(id, revision);
    destroyBackupKeys(this.root);
    return erasePlaintext(this.db, (erased) =>
      this.transaction(() => {
        if (this.dropCredential(id)) erased();
        this.db.prepare("DELETE FROM channel_pairing WHERE id=?").run(id);
        return this.write({ ...current, enabled: false, diagnostic: null }, revision);
      }),
    );
  }
  /**
   * Removes a channel with its token, pairing, inbox and outbox: a deleted user's
   * bot leaves no texts behind, and the agent may get another bot.
   */
  remove(id) {
    this.record(id);
    destroyBackupKeys(this.root);
    erasePlaintext(this.db, (erased) =>
      this.transaction(() => {
        for (const table of ["channel_inbox", "channel_outbox"])
          this.db.prepare(`DELETE FROM ${table} WHERE channel_id=?`).run(id);
        if (this.dropCredential(id)) erased();
        for (const table of [
          "channel_pairing",
          "channel_offsets",
          "channel_strangers",
          "channels",
        ])
          this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
      }),
    );
    this.onWrite?.(id);
  }
  pairing(id, revision, appUrl, language) {
    const current = this.requireRevision(id, revision);
    if (!this.secret(id)) throw assistantProblem("invalid");
    const address = appUrl === undefined ? current.appUrl || null : appOrigin(appUrl);
    const lang =
      language === undefined ? current.language || "de" : channelLanguage(language);
    const code = randomBytes(24).toString("base64url"),
      expiresAt = Date.now() + 600000;
    this.transaction(() => {
      this.write(
        { ...current, appUrl: address, language: lang, enabled: false, diagnostic: null },
        revision,
      );
      this.db
        .prepare(
          "INSERT INTO channel_pairing VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET digest=excluded.digest,expires=excluded.expires",
        )
        .run(id, hash(code), expiresAt);
    });
    return {
      code,
      expiresAt,
      url: `https://t.me/${current.username}?start=${code}`,
      channel: this.get(id),
    };
  }
  acceptPair(id, message) {
    if (
      message?.chat?.type !== "private" ||
      message.from?.is_bot !== false ||
      !Number.isSafeInteger(message.chat.id) ||
      message.chat.id <= 0 ||
      message.from.id !== message.chat.id
    )
      return false;
    const code = /^\/(?:start|pair) ([a-zA-Z0-9_-]{32})$/.exec(message.text || "")?.[1];
    const pairing = this.db.prepare("SELECT * FROM channel_pairing WHERE id=?").get(id);
    if (
      !code ||
      !pairing ||
      pairing.expires < Date.now() ||
      hash(code) !== pairing.digest
    )
      return false;
    const current = this.record(id);
    if (current.enabled) return false;
    const hasInbox = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='channel_inbox'")
      .get();
    if (
      hasInbox &&
      this.db
        .prepare(
          "SELECT 1 FROM channel_inbox WHERE channel_id=? AND json_extract(body,'$.state') NOT IN ('delivered','failed','cancelled','reviewed') LIMIT 1",
        )
        .get(id)
    )
      return false;
    const hasOutbox = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='channel_outbox'")
      .get();
    if (
      hasOutbox &&
      this.db
        .prepare(
          "SELECT 1 FROM channel_outbox WHERE channel_id=? AND state NOT IN ('delivered','reviewed') LIMIT 1",
        )
        .get(id)
    )
      return false;
    this.transaction(() => {
      this.write(
        {
          ...current,
          chatId: String(message.chat.id),
          userId: String(message.from.id),
          enabled: true,
          diagnostic: null,
        },
        current.revision,
      );
      this.db.prepare("DELETE FROM channel_pairing WHERE id=?").run(id);
    });
    return true;
  }
  offset(id) {
    return (
      this.db.prepare("SELECT offset FROM channel_offsets WHERE id=?").get(id)?.offset ||
      0
    );
  }
  // Not monotonic: Telegram may restart update ids after a week without
  // updates, and the next offset must follow the batch it actually returned.
  advance(id, offset) {
    this.db.prepare("UPDATE channel_offsets SET offset=? WHERE id=?").run(offset, id);
  }
  diagnostic(id, diagnostic, pollAfter = 0) {
    const record = this.record(id);
    this.db
      .prepare("UPDATE channels SET body=? WHERE id=?")
      .run(JSON.stringify({ ...record, diagnostic, pollAfter }), id);
    this.onWrite?.(id);
  }
  /**
   * Records that a stranger chat is told the bot is private. Returns false while
   * that chat was already told within the last day. Chats are stored hashed.
   */
  claimStrangerNotice(id, chatId, now) {
    const chat = hash(`${id}:${chatId}`);
    return this.transaction(() => {
      this.db
        .prepare("DELETE FROM channel_strangers WHERE notified<=?")
        .run(now - strangerQuietMs);
      return !!this.db
        .prepare("INSERT OR IGNORE INTO channel_strangers VALUES(?,?,?)")
        .run(id, chat, now).changes;
    });
  }
  // Diagnostic counters for messages ignored without reaching the model; they
  // do not change the revision the settings page edits against.
  countIgnored(id, kind) {
    const record = this.record(id);
    const ignoredMessages = { private: 0, group: 0, ...record.ignoredMessages };
    ignoredMessages[kind]++;
    this.db
      .prepare("UPDATE channels SET body=? WHERE id=?")
      .run(JSON.stringify({ ...record, ignoredMessages }), id);
    this.onWrite?.(id);
  }
  halt(id, diagnostic) {
    const current = this.record(id);
    this.transaction(() => {
      this.db.prepare("DELETE FROM channel_pairing WHERE id=?").run(id);
      this.write({ ...current, enabled: false, diagnostic }, current.revision);
    });
  }
  /** The adapter of the token backend's move and reconciliation (token-backend.js). */
  tokenStore() {
    const { origin, placement } = this.telegramBinding();
    return {
      kind: "telegram-channel",
      // Only markers of existing channels: an older build may have deleted the channel.
      markers: () =>
        this.db
          .prepare(
            "SELECT ref FROM channel_vault_refs WHERE id IN (SELECT id FROM channels) ORDER BY rowid",
          )
          .all()
          .map((row) => row.ref),
      plaintext: () =>
        this.db
          .prepare(
            "SELECT id, token FROM channel_credentials WHERE token<>'' ORDER BY rowid",
          )
          .all()
          .map((row) => ({ id: row.id, origin, placement, secret: row.token })),
      commit: (id, ref, secret) => {
        checkedRef(ref);
        // Update backups must not keep the moved bot token readable (as rotate).
        destroyBackupKeys(this.root);
        // The deleted row's bytes are overwritten, not left in a free page; the move
        // settles the database once after its commits.
        return withSecureDelete(this.db, () =>
          this.transaction(() => {
            if (
              !this.db
                .prepare("DELETE FROM channel_credentials WHERE id=? AND token=?")
                .run(id, secret).changes
            )
              return false;
            // A stale marker (an older build rotated the token beside it) gives way.
            this.db.prepare("DELETE FROM channel_vault_refs WHERE id=?").run(id);
            this.db.prepare("INSERT INTO channel_vault_refs VALUES (?,?)").run(id, ref);
            return true;
          }),
        );
      },
      settle: () => settleDatabase(this.db),
      takeIn: (ref, secret) =>
        this.transaction(() => {
          const rows = this.db
            .prepare("SELECT id FROM channel_vault_refs WHERE ref=?")
            .all(ref);
          for (const { id } of rows) {
            this.db.prepare("DELETE FROM channel_vault_refs WHERE id=?").run(id);
            // A plaintext token beside the marker was written later (by an older
            // build): it stays, and the vault's copy is done with.
            this.db
              .prepare("INSERT OR IGNORE INTO channel_credentials VALUES (?,?)")
              .run(id, secret);
          }
          return rows.length > 0;
        }),
    };
  }
  close() {
    this.db.close();
  }
}
function checkedRef(ref) {
  if (ref !== null && !validRef(ref)) throw assistantProblem("invalid");
}
