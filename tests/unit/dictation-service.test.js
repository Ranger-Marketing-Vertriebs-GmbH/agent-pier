import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DictationService } from "../../server/features/speech/dictation-service.js";

class FakeUpstream extends EventEmitter {
  sent = [];
  terminated = false;
  send(data, done) {
    this.sent.push(Buffer.isBuffer(data) ? Buffer.from(data) : data);
    done?.();
  }
  terminate() {
    this.terminated = true;
  }
}

function harness({ hasSecret = true, limits = {}, now = () => 0, lease = null } = {}) {
  const upstreams = [],
    audits = [];
  let leases = 0;
  const speech = {
    get: () => ({ hasSecret, model: "nova-3", language: "de", dictationSend: false }),
    acquire: () => {
      leases++;
      return {
        model: "nova-3",
        language: "de",
        ...(lease ?? { apiKey: "k" }),
        release: () => leases--,
      };
    },
  };
  const service = new DictationService({
    speech: () => speech,
    audit: { append: (event) => audits.push(event) },
    connect: (url, headers) => {
      const upstream = new FakeUpstream();
      Object.assign(upstream, { url, headers });
      upstreams.push(upstream);
      return upstream;
    },
    clock: { now },
    limits,
  });
  const client = () => {
    const c = { messages: [], closed: null };
    c.send = (message) => c.messages.push(message);
    c.close = (code) => (c.closed ??= code);
    return c;
  };
  return { service, upstreams, audits, client, leases: () => leases };
}

test("audio is forwarded once Deepgram accepts and every sent buffer is zeroed", () => {
  const h = harness();
  const c = h.client();
  const session = h.service.start({ holder: "a", client: c });
  const early = Buffer.alloc(320, 7);
  session.audio(early);
  const [upstream] = h.upstreams;
  assert.equal(upstream.headers.Authorization, "Token k");
  assert.equal(upstream.sent.length, 0);
  upstream.emit("open");
  assert.equal(h.leases(), 0);
  assert.deepEqual(c.messages, [{ type: "ready", maxSeconds: 300 }]);
  const late = Buffer.alloc(320, 9);
  session.audio(late);
  assert.equal(upstream.sent.length, 2);
  assert.equal(upstream.sent[0][0], 7);
  assert.ok(early.every((byte) => byte === 0) && late.every((byte) => byte === 0));
  // An odd number of bytes is not 16-bit PCM.
  session.audio(Buffer.alloc(3));
  assert.deepEqual(c.messages.at(-1), { type: "error", code: "invalid" });
  assert.equal(c.closed, 1000);
  assert.ok(upstream.terminated);
  assert.equal(h.audits[0].outcome, "failure");
});

test("a dictation stops at its maximum length and flushes the last words", async () => {
  const h = harness({ limits: { maxSeconds: 0.03, finishMs: 1000 } });
  const c = h.client();
  h.service.start({ holder: "a", client: c });
  const [upstream] = h.upstreams;
  upstream.emit("open");
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(upstream.sent.at(-1), JSON.stringify({ type: "CloseStream" }));
  upstream.emit(
    "message",
    Buffer.from(
      JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "Ende" }] },
      }),
    ),
    false,
  );
  upstream.emit("close", 1000);
  assert.deepEqual(c.messages.slice(1), [
    { type: "transcript", final: true, text: "Ende" },
    { type: "ended", reason: "limit" },
  ]);
  assert.equal(h.audits.length, 1);
  assert.deepEqual(h.audits[0].details, { kind: "dictation", seconds: 0 });
});

test("an unanswered stop still ends after the finishing window", async () => {
  const h = harness({ limits: { finishMs: 20 } });
  const c = h.client();
  const session = h.service.start({ holder: "a", client: c });
  h.upstreams[0].emit("open");
  session.stop();
  session.stop();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(c.messages.at(-1), { type: "ended", reason: "stopped" });
  assert.equal(h.audits.length, 1);
});

test("starts are rate limited per login session and capped across sessions", () => {
  let now = 0;
  const h = harness({
    limits: { starts: 2, windowMs: 1000, concurrent: 1 },
    now: () => now,
  });
  const one = h.client(),
    two = h.client(),
    three = h.client();
  h.service.start({ holder: "a", client: one });
  h.service.start({ holder: "a", client: two });
  assert.deepEqual(one.messages.at(-1), { type: "ended", reason: "replaced" });
  h.service.start({ holder: "a", client: three });
  assert.deepEqual(three.messages, [{ type: "error", code: "rateLimited" }]);
  const other = h.client();
  h.service.start({ holder: "b", client: other });
  assert.deepEqual(other.messages, [{ type: "error", code: "busy" }]);
  now = 2000;
  const later = h.client();
  h.service.start({ holder: "a", client: later });
  assert.equal(later.closed, null);
  h.service.close();
  assert.deepEqual(later.messages.at(-1), { type: "ended", reason: "closed" });
  assert.equal(h.service.active.size, 0);
});

