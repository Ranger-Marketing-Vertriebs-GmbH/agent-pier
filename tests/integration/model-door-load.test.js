// test-runner-timeout-ms: 300000
// The model door under model load: long silent streams, late heads, 100 MiB bodies both
// ways, 256 streams at once, client aborts and back-pressure, on the GitHub broker's real
// loopback listener with the real door, through a vault forwarder to a loopback fake
// provider that the record names.
//
// Time is scaled 1:50 where a case would wait minutes: the door and an in-process vault
// forwarder (vault/forwarder.mjs, the code the daemon runs) take the real model limits
// divided by SCALE, through the same injectable limits the door and forwarder tests
// use. Every other case runs against the real vault daemon (unprivileged, temporary
// folders) with its real limits. AGENTPIER_LONG_TESTS=1 adds the unscaled run against
// the daemon (a 4-minute silence inside a 6-minute stream and a head after 9 minutes,
// at once: about 9 minutes).
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import test, { after } from "node:test";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { mcpDoorLimits } from "../../server/features/github-broker/mcp-door.js";
import {
  createModelDoor,
  modelDoorLimits,
} from "../../server/features/github-broker/model-door.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { MODEL_KEY_KIND } from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { startFakeModelProvider } from "../helpers/fake-model-provider.js";
import { until } from "../helpers/stub-model-forwarder.js";
import { collector, dataFolder } from "../helpers/token-store-seed.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";
import {
  keepAccessProtocol,
  startTokenVault,
} from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = `sk-or-load-${randomUUID()}`;
const NAME = "c-load";
const BASE = "/api/v1";
const PATH = `/model/${NAME}/main${BASE}/chat/completions`;
const BEARER = { in: "header", name: "authorization", prefix: "Bearer " };
const MINUTE = 60_000;
const MiB = 1024 * 1024;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = () => createHash("sha256");

// The real model limits and their scaled copies (1:50): every margin of a scaled case
// stays at 1 s or more, since provider, forwarder, door and client share this loop.
const SCALE = 50;
const modelKey = forwarderLimits.kinds["model-key"];
const scaledForwarder = {
  ...forwarderLimits,
  kinds: {
    ...forwarderLimits.kinds,
    "model-key": {
      ...modelKey,
      idleMs: modelKey.idleMs / SCALE,
      headersMs: modelKey.headersMs / SCALE,
      requestMs: modelKey.requestMs / SCALE,
    },
  },
};
const scaledDoor = { socketTimeoutMs: modelDoorLimits.socketTimeoutMs / SCALE };
// The listener's own idle (the MCP door's 300 s) scaled as well: a model request's
// socket must outlive it.
const scaledMcp = { idleMs: mcpDoorLimits.idleMs / SCALE };

test("the real limits keep the relations the scaled cases rely on", () => {
  // The door's socket bound lies above the vault's head bound (660 s over 600 s), so the
  // vault ends a late head or a silent stream, not the listener.
  assert.equal(modelDoorLimits.socketTimeoutMs, 660_000);
  assert.equal(modelKey.headersMs, 600_000);
  assert.equal(modelKey.idleMs, 300_000);
  assert.equal(modelKey.requestMs, 3_600_000);
  assert.ok(modelDoorLimits.socketTimeoutMs > modelKey.headersMs);
  assert.ok(modelDoorLimits.socketTimeoutMs > mcpDoorLimits.idleMs);
  // The cases: a 4-minute silence below the 5-minute idle, a 9-minute head below the
  // 10-minute head bound, a 6-minute stream far below the hour.
  assert.ok(4 * MINUTE < modelKey.idleMs);
  assert.ok(9 * MINUTE < modelKey.headersMs);
  assert.ok(6 * MINUTE < modelKey.requestMs);
  // 100 MiB lies below the vault's model body bound (128 MiB); 256 streams fit the
  // vault's own count and the door's.
  assert.ok(100 * MiB < modelKey.maxBodyBytes);
  assert.equal(modelKey.maxRequests, modelDoorLimits.maxRequests);
  assert.equal(modelDoorLimits.maxPerHolder, 64);
  assert.equal(modelDoorLimits.maxRequests, 256);
});

