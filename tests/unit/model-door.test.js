// The model door: a `/model/<c|a>-<id>/<slot>/…` request with a `model:` holder's access
// token goes through the (stub) vault forwarder with the slot's record; everything else
// gets the one JSON error body. Loopback only; no real vault, key or provider.
import assert from "node:assert/strict";
import http from "node:http";
import { ssh as enSsh } from "../../server/lib/i18n/en/ssh.js";
import test from "node:test";
import {
  createModelDoor,
  modelDoorError,
  modelDoorLimits,
  parseModelTarget,
} from "../../server/features/github-broker/model-door.js";
import { VAULT_ERROR_HEADER } from "../../server/features/ssh/vault-token-wire.js";
import { send, startStubForwarder, until } from "../helpers/stub-model-forwarder.js";

const TOKEN = "tok-session-s1-0123456789";
const OTHER_TOKEN = "tok-session-s2-0123456789";
const THIRD_TOKEN = "tok-session-s3-0123456789";
const GITHUB_TOKEN = "tok-github-session-0123456789";
const REF = "11111111-2222-4333-8444-555555555555";
const OK_PATH = "/model/c-a/main/api/v1/chat/completions?x=1";

const holders = {
  [TOKEN]: {
    holder: "model:session:s1",
    grants: { models: ["a-own", "c-a", "c-gone", "c-unlisted", "c-slow"] },
  },
  [OTHER_TOKEN]: { holder: "model:session:s2", grants: { models: ["c-a"] } },
  [THIRD_TOKEN]: { holder: "model:hermes:h1", grants: { models: ["c-a"] } },
  [GITHUB_TOKEN]: { holder: "session:s1", grants: { models: ["c-a"] } },
};

// Every route lookup, so a test can tell whether the door asked.
const lookups = [];
// The lookup of c-slow's record, set by a test.
let slowTarget = () => null;
const routes = {
  resolve: (token) => holders[token] ?? null,
  target(name, slot) {
    lookups.push([name, slot]);
    if (name === "c-a" && slot === "main")
      return {
        ref: REF,
        basePaths: ["/api", "/api/v1"],
        origin: "https://openrouter.ai",
      };
    if (name === "c-b" && slot === "main") return { ref: REF, basePaths: ["/api/v1"] };
    if (name === "c-gone" && slot === "main") return "missing";
    // An asynchronous lookup: a vault that has not listed its records and does not answer.
    if (name === "c-unlisted" && slot === "main") return Promise.resolve("no-vault");
    if (name === "c-slow" && slot === "main") return slowTarget();
    return null;
  },
};

function collector() {
  const lines = [];
  const add = (line) => lines.push(String(line));
  return { lines, warn: add, info: add, error: add, log: add };
}

async function door(t, { forwarder, limits, socket } = {}) {
  const stub = forwarder ?? (await startStubForwarder(t));
  const log = collector();
  const server = http.createServer(
    createModelDoor({ routes, forwarderSocket: socket ?? stub.socket, log, limits }),
  );
  // Server-side answers that closed, finished or not.
  const closed = { count: 0 };
  server.on("request", (_req, res) => res.once("close", () => (closed.count += 1)));
  const sockets = new Set();
  server.on("connection", (client) => {
    sockets.add(client);
    client.once("close", () => sockets.delete(client));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const client of sockets) client.destroy();
    return new Promise((resolve) => server.close(() => resolve()));
  });
  const port = server.address().port;
  return {
    port,
    stub,
    closed,
    lines: log.lines,
    connections: sockets,
    get: (options) => send(port, options),
  };
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });
const errorOf = (answer) => JSON.parse(answer.body).error;

