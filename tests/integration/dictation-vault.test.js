import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createVaultFetch } from "../../server/features/ssh/vault-fetch.js";
import { createVaultWebSocket } from "../../server/features/ssh/vault-websocket.js";
import { DeepgramTranscriber } from "../../server/features/speech/deepgram-transcriber.js";
import { DictationService } from "../../server/features/speech/dictation-service.js";
import { SpeechService } from "../../server/features/speech/speech-service.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { upgradeLimits } from "../../vault/forwarder-upgrade.mjs";
import {
  startDestination,
  startForwarder,
  startWebSocketDestination,
} from "../helpers/vault-forwarder-fixture.js";

const SECRET = "spoken-words-for-a-test";
const placement = { in: "header", name: "authorization", prefix: "Token " };
const settings = { model: "nova-3", language: "de", hasSecret: true };
const pcm = (ms, fill = 1) => Buffer.alloc(32 * ms, fill);

function put(f, origin) {
  const ref = randomUUID();
  f.tokens.put({ ref, kind: "deepgram", origin, placement, secret: SECRET });
  return ref;
}

// The forwarder's limits with deepgram's upgrade budget changed.
function withUpgrade(changes) {
  const deepgram = forwarderLimits.kinds.deepgram;
  return {
    ...forwarderLimits,
    kinds: {
      ...forwarderLimits.kinds,
      deepgram: { ...deepgram, upgrade: { ...upgradeLimits, ...changes } },
    },
  };
}

async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await delay(10);
  }
}

// A stand-in for Deepgram's live endpoint behind the vault: it counts the audio,
// answers the first frame with an interim result, a talk turn with an utterance end,
// and CloseStream with the final result.
function deepgramConnection(calls) {
  return (ws, req) => {
    const call = { url: new URL(req.url, "http://x"), bytes: 0, text: [] };
    calls.push(call);
    const talk = call.url.searchParams.has("utterance_end_ms");
    const result = (transcript, final) =>
      ws.send(
        JSON.stringify({
          type: "Results",
          is_final: final,
          speech_final: final,
          channel: { alternatives: [{ transcript }] },
        }),
      );
    ws.on("message", (data, binary) => {
      if (binary) {
        if (!call.bytes) {
          result("hallo", false);
          if (talk) ws.send(JSON.stringify({ type: "UtteranceEnd" }));
        }
        call.bytes += data.length;
        return;
      }
      call.text.push(String(data));
      if (JSON.parse(String(data)).type !== "CloseStream") return;
      result("Hallo Welt.", true);
      ws.close(1000);
    });
  };
}

/**
 * One dictation through the vault on `socket` for `ref` against `origin`; the lease
 * carries createVaultWebSocket as its access. `leases` counts open leases.
 */
function dictate({ socket, ref, origin, leases, talk = null }) {
  const messages = [];
  let closed;
  const done = new Promise((resolve) => (closed = resolve));
  const service = new DictationService({
    endpoint: `${origin.replace("http:", "ws:")}/v1/listen`,
    talk: () => ({
      current: () => ({ id: "turns", expiresAt: Date.now() + 60_000 }),
    }),
    speech: () => ({
      get: () => settings,
      acquire: () => {
        leases.count += 1;
        let released = false;
        return {
          ...settings,
          vaultRef: ref,
          access: {
            ref,
            connect: createVaultWebSocket({ socket, ref, origin: () => origin }),
          },
          release: () => {
            if (!released) leases.count -= 1;
            released = true;
          },
        };
      },
    }),
  });
  const session = service.start({
    holder: "h",
    client: { send: (message) => messages.push(message), close: closed },
    talk,
  });
  return { session, messages, done, service };
}

test("dictation end to end: the key at the handshake only, transcripts relayed, audio reaches upstream", async (t) => {
  const f = await startForwarder(t);
  const calls = [];
  const d = await startWebSocketDestination(t, {
    onConnection: deepgramConnection(calls),
  });
  const ref = put(f, d.origin);
  const leases = { count: 0 };
  const { session, messages, done } = dictate({
    socket: f.socket,
    ref,
    origin: d.origin,
    leases,
  });
  // Audio sent before the vault's 101 is kept and forwarded in order.
  session.audio(pcm(100));
  await until(() => messages.some((m) => m.type === "ready"));
  assert.equal(leases.count, 0, "the lease ends with the handshake");
  session.audio(pcm(100));
  await until(() => messages.some((m) => m.type === "transcript"));
  session.stop();
  await done;
  assert.deepEqual(
    messages.filter((m) => m.type !== "ready"),
    [
      { type: "transcript", final: false, text: "hallo" },
      { type: "transcript", final: true, text: "Hallo Welt." },
      { type: "ended", reason: "stopped" },
    ],
  );
  const [handshake] = d.handshakes;
  assert.equal(handshake.headers.authorization, `Token ${SECRET}`);
  assert.equal(handshake.headers["agentpier-vault-token"], undefined);
  const [call] = calls;
  assert.equal(call.url.pathname, "/v1/listen");
  assert.equal(call.url.searchParams.get("language"), "de");
  assert.equal(call.url.searchParams.get("encoding"), "linear16");
  assert.equal(call.bytes, pcm(200).length);
  assert.deepEqual(call.text, [JSON.stringify({ type: "CloseStream" })]);
  // Nothing the browser got carries the key.
  assert.equal(JSON.stringify(messages).split(SECRET).length, 1);
});

