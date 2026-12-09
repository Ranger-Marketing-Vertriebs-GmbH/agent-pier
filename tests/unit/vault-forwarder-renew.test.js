import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import {
  createRenewer,
  renewLimits,
  terminalErrors,
} from "../../vault/forwarder-renew.mjs";
import { TokenFiles } from "../../vault/token-files.mjs";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";

const firstAccess = "plain-words-first-access";
const secondAccess = "plain-words-second-access";
const firstRenewal = "plain-words-first-renewal";
const nextRenewal = "plain-words-next-renewal";
const otherAccess = "plain-words-other-login-access";
const otherRenewal = "plain-words-other-login-renewal";
const tooShort = "short";
const start = 1_900_000_000_000;
const hour = 3_600_000;

const json = (res, status, value) => {
  const body = typeof value === "string" ? value : JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
};
const granted = {
  access_token: secondAccess,
  refresh_token: nextRenewal,
  expires_in: 7200,
};

/**
 * A renewer over token files in a temp folder, a token endpoint whose answer `reply`
 * (or `handler`) gives, a settable clock, and the note and audit lines it wrote.
 */
async function setup(t, { reply = () => [200, granted], handler, limits } = {}) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const tokens = new TokenFiles({ root: path.join(folder, "tokens") });
  const state = { reply };
  const endpoint = await startDestination(
    t,
    handler ??
      ((req, res, entry) => {
        const [status, value] = state.reply(entry);
        json(res, status, value);
      }),
  );
  const clock = { value: start };
  const notes = [];
  const audits = [];
  const renewer = createRenewer({
    tokens,
    limits: { ...renewLimits, ...limits },
    note: (code, ref) => notes.push({ code, ref }),
    audit: (line) => audits.push(line),
    now: () => clock.value,
  });
  const login = (overrides = {}) => {
    const ref = randomUUID();
    tokens.put({
      ref,
      kind: "oauth",
      origin: "http://127.0.0.1:9",
      tokenEndpoint: `${endpoint.origin}/oauth/token`,
      clientId: "agentpier-test-client",
      resource: "http://127.0.0.1:9/mcp",
      access: firstAccess,
      refresh: firstRenewal,
      expiresAt: start + 30_000,
      ...overrides,
    });
    return ref;
  };
  const fileOf = (ref) => path.join(tokens.root, `${ref}.json`);
  return { tokens, endpoint, state, clock, notes, audits, renewer, login, fileOf };
}

// A handler that holds every answer until `release()` is called.
function held(answer = (res) => json(res, 200, granted)) {
  const waiting = [];
  let open = false;
  return {
    handler: (_req, res) => (open ? answer(res) : waiting.push(res)),
    release() {
      open = true;
      for (const res of waiting.splice(0)) answer(res);
    },
    count: () => waiting.length,
  };
}

async function until(check) {
  for (let i = 0; i < 200 && !check(); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check());
}

test("the limits are the agreed ones", () => {
  assert.deepEqual(renewLimits, {
    renewBeforeMs: 60_000,
    maxRenewals: 8,
    timeoutMs: 15_000,
    maxResponseBytes: 65_536,
    defaultLifetimeMs: 3_600_000,
  });
  assert.ok(Object.isFrozen(renewLimits));
  assert.deepEqual([...terminalErrors].sort(), [
    "invalid_client",
    "invalid_grant",
    "unauthorized_client",
  ]);
});

test("a token that is good for more than 60 s is used as it is", async (t) => {
  const s = await setup(t);
  const ref = s.login({ expiresAt: start + 60_000 });
  const { record } = await s.renewer.ready(ref);
  assert.equal(record.access, firstAccess);
  assert.equal(record.generation, 1);
  assert.equal(s.endpoint.requests.length, 0);
  assert.deepEqual(s.notes, []);
});

