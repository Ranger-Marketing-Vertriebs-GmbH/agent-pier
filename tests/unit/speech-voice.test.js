import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import {
  SpeechOutput,
  SpeechOutputError,
  speechFailure,
} from "../../server/features/speech/speech-output.js";
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";

// Synthetic, assembled at runtime: no key-shaped literal in the source.
const openaiKey = ["sk", "openai", "fixture", "x".repeat(16)].join("-");
const elevenKey = ["el", "fixture", "x".repeat(16)].join("-");

async function connections(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-voice-"));
  const speech = new SpeechConnections({ dataDir });
  speech.dataDir = dataDir;
  t.after(async () => {
    speech.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return speech;
}

test("voice keys are stored but never returned", async (t) => {
  const { voice } = await connections(t);
  assert.deepEqual(voice.get(), {
    revision: 0,
    provider: "openai",
    openaiVoice: "coral",
    elevenlabsVoice: "JBFqnCBsd6RMkjVDRZzb",
    hasOpenaiKey: false,
    hasElevenlabsKey: false,
  });
  assert.deepEqual(voice.status(), {
    available: false,
    provider: "openai",
    reason: "voiceMissing",
  });
  const saved = voice.save({ revision: 0, openaiApiKey: openaiKey, openaiVoice: "nova" });
  assert.equal(saved.hasOpenaiKey, true);
  assert.equal(JSON.stringify(saved).includes(openaiKey), false);
  assert.deepEqual(voice.status(), { available: true, provider: "openai" });
  assert.deepEqual(voice.acquire(), {
    provider: "openai",
    voice: "nova",
    apiKey: openaiKey,
  });
  // ElevenLabs chosen without its key: not usable, and the OpenAI key stays.
  const switched = voice.save({
    revision: 1,
    provider: "elevenlabs",
    elevenlabsApiKey: elevenKey,
  });
  assert.equal(JSON.stringify(switched).includes(elevenKey), false);
  assert.equal(voice.acquire().apiKey, elevenKey);
  voice.save({ revision: 2, removeElevenlabsApiKey: true });
  assert.equal(voice.acquire(), null);
  assert.equal(voice.status().reason, "voiceMissing");
  assert.equal(voice.get().hasOpenaiKey, true);
});

test("voice settings refuse unknown fields, bad values and stale revisions", async (t) => {
  const { voice } = await connections(t);
  for (const input of [
    { revision: 0, apiKey: "x" },
    { revision: 0, provider: "chatgpt" },
    { revision: 0, openaiVoice: "robot" },
    { revision: 0, elevenlabsVoice: "../voices" },
    { revision: 0, openaiApiKey: "with space" },
    { revision: 0, openaiApiKey: "k", removeOpenaiApiKey: true },
    null,
  ])
    assert.throws(() => voice.save(input), { status: 400 });
  assert.throws(() => voice.save({ revision: 5 }), { status: 409 });
  assert.equal(voice.get().revision, 0);
});

function fakeVoices(lease) {
  return {
    acquire: () => lease,
    status: () => ({ available: true, provider: lease.provider }),
  };
}
const audio = (bytes = [1, 2, 3]) =>
  new Response(new Uint8Array(bytes), { headers: { "content-type": "audio/mpeg" } });
async function read(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

test("OpenAI and ElevenLabs get the reply with the stored key and voice", async () => {
  const calls = [];
  const audits = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return audio();
  };
  const openai = new SpeechOutput({
    voices: () => fakeVoices({ provider: "openai", voice: "nova", apiKey: openaiKey }),
    fetchImpl,
    audit: { append: (event) => audits.push(event) },
  });
  const spoken = await openai.synthesize({ holder: "a", text: "Hallo." });
  assert.equal(spoken.mime, "audio/mpeg");
  assert.deepEqual([...(await read(spoken.stream))], [1, 2, 3]);
  assert.equal(calls[0].url, "https://api.openai.com/v1/audio/speech");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${openaiKey}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: "gpt-4o-mini-tts",
    voice: "nova",
    input: "Hallo.",
    response_format: "mp3",
  });
  assert.equal(calls[0].init.redirect, "error");
  const eleven = new SpeechOutput({
    voices: () =>
      fakeVoices({
        provider: "elevenlabs",
        voice: "JBFqnCBsd6RMkjVDRZzb",
        apiKey: elevenKey,
      }),
    fetchImpl,
  });
  await read((await eleven.synthesize({ holder: "a", text: "Hi." })).stream);
  const url = new URL(calls[1].url);
  assert.equal(url.pathname, "/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb/stream");
  assert.equal(url.searchParams.get("output_format"), "mp3_44100_128");
  assert.equal(calls[1].init.headers["xi-api-key"], elevenKey);
  assert.equal(JSON.parse(calls[1].init.body).model_id, "eleven_multilingual_v2");
  // The audit names the use and its length, never the text or the key.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(audits[0].details.kind, "speech-output");
  assert.equal(audits[0].details.count, 6);
  assert.equal(JSON.stringify(audits).includes("Hallo"), false);
});