test("too much audio before Deepgram answers, or no key, ends without a stream", () => {
  const h = harness({ limits: { maxPendingBytes: 100 } });
  const c = h.client();
  const session = h.service.start({ holder: "a", client: c });
  session.audio(Buffer.alloc(64));
  session.audio(Buffer.alloc(64));
  assert.deepEqual(c.messages, [{ type: "error", code: "failed" }]);
  assert.equal(h.leases(), 1, "the handshake still owns its lease until it settles");
  h.upstreams[0].emit("close", 1006);
  assert.equal(h.leases(), 0);

  const missing = harness({ hasSecret: false });
  const refused = missing.client();
  missing.service.start({ holder: "a", client: refused });
  assert.deepEqual(refused.messages, [{ type: "error", code: "notConfigured" }]);
  assert.equal(missing.upstreams.length, 0);
  assert.deepEqual(missing.service.status(), {
    available: false,
    reason: "notConfigured",
    autoSend: false,
  });
  const off = new DictationService({ speech: () => null });
  assert.equal(off.status().reason, "unavailable");
});

test("a Deepgram socket that stops draining ends the dictation instead of queueing", () => {
  const h = harness({ limits: { maxUpstreamBuffer: 1000 } });
  const c = h.client();
  const session = h.service.start({ holder: "a", client: c });
  const [upstream] = h.upstreams;
  upstream.emit("open");
  upstream.bufferedAmount = 900;
  session.audio(Buffer.alloc(320));
  assert.equal(upstream.sent.length, 1);
  upstream.bufferedAmount = 1200;
  const stuck = Buffer.alloc(320, 5);
  session.audio(stuck);
  assert.equal(upstream.sent.length, 1);
  assert.ok(stuck.every((byte) => byte === 0));
  assert.deepEqual(c.messages.at(-1), { type: "error", code: "slow" });
  assert.ok(upstream.terminated);
});

const owner = { role: "owner" };
const user = (userId) => ({ role: "user", userId });

test("users never take the owner's dictation slots", () => {
  const h = harness({ limits: { concurrent: 1, userConcurrent: 2 } });
  // Anna signs in from four browsers: each newer dictation replaces her older one.
  const anna = ["a1", "a2", "a3", "a4"].map((holder) => {
    const c = h.client();
    h.service.start({ holder, principal: user("anna"), client: c });
    return c;
  });
  for (const c of anna.slice(0, 3))
    assert.deepEqual(c.messages.at(-1), { type: "ended", reason: "replaced" });
  assert.equal(anna[3].closed, null);
  const ben = h.client();
  h.service.start({ holder: "b1", principal: user("ben"), client: ben });
  assert.equal(ben.closed, null);
  // The users' slots are full, yet the owner still dictates.
  const carla = h.client();
  h.service.start({ holder: "c1", principal: user("carla"), client: carla });
  assert.deepEqual(carla.messages, [{ type: "error", code: "busy" }]);
  const mine = h.client();
  h.service.start({ holder: "o1", principal: owner, client: mine });
  assert.equal(mine.closed, null);
  // The owner's own cap counts only his sessions.
  const second = h.client();
  h.service.start({ holder: "o2", client: second });
  assert.deepEqual(second.messages, [{ type: "error", code: "busy" }]);
  h.service.close();
});

test("a user's starts are limited across all her login sessions", () => {
  const h = harness({ limits: { starts: 2, windowMs: 1000 } });
  for (const holder of ["a1", "a2"])
    h.service.start({ holder, principal: user("anna"), client: h.client() });
  const fresh = h.client();
  h.service.start({ holder: "a3", principal: user("anna"), client: fresh });
  assert.deepEqual(fresh.messages, [{ type: "error", code: "rateLimited" }]);
  const mine = h.client();
  h.service.start({ holder: "o1", principal: owner, client: mine });
  assert.equal(mine.closed, null);
  h.service.close();
});