test("a token within 60 s of its expiry is renewed first", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const { record } = await s.renewer.ready(ref);
  assert.equal(record.access, secondAccess);
  assert.equal(record.refresh, nextRenewal);
  assert.equal(record.generation, 2);
  assert.equal(record.state, "ok");
  assert.equal(record.expiresAt, start + 7_200_000);
  assert.deepEqual(s.tokens.get(ref), record);
  const [request] = s.endpoint.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "/oauth/token");
  assert.equal(request.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(request.headers.accept, "application/json");
  const form = new URLSearchParams(s.endpoint.requests[0].body.toString());
  assert.deepEqual([...form.keys()].sort(), [
    "client_id",
    "grant_type",
    "refresh_token",
    "resource",
  ]);
  assert.equal(form.get("grant_type"), "refresh_token");
  assert.equal(form.get("refresh_token"), firstRenewal);
  assert.equal(form.get("client_id"), "agentpier-test-client");
  assert.equal(form.get("resource"), "http://127.0.0.1:9/mcp");
  assert.equal(s.endpoint.requests[0].headers.authorization, undefined);
  assert.deepEqual(s.notes, [{ code: "renewed", ref }]);
  assert.deepEqual(s.audits, [
    { action: "token-renew", ref, host: "127.0.0.1", outcome: "renewed" },
  ]);
});

test("a login without a resource sends none", async (t) => {
  const s = await setup(t);
  const ref = s.login({ resource: undefined });
  await s.renewer.ready(ref);
  const form = new URLSearchParams(s.endpoint.requests[0].body.toString());
  assert.deepEqual([...form.keys()].sort(), ["client_id", "grant_type", "refresh_token"]);
});

test("the record is on disk before the new token is used", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const order = [];
  const rewrite = s.tokens.rewrite.bind(s.tokens);
  s.tokens.rewrite = (...args) => {
    const written = rewrite(...args);
    const onDisk = JSON.parse(fs.readFileSync(s.fileOf(ref), "utf8")).access;
    order.push(onDisk === secondAccess ? "on disk" : "not on disk");
    return written;
  };
  const { record } = await s.renewer.ready(ref);
  order.push("answered");
  assert.equal(record.access, secondAccess);
  assert.deepEqual(order, ["on disk", "answered"]);

  const other = s.login();
  const before = fs.readFileSync(s.fileOf(other));
  s.tokens.rewrite = () => {
    throw Object.assign(new Error("The token record is invalid"), { code: "EIO" });
  };
  const result = await s.renewer.ready(other);
  assert.deepEqual(result, { code: "refresh-failed" });
  assert.deepEqual(fs.readFileSync(s.fileOf(other)), before);
});

test("a missing refresh_token keeps the old one; a missing expires_in means one hour", async (t) => {
  const s = await setup(t, { reply: () => [200, { access_token: secondAccess }] });
  const ref = s.login();
  const { record } = await s.renewer.ready(ref);
  assert.equal(record.access, secondAccess);
  assert.equal(record.refresh, firstRenewal);
  assert.equal(record.expiresAt, start + hour);
  for (const expires of [
    0,
    -5,
    "0",
    "-5",
    "12.5",
    "1234567890",
    "",
    null,
    true,
    [7200],
  ]) {
    s.state.reply = () => [200, { access_token: secondAccess, expires_in: expires }];
    const again = s.login();
    const renewed = await s.renewer.ready(again);
    assert.equal(renewed.record.expiresAt, start + hour);
  }
});

test("a huge expires_in is cut to one year", async (t) => {
  const s = await setup(t);
  for (const expires of [1e300, 4_000_000_000_000, 999_999_999]) {
    s.state.reply = () => [200, { ...granted, expires_in: expires }];
    const ref = s.login();
    const { record } = await s.renewer.ready(ref);
    assert.equal(record.access, secondAccess);
    assert.equal(record.expiresAt, start + 31_536_000_000);
  }
});

test("a numeric string expires_in is used as that number", async (t) => {
  const s = await setup(t, { reply: () => [200, { ...granted, expires_in: "3599" }] });
  const ref = s.login();
  const { record } = await s.renewer.ready(ref);
  assert.equal(record.expiresAt, start + 3_599_000);
});

test("a negative expires_in means one hour", async (t) => {
  const s = await setup(t, { reply: () => [200, { ...granted, expires_in: -3600 }] });
  const ref = s.login();
  const { record } = await s.renewer.ready(ref);
  assert.equal(record.access, secondAccess);
  assert.equal(record.expiresAt, start + hour);
});

test("an empty refresh_token keeps the old one", async (t) => {
  const s = await setup(t, {
    reply: () => [200, { access_token: secondAccess, refresh_token: "" }],
  });
  const ref = s.login();
  const { record } = await s.renewer.ready(ref);
  assert.equal(record.access, secondAccess);
  assert.equal(record.refresh, firstRenewal);
  assert.equal(record.generation, 2);
});