test("upstream refusals become stable codes without upstream text or key", async () => {
  for (const [status, code] of [
    [401, "auth"],
    [402, "quota"],
    [429, "upstreamBusy"],
    [400, "rejected"],
    [500, "failed"],
  ]) {
    assert.equal(speechFailure(status), code);
    const output = new SpeechOutput({
      voices: () => fakeVoices({ provider: "openai", voice: "nova", apiKey: openaiKey }),
      fetchImpl: async () => new Response(`{"error":"bad key ${openaiKey}"}`, { status }),
    });
    await assert.rejects(output.synthesize({ holder: "a", text: "x" }), (error) => {
      assert.ok(error instanceof SpeechOutputError);
      assert.equal(error.code, code);
      assert.equal(error.message.includes(openaiKey), false);
      return true;
    });
  }
  const missing = new SpeechOutput({ voices: () => ({ acquire: () => null }) });
  await assert.rejects(missing.synthesize({ holder: "a", text: "x" }), {
    code: "voiceMissing",
  });
  const off = new SpeechOutput({ voices: () => null });
  assert.deepEqual(off.status(), { available: false, reason: "agentsOff" });
});

test("one reading per login at a time and a start window", async () => {
  let now = 0;
  const output = new SpeechOutput({
    voices: () => fakeVoices({ provider: "openai", voice: "nova", apiKey: openaiKey }),
    fetchImpl: async () => audio(),
    clock: { now: () => now },
    limits: { starts: 2 },
  });
  const first = await output.synthesize({ holder: "a", text: "x" });
  await assert.rejects(output.synthesize({ holder: "a", text: "x" }), { code: "busy" });
  await read(first.stream);
  await new Promise((resolve) => setImmediate(resolve));
  await read((await output.synthesize({ holder: "a", text: "x" })).stream);
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(output.synthesize({ holder: "a", text: "x" }), {
    code: "rateLimited",
  });
  now += 11 * 60 * 1000;
  await read((await output.synthesize({ holder: "a", text: "x" })).stream);
});

test("a reading longer than the byte cap ends", async () => {
  const output = new SpeechOutput({
    voices: () => fakeVoices({ provider: "openai", voice: "nova", apiKey: openaiKey }),
    fetchImpl: async () => audio(new Array(64).fill(1)),
    limits: { maxBytes: 10 },
  });
  const spoken = await output.synthesize({ holder: "a", text: "x" });
  await assert.rejects(read(spoken.stream), { code: "tooLong" });
});

// The token backend seam (server/features/ssh/token-backend.js) in the voice store.
const OPENAI_BINDING = {
  origin: "https://api.openai.com",
  placement: { in: "header", name: "authorization", prefix: "Bearer " },
};
const ELEVEN_BINDING = {
  origin: "https://api.elevenlabs.io",
  placement: { in: "header", name: "xi-api-key", prefix: "" },
};

// A vault backend stand-in: `held` decides holds(); every put and remove is recorded.
function fakeTokens({ held = new Set(), answered = true } = {}) {
  const puts = [];
  const removed = [];
  return {
    mode: "vault",
    puts,
    removed,
    held,
    async put(binding, secret) {
      const ref = randomUUID();
      puts.push({ binding, secret, ref });
      held.add(ref);
      return ref;
    },
    async remove(ref) {
      removed.push(ref);
      held.delete(ref);
    },
    holds: (ref) => (answered ? held.has(ref) : null),
    access: (ref) => ({ ref, fetchImpl: async () => audio() }),
  };
}

function databaseBytes(speech) {
  const file = path.join(speech.dataDir, "speech", "connections.sqlite");
  return Buffer.concat(
    ["", "-wal"].map((suffix) => {
      try {
        return readFileSync(file + suffix);
      } catch {
        return Buffer.alloc(0);
      }
    }),
  );
}

