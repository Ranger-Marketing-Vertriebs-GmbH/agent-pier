import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { GatewayClient } from "../../server/features/assistants/runtimes/openclaw/gateway-client.js";
import { repeating } from "../../server/features/assistants/runtimes/openclaw/gateway-retry.js";
import { gatewayFixture } from "../helpers/assistant-gateway-fixture.js";

// As OpenClaw 2026.11.3 refuses any method while it drains for a restart.
const draining = (method) => ({
  code: "UNAVAILABLE",
  message: `${method} unavailable during gateway restart`,
  retryable: true,
  retryAfterMs: 1,
  details: { method, reason: "gateway-restarting", phase: "draining" },
});
// As OpenClaw 2026.12.18 refuses a method whose handler its start has not
// registered yet (method-authorization: before any handler runs).
const starting = (method) => ({
  code: "UNAVAILABLE",
  message: `${method} unavailable during gateway startup`,
  retryable: true,
  retryAfterMs: 1,
  details: { reason: "startup-sidecars", method },
});
const superseded = {
  code: "UNAVAILABLE",
  message: "prepared model runtime catalog generation was superseded",
  retryable: true,
};
// Retryable, but OpenClaw may have acted (a logout that removed the profiles).
const afterEffect = {
  code: "UNAVAILABLE",
  message: "Agent ap-1 database inspection is pending",
  retryable: true,
  retryAfterMs: 1,
  details: { code: "agent-database-inspection-pending", agentId: "ap-1" },
};

async function connected(t, refusals) {
  const fixture = await gatewayFixture({ refusals });
  t.after(() => fixture.close());
  const client = new GatewayClient({
    url: fixture.url,
    certPath: fixture.certPath,
    token: "fixture",
  });
  t.after(() => client.close());
  await client.connect();
  const sent = (method) => fixture.calls.filter((c) => c.method === method).length;
  return { client, sent, calls: fixture.calls };
}

test("a refusal before dispatch is sent again for any method; a read's too", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": [draining("sessions.send"), draining("sessions.send")],
    "config.patch": [
      { ...draining("config.patch"), details: { mutationAccepted: false } },
    ],
    "models.list": [superseded],
  });
  assert.deepEqual(await client.call("sessions.send", {}), { value: 42 });
  assert.equal(sent("sessions.send"), 3);
  assert.deepEqual(await client.call("config.patch", {}), { value: 42 });
  assert.equal(sent("config.patch"), 2);
  assert.deepEqual(await client.call("models.list", {}), { value: 42 });
  assert.equal(sent("models.list"), 2);
});

test("a method refused while the Gateway still starts is sent again", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": [starting("sessions.send"), starting("sessions.send")],
    "config.patch": [starting("config.patch")],
  });
  assert.deepEqual(await client.call("sessions.send", {}), { value: 42 });
  assert.equal(sent("sessions.send"), 3);
  assert.deepEqual(await client.call("config.patch", {}), { value: 42 });
  assert.equal(sent("config.patch"), 2);
});

// As OpenClaw 2026.12.18 answers a chat.history it could not read in one piece: the
// run changed during both of its attempts, or its history worker was busy.
const historyRefused = (message) => ({
  code: "UNAVAILABLE",
  message,
  retryable: true,
  retryAfterMs: 1,
  details: { method: "chat.history" },
});

test("a history read OpenClaw could not finish is read again", async (t) => {
  const { client, sent } = await connected(t, {
    "chat.history": [
      historyRefused(
        "session run changed while reading history; reload the conversation",
      ),
      historyRefused("session history is busy; retry shortly"),
    ],
    // The same answer to a write names no reason that it did nothing.
    "chat.send": [{ ...historyRefused("busy"), details: { method: "chat.send" } }],
  });
  assert.deepEqual(await client.call("chat.history", { sessionKey: "k" }), { value: 42 });
  assert.equal(sent("chat.history"), 3);
  // The refusal names its method, so a failure says which call was refused.
  await assert.rejects(client.call("chat.send", {}), {
    code: "UNAVAILABLE",
    retryable: true,
    method: "chat.send",
  });
  assert.equal(sent("chat.send"), 1);
});