test("the vault daemon serves its forwarder with the exported limits", () => {
  // The daemon passes no limits of its own, so serveForwarder takes its default: the
  // forwarderLimits these tests assert and scale.
  const main = fs.readFileSync(path.resolve("vault/main.mjs"), "utf8");
  assert.deepEqual(forwarderArguments(main), [
    "server: forwarder.server",
    "tokens",
    "auditFile",
    "uid",
    "instanceId",
    "log",
    "accessDigest: instance.accessDigest",
  ]);
  const forwarder = fs.readFileSync(path.resolve("vault/forwarder.mjs"), "utf8");
  // The parameter default, on its own line or not.
  assert.match(forwarder, /\blimits\s*=\s*forwarderLimits\b/);
});

test("the source check of the forwarder call reads it however Prettier wraps it", () => {
  const wrapped = [
    "    serveForwarder({",
    "      server: forwarder.server,",
    "      tokens,",
    "      auditFile,",
    "      uid,",
    "      instanceId,",
    "      log,",
    "    });",
  ].join("\n");
  const names = forwarderArguments(wrapped);
  assert.deepEqual(names, [
    "server: forwarder.server",
    "tokens",
    "auditFile",
    "uid",
    "instanceId",
    "log",
  ]);
  assert.deepEqual(
    forwarderArguments("serveForwarder({ server: forwarder.server, tokens, log });"),
    ["server: forwarder.server", "tokens", "log"],
  );
  assert.throws(() => forwarderArguments("serveForwarder(options);"));
});

// The members of the one object literal vault/main.mjs passes to serveForwarder, on one
// line or wrapped, without a trailing comma's empty entry. Throws unless exactly one
// call passes an object literal.
function forwarderArguments(source) {
  const calls = [...source.matchAll(/\bserveForwarder\(\s*\{([^}]*)\}\s*\)/g)];
  assert.equal(calls.length, 1);
  return calls[0][1]
    .split(",")
    .map((name) => name.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * The GitHub broker's listener with the model door over `forwarderSocket`: `NAME`'s
 * main slot is the record `ref`. `token(holder)` issues a holder's token granted NAME.
 */
async function door(t, { forwarderSocket, ref, limits, mcpLimits }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-mdload-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = fs.mkdtempSync("/tmp/apml-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const lines = [];
  const log = { warn: (line) => lines.push(String(line)), info() {}, error() {} };
  const accessTokens = new AccessTokens({
    file: path.join(dir, "data", "github-broker", "access.json"),
    log,
  });
  const routes = new BrokerRoutes({
    accessTokens,
    githubTokens: { refs: () => null },
    repositories: {
      credential: () => {
        throw new Error("not found");
      },
      secret: () => null,
    },
  });
  const broker = new GithubBroker({
    dataDir: path.join(dir, "data"),
    routes,
    accessTokens,
    forwarderSocket,
    directRequest: () => {
      throw new Error("no direct request in these tests");
    },
    log,
    home,
    mcpLimits,
  });
  t.after(() => broker.close());
  await broker.start();
  broker.useModelDoor(
    createModelDoor({
      routes: {
        resolve: (token) => accessTokens.resolve(token),
        target: (name, slot) =>
          name === NAME && slot === "main" ? { ref, basePaths: [BASE] } : null,
      },
      forwarderSocket,
      log,
      ...(limits ? { limits } : {}),
    }),
  );
  return {
    port: broker.port,
    lines,
    token: (holder = "model:session:s1") => broker.issueToken(holder, { models: [NAME] }),
  };
}

// A record for `origin` in the real daemon `v`.
const daemonRecord = (v, origin) =>
  v.backend.put({ kind: MODEL_KEY_KIND, origin, placement: BEARER }, KEY);

// A record for `origin` in an in-process forwarder with the scaled limits.
async function scaledRecord(t, origin) {
  const f = await startForwarder(t, { limits: scaledForwarder });
  const ref = randomUUID();
  f.tokens.put({ ref, kind: MODEL_KEY_KIND, origin, placement: BEARER, secret: KEY });
  return { forwarderSocket: f.socket, ref };
}

/**
 * One request to the door. `body` is a Buffer, a string or an async iterable (streamed
 * with back-pressure, never buffered). Resolves with the head at once:
 * `{ req, res, status, headers }`; read the body with `read(answer)`.
 */
function open(port, { token, method = "POST", path: target = PATH, body, headers = {} }) {
  const req = http.request({
    host: "127.0.0.1",
    port,
    method,
    path: target,
    agent: false,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      ...headers,
    },
  });
  const head = new Promise((resolve, reject) => {
    req.once("response", (res) =>
      resolve({ req, res, status: res.statusCode, headers: res.headers }),
    );
    req.once("error", reject);
  });
  if (body && typeof body[Symbol.asyncIterator] === "function")
    pipeline(Readable.from(body), req).catch(() => {});
  else req.end(body);
  return head;
}

/** Reads an answer's body: `{ bytes, hash, text, chunks: [{ at, size }], aborted }`. */
function read({ res }, { keep = true } = {}) {
  return new Promise((resolve) => {
    const hash = sha256();
    const chunks = [];
    const kept = [];
    let bytes = 0;
    let aborted = false;
    res.on("data", (chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
      chunks.push({ at: Date.now(), size: chunk.length });
      if (keep) kept.push(chunk);
    });
    res.on("aborted", () => (aborted = true));
    res.on("error", () => (aborted = true));
    res.on("close", () =>
      resolve({
        bytes,
        hash: hash.digest("hex"),
        text: Buffer.concat(kept).toString("utf8"),
        chunks,
        aborted: aborted || !res.complete,
      }),
    );
  });
}

// `count` deterministic bytes in chunks of `size` (no buffer of the whole).
async function* generated(count, seed, size = 256 * 1024) {
  const block = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) block[i] = (i * 31 + seed) & 0xff;
  for (let sent = 0; sent < count; sent += size)
    yield sent + size <= count ? block : block.subarray(0, count - sent);
}
async function digestOf(iterable) {
  const hash = sha256();
  for await (const chunk of iterable) hash.update(chunk);
  return hash.digest("hex");
}