test("the token store adapter follows the contract for each provider", async (t) => {
  for (const [provider, binding, input] of [
    ["openai", OPENAI_BINDING, { openaiApiKey: openaiKey }],
    ["elevenlabs", ELEVEN_BINDING, { elevenlabsApiKey: elevenKey }],
  ]) {
    const { voice } = await connections(t);
    assert.deepEqual(voice.speechBinding(provider), { kind: "speech", ...binding });
    voice.save({ revision: 0, ...input });
    await checkTokenStoreAdapter(voice.tokenStore(), {
      kind: "speech",
      id: provider,
      ...binding,
      secret: Object.values(input)[0],
    });
  }
});

test("after commit and settle the key is in neither the database file nor its WAL", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  voice.save({ revision: 0, openaiApiKey: openaiKey, elevenlabsApiKey: elevenKey });
  assert.ok(databaseBytes(speech).includes(openaiKey));
  const adapter = voice.tokenStore();
  assert.equal(adapter.commit("openai", randomUUID(), openaiKey), true);
  assert.equal(adapter.commit("elevenlabs", randomUUID(), elevenKey), true);
  adapter.settle();
  const bytes = databaseBytes(speech);
  assert.ok(bytes.length > 0);
  assert.equal(bytes.includes(openaiKey), false);
  assert.equal(bytes.includes(elevenKey), false);
  assert.equal(adapter.markers().length, 2);
});

const tableRows = (speech, table) =>
  speech.db
    .prepare(`SELECT * FROM ${table} ORDER BY provider`)
    .all()
    .map((row) => ({ ...row }));
const columnsOf = (speech, table) =>
  speech.db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((column) => column.name);

test("an existing database gains the marker table and its rows are unchanged", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-voice-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "speech", "connections.sqlite");
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const old = new DatabaseSync(file);
  old.exec(
    "CREATE TABLE voice_credentials(provider TEXT PRIMARY KEY, api_key TEXT NOT NULL); INSERT INTO voice_credentials VALUES('openai','old-key');",
  );
  old.close();
  await fs.chmod(file, 0o600);
  for (let round = 0; round < 2; round++) {
    const speech = new SpeechConnections({ dataDir });
    assert.deepEqual(columnsOf(speech, "voice_vault_refs"), ["provider", "ref"]);
    assert.deepEqual(tableRows(speech, "voice_credentials"), [
      { provider: "openai", api_key: "old-key" },
    ]);
    assert.deepEqual(tableRows(speech, "voice_vault_refs"), []);
    assert.equal(speech.voice.get().hasOpenaiKey, true);
    assert.equal(speech.voice.acquire().apiKey, "old-key");
    assert.equal(speech.voice.marker("openai"), null);
    speech.close();
  }
});

test("voice_credentials keeps exactly two columns, so older builds can still write it", async (t) => {
  const speech = await connections(t);
  assert.deepEqual(columnsOf(speech, "voice_credentials"), ["provider", "api_key"]);
  speech.voice.tokens = fakeTokens();
  await speech.voice.saveKeys({ revision: 0, openaiApiKey: openaiKey });
  assert.deepEqual(columnsOf(speech, "voice_credentials"), ["provider", "api_key"]);
  // An older build's own write and read: a provider in the vault reads as no key there.
  speech.db.prepare("INSERT INTO voice_credentials VALUES(?,?)").run("elevenlabs", "k");
  assert.deepEqual(tableRows(speech, "voice_credentials"), [
    { provider: "elevenlabs", api_key: "k" },
  ]);
});

test("saveKeys in file mode equals save", async (t) => {
  const a = await connections(t);
  const b = await connections(t);
  const input = { revision: 0, openaiApiKey: openaiKey, openaiVoice: "nova" };
  const saved = await a.voice.saveKeys(input);
  assert.deepEqual(saved, b.voice.save(input));
  assert.deepEqual(tableRows(a, "voice_credentials"), [
    { provider: "openai", api_key: openaiKey },
  ]);
  assert.deepEqual(tableRows(a, "voice_vault_refs"), []);
  assert.equal(a.voice.marker("openai"), null);
  assert.deepEqual(a.voice.acquire(), b.voice.acquire());
  const removed = await a.voice.saveKeys({ revision: 1, removeOpenaiApiKey: true });
  assert.equal(removed.hasOpenaiKey, false);
  assert.equal(a.db.prepare("SELECT count(*) AS n FROM voice_credentials").get().n, 0);
});

