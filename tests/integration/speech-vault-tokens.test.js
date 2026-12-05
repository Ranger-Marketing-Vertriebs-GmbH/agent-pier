// Text-to-speech keys (OpenAI, ElevenLabs) through the token backend seam: rows with the
// key in file mode as before, marker rows and readings through the vault's forwarder in
// vault mode.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { SpeechOutput } from "../../server/features/speech/speech-output.js";
import { validRef } from "../../server/features/ssh/vault-token-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = `sk-made-up-${randomUUID()}`;
const KEY2 = `el-made-up-${randomUUID()}`;
const VOICE = "JBFqnCBsd6RMkjVDRZzb";
const OPENAI_PLACEMENT = { in: "header", name: "authorization", prefix: "Bearer " };
const ELEVEN_PLACEMENT = { in: "header", name: "xi-api-key", prefix: "" };
// A few MP3-like chunks: an ID3 header and frame syncs.
const CHUNKS = [
  Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"),
  Buffer.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]),
  Buffer.from([0xff, 0xfb, 0x90, 0x64, 5, 6, 7, 8]),
];
const AUDIO = Buffer.concat(CHUNKS);

const speechPath = (url) =>
  url === "/v1/audio/speech" ||
  /^\/v1\/text-to-speech\/[A-Za-z0-9]+\/stream(\?|$)/.test(url);

// A fake speech provider answering both providers' paths with MP3-like chunks;
// `handler` overrides the answer.
function startSpeech(t, handler) {
  return startDestination(
    t,
    handler ??
      ((req, res) => {
        if (req.method !== "POST" || !speechPath(req.url)) {
          res.statusCode = 404;
          return res.end("{}");
        }
        res.setHeader("Content-Type", "audio/mpeg");
        for (const chunk of CHUNKS) res.write(chunk);
        res.end();
      }),
  );
}

function setup(t, d, { tokens, limits } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-speech-vault-"));
  const endpoints = {
    openai: `${d.origin}/v1/audio/speech`,
    elevenlabs: `${d.origin}/v1/text-to-speech`,
  };
  const speech = new SpeechConnections({
    dataDir,
    voiceEndpoints: endpoints,
    ...(tokens ? { tokens } : {}),
  });
  t.after(() => {
    speech.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const output = new SpeechOutput({ voices: () => speech.voice, endpoints, limits });
  const file = path.join(dataDir, "speech", "connections.sqlite");
  const table = (name) =>
    speech.db
      .prepare(`SELECT * FROM ${name} ORDER BY provider`)
      .all()
      .map((row) => ({ ...row }));
  const bytes = () =>
    Buffer.concat(
      ["", "-wal"].map((suffix) =>
        fs.existsSync(file + suffix) ? fs.readFileSync(file + suffix) : Buffer.alloc(0),
      ),
    );
  const rows = () => ({
    plain: table("voice_credentials"),
    refs: table("voice_vault_refs"),
  });
  return { speech, voice: speech.voice, output, bytes, rows };
}

async function read(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const readRecord = (v, ref) => JSON.parse(fs.readFileSync(v.tokenFile(ref), "utf8"));
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("file mode: OpenAI gets Authorization: Bearer <key>, ElevenLabs xi-api-key", async (t) => {
  const d = await startSpeech(t);
  const f = setup(t, d);
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY, elevenlabsApiKey: KEY2 });
  assert.deepEqual(f.rows(), {
    plain: [
      { provider: "elevenlabs", api_key: KEY2 },
      { provider: "openai", api_key: KEY },
    ],
    refs: [],
  });
  const spoken = await f.output.synthesize({ holder: "a", text: "Hallo." });
  assert.deepEqual(await read(spoken.stream), AUDIO);
  assert.equal(d.requests[0].url, "/v1/audio/speech");
  assert.equal(d.requests[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(d.requests[0].headers["xi-api-key"], undefined);
  await tick();
  await f.voice.saveKeys({ revision: 1, provider: "elevenlabs" });
  const eleven = await f.output.synthesize({ holder: "a", text: "Hi." });
  assert.deepEqual(await read(eleven.stream), AUDIO);
  assert.match(d.requests[1].url, new RegExp(`^/v1/text-to-speech/${VOICE}/stream\\?`));
  assert.equal(d.requests[1].headers["xi-api-key"], KEY2);
  assert.equal(d.requests[1].headers.authorization, undefined);
});

test("vault mode: saveKeys stores marker rows and the vault holds both keys", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend });
  const saved = await f.voice.saveKeys({
    revision: 0,
    openaiApiKey: KEY,
    elevenlabsApiKey: KEY2,
  });
  assert.equal(saved.hasOpenaiKey, true);
  assert.equal(saved.hasElevenlabsKey, true);
  const openaiRef = f.voice.marker("openai");
  const elevenRef = f.voice.marker("elevenlabs");
  assert.ok(validRef(openaiRef) && validRef(elevenRef));
  assert.deepEqual(f.rows(), {
    plain: [],
    refs: [
      { provider: "elevenlabs", ref: elevenRef },
      { provider: "openai", ref: openaiRef },
    ],
  });
  for (const [ref, placement, secret] of [
    [openaiRef, OPENAI_PLACEMENT, KEY],
    [elevenRef, ELEVEN_PLACEMENT, KEY2],
  ]) {
    const record = readRecord(v, ref);
    assert.equal(record.kind, "speech");
    assert.equal(record.origin, d.origin);
    assert.deepEqual(record.placement, placement);
    assert.equal(record.secret, secret);
  }
  const bytes = f.bytes();
  assert.ok(bytes.length > 0);
  assert.equal(bytes.includes(KEY), false);
  assert.equal(bytes.includes(KEY2), false);
  assert.deepEqual(f.voice.tokenStore().plaintext(), []);
  assert.deepEqual(f.voice.tokenStore().markers().sort(), [openaiRef, elevenRef].sort());
});