test("a retryable refusal after which OpenClaw may have acted is not repeated", async (t) => {
  const { client, sent } = await connected(t, {
    "models.authLogout": [afterEffect],
    "sessions.send": [superseded],
    "config.patch": [
      {
        code: "UNAVAILABLE",
        message: "rate limit exceeded for config.patch; retry after 46s",
        retryable: true,
        retryAfterMs: 45559,
        details: { method: "config.patch", limit: "30 per 60s" },
      },
    ],
  });
  await assert.rejects(client.call("models.authLogout", {}), { code: "UNAVAILABLE" });
  assert.equal(sent("models.authLogout"), 1);
  await assert.rejects(client.call("sessions.send", {}), { code: "UNAVAILABLE" });
  assert.equal(sent("sessions.send"), 1);
  // The control-plane budget keeps its own wait in live-patch.js.
  await assert.rejects(client.call("config.patch", {}), { retryAfterMs: 45559 });
  assert.equal(sent("config.patch"), 1);
});

test("a drain refusal or a not-entered operation without retryable is passed on", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": [{ ...draining("sessions.send"), retryable: false }],
    // As 2026.11.3 answers when the state owner changed (STATE_OWNER_CHANGED).
    "config.patch": [
      {
        code: "UNAVAILABLE",
        message: "state owner changed",
        retryable: false,
        details: { mutationAccepted: false, code: "STATE_OWNER_CHANGED" },
      },
    ],
  });
  await assert.rejects(client.call("sessions.send", {}), { retryable: false });
  assert.equal(sent("sessions.send"), 1);
  await assert.rejects(client.call("config.patch", {}), { retryable: false });
  assert.equal(sent("config.patch"), 1);
});

// As OpenClaw 2026.11.6 refuses a request whose session changed between its
// authorization and the turn's admission (sessionMutationTargetChanged): no
// `retryable`, no wait.
const sessionChanged = (method) => ({
  code: "INVALID_REQUEST",
  message: `session changed before ${method}; retry the request`,
  details: {
    code: "SESSION_MUTATION_AUTHORIZATION_CHANGED",
    method,
    sessionKey: "agent:ap-1:dashboard:1",
  },
});

test("a sessions.send refused because its session changed is sent again under its key", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": [sessionChanged("sessions.send"), sessionChanged("sessions.send")],
  });
  const turn = { key: "agent:ap-1:dashboard:1", message: "Hi", idempotencyKey: "a-1" };
  assert.deepEqual(await client.call("sessions.send", turn), { value: 42 });
  assert.equal(sent("sessions.send"), 3);
});

test("a session-changed refusal is passed on without a key or for another method", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": [sessionChanged("sessions.send")],
    "sessions.patch": [sessionChanged("sessions.patch")],
  });
  // Without its idempotency key OpenClaw would admit the message under a new run id.
  await assert.rejects(client.call("sessions.send", { key: "k", message: "Hi" }), {
    code: "INVALID_REQUEST",
    remoteMessage: "session changed before sessions.send; retry the request",
  });
  assert.equal(sent("sessions.send"), 1);
  await assert.rejects(client.call("sessions.patch", { key: "k", idempotencyKey: "p" }), {
    code: "INVALID_REQUEST",
  });
  assert.equal(sent("sessions.patch"), 1);
});

// As OpenClaw 2026.12.18 refuses a sessions.send whose agent, model or tool
// configuration changed while it prepared the session: UNAVAILABLE before the send
// reserved its run, INVALID_REQUEST during its admission. No `retryable`, no details.
const preparationChanged = (code, fields) => ({
  code,
  message: "Error: Session preparation changed; retry.",
  ...fields,
});
const turn = { key: "agent:ap-1:dashboard:1", message: "Hi", idempotencyKey: "a-1" };