test("saveKeys refuses what save refuses before any put", async (t) => {
  const { voice } = await connections(t);
  const tokens = fakeTokens();
  voice.tokens = tokens;
  await assert.rejects(voice.saveKeys({ revision: 5, openaiApiKey: openaiKey }), {
    status: 409,
  });
  for (const input of [
    { revision: 0, apiKey: "x" },
    { revision: 0, openaiApiKey: "with space" },
    { revision: 0, openaiApiKey: "k", removeOpenaiApiKey: true },
    { revision: 0, elevenlabsApiKey: elevenKey, provider: "chatgpt" },
    null,
  ])
    await assert.rejects(voice.saveKeys(input), { status: 400 });
  assert.deepEqual(tokens.puts, []);
  assert.deepEqual(voice.get().revision, 0);
  // check() throws exactly what save throws.
  assert.throws(() => voice.check({ revision: 5 }), { status: 409 });
  assert.throws(() => voice.check({ revision: 0, provider: "x" }), { status: 400 });
});

test("keys() and acquire() treat a marker the vault lacks as no key", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  const tokens = fakeTokens();
  voice.tokens = tokens;
  const saved = await voice.saveKeys({ revision: 0, openaiApiKey: openaiKey });
  assert.equal(saved.hasOpenaiKey, true);
  const ref = voice.marker("openai");
  assert.equal(tokens.puts[0].ref, ref);
  assert.deepEqual(tokens.puts[0].binding, { kind: "speech", ...OPENAI_BINDING });
  const lease = voice.acquire();
  assert.equal(lease.provider, "openai");
  assert.equal(lease.apiKey, undefined);
  assert.equal(lease.access.ref, ref);
  assert.deepEqual(tableRows(speech, "voice_credentials"), []);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), [{ provider: "openai", ref }]);
  // A vault that has not answered yet keeps the key.
  voice.tokens = fakeTokens({ held: new Set(), answered: false });
  assert.ok(voice.keys().has("openai"));
  assert.equal(voice.acquire().access.ref, ref);
  // One that lists no such ref does not.
  voice.tokens = fakeTokens({ held: new Set() });
  assert.equal(voice.keys().has("openai"), false);
  assert.equal(voice.get().hasOpenaiKey, false);
  assert.equal(voice.acquire(), null);
  assert.equal(voice.status().reason, "voiceMissing");
  // The marker stays: the reconciliation decides about it.
  assert.equal(voice.marker("openai"), ref);
});

test("a marker the backend cannot use through a forwarder makes acquire answer null", async (t) => {
  const { voice } = await connections(t);
  const tokens = fakeTokens();
  voice.tokens = tokens;
  await voice.saveKeys({ revision: 0, openaiApiKey: openaiKey });
  tokens.access = () => {
    throw new TypeError("The vault serves no forwarder");
  };
  assert.equal(voice.acquire(), null);
  const output = new SpeechOutput({
    voices: () => voice,
    fetchImpl: async () => assert.fail("no request without a usable key"),
  });
  await assert.rejects(output.synthesize({ holder: "a", text: "x" }), {
    code: "voiceMissing",
  });
});

test("a key is a plaintext row or a marker row, never both", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  voice.save({ revision: 0, openaiApiKey: openaiKey });
  const tokens = fakeTokens();
  voice.tokens = tokens;
  await voice.saveKeys({ revision: 1, openaiApiKey: openaiKey });
  const ref = voice.marker("openai");
  assert.deepEqual(tableRows(speech, "voice_credentials"), []);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), [{ provider: "openai", ref }]);
  // A plaintext key (the backend leaves it with the store) replaces the marker.
  tokens.put = async () => null;
  await voice.saveKeys({ revision: 2, openaiApiKey: openaiKey });
  assert.deepEqual(tableRows(speech, "voice_credentials"), [
    { provider: "openai", api_key: openaiKey },
  ]);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), []);
  assert.deepEqual(tokens.removed, [ref]);
  // commit and takeIn swap the rows; removing a key clears both.
  const adapter = voice.tokenStore();
  const moved = randomUUID();
  assert.equal(adapter.commit("openai", moved, openaiKey), true);
  assert.deepEqual(tableRows(speech, "voice_credentials"), []);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), [
    { provider: "openai", ref: moved },
  ]);
  assert.equal(adapter.takeIn(moved, openaiKey), true);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), []);
  assert.equal(adapter.commit("openai", moved, openaiKey), true);
  await voice.saveKeys({ revision: 3, removeOpenaiApiKey: true });
  assert.deepEqual(tableRows(speech, "voice_credentials"), []);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), []);
  assert.deepEqual(tokens.removed, [ref, moved]);
});