// A stream that sends `first`, stays silent for `silenceMs`, sends events until
// `totalMs` since its head, and ends.
function silentStream({ silenceMs, totalMs, stepMs }) {
  return async (req, res, entry) => {
    entry.authorization = req.headers.authorization;
    req.resume();
    await new Promise((resolve) => req.on("end", resolve));
    const started = Date.now();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"n":"first"}\n\n');
    await delay(silenceMs);
    let n = 0;
    while (Date.now() - started < totalMs && !res.destroyed) {
      res.write(`data: {"n":${n++}}\n\n`);
      await delay(stepMs);
    }
    res.end("data: [DONE]\n\n");
  };
}

test("a 4-minute silence inside a 6-minute stream passes the door", async (t) => {
  // Scaled 1:50: a 4.8 s silence inside a 7.2 s stream; the vault's idle bound is
  // 6 s, its head bound 12 s, the door's socket bound 13.2 s, the listener's idle 6 s.
  // This case cannot catch the listener's own idle (300 s) applied to a model request:
  // a 4-minute silence lies under it as well. The late head below (9 minutes) is what
  // pins that the door's socket bound replaces the listener's idle; keep both.
  const silenceMs = (4 * MINUTE) / SCALE;
  const totalMs = (6 * MINUTE) / SCALE;
  const provider = await startFakeModelProvider(t, {
    handler: silentStream({ silenceMs, totalMs, stepMs: 200 }),
  });
  const record = await scaledRecord(t, provider.origin);
  const d = await door(t, { ...record, limits: scaledDoor, mcpLimits: scaledMcp });
  const started = Date.now();
  const answer = await open(d.port, { token: d.token(), body: '{"stream":true}' });
  assert.equal(answer.status, 200);
  const body = await read(answer);
  assert.equal(body.aborted, false);
  assert.match(body.text, /^data: \{"n":"first"\}\n\n/);
  assert.match(body.text, /data: \[DONE\]\n\n$/);
  // The silence did happen, and the stream ran its full length.
  const gaps = body.chunks.slice(1).map((chunk, i) => chunk.at - body.chunks[i].at);
  assert.ok(Math.max(...gaps) >= silenceMs - 50, `gaps ${gaps}`);
  assert.ok(Date.now() - started >= totalMs);
  // The provider got the key, never the access token.
  assert.equal(provider.requests[0].authorization, `Bearer ${KEY}`);

  // The scaled bounds are in force: a silence of 8 minutes, midway between the vault's
  // idle bound (5 min) and the door's socket bound (11 min), is cut by the vault after
  // the head.
  const cut = await startFakeModelProvider(t, {
    handler: silentStream({ silenceMs: (8 * MINUTE) / SCALE, totalMs: 0, stepMs: 0 }),
  });
  const cutRecord = await scaledRecord(t, cut.origin);
  const d2 = await door(t, { ...cutRecord, limits: scaledDoor, mcpLimits: scaledMcp });
  const cutAnswer = await open(d2.port, { token: d2.token(), body: "{}" });
  assert.equal(cutAnswer.status, 200);
  const cutBody = await read(cutAnswer);
  assert.equal(cutBody.aborted, true);
  assert.doesNotMatch(cutBody.text, /\[DONE\]/);
});

