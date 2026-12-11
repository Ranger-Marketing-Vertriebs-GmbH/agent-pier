// The Deepgram key in vault mode: SpeechConnections keeps a marker row
// (deepgram_vault_ref) instead of the key, puts a new key before its write and removes
// a ref nobody names afterwards. The vault is a stub over a Map.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import { dictationRoutes } from "../../server/http/routes/dictation.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { validSecret } from "../../server/features/ssh/vault-token-wire.js";
import { fixture, people, token } from "../helpers/assistant-telegram-senders-fixture.js";
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";

const KEY = "spoken-words-for-a-test";
const NEXT = "spoken-words-for-a-second-test";
const PLACEMENT = { in: "header", name: "authorization", prefix: "Token " };

/**
 * A vault token backend over a Map. `down` rejects every put as an unreachable vault;
 * `listed` false makes `holds` answer null (not answered yet); `noAccess` makes
 * `access` throw; `log` names each call.
 */
function stubVault({ mode = "vault" } = {}) {
  const records = new Map();
  const log = [];
  const backend = {
    mode,
    down: false,
    listed: true,
    noAccess: false,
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
    holds: (ref) => (mode !== "vault" ? false : backend.listed ? records.has(ref) : null),
    record: (ref) => {
      const entry = records.get(ref);
      return entry ? { ...entry, secret: undefined } : null;
    },
    access: (ref) => {
      if (mode !== "vault" || backend.noAccess) throw TypeError("no forwarder");
      return { ref, socketPath: "/tmp/apv-stub/forwarder.sock" };
    },
  };
  return backend;
}

function setup(t, { tokens = stubVault(), file = false } = {}) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dg-vault-")));
  const speech = new SpeechConnections({ dataDir, ...(!file && { tokens }) });
  t.after(() => {
    speech.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const count = (table) =>
    speech.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const file_ = path.join(dataDir, "speech", "connections.sqlite");
  const bytes = () =>
    ["", "-wal"]
      .map((suffix) => file_ + suffix)
      .filter((name) => fs.existsSync(name))
      .map((name) => fs.readFileSync(name));
  const save = (input) =>
    speech.withKey(input, (vaultRef) => speech.save(input, { vaultRef }));
  return { dataDir, speech, tokens, count, bytes, save };
}

test("a key saved in vault mode is a marker: no credentials row, hasSecret true, keyStorage vault", async (t) => {
  const s = setup(t);
  const saved = await s.save({ revision: 0, apiKey: KEY });
  assert.equal(s.count("credentials"), 0);
  assert.equal(s.count("deepgram_vault_ref"), 1);
  const ref = s.speech.marker();
  assert.deepEqual(s.speech.deepgramBinding(), {
    kind: "deepgram",
    origin: "https://api.deepgram.com",
    placement: PLACEMENT,
  });
  const record = s.tokens.records.get(ref);
  assert.equal(record.secret, KEY);
  assert.equal(record.kind, "deepgram");
  assert.equal(new URL(record.origin).hostname, "api.deepgram.com");
  assert.deepEqual(record.placement, PLACEMENT);
  assert.equal(saved.hasSecret, true);
  assert.equal(saved.keyStorage, "vault");
  assert.equal(saved.keyFileReason, null);
  assert.equal(s.speech.keyRevision(), 1);
  for (const content of s.bytes()) assert.ok(!content.includes(KEY));
});

test("acquire answers vaultRef and access for a marker, apiKey for a file", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, apiKey: KEY });
  const ref = s.speech.marker();
  const lease = s.speech.acquire();
  assert.equal(lease.vaultRef, ref);
  assert.deepEqual(lease.access, { ref, socketPath: "/tmp/apv-stub/forwarder.sock" });
  assert.equal("apiKey" in lease, false);
  assert.equal(lease.keyRevision, 1);
  assert.equal(s.speech.leases, 1);
  lease.release();
  lease.release();
  assert.equal(s.speech.leases, 0);
  // A vault that cannot forward: access is null, the lease still names the marker.
  s.tokens.noAccess = true;
  const blocked = s.speech.acquire();
  assert.equal(blocked.vaultRef, ref);
  assert.equal(blocked.access, null);
  blocked.release();

  // File mode: exactly today's lease and view.
  const f = setup(t, { file: true });
  const saved = await f.save({ revision: 0, apiKey: KEY });
  assert.equal(f.count("credentials"), 1);
  assert.equal(f.count("deepgram_vault_ref"), 0);
  assert.equal(saved.keyStorage, null);
  assert.equal(saved.keyFileReason, null);
  const file = f.speech.acquire();
  assert.equal(file.apiKey, KEY);
  assert.equal("vaultRef" in file, false);
  assert.equal("access" in file, false);
  file.release();
});