test("a renewed pair that cannot be stored is reported as renew-not-stored", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const before = fs.readFileSync(s.fileOf(ref));
  s.tokens.rewrite = () => {
    throw Object.assign(new Error("The token record is invalid"), { code: "EIO" });
  };
  assert.deepEqual(await s.renewer.ready(ref), { code: "refresh-failed" });
  assert.deepEqual(fs.readFileSync(s.fileOf(ref)), before);
  assert.deepEqual(s.notes, [{ code: "renew-not-stored", ref }]);
  assert.deepEqual(s.audits, [
    { action: "token-renew", ref, host: "127.0.0.1", outcome: "renew-not-stored" },
  ]);
  const text = JSON.stringify([s.notes, s.audits]);
  for (const value of [firstAccess, secondAccess, firstRenewal, nextRenewal])
    assert.equal(text.indexOf(value), -1);
});

test("one renewal per ref", async (t) => {
  const gate = held();
  const s = await setup(t, { handler: gate.handler });
  const ref = s.login();
  const waits = Array.from({ length: 5 }, () => s.renewer.ready(ref));
  await until(() => gate.count() === 1);
  gate.release();
  const results = await Promise.all(waits);
  assert.equal(s.endpoint.requests.length, 1);
  assert.deepEqual(
    results.map(({ record }) => record.generation),
    [2, 2, 2, 2, 2],
  );
  assert.deepEqual(s.notes, [{ code: "renewed", ref }]);
});

test("the ninth renewal at once is busy", async (t) => {
  const gate = held();
  const s = await setup(t, { handler: gate.handler, limits: { maxRenewals: 2 } });
  const refs = [s.login(), s.login(), s.login()];
  const first = [s.renewer.ready(refs[0]), s.renewer.ready(refs[1])];
  await until(() => gate.count() === 2);
  assert.deepEqual(await s.renewer.ready(refs[2]), { code: "busy" });
  gate.release();
  for (const result of await Promise.all(first))
    assert.equal(result.record.generation, 2);
  const after = await s.renewer.ready(refs[2]);
  assert.equal(after.record.generation, 2);
});

test("terminal errors set relogin", async (t) => {
  const s = await setup(t);
  for (const [status, error] of [
    [400, "invalid_grant"],
    [401, "invalid_client"],
    [400, "unauthorized_client"],
  ]) {
    s.state.reply = () => [status, { error }];
    const ref = s.login();
    assert.deepEqual(await s.renewer.ready(ref), { code: "relogin" });
    const stored = s.tokens.get(ref);
    assert.equal(stored.state, "relogin");
    assert.equal(stored.generation, 1);
    assert.equal(stored.access, firstAccess);
    assert.equal(stored.refresh, firstRenewal);
    const sent = s.endpoint.requests.length;
    assert.deepEqual(await s.renewer.ready(ref), { code: "relogin" });
    assert.deepEqual(await s.renewer.ready(ref, { renew: 1 }), { code: "relogin" });
    assert.equal(s.endpoint.requests.length, sent);
    assert.deepEqual(s.notes.at(-1), { code: "relogin", ref });
    assert.deepEqual(s.audits.at(-1), {
      action: "token-renew",
      ref,
      host: "127.0.0.1",
      outcome: "relogin",
    });
  }
});

async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("transient failures leave the record unchanged", async (t) => {
  const s = await setup(t);
  const cases = [
    ["503", () => [503, { error: "invalid_grant" }]],
    ["invalid_request", () => [400, { error: "invalid_request" }]],
    ["403 terminal", () => [403, { error: "invalid_grant" }]],
    ["not json", () => [200, "not json"]],
    ["an array", () => [200, [granted]]],
    ["no access_token", () => [200, { refresh_token: nextRenewal }]],
    ["a short access_token", () => [200, { access_token: tooShort }]],
    ["a numeric access_token", () => [200, { access_token: 12345678901 }]],
    [
      "a bad refresh_token",
      () => [200, { access_token: secondAccess, refresh_token: 42 }],
    ],
    [
      "a short refresh_token",
      () => [200, { access_token: secondAccess, refresh_token: tooShort }],
    ],
    [
      "a 70 KiB answer",
      () => [200, { ...granted, padding: "plain words ".repeat(6_000) }],
    ],
  ];
  for (const [name, reply] of cases) {
    s.state.reply = reply;
    const ref = s.login();
    const before = fs.readFileSync(s.fileOf(ref));
    assert.deepEqual(await s.renewer.ready(ref), { code: "refresh-failed" }, name);
    assert.deepEqual(fs.readFileSync(s.fileOf(ref)), before, name);
    const sent = s.endpoint.requests.length;
    s.state.reply = () => [503, {}];
    assert.deepEqual(await s.renewer.ready(ref), { code: "refresh-failed" }, name);
    assert.equal(s.endpoint.requests.length, sent + 1, name);
    assert.deepEqual(s.notes.at(-1), { code: "refresh-failed", ref }, name);
  }

  const port = await closedPort();
  const closed = s.login({ tokenEndpoint: `http://127.0.0.1:${port}/oauth/token` });
  const before = fs.readFileSync(s.fileOf(closed));
  assert.deepEqual(await s.renewer.ready(closed), { code: "refresh-failed" });
  assert.deepEqual(fs.readFileSync(s.fileOf(closed)), before);
});

