import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { privateDatabase } from "../../server/lib/private-database.js";
import {
  createBackupKey,
  readBackupKey,
} from "../../server/features/assistants/backup-credentials.js";
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-channels-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new ChannelStore({ dataDir });
  t.after(() => store.close());
  return { store, dataDir };
}
test("channel credentials are private, bot ownership unique and edits revision checked", (t) => {
  const { store } = fixture(t);
  const c = store.create({
    assistantId: "assistant",
    conversationId: "conversation",
    botId: 123,
    username: "test_bot",
    token: "123:private-token",
  });
  assert.equal(c.hasSecret, true);
  assert.equal(c.enabled, false);
  assert.ok(!JSON.stringify(store.list()).includes("private-token"));
  assert.throws(
    () =>
      store.create({
        assistantId: "other",
        conversationId: "c2",
        botId: 123,
        username: "test_bot",
        token: "123:other",
      }),
    { status: 409 },
  );
  assert.throws(() => store.update(c.id, { enabled: true }, c.revision), { status: 400 });
  assert.throws(() => store.update(c.id, { enabled: false }, 0), { status: 409 });
  store.disconnect(c.id, c.revision);
  assert.equal(store.get(c.id).hasSecret, false);
  assert.equal(store.secret(c.id), null);
});
test("pairing requires a current one-time code from a private human chat and persists exact identity", (t) => {
  const { store, dataDir } = fixture(t);
  const c = store.create({
    assistantId: "a",
    conversationId: "c",
    botId: 12,
    username: "test_bot",
    token: "12:private",
  });
  const pairing = store.pairing(c.id, c.revision);
  const message = {
    chat: { id: 42, type: "private" },
    from: { id: 42, is_bot: false },
    text: `/start ${pairing.code}`,
  };
  assert.equal(
    store.acceptPair(c.id, { ...message, chat: { id: -1, type: "group" } }),
    false,
  );
  assert.equal(store.acceptPair(c.id, { ...message, text: "/start wrong" }), false);
  assert.equal(store.acceptPair(c.id, message), true);
  assert.equal(store.acceptPair(c.id, message), false);
  assert.equal(store.get(c.id).chatId, "42");
  assert.equal(store.get(c.id).userId, "42");
  assert.equal(store.get(c.id).enabled, true);
  const reopened = new ChannelStore({ dataDir });
  t.after(() => reopened.close());
  assert.equal(reopened.get(c.id).chatId, "42");
  assert.ok(!JSON.stringify(store.list()).includes(pairing.code));
});
test("central speech credentials can be rotated or removed without exposing the key", (t) => {
  const { dataDir } = fixture(t);
  const speech = new SpeechConnections({ dataDir });
  t.after(() => speech.close());
  const saved = speech.save({
    apiKey: "private-deepgram",
    model: "nova-3",
    language: "auto",
    revision: 0,
  });
  assert.equal(saved.hasSecret, true);
  assert.ok(!JSON.stringify(saved).includes("private-deepgram"));
  const lease = speech.acquire();
  assert.equal(lease.apiKey, "private-deepgram");
  assert.throws(() => speech.save({ removeApiKey: true, revision: saved.revision }), {
    status: 409,
  });
  lease.release();
  speech.save({ removeApiKey: true, revision: saved.revision });
  assert.equal(speech.get().hasSecret, false);
  assert.throws(() => speech.acquire(), { status: 400 });
});

test("rotating or disconnecting a bot token destroys update backup keys first", (t) => {
  const { store, dataDir } = fixture(t);
  const keys = path.join(dataDir, "assistants", "backup-keys");
  const key = path.join(keys, "8b0c5f0e-8f43-4a8e-9a55-3c2f4c1d0e01.key");
  const seed = () => {
    fs.mkdirSync(keys, { recursive: true, mode: 0o700 });
    fs.writeFileSync(key, Buffer.alloc(32, 1), { mode: 0o600 });
  };
  const c = store.create({
    assistantId: "assistant",
    conversationId: "conversation",
    botId: 7,
    username: "key_bot",
    token: "7:first",
  });
  seed();
  assert.throws(() => store.rotate(c.id, "7:second", 0), { status: 409 });
  assert.equal(fs.existsSync(key), true, "a rejected rotation keeps the key");
  const rotated = store.rotate(c.id, "7:second", c.revision);
  assert.equal(fs.existsSync(key), false);
  seed();
  store.disconnect(c.id, rotated.revision);
  assert.equal(fs.existsSync(key), false);
});