test("rotation, a failed write, a vault that does not answer, a short key (file, outside-limits)", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, apiKey: KEY });
  const old = s.speech.marker();
  s.tokens.log.length = 0;
  // Rotation: the new key is put first, the old ref removed after the write.
  await s.speech.withKey({ revision: 1, apiKey: NEXT }, (vaultRef) => {
    s.tokens.log.push("write");
    assert.equal(s.tokens.records.get(old).secret, KEY);
    assert.ok(vaultRef && vaultRef !== old);
    return s.speech.save({ revision: 1, apiKey: NEXT }, { vaultRef });
  });
  const current = s.speech.marker();
  assert.deepEqual(s.tokens.log, ["put", "write", `remove ${old}`]);
  assert.deepEqual([...s.tokens.records.keys()], [current]);
  assert.equal(s.tokens.records.get(current).secret, NEXT);
  assert.equal(s.count("credentials"), 0);

  // The store's write fails after the put: the new ref goes, the old key keeps working.
  await assert.rejects(
    s.speech.withKey({ revision: 2, apiKey: KEY }, (vaultRef) => {
      s.speech.db.exec("UPDATE settings SET revision=revision+1");
      return s.speech.save({ revision: 2, apiKey: KEY }, { vaultRef });
    }),
    { status: 409 },
  );
  assert.equal(s.speech.marker(), current);
  assert.deepEqual([...s.tokens.records.keys()], [current]);
  assert.equal(s.count("credentials"), 0);
  assert.equal(s.speech.get().keyStorage, "vault");

  // The write commits, then the callback throws (a refused restart): the stored
  // marker's record survives and the replaced one is gone.
  await assert.rejects(
    s.speech.withKey({ revision: 3, apiKey: KEY }, (vaultRef) => {
      s.speech.save({ revision: 3, apiKey: KEY }, { vaultRef });
      throw Object.assign(Error("restart"), { status: 409 });
    }),
    { status: 409 },
  );
  const after = s.speech.marker();
  assert.notEqual(after, current);
  assert.deepEqual([...s.tokens.records.keys()], [after]);
  assert.equal(s.tokens.records.get(after).secret, KEY);
  assert.equal(s.speech.get().hasSecret, true);

  // A vault that does not answer fails before anything is written.
  s.tokens.down = true;
  let wrote = false;
  const before = s.speech.get();
  await assert.rejects(
    s.speech.withKey({ revision: before.revision, apiKey: NEXT }, () => (wrote = true)),
    { status: 503 },
  );
  assert.equal(wrote, false);
  assert.deepEqual(s.speech.get(), before);
  assert.equal(s.speech.marker(), after);
  assert.deepEqual([...s.tokens.records.keys()], [after]);
  s.tokens.down = false;

  // A key below the vault's 8 characters stays a file and replaces the marker.
  await s.save({ revision: before.revision, apiKey: "short" });
  assert.equal(s.speech.marker(), null);
  assert.equal(s.count("credentials"), 1);
  assert.equal(s.tokens.records.size, 0);
  const view = s.speech.get();
  assert.equal(view.keyStorage, "file");
  assert.equal(view.keyFileReason, "outside-limits");
  assert.equal(s.speech.acquire().apiKey, "short");
});

test("removeApiKey removes the record and the marker", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, apiKey: KEY });
  // A plaintext row beside the marker, as an older build might write one.
  s.speech.db.prepare("INSERT INTO credentials VALUES (1,?)").run(NEXT);
  const saved = await s.save({ revision: 1, removeApiKey: true });
  assert.equal(s.tokens.records.size, 0);
  assert.equal(s.count("credentials"), 0);
  assert.equal(s.count("deepgram_vault_ref"), 0);
  assert.equal(saved.hasSecret, false);
  assert.equal(saved.keyStorage, null);
  assert.equal(s.speech.keyRevision(), 2);
  for (const content of s.bytes()) assert.ok(!content.includes(NEXT));
});

test("a marker the vault lacks: hasSecret false, keyStorage missing, acquire throws invalid", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, apiKey: KEY });
  const ref = s.speech.marker();
  // Not answered yet: the marker still counts.
  s.tokens.listed = false;
  assert.equal(s.speech.get().hasSecret, true);
  assert.equal(s.speech.get().keyStorage, "vault");
  s.speech.acquire().release();
  s.tokens.listed = true;
  s.tokens.records.delete(ref);
  const view = s.speech.get();
  assert.equal(view.hasSecret, false);
  assert.equal(view.keyStorage, "missing");
  assert.throws(() => s.speech.acquire(), { key: "invalid" });
  assert.equal(s.speech.leases, 0);
  assert.equal(s.speech.marker(), ref);
});