test("a sessions.send refused because the configuration changed is sent again under its key", async (t) => {
  const { client, calls } = await connected(t, {
    "sessions.send": [
      preparationChanged("UNAVAILABLE"),
      preparationChanged("INVALID_REQUEST"),
    ],
  });
  // One answer for the caller; every attempt is the same request, key included.
  assert.deepEqual(await client.call("sessions.send", turn), { value: 42 });
  assert.deepEqual(
    calls.filter((c) => c.method === "sessions.send").map((c) => c.params),
    [turn, turn, turn],
  );
});

test("a configuration-changed refusal is passed on without a key or for another method", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": ["UNAVAILABLE", "INVALID_REQUEST", "UNAVAILABLE"].map((code) =>
      preparationChanged(code),
    ),
    "chat.send": [preparationChanged("INVALID_REQUEST")],
    "sessions.steer": [preparationChanged("UNAVAILABLE")],
  });
  for (const [n, params] of [
    { key: "k", message: "Hi" },
    { key: "k", message: "Hi", idempotencyKey: "" },
    { key: "k", message: "Hi", idempotencyKey: 7 },
  ].entries()) {
    await assert.rejects(client.call("sessions.send", params), (error) => {
      assert.equal(error.preparationChanged, true);
      // The marker says it; the Gateway's text stays off the error.
      assert.doesNotMatch(inspect(error, { showHidden: true }), /Session preparation/);
      return true;
    });
    assert.equal(sent("sessions.send"), n + 1);
  }
  for (const method of ["chat.send", "sessions.steer"]) {
    await assert.rejects(client.call(method, turn), { preparationChanged: true });
    assert.equal(sent(method), 1);
  }
});

test("another plain error or a similar refusal of a keyed sessions.send is not repeated", async (t) => {
  const others = [
    { code: "UNAVAILABLE", message: "Error: Something else failed" },
    { code: "UNAVAILABLE", message: "Error: Session preparation changed" },
    { code: "UNAVAILABLE", message: "Session preparation changed; retry." },
    {
      code: "UNAVAILABLE",
      message: "Error: Session preparation changed; retry. <- Error: write failed",
    },
    { code: "INVALID_REQUEST", message: "Error: Session changed; retry." },
    preparationChanged("RPC_FAILED"),
    preparationChanged("UNAVAILABLE", { details: { reason: "chat-input-failed" } }),
    preparationChanged("INVALID_REQUEST", { retryable: false }),
    { code: "UNAVAILABLE" },
  ];
  const { client, sent } = await connected(t, { "sessions.send": [...others] });
  for (const [n, { code }] of others.entries()) {
    await assert.rejects(client.call("sessions.send", turn), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.preparationChanged, undefined);
      return true;
    });
    assert.equal(sent("sessions.send"), n + 1);
  }
});

test("a configuration that keeps changing ends within the bounds of every repeat", async () => {
  const refused = Object.assign(new Error("refused"), {
    code: "INVALID_REQUEST",
    answered: true,
    preparationChanged: true,
  });
  const run = async (timeoutMs) => {
    let clock = 0;
    const waits = [];
    let calls = 0;
    await assert.rejects(
      repeating(
        "sessions.send",
        async () => {
          calls++;
          throw refused;
        },
        {
          timeoutMs,
          keyed: true,
          now: () => clock,
          sleep: async (ms) => {
            waits.push(ms);
            clock += ms;
          },
        },
      ),
      (error) => error === refused,
    );
    assert.ok(waits.every((ms) => ms === 250));
    return calls;
  };
  // At most ten repeats, and none with less than three quarters of the timeout left.
  assert.equal(await run(60000), 11);
  assert.equal(await run(4000), 5);
});