test("an answer after the time limit fails the renewal", async (t) => {
  // The endpoint never answers, so only the time limit can end the renewal.
  const late = await startDestination(t, () => {});
  const s = await setup(t, { limits: { timeoutMs: 200 } });
  const ref = s.login({ tokenEndpoint: `${late.origin}/oauth/token` });
  const before = fs.readFileSync(s.fileOf(ref));
  assert.deepEqual(await s.renewer.ready(ref), { code: "refresh-failed" });
  assert.deepEqual(s.notes, [{ code: "refresh-failed", ref }]);
  assert.deepEqual(fs.readFileSync(s.fileOf(ref)), before);
  assert.equal(late.requests.length, 1);
  await s.renewer.ready(ref);
  assert.equal(late.requests.length, 2);
});

test("an endless answer is cut at the cap, not at the time limit", async (t) => {
  const stream = await startDestination(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write(`{"access_token":"${secondAccess}","padding":"`);
    const timer = setInterval(() => res.write("plain words ".repeat(100)), 5);
    res.once("close", () => clearInterval(timer));
  });
  const s = await setup(t);
  const ref = s.login({ tokenEndpoint: `${stream.origin}/oauth/token` });
  const started = Date.now();
  assert.deepEqual(await s.renewer.ready(ref), { code: "refresh-failed" });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(s.tokens.get(ref).access, firstAccess);
});

test("a redirect from the token endpoint is not followed", async (t) => {
  const second = await startDestination(t, (_req, res) => json(res, 200, granted));
  const s = await setup(t, {
    handler: (_req, res) => {
      res.writeHead(307, { Location: `${second.origin}/oauth/token` });
      res.end();
    },
  });
  const ref = s.login();
  assert.deepEqual(await s.renewer.ready(ref), { code: "refresh-failed" });
  assert.equal(second.requests.length, 0);
  assert.equal(s.tokens.get(ref).access, firstAccess);
});

test("renew renews only the current generation", async (t) => {
  const s = await setup(t);
  const ref = s.login({ expiresAt: start + hour });
  const first = await s.renewer.ready(ref, { renew: 1 });
  assert.equal(first.record.generation, 2);
  assert.equal(s.endpoint.requests.length, 1);
  const stale = await s.renewer.ready(ref, { renew: 1 });
  assert.equal(stale.record.generation, 2);
  assert.equal(stale.record.access, secondAccess);
  assert.equal(s.endpoint.requests.length, 1);
  assert.deepEqual(await s.renewer.ready(ref, { renew: 5 }), { code: "bad-request" });
  assert.deepEqual(await s.renewer.ready(ref, { renew: 3 }), { code: "bad-request" });
  for (const renew of [0, -1, 1.5, "2"])
    assert.deepEqual(await s.renewer.ready(ref, { renew }), { code: "bad-request" });
  assert.equal(s.endpoint.requests.length, 1);
});

test("a ref without a usable oauth record is unknown", async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.renewer.ready(randomUUID()), { code: "unknown-token" });
  assert.deepEqual(await s.renewer.ready("not-a-ref"), { code: "unknown-token" });
  const plain = randomUUID();
  s.tokens.put({
    ref: plain,
    kind: "plane",
    origin: "http://127.0.0.1:9",
    placement: { in: "header", name: "authorization", prefix: "Bearer " },
    secret: firstAccess,
  });
  assert.deepEqual(await s.renewer.ready(plain), { code: "unknown-token" });
  assert.equal(s.endpoint.requests.length, 0);
});