// A provider that reads the body and answers one JSON object after `headMs`.
const lateHead = (headMs) => async (req, res) => {
  req.resume();
  await new Promise((resolve) => req.on("end", resolve));
  await delay(headMs);
  if (res.destroyed) return;
  res.writeHead(200, { "content-type": "application/json" });
  res.end('{"late":true}');
};

test("a non-streamed head at 9 minutes passes", async (t) => {
  // Scaled 1:50: the head after 10.8 s; the vault's head bound is 12 s, the door's
  // socket bound 13.2 s and the listener's idle 6 s. This is the case that shows a
  // model request's socket outlives the listener's own idle.
  const provider = await startFakeModelProvider(t, {
    handler: lateHead((9 * MINUTE) / SCALE),
  });
  const record = await scaledRecord(t, provider.origin);
  const d = await door(t, { ...record, limits: scaledDoor, mcpLimits: scaledMcp });
  const started = Date.now();
  const answer = await open(d.port, { token: d.token(), body: "{}" });
  assert.equal(answer.status, 200);
  assert.ok(Date.now() - started >= (9 * MINUTE) / SCALE);
  assert.equal((await read(answer)).text, '{"late":true}');

  // A head after 10.5 minutes (12.6 s scaled), midway between the vault's 10-minute
  // head bound and the door's 11-minute socket bound, is the vault's timeout.
  const tooLate = await startFakeModelProvider(t, {
    handler: lateHead((10.5 * MINUTE) / SCALE),
  });
  const lateRecord = await scaledRecord(t, tooLate.origin);
  const d2 = await door(t, { ...lateRecord, limits: scaledDoor, mcpLimits: scaledMcp });
  const refused = await open(d2.port, { token: d2.token(), body: "{}" });
  assert.equal(refused.status, 504);
  assert.deepEqual(JSON.parse((await read(refused)).text), {
    type: "error",
    error: { type: "api_error", message: "The provider did not answer in time." },
  });
});

test(
  "unscaled: a 4-minute silence inside a 6-minute stream and a head after 9 minutes pass",
  {
    skip:
      process.env.AGENTPIER_LONG_TESTS !== "1" &&
      "set AGENTPIER_LONG_TESTS=1 to run the unscaled 9-minute case",
    timeout: 12 * MINUTE,
  },
  async (t) => {
    // The real vault daemon with its real limits and the door with its defaults.
    const v = await startTokenVault(t, vault);
    const stream = await startFakeModelProvider(t, {
      handler: silentStream({ silenceMs: 4 * MINUTE, totalMs: 6 * MINUTE, stepMs: 5000 }),
    });
    const late = await startFakeModelProvider(t, { handler: lateHead(9 * MINUTE) });
    const streamDoor = await door(t, {
      forwarderSocket: v.forwarderSocket,
      ref: await daemonRecord(v, stream.origin),
    });
    const lateDoor = await door(t, {
      forwarderSocket: v.forwarderSocket,
      ref: await daemonRecord(v, late.origin),
    });
    const [streamed, headed] = await Promise.all([
      open(streamDoor.port, { token: streamDoor.token(), body: "{}" }).then(read),
      open(lateDoor.port, { token: lateDoor.token(), body: "{}" }).then(async (a) => ({
        status: a.status,
        ...(await read(a)),
      })),
    ]);
    assert.equal(streamed.aborted, false);
    assert.match(streamed.text, /data: \[DONE\]\n\n$/);
    assert.equal(headed.status, 200);
    assert.equal(headed.text, '{"late":true}');
  },
);

