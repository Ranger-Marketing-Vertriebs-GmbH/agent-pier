// The agents' own bot tokens in vault mode: NativeTelegramStore keeps a marker row
// (native_telegram_vault_refs) instead of the token, puts a new token before its write
// and removes a ref nobody names afterwards. The vault is a stub over a Map.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { NativeTelegramStore } from "../../server/features/assistant-channels/native-telegram-store.js";
import { createBackupKey } from "../../server/features/assistants/backup-credentials.js";
import { validSecret } from "../../server/features/ssh/vault-token-wire.js";
import { fixture, people, token } from "../helpers/assistant-telegram-senders-fixture.js";

const BOT_ID = 4242;
const TOKEN = [BOT_ID, "word".repeat(8) + "abc"].join(":");
const NEXT = [BOT_ID, "next".repeat(8) + "abc"].join(":");
const identity = (token = TOKEN) => ({ id: BOT_ID, username: "agent_one_bot", token });

/**
 * A vault token backend over a Map. `down` rejects every put as an unreachable vault;
 * `listed` false makes `holds` answer null (not answered yet); `log` names each call.
 */
function stubVault({ mode = "vault" } = {}) {
  const records = new Map();
  const log = [];
  const backend = {
    mode,
    down: false,
    listed: true,
    reason: null,
    records,
    log,
    fileReasonFor: () => (mode === "vault" ? backend.reason : null),
    async put(binding, secret) {
      log.push("put");
      if (backend.down)
        throw Object.assign(Error("vault unreachable"), {
          code: "SSH_VAULT_UNREACHABLE",
          status: 503,
        });
      if (mode !== "vault" || backend.fileReasonFor(binding.kind)) return null;
      if (!validSecret(binding.placement, secret, binding.kind)) return null;
      const ref = randomUUID();
      records.set(ref, { ref, ...binding, secret });
      return ref;
    },
    async remove(ref) {
      log.push(`remove ${ref}`);
      records.delete(ref);
    },
    holds: (ref) => (backend.listed ? records.has(ref) : null),
    record: (ref) => {
      const entry = records.get(ref);
      return entry ? { ...entry, secret: undefined } : null;
    },
  };
  return backend;
}