test("parseModelTarget", () => {
  assert.deepEqual(parseModelTarget("/model/c-abc/main/api/v1/chat/completions?x=1"), {
    name: "c-abc",
    slot: "main",
    rest: "/api/v1/chat/completions?x=1",
  });
  assert.deepEqual(parseModelTarget("/model/a-x_Y-1/openai?q"), {
    name: "a-x_Y-1",
    slot: "openai",
    rest: "?q",
  });
  assert.deepEqual(parseModelTarget("/model/c-abc/anthropic"), {
    name: "c-abc",
    slot: "anthropic",
    rest: "",
  });
  assert.equal(parseModelTarget("/model/x-abc/main/"), null);
  assert.equal(parseModelTarget("/model/c-abc/other/"), null);
  assert.equal(parseModelTarget("/model/c-abc/mainx/"), null);
  assert.equal(parseModelTarget(`/model/c-${"a".repeat(65)}/main/`), null);
  assert.equal(parseModelTarget("/model/c-a.b/main/"), null);
  assert.equal(parseModelTarget("/api/v3/user"), null);
  assert.equal(parseModelTarget(undefined), null);
});

test("modelDoorError and the limits", () => {
  assert.deepEqual(modelDoorError(404, "not_found_error", "Unknown model route."), {
    status: 404,
    body: '{"type":"error","error":{"type":"not_found_error","message":"Unknown model route."}}',
  });
  assert.deepEqual(modelDoorLimits, {
    maxPerHolder: 64,
    maxRequests: 256,
    socketTimeoutMs: 660_000,
  });
});

test("a granted request goes to the vault with the slot's record, path and query", async (t) => {
  const s = await door(t);
  const answer = await s.get({
    method: "POST",
    path: OK_PATH,
    headers: { ...bearer(TOKEN), "content-type": "application/json" },
    body: '{"model":"m"}',
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.body, '{"ok":true}\n');
  assert.equal(s.stub.requests.length, 1);
  const [sent] = s.stub.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "/api/v1/chat/completions?x=1");
  assert.equal(sent.headers["agentpier-vault-token"], REF);
  assert.equal(sent.headers.authorization, undefined);
  assert.equal(sent.body, '{"model":"m"}');
  assert.deepEqual(s.lines, []);
  // A base path itself, and the shorter launch form, are inside.
  assert.equal(
    (await s.get({ path: "/model/c-a/main/api", headers: bearer(TOKEN) })).status,
    200,
  );
  assert.equal(s.stub.requests.at(-1).url, "/api");
});

for (const bad of [
  "/model/c-a/main/api/v1/../x",
  "/model/c-a/main/api/v1/%2E%2E/x",
  "/model/c-a/main/api/v1/%2e./x",
  "/model/c-a/main/api/v1/./x",
  "/model/c-a/main/api/v1/..;/x",
  "/model/c-a/main/api/v1/%2e%2e;/x",
  "/model/c-a/main/api/v1/...",
  "/model/c-a/main/api/v1/..x/y",
  "/model/c-a/main/api/v1/models;a=b",
  "/model/c-a/main/api/v1/a%3Bb",
  "/model/c-a/main/api/v1/a%2Fb",
  "/model/c-a/main/api/v1/a%2fb",
  "/model/c-a/main/api/v1/a%5Cb",
  "/model/c-a/main/api/v1//x",
  "/model/c-a/main/api/v1/a\\b",
  "/model/c-a/main/api/v1/x#y",
  "/model/c-a/main/other/v1",
  "/model/c-a/main/apix/v1",
  "/model/c-a/main",
  "/model/c-a/main?x=1",
  "/model/c-a/openai/api/v1/x",
  "/model/a-own/main/v1/x",
  "/model/x-a/main/api/v1/x",
])
  test(`refuses ${bad} with 404`, async (t) => {
    const s = await door(t);
    const answer = await s.get({ path: bad, headers: bearer(TOKEN) });
    assert.equal(answer.status, 404);
    assert.equal(answer.headers["content-type"], "application/json");
    assert.deepEqual(errorOf(answer), {
      type: "not_found_error",
      message: "Unknown model route.",
    });
    assert.equal(s.stub.requests.length, 0);
  });