test("100 MiB both ways pass", async (t) => {
  // The real daemon; both bodies are generated and counted, never held whole.
  const size = 100 * MiB;
  const [upHash, downHash] = await Promise.all([
    digestOf(generated(size, 7)),
    digestOf(generated(size, 11)),
  ]);
  const v = await startTokenVault(t, vault);
  const seen = { bytes: 0, hash: null };
  const provider = await startFakeModelProvider(t, {
    handler: async (req, res) => {
      const hash = sha256();
      for await (const chunk of req) {
        seen.bytes += chunk.length;
        hash.update(chunk);
      }
      seen.hash = hash.digest("hex");
      res.writeHead(200, { "content-type": "application/octet-stream" });
      await pipeline(Readable.from(generated(size, 11)), res);
    },
  });
  const d = await door(t, {
    forwarderSocket: v.forwarderSocket,
    ref: await daemonRecord(v, provider.origin),
  });
  const started = Date.now();
  const answer = await open(d.port, {
    token: d.token(),
    body: generated(size, 7),
    headers: { "content-type": "application/octet-stream" },
  });
  assert.equal(answer.status, 200);
  const body = await read(answer, { keep: false });
  t.diagnostic(`100 MiB up and 100 MiB down in ${Date.now() - started} ms`);
  assert.equal(seen.bytes, size);
  assert.equal(seen.hash, upHash);
  assert.equal(body.aborted, false);
  assert.equal(body.bytes, size);
  assert.equal(body.hash, downHash);
});

// A provider that holds every request's answer open until `release()`.
async function holdingProvider(t) {
  const held = [];
  const provider = await startFakeModelProvider(t, {
    handler: (req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"n":"held"}\n\n');
        held.push(res);
      });
    },
  });
  return {
    provider,
    held,
    release: () => {
      for (const res of held.splice(0)) res.end("data: [DONE]\n\n");
    },
  };
}

test("256 streams over 4 holders pass, a 65th of one holder gets 429", async (t) => {
  // The real daemon: its forwarder takes 256 model forwards at once, the door 64 per
  // holder and 256 in all. The holder's bound is checked before the door's.
  const v = await startTokenVault(t, vault);
  const hold = await holdingProvider(t);
  const d = await door(t, {
    forwarderSocket: v.forwarderSocket,
    ref: await daemonRecord(v, hold.provider.origin),
  });
  const holders = ["s1", "s2", "s3", "s4"].map((id) => d.token(`model:session:${id}`));
  const streams = await Promise.all(
    holders.flatMap((token) =>
      Array.from({ length: 64 }, () => open(d.port, { token, body: "{}" })),
    ),
  );
  assert.equal(streams.length, 256);
  // A stream that was not let through names its answer and how many shared its fate.
  const refused = streams.filter((answer) => answer.status !== 200);
  assert.equal(
    refused.length &&
      `${refused.length} x ${refused[0].status}, the first with ${(await read(refused[0])).text}`,
    0,
  );
  await until(() => hold.held.length === 256);
  const bodies = streams.map((answer) => read(answer));

  // The 65th stream of one holder: 429 with retry-after, never reaching the provider.
  const extra = await open(d.port, { token: holders[0], body: "{}" });
  assert.equal(extra.status, 429);
  assert.equal(extra.headers["retry-after"], "2");
  assert.equal(JSON.parse((await read(extra)).text).error.type, "rate_limit_error");
  // A fifth holder finds the door full: 503, not 429.
  const fifth = await open(d.port, { token: d.token("model:session:s5"), body: "{}" });
  assert.equal(fifth.status, 503);
  assert.equal(JSON.parse((await read(fifth)).text).error.type, "overloaded_error");
  assert.equal(hold.provider.requests.length, 256);

  hold.release();
  const ended = await Promise.all(bodies);
  assert.ok(ended.every((body) => !body.aborted && body.text.endsWith("[DONE]\n\n")));
  // With the streams ended, the holder has room again.
  const again = await open(d.port, { token: holders[0], body: "{}" });
  assert.equal(again.status, 200);
  await until(() => hold.held.length === 1);
  hold.release();
  await read(again);
  assert.ok(
    hold.provider.requests.every(
      (entry) => entry.headers.authorization === `Bearer ${KEY}`,
    ),
  );
});

