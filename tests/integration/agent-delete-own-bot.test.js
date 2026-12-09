// A permanent delete removes the agent's own Telegram bot (AGENTPIER-540): the bot row
// with its plaintext token in file mode, its marker and vault record in vault mode.
// Archive and delete refuse an agent while a bot is stored, so the bot here stands for
// older data those guards never saw (the senders' `connected` stub answers false).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { lifecycleFixture } from "../helpers/agent-lifecycle-fixture.js";
import { NativeTelegramStore } from "../../server/features/assistant-channels/native-telegram-store.js";

const BOT_ID = 4242;
const credential = [BOT_ID, "plain-words-bot-credential"].join(":");
const identity = { id: BOT_ID, username: "agent_one_bot", token: credential };

// A vault backend over a Map, as tests/unit/native-telegram-vault.test.js builds it.
function stubVault() {
  const records = new Map();
  return {
    mode: "vault",
    records,
    fileReasonFor: () => null,
    async put(binding, secret) {
      const ref = crypto.randomUUID();
      records.set(ref, { ...binding, secret });
      return ref;
    },
    async remove(ref) {
      records.delete(ref);
    },
    holds: (ref) => records.has(ref),
    record: (ref) => records.get(ref) ?? null,
  };
}

async function deleteAgent(f, agent) {
  const scheduled = [];
  f.assistants.telegramSenders.schedule = (ms) => scheduled.push(ms);
  const archived = await f.lifecycle.archive(agent.id, { revision: agent.revision });
  await f.lifecycle.delete(archived.id, { name: archived.name });
  return scheduled;
}

const rows = (f, table) =>
  f.channelStore.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
const databaseBytes = (f) =>
  ["channels.sqlite", "channels.sqlite-wal"]
    .map((name) => path.join(f.channelStore.root, name))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file).toString("latin1"))
    .join("");

test("a permanent delete removes the agent's bot and its plaintext token", async (t) => {
  const f = lifecycleFixture(t);
  const { agent } = f.populated();
  const other = f.populated("Other").agent;
  const bots = f.channels.nativeBots;
  bots.save(agent.id, { identity, people: [] }, null);
  bots.save(
    other.id,
    { identity: { ...identity, id: 4343, username: "agent_two_bot" }, people: [] },
    null,
  );
  assert.ok(databaseBytes(f).includes("plain-words-bot-credential"));
  const scheduled = await deleteAgent(f, agent);
  assert.equal(f.lifecycle.exists(agent.id), false);
  assert.equal(bots.get(agent.id), null);
  assert.equal(bots.plaintextToken(agent.id), null);
  // Another agent's bot stays.
  assert.ok(bots.get(other.id));
  assert.equal(rows(f, "native_telegram"), 1);
  assert.equal(rows(f, "native_telegram_credentials"), 1);
  // A running Gateway is brought to the stored bots once (telegram-senders.js).
  assert.deepEqual(scheduled, [0]);
  await bots.discard(other.id);
  assert.equal(databaseBytes(f).includes("plain-words-bot-credential"), false);
});

test("a permanent delete removes the bot's marker and vault record", async (t) => {
  const f = lifecycleFixture(t);
  const { agent } = f.populated();
  const vault = stubVault();
  const bots = new NativeTelegramStore({
    db: f.channelStore.db,
    root: f.channelStore.root,
    tokens: () => vault,
  });
  f.channels.nativeBots = bots;
  await bots.withToken(agent.id, credential, (vaultRef) =>
    bots.save(agent.id, { identity, people: [], vaultRef }, null),
  );
  assert.equal(vault.records.size, 1);
  assert.equal(rows(f, "native_telegram_credentials"), 0);
  const scheduled = await deleteAgent(f, agent);
  assert.equal(rows(f, "native_telegram"), 0);
  assert.equal(rows(f, "native_telegram_vault_refs"), 0);
  assert.equal(vault.records.size, 0);
  assert.deepEqual(scheduled, [0]);
});

test("a delete finishes when the bot's vault record cannot be removed", async (t) => {
  const f = lifecycleFixture(t);
  const { agent } = f.populated();
  const vault = stubVault();
  vault.remove = async () => {
    throw Object.assign(new Error("the vault does not answer"), { code: "ECONNREFUSED" });
  };
  const bots = new NativeTelegramStore({
    db: f.channelStore.db,
    root: f.channelStore.root,
    tokens: () => vault,
  });
  f.channels.nativeBots = bots;
  await bots.withToken(agent.id, credential, (vaultRef) =>
    bots.save(agent.id, { identity, people: [], vaultRef }, null),
  );
  const [ref] = vault.records.keys();
  const logged = [];
  for (const level of ["log", "info", "warn", "error"])
    t.mock.method(console, level, (...args) => logged.push(args.join(" ")));
  const scheduled = await deleteAgent(f, agent);
  assert.equal(f.lifecycle.exists(agent.id), false);
  assert.equal(rows(f, "native_telegram"), 0);
  assert.equal(rows(f, "native_telegram_vault_refs"), 0);
  assert.deepEqual(scheduled, [0]);
  // The record stays for the reconciliation, which removes records no bot names.
  assert.ok(vault.holds(ref));
  // One line says so, with the failure's code, never the ref or the bot credential.
  const kept = logged.filter((line) => line.includes("ECONNREFUSED"));
  assert.equal(kept.length, 1);
  for (const line of logged) {
    assert.equal(line.includes(ref), false);
    assert.equal(line.includes("plain-words-bot-credential"), false);
  }
});

test("a delete of an agent without a bot leaves the senders alone", async (t) => {
  const f = lifecycleFixture(t);
  const { agent } = f.populated();
  const scheduled = await deleteAgent(f, agent);
  assert.equal(f.lifecycle.exists(agent.id), false);
  assert.deepEqual(scheduled, []);
});