test("vault mode: a reading streams audio and the provider saw the key", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY, elevenlabsApiKey: KEY2 });
  const lease = f.voice.acquire();
  assert.equal(lease.apiKey, undefined);
  assert.equal(lease.access.ref, f.voice.marker("openai"));
  const spoken = await f.output.synthesize({ holder: "a", text: "Hallo." });
  assert.equal(spoken.provider, "openai");
  assert.deepEqual(await read(spoken.stream), AUDIO);
  assert.equal(d.requests.length, 1);
  assert.equal(d.requests[0].url, "/v1/audio/speech");
  assert.equal(d.requests[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(d.requests[0].headers["content-type"], "application/json");
  assert.equal(JSON.parse(d.requests[0].body).input, "Hallo.");
  await tick();
  await f.voice.saveKeys({ revision: 1, provider: "elevenlabs" });
  const eleven = await f.output.synthesize({ holder: "a", text: "Hi." });
  assert.equal(eleven.provider, "elevenlabs");
  assert.deepEqual(await read(eleven.stream), AUDIO);
  assert.match(d.requests[1].url, new RegExp(`^/v1/text-to-speech/${VOICE}/stream\\?`));
  assert.equal(d.requests[1].headers["xi-api-key"], KEY2);
  assert.equal(d.requests[1].headers.authorization, undefined);
});

test("vault mode: replacing and removing a key removes its record", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY, elevenlabsApiKey: KEY2 });
  const old = f.voice.marker("openai");
  const eleven = f.voice.marker("elevenlabs");
  // A save without a key leaves the vault as it is.
  await f.voice.saveKeys({ revision: 1, openaiVoice: "nova" });
  assert.equal(f.voice.marker("openai"), old);
  assert.ok(fs.existsSync(v.tokenFile(old)));
  const replacement = `sk-made-up-${randomUUID()}`;
  await f.voice.saveKeys({ revision: 2, openaiApiKey: replacement });
  const ref = f.voice.marker("openai");
  assert.ok(validRef(ref));
  assert.notEqual(ref, old);
  assert.equal(fs.existsSync(v.tokenFile(old)), false);
  assert.equal(readRecord(v, ref).secret, replacement);
  await read((await f.output.synthesize({ holder: "a", text: "x" })).stream);
  assert.equal(d.requests[0].headers.authorization, `Bearer ${replacement}`);
  const removed = await f.voice.saveKeys({ revision: 3, removeOpenaiApiKey: true });
  assert.equal(removed.hasOpenaiKey, false);
  assert.equal(f.voice.marker("openai"), null);
  assert.equal(fs.existsSync(v.tokenFile(ref)), false);
  assert.deepEqual(
    (await v.backend.list()).map((entry) => entry.ref),
    [eleven],
  );
  assert.deepEqual(f.rows(), {
    plain: [],
    refs: [{ provider: "elevenlabs", ref: eleven }],
  });
});

test("vault mode: a failed save removes the record it put", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend });
  await v.backend.probe();
  // Another save lands while the key is on its way to the vault: the revision conflict.
  const pending = f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  f.voice.save({ revision: 0, openaiVoice: "nova" });
  await assert.rejects(pending, { status: 409 });
  assert.deepEqual(await v.backend.list(), []);
  assert.deepEqual(f.rows(), { plain: [], refs: [] });
  assert.equal(f.voice.get().revision, 1);
  assert.equal(f.voice.get().openaiVoice, "nova");
});

test("a marker whose ref the vault lacks reads as voiceMissing", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  const ref = f.voice.marker("openai");
  fs.rmSync(v.tokenFile(ref));
  assert.deepEqual(await v.backend.list(), []);
  assert.equal(f.voice.get().hasOpenaiKey, false);
  assert.equal(f.voice.acquire(), null);
  assert.deepEqual(f.output.status(), {
    available: false,
    provider: "openai",
    reason: "voiceMissing",
  });
  await assert.rejects(f.output.synthesize({ holder: "a", text: "x" }), {
    code: "voiceMissing",
  });
  assert.equal(d.requests.length, 0);
  // The marker stays: the reconciliation, not a read, decides about it.
  assert.equal(f.voice.marker("openai"), ref);
});