test("a client abort reaches the provider; a paused reader holds the provider back", async (t) => {
  const v = await startTokenVault(t, vault);
  // A provider that streams until its client goes; `closed` once its answer is gone.
  const state = { closed: false, written: 0 };
  const streaming = await startFakeModelProvider(t, {
    handler: (req, res) => {
      req.resume();
      res.on("close", () => (state.closed = true));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const timer = setInterval(() => res.write('data: {"n":1}\n\n'), 20);
      res.on("close", () => clearInterval(timer));
    },
  });
  const d = await door(t, {
    forwarderSocket: v.forwarderSocket,
    ref: await daemonRecord(v, streaming.origin),
  });
  const answer = await open(d.port, { token: d.token(), body: "{}" });
  assert.equal(answer.status, 200);
  await new Promise((resolve) => answer.res.once("data", resolve));
  answer.req.destroy();
  await until(() => state.closed);

  // A provider that writes as fast as its socket takes: with the client not reading,
  // its writes stall after the buffers of the hops; once the client reads, all arrive.
  const total = 64 * MiB;
  const fast = await startFakeModelProvider(t, {
    handler: async (req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "application/octet-stream" });
      for await (const chunk of generated(total, 3, 64 * 1024)) {
        state.written += chunk.length;
        if (!res.write(chunk)) await new Promise((resolve) => res.once("drain", resolve));
      }
      res.end();
    },
  });
  const d2 = await door(t, {
    forwarderSocket: v.forwarderSocket,
    ref: await daemonRecord(v, fast.origin),
  });
  const paused = await open(d2.port, { token: d2.token(), body: "{}" });
  paused.res.pause();
  // The written count settles while the client reads nothing.
  let last = -1;
  while (state.written !== last) {
    last = state.written;
    await delay(300);
  }
  t.diagnostic(`held back after ${state.written} of ${total} bytes`);
  assert.ok(state.written < total / 2, `${state.written} bytes written unread`);
  const body = read(paused, { keep: false });
  paused.res.resume();
  assert.equal((await body).bytes, total);
  assert.equal(state.written, total);
});

test("a protocol 4 daemon leaves model keys files with update-needed", async (t) => {
  // A start in vault mode whose daemon answers as protocol 4 (no model-key bounds):
  // the provider key stays its file with the reason, and a launch keeps the direct key.
  const v = await startTokenVault(t, vault);
  const versionInfo = VaultClient.prototype.versionInfo;
  t.mock.method(VaultClient.prototype, "versionInfo", async function () {
    return { ...(await versionInfo.call(this)), version: 4 };
  });
  keepAccessProtocol(t);
  const provider = await startFakeModelProvider(t);
  const dataDir = dataFolder(t, "ap-mdl4-");
  const connections = new ProviderConnections({ dataDir });
  const id = connections.create({ providerId: "openrouter", name: "OR", apiKey: KEY }).id;
  const accounts = new AccountStore({
    dataDir,
    home: dataDir,
    providerConnections: connections,
  });
  const repositories = new RepositoryStore({ dataDir, home: dataDir });
  t.after(() => repositories.close());
  const ghDirectory = path.join(dataDir, "github-sessions");
  fs.mkdirSync(ghDirectory, { recursive: true });
  const log = collector();
  const services = {
    config: { dataDir },
    live: { invalidate() {} },
    sshVault: { tokenBackend: v.backend },
    sshManagement: { store: { keyBackend: { agentSocket: v.agentSocket } } },
    providerConnections: connections,
    accounts,
    repositories,
    github: { directory: ghDirectory, sync: async () => {} },
    sessions: { list: async () => [] },
  };
  const brokerHome = fs.mkdtempSync("/tmp/apml4-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  t.after(() => services.githubBroker?.close());
  await wireVaultTokens(services, {
    log,
    originFor: () => provider.origin,
    brokerSeams: {
      home: brokerHome,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
    },
  });
  const secretFile = path.join(connections.directory, `${id}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(secretFile, "utf8")), { apiKey: KEY });
  assert.deepEqual(await v.backend.list(), []);
  const view = connections.get(id);
  assert.equal(view.keyStorage, "file");
  assert.equal(view.keyFileReason, "update-needed");
  // The door hands out no name for a key that is a file: launches stay direct.
  assert.equal(services.modelAccess.connectionName(id), null);
  assert.ok(log.lines.every((line) => !line.includes(KEY)));
});