test("a query may hold `;` and `..`, and a segment may hold dots inside", async (t) => {
  const s = await door(t);
  const target = "/model/c-a/main/api/v1/models/v1..2?filter=a;b&up=../x";
  assert.equal((await s.get({ path: target, headers: bearer(TOKEN) })).status, 200);
  assert.equal(s.stub.requests.at(-1).url, "/api/v1/models/v1..2?filter=a;b&up=../x");
});

test("a method the vault does not forward gets 404", async (t) => {
  const s = await door(t);
  for (const method of ["OPTIONS", "TRACE", "PROPFIND"]) {
    const answer = await s.get({ method, path: OK_PATH, headers: bearer(TOKEN) });
    assert.equal(answer.status, 404, method);
    assert.equal(errorOf(answer).type, "not_found_error");
  }
  assert.equal(s.stub.requests.length, 0);
});

test("401 for a missing token, with the one error body", async (t) => {
  const s = await door(t);
  for (const headers of [
    {},
    bearer("tok-unknown-0123456789"),
    { authorization: `Basic ${TOKEN}` },
    { "x-api-key": "tok-unknown-0123456789" },
    // A token of a GitHub holder is no model holder's.
    bearer(GITHUB_TOKEN),
  ]) {
    const answer = await s.get({ path: OK_PATH, headers });
    assert.equal(answer.status, 401);
    assert.equal(answer.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(answer.body), {
      type: "error",
      error: {
        type: "authentication_error",
        message: "AgentPier model access: invalid access token.",
      },
    });
  }
  assert.equal(s.stub.requests.length, 0);
});

test("403 for a credential not granted, and for a browser Origin", async (t) => {
  const s = await door(t);
  const denied = await s.get({
    path: "/model/c-b/main/api/v1/x",
    headers: bearer(TOKEN),
  });
  assert.equal(denied.status, 403);
  assert.deepEqual(errorOf(denied), {
    type: "permission_error",
    message: "This session may not use this connection.",
  });
  for (const browser of [
    { origin: "http://127.0.0.1:4380" },
    { origin: "null" },
    { "sec-fetch-site": "same-origin" },
  ]) {
    const answer = await s.get({
      path: OK_PATH,
      headers: { ...bearer(TOKEN), ...browser },
    });
    assert.equal(answer.status, 403);
    assert.equal(errorOf(answer).type, "permission_error");
  }
  assert.equal(s.stub.requests.length, 0);
});

test("x-api-key carries the token and is not forwarded", async (t) => {
  const s = await door(t);
  const answer = await s.get({ path: OK_PATH, headers: { "x-api-key": TOKEN } });
  assert.equal(answer.status, 200);
  // Sent beside a Bearer token, neither travels on.
  const both = await s.get({
    path: OK_PATH,
    headers: { ...bearer(TOKEN), "x-api-key": OTHER_TOKEN },
  });
  assert.equal(both.status, 200);
  assert.equal(s.stub.requests.length, 2);
  for (const sent of s.stub.requests) {
    assert.equal(sent.headers["x-api-key"], undefined);
    assert.equal(sent.headers.authorization, undefined);
    assert.equal(sent.headers["agentpier-vault-token"], REF);
    assert.doesNotMatch(JSON.stringify(sent.headers), /tok-session/);
  }
});

test("a 65th request of one holder gets 429 with retry-after 2", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 3, maxRequests: 10 } });
  const open = [1, 2, 3].map(() => s.get({ path: OK_PATH, headers: bearer(TOKEN) }));
  await until(() => forwarder.held.length === 3);
  const over = await s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  assert.equal(over.status, 429);
  assert.equal(over.headers["retry-after"], "2");
  assert.deepEqual(errorOf(over), {
    type: "rate_limit_error",
    message: "Too many model requests at once from this session; retry in a few seconds.",
  });
  // Another holder still has its places.
  const other = s.get({ path: OK_PATH, headers: bearer(OTHER_TOKEN) });
  await until(() => forwarder.held.length === 4);
  forwarder.release();
  for (const answer of await Promise.all([...open, other]))
    assert.equal(answer.status, 200);
  // Places are free again once the answers ended.
  const again = s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  await until(() => forwarder.held.length === 1);
  forwarder.release();
  assert.equal((await again).status, 200);
});