test("an unreachable vault keeps the key flag and fails as failed", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  const ref = f.voice.marker("openai");
  await v.stop();
  assert.equal(f.voice.get().hasOpenaiKey, true);
  assert.deepEqual(f.output.status(), { available: true, provider: "openai" });
  // Twice: the first failure released the holder, so the second is not "busy".
  for (let round = 0; round < 2; round++)
    await assert.rejects(f.output.synthesize({ holder: "a", text: "x" }), {
      code: "failed",
    });
  assert.equal(d.requests.length, 0);
  // A new key is not written as plaintext while the vault does not answer.
  await assert.rejects(f.voice.saveKeys({ revision: 1, openaiApiKey: KEY2 }), {
    status: 503,
  });
  assert.equal(f.voice.marker("openai"), ref);
  assert.equal(f.voice.get().revision, 1);
  assert.equal(f.bytes().includes(KEY2), false);
});

test("vault mode: an answer that does not begin in time fails and frees the holder", async (t) => {
  const v = await startTokenVault(t, vault);
  const closed = [];
  const d = await startSpeech(t, (req, res) => {
    res.once("close", () => closed.push(req.url));
    // The first request never answers; later ones do.
    if (d.requests.length === 1) return;
    res.setHeader("Content-Type", "audio/mpeg");
    res.end(AUDIO);
  });
  const f = setup(t, d, { tokens: v.backend, limits: { timeoutMs: 300 } });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  await assert.rejects(f.output.synthesize({ holder: "a", text: "x" }), {
    code: "failed",
  });
  // The forwarder ends the upstream request once its client went away.
  for (let wait = 0; wait < 100 && !closed.length; wait++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(closed.length, 1);
  const spoken = await f.output.synthesize({ holder: "a", text: "x" });
  assert.deepEqual(await read(spoken.stream), AUDIO);
});

test("vault mode: the byte cap ends a reading and frees the holder", async (t) => {
  const v = await startTokenVault(t, vault);
  const d = await startSpeech(t);
  const f = setup(t, d, { tokens: v.backend, limits: { maxBytes: 12 } });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  const spoken = await f.output.synthesize({ holder: "a", text: "x" });
  await assert.rejects(read(spoken.stream), { code: "tooLong" });
  await tick();
  const again = await f.output.synthesize({ holder: "a", text: "x" });
  await assert.rejects(read(again.stream), { code: "tooLong" });
});

test("vault mode: closing the browser's request aborts the upstream request", async (t) => {
  const v = await startTokenVault(t, vault);
  let upstreamClosed = false;
  const d = await startSpeech(t, (_req, res) => {
    res.once("close", () => (upstreamClosed = true));
    res.setHeader("Content-Type", "audio/mpeg");
    // One chunk, then the provider keeps the reading open.
    res.write(CHUNKS[0]);
  });
  const f = setup(t, d, { tokens: v.backend });
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  const browser = new AbortController();
  const spoken = await f.output.synthesize({
    holder: "a",
    text: "x",
    signal: browser.signal,
  });
  const reading = read(spoken.stream);
  browser.abort();
  await assert.rejects(reading);
  for (let wait = 0; wait < 100 && !upstreamClosed; wait++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(upstreamClosed, true);
  await tick();
  // The holder is free again: the next reading is not "busy".
  await assert.rejects(
    f.output.synthesize({ holder: "a", text: "x", signal: AbortSignal.abort() }),
    { code: "interrupted" },
  );
});

test("no error carries the key", async (t) => {
  const v = await startTokenVault(t, vault);
  // A provider that echoes the key it was sent in a failure.
  const d = await startSpeech(t, (req, res) => {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: `bad key ${req.headers.authorization}` }));
  });
  const f = setup(t, d, { tokens: v.backend });
  const errors = [];
  const collect = (promise) =>
    promise.then(
      () => assert.fail("expected a rejection"),
      (error) => errors.push(error),
    );
  await f.voice.saveKeys({ revision: 0, openaiApiKey: KEY });
  await collect(f.output.synthesize({ holder: "a", text: "x" }));
  assert.equal(errors[0].code, "auth");
  assert.equal(d.requests[0].headers.authorization, `Bearer ${KEY}`);
  await collect(f.voice.saveKeys({ revision: 1, openaiApiKey: `${KEY} ` }));
  await collect(f.voice.saveKeys({ revision: 9, openaiApiKey: KEY }));
  await collect(f.voice.saveKeys({ revision: 1, openaiApiKey: KEY, provider: "x" }));
  await v.stop();
  await collect(f.output.synthesize({ holder: "a", text: "x" }));
  await collect(f.voice.saveKeys({ revision: 1, openaiApiKey: KEY }));
  assert.equal(errors.length, 6);
  for (const error of errors) {
    const text = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.equal(text.includes(KEY), false, error.message);
  }
  assert.equal(v.log().includes(KEY), false);
});