test("a talk turn gets utterance ends", async (t) => {
  const f = await startForwarder(t);
  const calls = [];
  const d = await startWebSocketDestination(t, {
    onConnection: deepgramConnection(calls),
  });
  const ref = put(f, d.origin);
  const leases = { count: 0 };
  const { session, messages, done } = dictate({
    socket: f.socket,
    ref,
    origin: d.origin,
    leases,
    talk: "turns",
  });
  await until(() => messages.some((m) => m.type === "ready"));
  session.audio(pcm(100));
  await until(() => messages.some((m) => m.type === "utteranceEnd"));
  session.stop();
  await done;
  assert.deepEqual(
    messages.filter((m) => m.type !== "ready"),
    [
      { type: "transcript", final: false, text: "hallo" },
      { type: "utteranceEnd" },
      { type: "transcript", final: true, text: "Hallo Welt.", speechFinal: true },
      { type: "ended", reason: "stopped" },
    ],
  );
  assert.equal(calls[0].url.searchParams.get("utterance_end_ms"), "1500");
  assert.equal(calls[0].url.searchParams.get("endpointing"), "700");
  assert.equal(leases.count, 0);
});

// A destination that answers every handshake with `status`.
const refusing = (t, status) =>
  startWebSocketDestination(t, {
    handleUpgrade: (_req, socket) =>
      socket.end(
        `HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
      ),
  });

test("a 401 handshake is auth; 402 quota; 429 upstreamBusy", async (t) => {
  const f = await startForwarder(t);
  const leases = { count: 0 };
  for (const [status, code] of [
    [401, "auth"],
    [402, "quota"],
    [429, "upstreamBusy"],
  ]) {
    const d = await refusing(t, status);
    const ref = put(f, d.origin);
    const { messages, done } = dictate({
      socket: f.socket,
      ref,
      origin: d.origin,
      leases,
    });
    await done;
    assert.deepEqual(messages, [{ type: "error", code }]);
    assert.equal(d.handshakes[0].headers.authorization, `Token ${SECRET}`);
    await until(() => leases.count === 0);
  }
});

test("an unknown ref is keyMissing; a closed forwarder socket vaultDown", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const leases = { count: 0 };
  const unknown = dictate({
    socket: f.socket,
    ref: randomUUID(),
    origin: d.origin,
    leases,
  });
  await unknown.done;
  assert.deepEqual(unknown.messages, [{ type: "error", code: "keyMissing" }]);
  assert.equal(d.handshakes.length, 0);
  await until(() => leases.count === 0);

  // A vault that stopped: its socket is gone.
  const folder = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const gone = path.join(folder, "f.sock");
  const server = net.createServer();
  await new Promise((resolve) => server.listen(gone, resolve));
  await new Promise((resolve) => server.close(resolve));
  const down = dictate({ socket: gone, ref: randomUUID(), origin: d.origin, leases });
  await down.done;
  assert.deepEqual(down.messages, [{ type: "error", code: "vaultDown" }]);
  await until(() => leases.count === 0);
});

test("a vault that refuses the upgrade with 400 bad-request is vaultUpdate", async (t) => {
  // A protocol 5 vault answers every upgrade on its forwarder socket like this.
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "f.sock");
  const server = http.createServer((_req, res) => res.end());
  server.on("upgrade", (_req, raw) =>
    raw.end(
      "HTTP/1.1 400 Bad Request\r\nAgentPier-Vault-Error: bad-request\r\n" +
        "Content-Length: 0\r\nConnection: close\r\n\r\n",
    ),
  );
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const leases = { count: 0 };
  const { messages, done } = dictate({
    socket,
    ref: randomUUID(),
    origin: "https://api.deepgram.com",
    leases,
  });
  await done;
  assert.deepEqual(messages, [{ type: "error", code: "vaultUpdate" }]);
  await until(() => leases.count === 0);
});

test("the upgrade budget is free again after each dictation, however it ended", async (t) => {
  const f = await startForwarder(t, { limits: withUpgrade({ maxUpgrades: 1 }) });
  const calls = [];
  const d = await startWebSocketDestination(t, {
    onConnection: deepgramConnection(calls),
  });
  // An upstream that drops the socket at the first audio frame.
  const dropping = await startWebSocketDestination(t, {
    onConnection: (ws) => ws.on("message", () => ws.terminate()),
  });
  const denied = await refusing(t, 401);
  const refs = {
    ok: put(f, d.origin),
    dropping: put(f, dropping.origin),
    denied: put(f, denied.origin),
  };
  const leases = { count: 0 };
  const run = (ref, origin) => dictate({ socket: f.socket, ref, origin, leases });

  // Opens a dictation once the single place is free again, and stops it.
  async function placeIsFree() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const probe = run(refs.ok, d.origin);
      await until(() => probe.messages.length > 0);
      if (probe.messages[0].type === "ready") {
        probe.session.stop();
        await probe.done;
        await until(() => leases.count === 0);
        return;
      }
      assert.deepEqual(probe.messages, [{ type: "error", code: "upstreamBusy" }]);
      await probe.done;
      await delay(20);
    }
    throw new Error("the upgrade budget stayed taken");
  }

  const endings = {
    async stopped() {
      const one = run(refs.ok, d.origin);
      await until(() => one.messages.some((m) => m.type === "ready"));
      one.session.audio(pcm(100));
      one.session.stop();
      await one.done;
      assert.deepEqual(one.messages.at(-1), { type: "ended", reason: "stopped" });
    },
    async clientGoneWhileRecording() {
      const one = run(refs.ok, d.origin);
      await until(() => one.messages.some((m) => m.type === "ready"));
      one.session.audio(pcm(100));
      one.session.abort();
      await one.done;
    },
    async clientGoneWhileConnecting() {
      const one = run(refs.ok, d.origin);
      one.session.abort();
      await one.done;
      assert.deepEqual(one.messages, []);
    },
    async upstreamError() {
      const one = run(refs.dropping, dropping.origin);
      await until(() => one.messages.some((m) => m.type === "ready"));
      one.session.audio(pcm(100));
      await one.done;
      assert.deepEqual(one.messages.at(-1), { type: "error", code: "failed" });
    },
    async refusedHandshake() {
      const one = run(refs.denied, denied.origin);
      await one.done;
      assert.deepEqual(one.messages, [{ type: "error", code: "auth" }]);
    },
    async serviceClosed() {
      const one = run(refs.ok, d.origin);
      await until(() => one.messages.some((m) => m.type === "ready"));
      one.service.close();
      await one.done;
      assert.deepEqual(one.messages.at(-1), { type: "ended", reason: "closed" });
    },
  };
  for (const [name, end] of Object.entries(endings)) {
    await end();
    await until(() => leases.count === 0).catch(() => {
      throw new Error(`${name} kept its lease`);
    });
    await placeIsFree().catch(() => {
      throw new Error(`${name} kept the upgrade place`);
    });
  }
});

test("batch: voice notes go through fetchImpl with no Authorization; an unknown ref is SPEECH_NOT_CONFIGURED", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        metadata: { duration: 1.5 },
        results: { channels: [{ alternatives: [{ transcript: " Hallo Welt. " }] }] },
      }),
    );
  });
  const known = put(f, d.origin);
  const sent = [];
  let leases = 0;
  // `access` for a ref: the vault's fetch, recording the headers this side sends.
  const accessFor = (ref) => {
    const vaultFetch = createVaultFetch({
      socket: f.socket,
      ref,
      origin: () => d.origin,
    });
    return {
      ref,
      fetchImpl: (input, init) => {
        sent.push(new Headers(init?.headers));
        return vaultFetch(input, init);
      },
    };
  };
  const speechFor = (lease) =>
    new SpeechService({
      connections: {
        get: () => settings,
        acquire: () => {
          leases += 1;
          return { ...settings, ...lease, release: () => (leases -= 1) };
        },
      },
      transcriber: new DeepgramTranscriber({
        origin: d.origin,
        fetchImpl: () => assert.fail("the server's own fetch is not used"),
      }),
    });
  const note = {
    voice: { size: 10, duration: 1, mime: "audio/ogg", fileId: "voice-1" },
    client: { audio: async () => Buffer.from("ogg-bytes") },
    assistantName: "Ada",
  };

  const result = await speechFor({
    vaultRef: known,
    access: accessFor(known),
  }).transcribe(note);
  assert.deepEqual(result, { text: "Hallo Welt.", duration: 1.5 });
  assert.equal(sent[0].get("authorization"), null);
  assert.equal(sent[0].get("content-type"), "audio/ogg");
  const [request] = d.requests;
  assert.equal(request.headers.authorization, `Token ${SECRET}`);
  assert.equal(new URL(request.url, "http://x").pathname, "/v1/listen");
  assert.equal(request.body.toString(), "ogg-bytes");
  assert.equal(leases, 0);

  const unknown = randomUUID();
  await assert.rejects(
    speechFor({ vaultRef: unknown, access: accessFor(unknown) }).transcribe(note),
    { code: "SPEECH_NOT_CONFIGURED" },
  );
  // A lease without access, and a vault that does not answer, are failures.
  await assert.rejects(speechFor({ vaultRef: known, access: null }).transcribe(note), {
    code: "TRANSCRIPTION_FAILED",
  });
  const folder = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const down = {
    ref: known,
    fetchImpl: createVaultFetch({ socket: path.join(folder, "none.sock"), ref: known }),
  };
  await assert.rejects(speechFor({ vaultRef: known, access: down }).transcribe(note), {
    code: "TRANSCRIPTION_FAILED",
  });
  assert.equal(d.requests.length, 1);
  assert.equal(leases, 0);
});