test("a record removed during the renewal is unknown", async (t) => {
  const gate = held();
  const s = await setup(t, { handler: gate.handler });
  const ref = s.login();
  const waiting = s.renewer.ready(ref);
  await until(() => gate.count() === 1);
  s.tokens.remove(ref);
  gate.release();
  assert.deepEqual(await waiting, { code: "unknown-token" });
  assert.equal(s.tokens.get(ref), null);
  assert.equal(fs.existsSync(s.fileOf(ref)), false);
  assert.deepEqual(s.notes, [{ code: "unknown-token", ref }]);
  assert.deepEqual(s.audits, [
    { action: "token-renew", ref, host: "127.0.0.1", outcome: "unknown-token" },
  ]);
});

test("a record removed while the token endpoint fails is unknown", async (t) => {
  // The record goes when the request arrives; then the endpoint fails or never answers.
  for (const [name, answer, limits] of [
    ["a 503", (res) => json(res, 503, {}), {}],
    ["no answer in time", () => {}, { timeoutMs: 200 }],
  ]) {
    let remove = () => {};
    const s = await setup(t, {
      limits,
      handler: (_req, res) => {
        remove();
        answer(res);
      },
    });
    const ref = s.login();
    remove = () => s.tokens.remove(ref);
    assert.deepEqual(await s.renewer.ready(ref), { code: "unknown-token" }, name);
    assert.equal(s.tokens.get(ref), null, name);
    assert.deepEqual(s.notes, [{ code: "unknown-token", ref }], name);
    assert.deepEqual(
      s.audits,
      [{ action: "token-renew", ref, host: "127.0.0.1", outcome: "unknown-token" }],
      name,
    );
  }
});

test("a record replaced during the renewal does not get the old login's tokens", async (t) => {
  for (const answer of [
    (res) => json(res, 200, granted),
    (res) => json(res, 400, { error: "invalid_grant" }),
  ]) {
    const gate = held(answer);
    const s = await setup(t, { handler: gate.handler });
    const ref = s.login();
    const waiting = s.renewer.ready(ref);
    await until(() => gate.count() === 1);
    const { tokenEndpoint } = s.tokens.get(ref);
    s.tokens.remove(ref);
    s.tokens.put({
      ref,
      kind: "oauth",
      origin: "http://127.0.0.1:9",
      tokenEndpoint,
      clientId: "agentpier-test-client",
      resource: "http://127.0.0.1:9/mcp",
      access: otherAccess,
      refresh: otherRenewal,
      expiresAt: start + hour,
    });
    const before = fs.readFileSync(s.fileOf(ref));
    gate.release();
    assert.deepEqual(await waiting, { code: "refresh-failed" });
    assert.deepEqual(fs.readFileSync(s.fileOf(ref)), before);
    const stored = s.tokens.get(ref);
    assert.equal(stored.access, otherAccess);
    assert.equal(stored.refresh, otherRenewal);
    assert.equal(stored.generation, 1);
    assert.equal(stored.state, "ok");
    assert.deepEqual(s.notes, [{ code: "refresh-failed", ref }]);
  }
});

test("log and audit lines carry no token", async (t) => {
  const s = await setup(t);
  const refs = [];
  for (const reply of [
    () => [200, granted],
    () => [400, { error: "invalid_grant", error_description: firstRenewal }],
    () => [500, { error: firstRenewal }],
    () => [200, { access_token: secondAccess, refresh_token: 42 }],
  ]) {
    s.state.reply = reply;
    const ref = s.login();
    refs.push(ref);
    await s.renewer.ready(ref);
  }
  assert.deepEqual(
    s.notes.map(({ code }) => code),
    ["renewed", "relogin", "refresh-failed", "refresh-failed"],
  );
  assert.deepEqual(
    s.audits.map(({ outcome }) => outcome),
    ["renewed", "relogin", "refresh-failed", "refresh-failed"],
  );
  for (const line of s.audits)
    assert.deepEqual(Object.keys(line).sort(), ["action", "host", "outcome", "ref"]);
  const text = JSON.stringify([s.notes, s.audits]);
  for (const value of [firstAccess, secondAccess, firstRenewal, nextRenewal])
    assert.equal(text.indexOf(value), -1);
});