const TOKEN = "123456:" + "A".repeat(35);
const telegramChannel = (store, extra = {}) =>
  store.create({
    assistantId: "assistant",
    conversationId: "conversation",
    botId: 123456,
    username: "vault_bot",
    token: TOKEN,
    ...extra,
  });
test("an existing database gains the marker table and its rows are unchanged", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-channels-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const old = privateDatabase(path.join(dataDir, "assistants"), "channels.sqlite");
  old.exec(`CREATE TABLE channels(id TEXT PRIMARY KEY, bot_id TEXT UNIQUE NOT NULL, assistant_id TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE TABLE channel_credentials(id TEXT PRIMARY KEY REFERENCES channels(id), token TEXT NOT NULL);`);
  const record = {
    id: "c1",
    provider: "telegram",
    assistantId: "a",
    botId: "1",
    revision: 1,
  };
  old
    .prepare("INSERT INTO channels VALUES (?,?,?,?,?)")
    .run("c1", "1", "a", 1, JSON.stringify(record));
  old.prepare("INSERT INTO channel_credentials VALUES (?,?)").run("c1", TOKEN);
  old.close();
  for (let round = 0; round < 2; round++) {
    const store = new ChannelStore({ dataDir });
    try {
      const columns = (table) =>
        store.db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => c.name);
      assert.deepEqual(columns("channel_credentials"), ["id", "token"]);
      assert.deepEqual(columns("channel_vault_refs"), ["id", "ref"]);
      assert.deepEqual(
        store.db
          .prepare("SELECT * FROM channel_credentials")
          .all()
          .map((r) => ({ ...r })),
        [{ id: "c1", token: TOKEN }],
      );
      assert.deepEqual(store.db.prepare("SELECT * FROM channel_vault_refs").all(), []);
      assert.equal(store.secret("c1"), TOKEN);
      assert.equal(store.marker("c1"), null);
    } finally {
      store.close();
    }
  }
});
test("the token store adapter follows the contract", async (t) => {
  const { store } = fixture(t);
  const { id } = telegramChannel(store);
  assert.deepEqual(store.telegramBinding(), {
    kind: "telegram-channel",
    origin: "https://api.telegram.org",
    placement: { in: "path", prefix: "bot" },
  });
  await checkTokenStoreAdapter(store.tokenStore(), {
    kind: "telegram-channel",
    id,
    origin: "https://api.telegram.org",
    placement: { in: "path", prefix: "bot" },
    secret: TOKEN,
  });
});
test("after commit and settle the token is in neither the database file nor its WAL", async (t) => {
  const { store, dataDir } = fixture(t);
  const { id } = telegramChannel(store);
  const adapter = store.tokenStore();
  assert.equal(adapter.commit(id, randomUUID(), TOKEN), true);
  adapter.settle();
  for (const name of ["channels.sqlite", "channels.sqlite-wal"]) {
    const file = path.join(dataDir, "assistants", name);
    assert.ok(!fs.existsSync(file) || !fs.readFileSync(file).includes(TOKEN), name);
  }
});
test("commit destroys the update backup keys", async (t) => {
  const { store } = fixture(t);
  const { id } = telegramChannel(store);
  const backup = randomUUID();
  await createBackupKey(store.root, backup);
  assert.ok(readBackupKey(store.root, backup));
  assert.equal(store.tokenStore().commit(id, randomUUID(), TOKEN), true);
  assert.equal(readBackupKey(store.root, backup), null);
});
test("secret() answers a ref for a marker, and null once the vault lacks it", (t) => {
  const { store } = fixture(t);
  const ref = randomUUID();
  const { id } = telegramChannel(store, { vaultRef: ref });
  assert.deepEqual(store.db.prepare("SELECT * FROM channel_credentials").all(), []);
  assert.deepEqual(
    store.db
      .prepare("SELECT * FROM channel_vault_refs")
      .all()
      .map((r) => ({ ...r })),
    [{ id, ref }],
  );
  assert.equal(store.marker(id), ref);
  let holds = true;
  store.tokens = { holds: (asked) => (assert.equal(asked, ref), holds) };
  assert.deepEqual(store.secret(id), { ref });
  assert.equal(store.get(id).hasSecret, true);
  holds = null;
  assert.deepEqual(store.secret(id), { ref });
  assert.equal(store.get(id).hasSecret, true);
  holds = false;
  assert.equal(store.secret(id), null);
  assert.equal(store.get(id).hasSecret, false);
});
test("rotate keeps either the token or a marker", (t) => {
  const { store } = fixture(t);
  const ref = randomUUID();
  const c = telegramChannel(store);
  const rotated = store.rotate(c.id, TOKEN, c.revision, { vaultRef: ref });
  assert.equal(store.marker(c.id), ref);
  store.rotate(c.id, TOKEN, rotated.revision);
  assert.equal(store.marker(c.id), null);
  assert.equal(store.secret(c.id), TOKEN);
});
test("markers() throws on a closed database", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-channels-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new ChannelStore({ dataDir });
  const adapter = store.tokenStore();
  store.close();
  assert.throws(() => adapter.markers());
  assert.throws(() => adapter.plaintext());
});
test("a channel holds a token or a marker, never both, and loses either with it", (t) => {
  const { store } = fixture(t);
  const count = (table, id) =>
    store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id=?`).get(id).n;
  const rows = (id) => [
    count("channel_credentials", id),
    count("channel_vault_refs", id),
  ];
  const c = telegramChannel(store, { vaultRef: randomUUID() });
  assert.deepEqual(rows(c.id), [0, 1]);
  const plain = store.rotate(c.id, TOKEN, c.revision);
  assert.deepEqual(rows(c.id), [1, 0]);
  const marked = store.rotate(c.id, TOKEN, plain.revision, { vaultRef: randomUUID() });
  assert.deepEqual(rows(c.id), [0, 1]);
  store.disconnect(c.id, marked.revision);
  assert.deepEqual(rows(c.id), [0, 0]);
  const other = store.create({
    assistantId: "other",
    conversationId: "c2",
    botId: 99,
    username: "other_bot",
    token: TOKEN,
    vaultRef: randomUUID(),
  });
  // remove() also clears the inbox and outbox the service's ledgers create.
  store.db.exec("CREATE TABLE channel_inbox(channel_id TEXT);");
  store.db.exec("CREATE TABLE channel_outbox(channel_id TEXT);");
  store.remove(other.id);
  assert.deepEqual(rows(other.id), [0, 0]);
  // An older AgentPier, which knows no marker table, removes a vault channel.
  const vaulted = telegramChannel(store, {
    assistantId: "vaulted",
    botId: 8,
    vaultRef: randomUUID(),
  });
  for (const table of [
    "channel_credentials",
    "channel_pairing",
    "channel_offsets",
    "channel_strangers",
    "channels",
  ])
    store.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(vaulted.id);
  // An older AgentPier writes two-column credential rows into the same database.
  const old = telegramChannel(store, { assistantId: "older", botId: 7 });
  store.db.prepare("DELETE FROM channel_credentials WHERE id=?").run(old.id);
  store.db.prepare("INSERT INTO channel_credentials VALUES (?,?)").run(old.id, TOKEN);
  assert.equal(store.secret(old.id), TOKEN);
});
// An older build rotated a vault channel's token: its plaintext row sits beside the
// stale marker.
function downgradedRotation(store) {
  const stale = randomUUID();
  const c = telegramChannel(store, { vaultRef: stale });
  const NEWER = "123456:" + "N".repeat(35);
  store.db.prepare("INSERT INTO channel_credentials VALUES (?,?)").run(c.id, NEWER);
  return { id: c.id, stale, NEWER };
}
test("take-in keeps a plaintext token written beside the marker", (t) => {
  const { store } = fixture(t);
  const { id, stale, NEWER } = downgradedRotation(store);
  const adapter = store.tokenStore();
  assert.equal(adapter.takeIn(randomUUID(), TOKEN), false);
  assert.equal(adapter.takeIn(stale, TOKEN), true);
  assert.equal(store.secret(id), NEWER);
  assert.equal(store.marker(id), null);
  assert.deepEqual(adapter.markers(), []);
  assert.equal(adapter.takeIn(stale, TOKEN), false);
});
test("the move replaces a stale marker and restores secure_delete", (t) => {
  const { store } = fixture(t);
  const { id, NEWER } = downgradedRotation(store);
  const adapter = store.tokenStore();
  const setting = () => store.db.prepare("PRAGMA secure_delete").get().secure_delete;
  const before = setting();
  const ref = randomUUID();
  assert.equal(adapter.commit(id, ref, NEWER), true);
  assert.equal(store.marker(id), ref);
  assert.deepEqual(adapter.plaintext(), []);
  assert.deepEqual(adapter.markers(), [ref]);
  assert.equal(setting(), before);
  // A refused commit restores it as well.
  assert.equal(adapter.commit(id, randomUUID(), NEWER), false);
  assert.equal(setting(), before);
});
// Every byte of the channel database while the store keeps it open.
const channelBytes = (dataDir) =>
  Buffer.concat(
    ["", "-wal", "-shm"].map((suffix) => {
      const file = path.join(dataDir, "assistants", `channels.sqlite${suffix}`);
      return fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
    }),
  );
test("rotating to a marker, disconnecting or removing leaves no byte of the token", (t) => {
  for (const change of [
    (store, c) => store.rotate(c.id, TOKEN, c.revision, { vaultRef: randomUUID() }),
    (store, c) => store.disconnect(c.id, c.revision),
    (store, c) => store.remove(c.id),
  ]) {
    const { store, dataDir } = fixture(t);
    // The tables the service's ledgers create, which remove() clears.
    store.db.exec("CREATE TABLE channel_inbox(channel_id TEXT);");
    store.db.exec("CREATE TABLE channel_outbox(channel_id TEXT);");
    const c = telegramChannel(store);
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    assert.ok(channelBytes(dataDir).includes(TOKEN));
    const setting = store.db.prepare("PRAGMA secure_delete").get().secure_delete;
    change(store, c);
    assert.equal(channelBytes(dataDir).includes(TOKEN), false, String(change));
    assert.equal(store.db.prepare("PRAGMA secure_delete").get().secure_delete, setting);
  }
});
test("marker rows of channels an older build deleted are dropped and not listed", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-channels-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new ChannelStore({ dataDir });
  const kept = randomUUID();
  const orphan = randomUUID();
  telegramChannel(store, { vaultRef: kept });
  const gone = store.create({
    assistantId: "other",
    conversationId: "c2",
    botId: 654321,
    username: "gone_bot",
    token: TOKEN,
    vaultRef: orphan,
  });
  // An older build removes a channel without knowing the marker table.
  for (const table of ["channel_offsets", "channels"])
    store.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(gone.id);
  assert.deepEqual(store.tokenStore().markers(), [kept]);
  store.close();
  const reopened = new ChannelStore({ dataDir });
  t.after(() => reopened.close());
  assert.deepEqual(
    reopened.db
      .prepare("SELECT ref FROM channel_vault_refs")
      .all()
      .map((row) => row.ref),
    [kept],
  );
});

// The owner's channel list marks where the token is kept (StorageMark): nothing
// without a vault, the vault for a marker it holds, missing for one it lacks, and a
// file with the backend's reason code.
test("tokenStorage() names where the bot token is kept, only in vault mode", (t) => {
  const { store } = fixture(t);
  const plain = telegramChannel(store);
  const ref = randomUUID();
  const vaulted = telegramChannel(store, {
    assistantId: "vaulted",
    conversationId: "vaulted-chat",
    botId: 654321,
    username: "other_bot",
    vaultRef: ref,
  });
  assert.deepEqual(store.tokenStorage(plain.id), {
    keyStorage: null,
    keyFileReason: null,
  });
  let holds = true;
  let reason = null;
  store.tokens = {
    mode: "vault",
    holds: () => holds,
    fileReasonFor: (kind) => (assert.equal(kind, "telegram-channel"), reason),
  };
  assert.deepEqual(store.tokenStorage(vaulted.id), {
    keyStorage: "vault",
    keyFileReason: null,
  });
  holds = false;
  assert.equal(store.tokenStorage(vaulted.id).keyStorage, "missing");
  reason = "no-forwarder";
  assert.deepEqual(store.tokenStorage(plain.id), {
    keyStorage: "file",
    keyFileReason: "no-forwarder",
  });
  // Never the token itself, and nothing stored in the channel's record.
  assert.doesNotMatch(JSON.stringify(store.tokenStorage(plain.id)), /AAAA/);
  assert.equal(store.get(plain.id).keyStorage, undefined);
});