test("a user's dictation is audited with her id, the owner's without one", () => {
  const h = harness();
  h.service.start({ holder: "a1", principal: user("anna"), client: h.client() });
  h.service.start({ holder: "o1", principal: owner, client: h.client() });
  h.service.close();
  const [anna, mine] = h.audits;
  assert.equal(anna.actorUserId, "anna");
  assert.equal(anna.action, "speech.completed");
  assert.equal("actorUserId" in mine, false);
});

const VAULT_REF = "3f2b6c1e-8d4a-4f7e-9b1c-2a5d6e7f8091";

// An access whose connect records what it opens; like the vault's, it resolves later.
function vaultAccess() {
  const opened = [];
  return {
    opened,
    ref: VAULT_REF,
    connect: async (...args) => {
      const upstream = new FakeUpstream();
      Object.assign(upstream, { args });
      opened.push(upstream);
      return upstream;
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("a vault lease connects through its access and sends no Authorization", async () => {
  const access = vaultAccess();
  const h = harness({ lease: { vaultRef: VAULT_REF, access } });
  const c = h.client();
  h.service.start({ holder: "a", client: c });
  await settled();
  // The direct connect is not used; the access gets the URL alone, no headers.
  assert.equal(h.upstreams.length, 0);
  const [upstream] = access.opened;
  assert.equal(upstream.args.length, 1);
  assert.equal(upstream.args[0].origin, "wss://api.deepgram.com");
  assert.equal(upstream.args[0].pathname, "/v1/listen");
  upstream.emit("open");
  assert.equal(h.leases(), 0);
  assert.deepEqual(c.messages, [{ type: "ready", maxSeconds: 300 }]);
  h.service.close();

  // The vault's refusals and an unreachable vault are named.
  const cases = [
    [
      (u) =>
        u.emit(
          "unexpected-response",
          {},
          { statusCode: 404, headers: { "agentpier-vault-error": "unknown-token" } },
        ),
      "keyMissing",
    ],
    [
      (u) =>
        u.emit(
          "unexpected-response",
          {},
          { statusCode: 400, headers: { "agentpier-vault-error": "bad-request" } },
        ),
      "vaultUpdate",
    ],
    [(u) => u.emit("unexpected-response", {}, { statusCode: 402, headers: {} }), "quota"],
    [
      (u) => u.emit("error", Object.assign(new Error("x"), { code: "ENOENT" })),
      "vaultDown",
    ],
    [
      (u) => u.emit("error", Object.assign(new Error("x"), { code: "ECONNRESET" })),
      "failed",
    ],
  ];
  for (const [happen, code] of cases) {
    const next = h.client();
    h.service.start({ holder: "a", client: next });
    await settled();
    const upstream = access.opened.at(-1);
    happen(upstream);
    assert.deepEqual(next.messages, [{ type: "error", code }]);
    assert.ok(upstream.terminated);
    upstream.emit("close", 1006);
    assert.equal(h.leases(), 0);
  }
});

test("a vault socket that opens after the dictation ended is closed at once", async () => {
  const access = vaultAccess();
  const h = harness({ lease: { vaultRef: VAULT_REF, access } });
  const session = h.service.start({ holder: "a", client: h.client() });
  session.abort();
  await settled();
  assert.ok(access.opened[0].terminated);
  assert.equal(h.leases(), 0);
});

test("a vault lease without access fails with vaultDown and releases the lease", () => {
  const h = harness({ lease: { vaultRef: VAULT_REF, access: null } });
  const c = h.client();
  const session = h.service.start({ holder: "a", client: c });
  assert.deepEqual(c.messages, [{ type: "error", code: "vaultDown" }]);
  assert.equal(c.closed, 1000);
  assert.equal(h.upstreams.length, 0);
  assert.equal(h.leases(), 0);
  assert.equal(h.service.active.size, 0);
  assert.equal(h.audits[0].outcome, "failure");
  // A session that already ended takes no audio.
  const chunk = Buffer.alloc(320, 3);
  session.audio(chunk);
  assert.ok(chunk.every((byte) => byte === 0));
});

test("a direct connection ignores an AgentPier-Vault-Error header in Deepgram's answer", () => {
  const h = harness();
  const c = h.client();
  h.service.start({ holder: "a", client: c });
  const [upstream] = h.upstreams;
  upstream.emit(
    "unexpected-response",
    {},
    { statusCode: 401, headers: { "agentpier-vault-error": "unknown-token" } },
  );
  // Deepgram's 401, not the vault's missing key.
  assert.deepEqual(c.messages, [{ type: "error", code: "auth" }]);
});