test("a connection that closes during the wait ends it; the repeat never goes out", async (t) => {
  const { client, sent } = await connected(t, {
    "sessions.send": [{ ...draining("sessions.send"), retryAfterMs: 2000 }],
  });
  const started = Date.now();
  const call = client.call("sessions.send", {}, { timeoutMs: 30000 });
  // The drain closes the socket; the supervisor would connect the same client again.
  setTimeout(() => client.ws.terminate(), 50);
  await assert.rejects(call, { code: "UNAVAILABLE", beforeDispatch: true });
  assert.ok(Date.now() - started < 1500, "the wait ended with the connection");
  assert.equal(sent("sessions.send"), 1);
});

test("a repeat waits for the same ready connection; a replaced one gets none", async () => {
  const refused = Object.assign(new Error("refused"), {
    code: "UNAVAILABLE",
    answered: true,
    retryable: true,
    beforeDispatch: true,
  });
  let calls = 0;
  await assert.rejects(
    repeating(
      "sessions.send",
      async () => {
        calls++;
        throw refused;
      },
      { timeoutMs: 60000, current: () => false, sleep: async () => {} },
    ),
    (error) => error === refused,
  );
  assert.equal(calls, 1);
});

test("repeats wait the minimum or what is asked, capped, within the caller's timeout", async () => {
  const refused = (fields) =>
    Object.assign(new Error("refused"), {
      code: "UNAVAILABLE",
      answered: true,
      retryable: true,
      beforeDispatch: true,
      ...fields,
    });
  for (const [retryAfterMs, wait] of [
    [undefined, 250],
    [Number.NaN, 250],
    [Infinity, 250],
    [-5, 250],
    [1000, 1000],
    [9000, 2000],
  ]) {
    const waits = [];
    let calls = 0;
    const result = await repeating(
      "x",
      async () => {
        if (++calls < 2) throw refused({ retryAfterMs });
        return "done";
      },
      { timeoutMs: 60000, sleep: async (ms) => waits.push(ms) },
    );
    assert.equal(result, "done");
    assert.deepEqual(waits, [wait], String(retryAfterMs));
  }
  // A list read may use what is left: a first wait fits, the next is past the timeout.
  let clock = 0;
  const sleep = async (ms) => {
    clock += ms;
  };
  const timeouts = [];
  await assert.rejects(
    repeating(
      "models.list",
      async (timeoutMs) => {
        timeouts.push(timeoutMs);
        throw refused({ retryAfterMs: 1000 });
      },
      { timeoutMs: 1500, now: () => clock, sleep },
    ),
    { code: "UNAVAILABLE" },
  );
  assert.deepEqual(timeouts, [1500, 500]);
  // A write goes again only with three quarters of its own timeout left.
  clock = 0;
  timeouts.length = 0;
  await assert.rejects(
    repeating(
      "sessions.create",
      async (timeoutMs) => {
        timeouts.push(timeoutMs);
        clock += 5000;
        throw refused({ retryAfterMs: 2000 });
      },
      { timeoutMs: 60000, now: () => clock, sleep },
    ),
  );
  assert.deepEqual(timeouts, [60000, 53000, 46000]);
  // At most ten repeats by default.
  let calls = 0;
  await assert.rejects(
    repeating(
      "x",
      async () => {
        calls++;
        throw refused({});
      },
      { timeoutMs: 600000, sleep: async () => {} },
    ),
  );
  assert.equal(calls, 11);
  // A local failure (not answered) is never repeated.
  calls = 0;
  await assert.rejects(
    repeating(
      "models.list",
      async () => {
        calls++;
        throw Object.assign(new Error("local"), { retryable: true });
      },
      { timeoutMs: 60000, sleep: async () => {} },
    ),
  );
  assert.equal(calls, 1);
});

test("the first attempt gets the caller's whole timeout, whatever the clock reads next", async () => {
  // A clock that moves on between the deadline's reading and the attempt's, as the
  // real one does across a millisecond's edge: the attempt once got 9 of 10 ms, and
  // its TIMEOUT named 9 as the call's budget.
  let clock = 0;
  const timeouts = [];
  await repeating("slow", async (timeoutMs) => timeouts.push(timeoutMs), {
    timeoutMs: 10,
    now: () => clock++,
  });
  assert.deepEqual(timeouts, [10]);
});