test("takeIn keeps a newer plaintext key an older build wrote beside the marker", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  voice.tokens = fakeTokens();
  await voice.saveKeys({ revision: 0, openaiApiKey: openaiKey });
  const ref = voice.marker("openai");
  // An older build after a downgrade: it sees no key and writes a new one.
  const newer = ["sk", "newer", "fixture", "y".repeat(16)].join("-");
  speech.db.prepare("INSERT INTO voice_credentials VALUES(?,?)").run("openai", newer);
  assert.equal(voice.tokenStore().takeIn(ref, openaiKey), true);
  assert.deepEqual(tableRows(speech, "voice_credentials"), [
    { provider: "openai", api_key: newer },
  ]);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), []);
  assert.equal(voice.acquire().apiKey, newer);
  // Without a newer key the exported one comes back.
  await voice.saveKeys({ revision: 1, openaiApiKey: openaiKey });
  assert.equal(voice.tokenStore().takeIn(voice.marker("openai"), openaiKey), true);
  assert.equal(voice.acquire().apiKey, openaiKey);
});

test("a replaced or removed plaintext key leaves no copy in the database", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  const checkpoint = () => speech.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  voice.save({ revision: 0, openaiApiKey: openaiKey, elevenlabsApiKey: elevenKey });
  checkpoint();
  assert.ok(databaseBytes(speech).includes(openaiKey));
  const replacement = ["sk", "openai", "fixture", "z".repeat(16)].join("-");
  voice.save({ revision: 1, openaiApiKey: replacement });
  voice.save({ revision: 2, removeElevenlabsApiKey: true });
  checkpoint();
  const bytes = databaseBytes(speech);
  assert.equal(bytes.includes(openaiKey), false);
  assert.equal(bytes.includes(elevenKey), false);
  assert.ok(bytes.includes(replacement));
  assert.equal(speech.db.prepare("PRAGMA secure_delete").get().secure_delete, 0);
});

test("saveKeys keeps a key as plaintext when the backend answers no valid ref", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  const tokens = fakeTokens();
  tokens.put = async () => "not-a-ref";
  voice.tokens = tokens;
  const saved = await voice.saveKeys({ revision: 0, openaiApiKey: openaiKey });
  assert.equal(saved.hasOpenaiKey, true);
  assert.deepEqual(tableRows(speech, "voice_credentials"), [
    { provider: "openai", api_key: openaiKey },
  ]);
  assert.deepEqual(tableRows(speech, "voice_vault_refs"), []);
  assert.deepEqual(tokens.removed, ["not-a-ref"]);
  // A remove that throws is best effort as well.
  tokens.put = async () => 42;
  tokens.remove = () => {
    throw new TypeError("Invalid token ref");
  };
  await voice.saveKeys({ revision: 1, openaiApiKey: openaiKey });
  assert.equal(voice.acquire().apiKey, openaiKey);
});

test("a key moved to a marker or removed leaves no byte in the open database", async (t) => {
  const speech = await connections(t);
  const { voice } = speech;
  const bytes = () =>
    Buffer.concat([
      databaseBytes(speech),
      (() => {
        try {
          return readFileSync(
            path.join(speech.dataDir, "speech", "connections.sqlite-shm"),
          );
        } catch {
          return Buffer.alloc(0);
        }
      })(),
    ]);
  voice.save({ revision: 0, openaiApiKey: openaiKey, elevenlabsApiKey: elevenKey });
  speech.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  assert.ok(bytes().includes(openaiKey));
  voice.tokens = fakeTokens();
  const replacement = ["sk", "openai", "fixture", "w".repeat(16)].join("-");
  await voice.saveKeys({ revision: 1, openaiApiKey: replacement });
  assert.ok(voice.marker("openai"));
  assert.equal(bytes().includes(openaiKey), false);
  assert.equal(bytes().includes(replacement), false);
  await voice.saveKeys({ revision: 2, removeElevenlabsApiKey: true });
  assert.equal(bytes().includes(elevenKey), false);
  assert.equal(speech.db.prepare("PRAGMA secure_delete").get().secure_delete, 0);
});