test("a 257th request gets 503 overloaded_error", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 2, maxRequests: 3 } });
  const open = [
    s.get({ path: OK_PATH, headers: bearer(TOKEN) }),
    s.get({ path: OK_PATH, headers: bearer(OTHER_TOKEN) }),
    s.get({ path: OK_PATH, headers: bearer(THIRD_TOKEN) }),
  ];
  await until(() => forwarder.held.length === 3);
  const over = await s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  assert.equal(over.status, 503);
  assert.deepEqual(errorOf(over), {
    type: "overloaded_error",
    message: "AgentPier's model access is busy; retry shortly.",
  });
  forwarder.release();
  await Promise.all(open);
});

test("with 256 open, a holder's 65th gets 429, another holder's request 503", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 2, maxRequests: 3 } });
  const open = [
    s.get({ path: OK_PATH, headers: bearer(TOKEN) }),
    s.get({ path: OK_PATH, headers: bearer(TOKEN) }),
    s.get({ path: OK_PATH, headers: bearer(OTHER_TOKEN) }),
  ];
  await until(() => forwarder.held.length === 3);
  assert.equal((await s.get({ path: OK_PATH, headers: bearer(TOKEN) })).status, 429);
  assert.equal(
    (await s.get({ path: OK_PATH, headers: bearer(THIRD_TOKEN) })).status,
    503,
  );
  forwarder.release();
  await Promise.all(open);
});

test("a missing record answers 502 with the re-enter text", async (t) => {
  const s = await door(t);
  const missing = await s.get({
    path: "/model/c-gone/main/v1/x",
    headers: bearer(TOKEN),
  });
  assert.equal(missing.status, 502);
  const text =
    "The key for this connection is no longer in the key vault. Enter it again in AgentPier.";
  assert.deepEqual(errorOf(missing), { type: "api_error", message: text });
  assert.equal(s.stub.requests.length, 0);
  // Without a token the route answers 401 first.
  assert.equal((await s.get({ path: "/model/c-gone/main/v1/x" })).status, 401);
});

test("a record the server could not check with the vault answers 502 not reachable", async (t) => {
  const s = await door(t);
  const answer = await s.get({
    path: "/model/c-unlisted/main/v1/x",
    headers: bearer(TOKEN),
  });
  assert.equal(answer.status, 502);
  assert.deepEqual(errorOf(answer), {
    type: "api_error",
    message: "The key vault is not reachable.",
  });
  assert.equal(s.stub.requests.length, 0);
});

test("vault errors map: busy 503, timeout 504, too-large 413, tls 502", async (t) => {
  let code;
  const forwarder = await startStubForwarder(t, {
    answer(_req, res) {
      res.writeHead(502, { [VAULT_ERROR_HEADER]: code, "content-type": "text/plain" });
      res.end("vault text\n");
    },
  });
  const s = await door(t, { forwarder });
  const busy = "AgentPier's model access is busy; retry shortly.";
  const unreached = "The provider could not be reached through the key vault.";
  const expected = {
    busy: [503, "overloaded_error", busy],
    timeout: [504, "api_error", "The provider did not answer in time."],
    "too-large": [
      413,
      "request_too_large",
      "The request is too large for the key vault.",
    ],
    tls: [502, "api_error", unreached],
    unreachable: [502, "api_error", unreached],
    reflected: [502, "api_error", unreached],
    "bad-request": [502, "api_error", unreached],
    "Some Thing!": [502, "api_error", unreached],
    "unknown-token": [
      502,
      "api_error",
      "The key for this connection is no longer in the key vault. Enter it again in AgentPier.",
    ],
    "access-denied": [503, "api_error", enSsh.vaultAccessDenied],
  };
  for (const [vaultCode, [status, type, message]] of Object.entries(expected)) {
    code = vaultCode;
    const answer = await s.get({ path: OK_PATH, headers: bearer(TOKEN) });
    assert.equal(answer.status, status, vaultCode);
    assert.equal(answer.headers["content-type"], "application/json", vaultCode);
    assert.equal(answer.headers[VAULT_ERROR_HEADER.toLowerCase()], undefined);
    assert.deepEqual(errorOf(answer), { type, message }, vaultCode);
  }
  assert.ok(s.lines.some((line) => line.endsWith(" busy.")));
  assert.ok(s.lines.some((line) => line.endsWith(" other.")));
});