test("the adapter moves, refuses a changed key, takes in, and leaves no copy in the database file", async (t) => {
  const s = setup(t);
  // A plaintext key, as file mode (or an older build) writes it.
  s.speech.save({ revision: 0, apiKey: KEY });
  const adapter = s.speech.tokenStore();
  const { origin } = s.speech.deepgramBinding();
  await checkTokenStoreAdapter(adapter, {
    kind: "deepgram",
    id: "deepgram",
    origin,
    placement: PLACEMENT,
    secret: KEY,
  });
  // A real move: the commit removes the row, the settle every copy of it.
  const ref = (await s.tokens.put(s.speech.deepgramBinding(), KEY)) ?? assert.fail();
  assert.equal(adapter.commit("deepgram", ref, NEXT), false);
  assert.equal(adapter.commit("deepgram", ref, KEY), true);
  adapter.settle();
  assert.equal(s.count("credentials"), 0);
  assert.deepEqual(adapter.markers(), [ref]);
  assert.equal(s.speech.get().keyStorage, "vault");
  for (const content of s.bytes()) assert.ok(!content.includes(KEY));
  // A plaintext key an older build wrote beside the marker stays on take-in.
  s.speech.db.prepare("INSERT INTO credentials VALUES (1,?)").run(NEXT);
  assert.equal(adapter.takeIn(ref, KEY), true);
  assert.equal(s.speech.plaintextKey(), NEXT);
  assert.deepEqual(adapter.markers(), []);
});

test("refused input costs no record", async (t) => {
  const s = setup(t);
  for (const input of [
    { revision: 0, apiKey: KEY, model: "no spaces allowed" },
    { revision: 7, apiKey: KEY },
    { revision: 0, apiKey: KEY, removeApiKey: true },
    { revision: 0, apiKey: KEY, other: 1 },
  ])
    await assert.rejects(
      s.speech.withKey(input, () => assert.fail("no write")),
      (error) => ["invalid", "conflict"].includes(error.key),
    );
  assert.deepEqual(s.tokens.log, []);
  // A key in use (a running dictation) is refused before the put, too.
  await s.save({ revision: 0, apiKey: KEY });
  const lease = s.speech.acquire();
  s.tokens.log.length = 0;
  await assert.rejects(
    s.speech.withKey({ revision: 1, apiKey: NEXT }, () => 0),
    {
      key: "active",
    },
  );
  lease.release();
  assert.deepEqual(s.tokens.log, []);
  assert.equal(s.tokens.records.size, 1);
});

test("TelegramSenders.saveSpeech puts the key before its write and keeps the marker on a model change", async (t) => {
  const tokens = stubVault();
  const h = fixture(t, { tokens });
  h.speech.voice.tokens = tokens;
  const agent = h.agent();
  await h.senders.save(agent.id, { token: token(1), people, revision: null });
  tokens.log.length = 0;
  const saved = await h.senders.saveSpeech({ revision: 0, apiKey: KEY });
  assert.equal(saved.keyStorage, "vault");
  const ref = h.speech.marker();
  assert.equal(tokens.records.get(ref).kind, "deepgram");
  assert.deepEqual(tokens.log, ["put"]);
  const changed = await h.senders.saveSpeech({ revision: 1, model: "nova-2" });
  assert.equal(changed.model, "nova-2");
  assert.equal(h.speech.marker(), ref);
  assert.deepEqual(tokens.log, ["put"]);
  assert.equal(h.speech.keyRevision(), 1);
});

test("a ref the vault answers malformed fails the save with 503 before anything is written", async (t) => {
  const s = setup(t);
  await s.save({ revision: 0, apiKey: KEY });
  const old = s.speech.marker();
  const before = s.speech.get();
  s.tokens.put = async () => "not-a-ref";
  let wrote = false;
  await assert.rejects(
    s.speech.withKey({ revision: 1, apiKey: NEXT }, () => (wrote = true)),
    { status: 503, code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.equal(wrote, false);
  assert.deepEqual(s.speech.get(), before);
  assert.equal(s.speech.marker(), old);
  assert.deepEqual([...s.tokens.records.keys()], [old]);
  assert.equal(s.count("credentials"), 0);
});

test("a plaintext key replaced through save by one the vault takes leaves no copy in the database file", async (t) => {
  const s = setup(t);
  // A plaintext key, as file mode (or an older build) writes it.
  s.speech.save({ revision: 0, apiKey: KEY });
  assert.equal(s.count("credentials"), 1);
  await s.save({ revision: 1, apiKey: NEXT });
  assert.equal(s.count("credentials"), 0);
  assert.equal(s.tokens.records.get(s.speech.marker()).secret, NEXT);
  assert.equal(s.speech.get().keyStorage, "vault");
  for (const content of s.bytes()) assert.ok(!content.includes(KEY));
});

test("PUT /assistant-speech with agents off puts a new key into the vault before its write", async (t) => {
  const s = setup(t);
  const app = express();
  app.use(express.json());
  // The core speech route (dictation.js): with agents off there are no bots.
  app.use(
    "/api",
    dictationRoutes({
      config: { dataDir: s.dataDir },
      speech: s.speech,
      assistantTelegramSenders: null,
    }),
  );
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  t.after(() => server.close());
  const res = await fetch(
    `http://127.0.0.1:${server.address().port}/api/assistant-speech`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 0, apiKey: KEY }),
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.hasSecret, true);
  assert.equal(body.keyStorage, "vault");
  assert.ok(!JSON.stringify(body).includes(KEY));
  assert.deepEqual(s.tokens.log, ["put"]);
  assert.equal(s.tokens.records.get(s.speech.marker()).secret, KEY);
  assert.equal(s.count("credentials"), 0);
  for (const content of s.bytes()) assert.ok(!content.includes(KEY));
});