function setup(t, { tokens = stubVault(), file = false } = {}) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tg-vault-")));
  const channels = new ChannelStore({ dataDir });
  const open = () =>
    new NativeTelegramStore({
      db: channels.db,
      root: channels.root,
      ...(!file && { tokens: () => tokens }),
    });
  const store = open();
  t.after(() => {
    channels.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const count = (table) =>
    channels.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const bytes = () =>
    ["channels.sqlite", "channels.sqlite-wal"]
      .map((name) => path.join(channels.root, name))
      .filter((name) => fs.existsSync(name))
      .map((name) => fs.readFileSync(name));
  return { dataDir, channels, store, tokens, open, count, bytes };
}
const save = (s, id, token, revision = null) =>
  s.store.withToken(id, token, (vaultRef) =>
    s.store.save(
      id,
      { identity: token ? identity(token) : undefined, people: [], vaultRef },
      revision,
    ),
  );
// A plaintext row written as a file-mode (or older) build writes it.
const plaintextRow = (s, id, token) =>
  s.store.withToken(id, null, () =>
    s.store.save(id, { identity: identity(token), people: [], vaultRef: null }, null),
  );

test("a save in vault mode stores the marker and no token", async (t) => {
  const s = setup(t);
  await save(s, "a1", TOKEN);
  assert.equal(s.count("native_telegram_credentials"), 0);
  assert.equal(s.count("native_telegram_vault_refs"), 1);
  const ref = s.store.marker("a1");
  assert.equal(s.tokens.records.get(ref).secret, TOKEN);
  assert.equal(s.tokens.records.get(ref).kind, "agent-telegram");
  assert.equal(new URL(s.tokens.records.get(ref).origin).hostname, "api.telegram.org");
  assert.deepEqual(s.store.binding(), {
    kind: "agent-telegram",
    origin: "https://api.telegram.org",
    placement: { in: "path", prefix: "bot" },
  });
  assert.deepEqual(s.store.compiled(), [
    {
      assistantId: "a1",
      botId: String(BOT_ID),
      vault: true,
      tokenRevision: 1,
      people: [],
    },
  ]);
  assert.equal(s.store.botMarker(String(BOT_ID)), ref);
  assert.equal(s.store.botMarker("999"), undefined);
  const bot = s.store.get("a1");
  assert.equal(bot.keyStorage, "vault");
  assert.equal(bot.keyFileReason, null);
  const body = s.channels.db
    .prepare("SELECT body FROM native_telegram WHERE assistant_id='a1'")
    .get().body;
  assert.equal(JSON.parse(body).keyStorage, undefined);
  for (const content of s.bytes()) assert.ok(!content.includes(TOKEN));
});

test("file mode compiles exactly today's shape", async (t) => {
  const s = setup(t, { file: true });
  await save(s, "a1", TOKEN);
  assert.equal(s.count("native_telegram_credentials"), 1);
  assert.equal(s.count("native_telegram_vault_refs"), 0);
  const [entry] = s.store.compiled();
  assert.deepEqual(Object.keys(entry), [
    "assistantId",
    "botId",
    "token",
    "tokenRevision",
    "people",
  ]);
  assert.equal(entry.token, TOKEN);
  assert.equal(s.store.botMarker(String(BOT_ID)), null);
  const bot = s.store.get("a1");
  assert.equal(bot.keyStorage, null);
  assert.equal(bot.keyFileReason, null);
});

test("a rotation puts the new token first and removes the old ref afterwards", async (t) => {
  const s = setup(t);
  const first = await save(s, "a1", TOKEN);
  const old = s.store.marker("a1");
  s.tokens.log.length = 0;
  await s.store.withToken("a1", NEXT, (vaultRef) => {
    s.tokens.log.push("write");
    // The old key keeps working until the write has stored the new marker.
    assert.equal(s.tokens.records.get(old).secret, TOKEN);
    assert.ok(vaultRef && vaultRef !== old);
    return s.store.save(
      "a1",
      { identity: identity(NEXT), people: [], vaultRef },
      first.revision,
    );
  });
  const ref = s.store.marker("a1");
  assert.deepEqual(s.tokens.log, ["put", "write", `remove ${old}`]);
  assert.deepEqual([...s.tokens.records.keys()], [ref]);
  assert.equal(s.tokens.records.get(ref).secret, NEXT);
  assert.equal(s.count("native_telegram_credentials"), 0);
  assert.equal(s.store.compiled()[0].tokenRevision, 2);
  // A token that stays a file replaces the marker: no plaintext beside a marker.
  s.tokens.reason = "update-needed";
  await save(s, "a1", TOKEN, s.store.get("a1").revision);
  assert.equal(s.store.marker("a1"), null);
  assert.equal(s.count("native_telegram_credentials"), 1);
  assert.equal(s.tokens.records.size, 0);
});

test("a write that fails removes the new ref and keeps the old marker", async (t) => {
  const s = setup(t);
  const first = await save(s, "a1", TOKEN);
  const old = s.store.marker("a1");
  // A stale revision: the store's write refuses after the put.
  await assert.rejects(save(s, "a1", NEXT, first.revision + 1), { status: 409 });
  assert.equal(s.store.marker("a1"), old);
  assert.deepEqual([...s.tokens.records.keys()], [old]);
  assert.equal(s.tokens.records.get(old).secret, TOKEN);
  assert.equal(s.count("native_telegram_credentials"), 0);
  assert.equal(s.store.get("a1").keyStorage, "vault");
  // A write that throws on its own (a refused restart) also takes the new ref back.
  await assert.rejects(
    s.store.withToken("a1", NEXT, async () => {
      throw Object.assign(Error("restart"), { status: 409 });
    }),
    { status: 409 },
  );
  assert.deepEqual([...s.tokens.records.keys()], [old]);
  assert.equal(s.store.marker("a1"), old);
});

test("the write commits, then the callback throws: the marker's record survives and the old record is gone", async (t) => {
  const s = setup(t);
  const first = await save(s, "a1", TOKEN);
  const old = s.store.marker("a1");
  // The store wrote the new marker; the Gateway restart around it failed afterwards.
  await assert.rejects(
    s.store.withToken("a1", NEXT, (vaultRef) => {
      s.store.save(
        "a1",
        { identity: identity(NEXT), people: [], vaultRef },
        first.revision,
      );
      throw Object.assign(Error("restart failed"), { status: 503 });
    }),
    { status: 503 },
  );
  const ref = s.store.marker("a1");
  assert.ok(ref && ref !== old);
  assert.deepEqual([...s.tokens.records.keys()], [ref]);
  assert.equal(s.tokens.records.get(ref).secret, NEXT);
  assert.equal(s.store.get("a1").keyStorage, "vault");
  assert.equal(s.count("native_telegram_credentials"), 0);
});

test("a ref the vault answers malformed fails the save with 503 before anything is written", async (t) => {
  const s = setup(t);
  await save(s, "a1", TOKEN);
  const old = s.store.marker("a1");
  s.tokens.put = async () => "not-a-ref";
  let wrote = false;
  await assert.rejects(
    s.store.withToken("a1", NEXT, () => (wrote = true)),
    { status: 503 },
  );
  assert.equal(wrote, false);
  assert.equal(s.store.marker("a1"), old);
  assert.deepEqual([...s.tokens.records.keys()], [old]);
  assert.equal(s.count("native_telegram_credentials"), 0);
});

test("a vault that does not answer fails the save before anything is written", async (t) => {
  const s = setup(t);
  const first = await save(s, "a1", TOKEN);
  const old = s.store.marker("a1");
  s.tokens.down = true;
  let wrote = false;
  await assert.rejects(
    s.store.withToken("a1", NEXT, () => (wrote = true)),
    { status: 503 },
  );
  await assert.rejects(save(s, "a2", NEXT), { status: 503 });
  assert.equal(wrote, false);
  assert.equal(s.store.get("a2"), null);
  assert.equal(s.store.get("a1").revision, first.revision);
  assert.equal(s.store.marker("a1"), old);
  assert.deepEqual([...s.tokens.records.keys()], [old]);
  assert.equal(s.count("native_telegram_credentials"), 0);
});

test("a token the vault cannot take stays a file with outside-limits", async (t) => {
  const s = setup(t);
  const short = "1:short";
  await save(s, "a1", short);
  assert.equal(s.count("native_telegram_credentials"), 1);
  assert.equal(s.count("native_telegram_vault_refs"), 0);
  assert.equal(s.tokens.records.size, 0);
  const file = s.store.get("a1");
  assert.equal(file.keyStorage, "file");
  assert.equal(file.keyFileReason, "outside-limits");
  assert.equal(s.store.compiled()[0].token, short);
  // A vault that needs an update keeps any token a file, with that reason.
  s.tokens.reason = "update-needed";
  const bot = s.store.get("a1");
  assert.equal(bot.keyStorage, "file");
  assert.equal(bot.keyFileReason, "update-needed");
});

test("a marker the vault lacks is not compiled and reads as missing", async (t) => {
  const s = setup(t);
  await save(s, "a1", TOKEN);
  const ref = s.store.marker("a1");
  // Not answered yet: the marker still counts.
  s.tokens.listed = false;
  assert.equal(s.store.compiled().length, 1);
  assert.equal(s.store.get("a1").keyStorage, "vault");
  s.tokens.listed = true;
  s.tokens.records.delete(ref);
  assert.deepEqual(s.store.compiled(), []);
  assert.equal(s.store.get("a1").keyStorage, "missing");
  assert.equal(s.store.marker("a1"), ref);
});

test("removing the bot removes its record and both rows", async (t) => {
  const s = setup(t);
  const first = await save(s, "a1", TOKEN);
  // A plaintext row beside the marker, as an older build might leave one.
  s.channels.db
    .prepare("INSERT INTO native_telegram_credentials VALUES (?,?)")
    .run("a1", NEXT);
  await s.store.withToken("a1", null, () => s.store.remove("a1", first.revision));
  assert.equal(s.tokens.records.size, 0);
  assert.equal(s.count("native_telegram"), 0);
  assert.equal(s.count("native_telegram_credentials"), 0);
  assert.equal(s.count("native_telegram_vault_refs"), 0);
  for (const content of s.bytes()) assert.ok(!content.includes(NEXT));
});

test("the adapter moves a plaintext token: commit destroys the backup keys first and leaves no copy in the database file", async (t) => {
  const s = setup(t);
  await plaintextRow(s, "a1", TOKEN);
  const adapter = s.store.tokenStore();
  assert.equal(adapter.kind, "agent-telegram");
  assert.deepEqual(adapter.markers(), []);
  assert.deepEqual(adapter.plaintext(), [
    {
      id: "a1",
      origin: "https://api.telegram.org",
      placement: { in: "path", prefix: "bot" },
      secret: TOKEN,
    },
  ]);
  const keyFolder = path.join(s.channels.root, "backup-keys");
  // Backup keys that cannot be destroyed keep the token where it is.
  fs.writeFileSync(keyFolder, "");
  const blocked = randomUUID();
  assert.throws(() => adapter.commit("a1", blocked, TOKEN));
  assert.equal(s.count("native_telegram_credentials"), 1);
  assert.equal(s.count("native_telegram_vault_refs"), 0);
  fs.rmSync(keyFolder);
  await createBackupKey(s.channels.root, randomUUID());
  const ref = (await s.tokens.put(s.store.binding(), TOKEN)) ?? assert.fail();
  assert.equal(adapter.commit("a1", ref, TOKEN), true);
  assert.deepEqual(
    fs.readdirSync(keyFolder).filter((name) => name.endsWith(".key")),
    [],
  );
  adapter.settle();
  assert.equal(s.count("native_telegram_credentials"), 0);
  assert.deepEqual(adapter.markers(), [ref]);
  assert.deepEqual(adapter.plaintext(), []);
  for (const content of s.bytes()) assert.ok(!content.includes(TOKEN));
});

test("commit refuses a token that changed meanwhile; takeIn writes the token back and drops the marker", async (t) => {
  const s = setup(t);
  await plaintextRow(s, "a1", TOKEN);
  const adapter = s.store.tokenStore();
  assert.equal(adapter.commit("a1", randomUUID(), NEXT), false);
  assert.equal(s.store.marker("a1"), null);
  assert.equal(s.count("native_telegram_credentials"), 1);
  const ref = randomUUID();
  assert.equal(adapter.commit("a1", ref, TOKEN), true);
  assert.equal(adapter.takeIn(randomUUID(), NEXT), false);
  assert.equal(adapter.takeIn(ref, TOKEN), true);
  assert.equal(s.store.marker("a1"), null);
  assert.equal(s.store.compiled()[0].token, TOKEN);
  assert.deepEqual(adapter.markers(), []);
});

test("marker rows of bots that are gone are dropped when the store opens", async (t) => {
  const s = setup(t);
  await save(s, "a1", TOKEN);
  const kept = s.store.marker("a1");
  // An older build deletes a bot without knowing its marker.
  s.channels.db
    .prepare("INSERT INTO native_telegram_vault_refs VALUES (?,?)")
    .run("gone", randomUUID());
  assert.deepEqual(s.store.tokenStore().markers(), [kept]);
  s.open();
  assert.deepEqual(
    s.channels.db
      .prepare("SELECT assistant_id AS id, ref FROM native_telegram_vault_refs")
      .all()
      .map((row) => ({ ...row })),
    [{ id: "a1", ref: kept }],
  );
});

test("TelegramSenders.save and remove go through withToken", async (t) => {
  const tokens = stubVault();
  const h = fixture(t, { tokens });
  const agent = h.agent();
  const store = h.channels.nativeBots;
  const created = await h.senders.save(agent.id, {
    token: token(1),
    people,
    revision: null,
  });
  const ref = store.marker(agent.id);
  assert.ok(ref);
  assert.equal(tokens.records.get(ref).kind, "agent-telegram");
  assert.equal(created.bot.keyStorage, "vault");
  assert.equal(
    h.channels.store.db
      .prepare("SELECT count(*) AS n FROM native_telegram_credentials")
      .get().n,
    0,
  );
  await h.senders.remove(agent.id, created.bot.revision);
  assert.equal(tokens.records.size, 0);
  assert.equal(store.marker(agent.id), null);
});