test("the provider's own answer passes on unchanged", async (t) => {
  const forwarder = await startStubForwarder(t, {
    answer(_req, res) {
      res.writeHead(401, { "content-type": "application/json", "x-request-id": "r1" });
      res.end('{"error":{"message":"bad key"}}');
    },
  });
  const s = await door(t, { forwarder });
  const answer = await s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  assert.equal(answer.status, 401);
  assert.equal(answer.headers["x-request-id"], "r1");
  assert.equal(answer.body, '{"error":{"message":"bad key"}}');
  assert.deepEqual(s.lines, []);
});

test("an unreachable vault socket answers 502 'The key vault is not reachable.'", async (t) => {
  const s = await door(t, { socket: "/tmp/apm-none/missing.sock" });
  const answer = await s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  assert.equal(answer.status, 502);
  assert.deepEqual(errorOf(answer), {
    type: "api_error",
    message: "The key vault is not reachable.",
  });
  assert.deepEqual(s.lines, ["Model door: session connection openrouter.ai no-vault."]);
});

test("no log line carries the token, the path or the query", async (t) => {
  const s = await door(t, { socket: "/tmp/apm-none/missing.sock" });
  const secretPath = "/model/c-a/main/api/v1/secret-part?query-part=1";
  await s.get({ path: secretPath, headers: bearer(TOKEN) });
  await s.get({ path: secretPath, headers: { "x-api-key": "tok-unknown-0123456789" } });
  await s.get({
    path: "/model/c-b/main/api/v1/secret-part?query-part=1",
    headers: bearer(TOKEN),
  });
  await s.get({ path: "/model/c-a/main/api/v1/../secret-part", headers: bearer(TOKEN) });
  await s.get({
    path: secretPath,
    headers: { ...bearer(TOKEN), origin: "http://x.test" },
  });
  await s.get({ path: "/model/a-own/main/v1/secret-part", headers: bearer(TOKEN) });
  assert.deepEqual(s.lines, [
    "Model door: session connection openrouter.ai no-vault.",
    "Model door: - connection - token.",
    "Model door: session connection - grant.",
    "Model door: - - - route.",
    "Model door: - - - browser.",
    "Model door: session account - route.",
  ]);
  for (const line of s.lines)
    for (const secret of ["tok-", "secret-part", "query-part", "/api", "x.test", REF])
      assert.ok(!line.includes(secret), line);
});

test("the request's socket idles up to socketTimeoutMs, 660 s by default", async (t) => {
  const stub = await startStubForwarder(t);
  for (const [limits, expected] of [
    [undefined, 660_000],
    [{ socketTimeoutMs: 4321 }, 4321],
  ]) {
    const handler = createModelDoor({ routes, forwarderSocket: stub.socket, limits });
    let seen;
    const server = http.createServer((req, res) => {
      handler(req, res);
      seen = req.socket.timeout;
    });
    server.timeout = 1000;
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(() => resolve())));
    const answer = await send(server.address().port, { path: "/model/x-a/main/" });
    assert.equal(answer.status, 404);
    assert.equal(seen, expected);
  }
});

test("a client that goes away is not logged as a vault failure", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 1 } });
  const client = http.request({
    host: "127.0.0.1",
    port: s.port,
    path: OK_PATH,
    headers: bearer(TOKEN),
    agent: false,
  });
  client.on("error", () => {});
  client.end();
  await until(() => forwarder.held.length === 1);
  client.destroy();
  forwarder.release();
  // Its place is free again once its answer closed with its connection.
  await until(() => s.connections.size === 0);
  await new Promise((resolve) => setImmediate(resolve));
  const next = s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  await until(() => forwarder.held.length === 1);
  forwarder.release();
  assert.equal((await next).status, 200);
  assert.deepEqual(s.lines, []);
});

test("without a valid token an unknown route answers the same 401 as a known one", async (t) => {
  const s = await door(t);
  const known = await s.get({ path: OK_PATH });
  for (const [path, headers] of [
    ["/model/c-unknown/main/api/v1/x", {}],
    ["/model/c-unknown/main/api/v1/x", bearer("tok-unknown-0123456789")],
    ["/model/a-unknown/openai/v1/x", { "x-api-key": GITHUB_TOKEN }],
    ["/model/c-a/anthropic/v1/x", {}],
    ["/model/c-a/main/other/v1", {}],
  ]) {
    const answer = await s.get({ path, headers });
    assert.equal(answer.status, 401, path);
    assert.equal(answer.body, known.body, path);
    assert.deepEqual(answer.headers["content-type"], known.headers["content-type"]);
  }
  // With a valid token a granted name without a route is 404.
  const unknown = await s.get({
    path: "/model/a-own/main/v1/x",
    headers: bearer(TOKEN),
  });
  assert.equal(unknown.status, 404);
  assert.equal(errorOf(unknown).type, "not_found_error");
  assert.equal(s.stub.requests.length, 0);
});

test("a valid token without a grant gets one 403 for existing and unknown names", async (t) => {
  const s = await door(t);
  lookups.length = 0;
  const existing = await s.get({
    path: "/model/c-b/main/api/v1/x",
    headers: bearer(TOKEN),
  });
  const outside = await s.get({
    path: "/model/c-b/main/other/x",
    headers: bearer(TOKEN),
  });
  const unknown = await s.get({
    path: "/model/c-unknown/main/api/v1/x",
    headers: bearer(TOKEN),
  });
  const otherSlot = await s.get({ path: "/model/c-b/openai/x", headers: bearer(TOKEN) });
  for (const answer of [existing, outside, unknown, otherSlot]) {
    assert.equal(answer.status, 403);
    assert.equal(answer.body, existing.body);
  }
  assert.deepEqual(errorOf(existing), {
    type: "permission_error",
    message: "This session may not use this connection.",
  });
  assert.deepEqual(lookups, []);
  assert.equal(s.stub.requests.length, 0);
});

test("a client that leaves while the route is looked up takes no place and is not forwarded", async (t) => {
  const s = await door(t, { limits: { maxPerHolder: 1, maxRequests: 5 } });
  let settle;
  let asked = false;
  slowTarget = () => {
    asked = true;
    return new Promise((resolve) => {
      settle = () => resolve({ ref: REF, basePaths: ["/api/v1"] });
    });
  };
  t.after(() => (slowTarget = () => null));
  const left = http.request({
    host: "127.0.0.1",
    port: s.port,
    path: "/model/c-slow/main/api/v1/models",
    headers: bearer(TOKEN),
    agent: false,
  });
  left.on("error", () => {});
  left.end();
  await until(() => asked);
  left.destroy();
  await until(() => s.closed.count === 1);
  settle();
  await new Promise((resolve) => setImmediate(resolve));
  const next = await s.get({ path: OK_PATH, headers: bearer(TOKEN) });
  assert.equal(next.status, 200);
  assert.equal(s.stub.requests.length, 1);
  assert.equal(s.stub.requests[0].url, "/api/v1/chat/completions?x=1");
  assert.deepEqual(s.lines, []);
});
