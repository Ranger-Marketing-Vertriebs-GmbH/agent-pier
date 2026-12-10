// The service door: a `/svc/<service>/…` request with a `model:` holder's access token
// and a service grant goes through the (stub) vault forwarder with the service's record;
// everything else gets the one JSON refusal body. Loopback only; no real vault, key or
// service.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { ssh as enSsh } from "../../server/lib/i18n/en/ssh.js";
import test from "node:test";
import {
  createServiceDoor,
  serviceDoorError,
  serviceDoorLimits,
} from "../../server/features/github-broker/service-door.js";
import { VAULT_ERROR_HEADER } from "../../server/features/ssh/vault-token-wire.js";
import { send, startStubForwarder, until } from "../helpers/stub-model-forwarder.js";

// Access tokens are word strings of the access token's shape (43 characters).
const TOKEN = "access".repeat(7) + "x";
const OTHER = "another".repeat(6) + "x";
const THIRD = "thirdone".repeat(5) + "xyz";
const NO_GRANT = "nogrant".repeat(6) + "x";
const SESSION = "session".repeat(6) + "x";
const GITHUB = "github".repeat(7) + "x";
const UNKNOWN = "unknown".repeat(6) + "x";
const BOT = "7000000001";
const OTHER_BOT = "7000000009";
const REFS = {
  [`t-${BOT}`]: "11111111-2222-4333-8444-555555555555",
  deepgram: "22222222-2222-4333-8444-555555555555",
  brave: "33333333-2222-4333-8444-555555555555",
};
const SLOW_BOT = "7000000005";
const services = [
  `t-${BOT}`,
  "t-7000000002",
  "t-7000000003",
  "t-7000000004",
  `t-${SLOW_BOT}`,
];

const holders = {
  [TOKEN]: {
    holder: "model:gateway",
    grants: { models: [], services: [...services, "deepgram", "brave"] },
  },
  [OTHER]: { holder: "model:agent:a2", grants: { models: [], services } },
  [THIRD]: { holder: "model:agent:a3", grants: { models: [], services } },
  [NO_GRANT]: { holder: "model:agent:a4", grants: { models: [], services: [] } },
  [SESSION]: { holder: "model:session:s1", grants: { models: ["c-a"] } },
  [GITHUB]: { holder: "session:s1", grants: { models: [], services } },
};

const lookups = [];
// The lookup of SLOW_BOT's record, set by a test.
let slowTarget = () => null;
const routes = {
  resolve: (token) => holders[token] ?? null,
  target(name) {
    lookups.push(name);
    if (Object.hasOwn(REFS, name)) return { ref: REFS[name], origin: "https://x.test" };
    if (name === "t-7000000002") return "missing";
    // An asynchronous lookup: a vault that has not listed its records and does not answer.
    if (name === "t-7000000003") return Promise.resolve("no-vault");
    if (name === `t-${SLOW_BOT}`) return slowTarget();
    return null;
  },
};

function collector() {
  const lines = [];
  const add = (line) => lines.push(String(line));
  return { lines, warn: add, info: add, error: add, log: add };
}

async function door(t, { forwarder, limits } = {}) {
  const stub = forwarder ?? (await startStubForwarder(t));
  const log = collector();
  const server = http.createServer(
    createServiceDoor({ routes, forwarderSocket: stub.socket, log, limits }),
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
    get: (options) => send(port, options),
  };
}

const botSegment = (token, id = BOT, colon = ":") => `bot${[id, token].join(colon)}`;
const tg = (rest, token = TOKEN, id = BOT) =>
  `/svc/telegram/${botSegment(token, id)}${rest}`;
const SEND = tg("/sendMessage?x=1");

async function expectRefusal(answer, status, type, message) {
  assert.equal(answer.status, status);
  assert.equal(answer.headers["content-type"], "application/json");
  const body = JSON.parse(answer.body);
  assert.equal(body.ok, false);
  assert.equal(body.error_code, status);
  assert.equal(body.description, message);
  assert.deepEqual(body.error, { type, message });
}

const ROUTE = ["not_found_error", "Unknown service route."];
const routeRefused = (answer) => expectRefusal(answer, 404, ...ROUTE);

test("the refusal body is the one JSON body, with parameters for 429", () => {
  assert.equal(
    serviceDoorError(
      401,
      "authentication_error",
      "AgentPier service access: invalid access token.",
    ).body,
    '{"ok":false,"error_code":401,"description":"AgentPier service access: invalid access token.","type":"error","error":{"type":"authentication_error","message":"AgentPier service access: invalid access token."}}',
  );
  assert.equal(serviceDoorError(404, "not_found_error", "x").status, 404);
  assert.match(
    serviceDoorError(429, "rate_limit_error", "x").body,
    /,"parameters":\{"retry_after":2\}\}$/,
  );
  assert.deepEqual({ ...serviceDoorLimits }, { maxPerHolder: 96, maxRequests: 192 });
});

test("Telegram: the token in the path becomes the placeholder and the record's ref", async (t) => {
  const s = await door(t);
  const answer = await s.get({
    method: "POST",
    path: SEND,
    headers: { "content-type": "application/json" },
    body: '{"chat_id":1,"text":"hi"}',
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.body, '{"ok":true}\n');
  assert.equal(s.stub.requests.length, 1);
  const [sent] = s.stub.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "/botAGENTPIER_VAULT_TOKEN/sendMessage?x=1");
  assert.equal(sent.headers["agentpier-vault-token"], REFS[`t-${BOT}`]);
  assert.equal(sent.body, '{"chat_id":1,"text":"hi"}');
  assert.doesNotMatch(JSON.stringify(sent), new RegExp(TOKEN));
  // GET passes as well.
  assert.equal((await s.get({ path: tg("/getUpdates?offset=4") })).status, 200);
  assert.equal(s.stub.requests[1].url, "/botAGENTPIER_VAULT_TOKEN/getUpdates?offset=4");
});

test("Telegram: %3A and %3a carry the token as : does", async (t) => {
  const s = await door(t);
  for (const colon of ["%3A", "%3a"]) {
    const path = `/svc/telegram/${botSegment(TOKEN, BOT, colon)}/getMe`;
    assert.equal((await s.get({ path })).status, 200, colon);
    assert.equal(s.stub.requests.at(-1).url, "/botAGENTPIER_VAULT_TOKEN/getMe");
    assert.equal(
      s.stub.requests.at(-1).headers["agentpier-vault-token"],
      REFS[`t-${BOT}`],
    );
  }
});

test("Telegram: GET /file/bot…/photos/a.jpg passes; POST on /file is 404", async (t) => {
  const s = await door(t);
  const file = `/svc/telegram/file/${botSegment(TOKEN)}/photos/a.jpg`;
  assert.equal((await s.get({ path: file })).status, 200);
  assert.equal(s.stub.requests[0].url, "/file/botAGENTPIER_VAULT_TOKEN/photos/a.jpg");
  assert.equal(s.stub.requests[0].method, "GET");
  await routeRefused(await s.get({ method: "POST", path: file }));
  for (const short of [
    `/svc/telegram/file/${botSegment(TOKEN)}`,
    `/svc/telegram/file/${botSegment(TOKEN)}/`,
    `/svc/telegram/file/${botSegment(TOKEN)}/photos/`,
    `/svc/telegram/file/${botSegment(TOKEN)}?x=1`,
  ])
    await routeRefused(await s.get({ path: short }));
  assert.equal(s.stub.requests.length, 1);
});

test("Telegram: setWebhook, logOut and close are 404 in any case", async (t) => {
  const s = await door(t);
  for (const method of [
    "setWebhook",
    "SetWebhook",
    "SETWEBHOOK",
    "logOut",
    "LOGOUT",
    "logout",
    "close",
    "Close",
  ]) {
    await routeRefused(await s.get({ method: "POST", path: tg(`/${method}`) }));
    await routeRefused(await s.get({ path: tg(`/${method}?url=x`) }));
  }
  assert.equal(s.stub.requests.length, 0);
  // Methods that merely start with one of them pass.
  assert.equal((await s.get({ path: tg("/closeForumTopic") })).status, 200);
  assert.equal((await s.get({ path: tg("/deleteWebhook") })).status, 200);
});

test("Telegram: a method with a digit, a third segment or an empty method is 404", async (t) => {
  const s = await door(t);
  for (const rest of [
    "/send1Message",
    "/send_message",
    "/sendMessage/x",
    "/",
    "",
    "?x=1",
    `/${"a".repeat(65)}`,
  ])
    await routeRefused(await s.get({ path: tg(rest) }));
  assert.equal(s.stub.requests.length, 0);
  assert.equal((await s.get({ path: tg(`/${"a".repeat(64)}`) })).status, 200);
});

test("Telegram: another bot's id with a valid token is 403", async (t) => {
  const s = await door(t);
  const answer = await s.get({ path: tg("/getMe", TOKEN, OTHER_BOT) });
  await expectRefusal(
    answer,
    403,
    "permission_error",
    "This agent may not use this service key.",
  );
  assert.equal(s.stub.requests.length, 0);
  assert.ok(!lookups.includes(`t-${OTHER_BOT}`));
});

test("Deepgram: Token and Bearer carry the token; only POST /v1/listen passes", async (t) => {
  const s = await door(t);
  const path = "/svc/deepgram/v1/listen?model=nova-3&smart_format=true";
  for (const scheme of ["Token", "Bearer", "token", "bearer"]) {
    const answer = await s.get({
      method: "POST",
      path,
      headers: { authorization: `${scheme} ${TOKEN}`, "content-type": "audio/ogg" },
      body: "spoken-words-for-a-test",
    });
    assert.equal(answer.status, 200, scheme);
    const sent = s.stub.requests.at(-1);
    assert.equal(sent.url, "/v1/listen?model=nova-3&smart_format=true");
    assert.equal(sent.headers["agentpier-vault-token"], REFS.deepgram);
    assert.equal(sent.body, "spoken-words-for-a-test");
  }
  const auth = { authorization: `Token ${TOKEN}` };
  await routeRefused(await s.get({ path, headers: auth }));
  for (const other of ["/v1/listen/x", "/v1/speak", "/v1/listenx", "/v1", ""])
    await routeRefused(
      await s.get({ method: "POST", path: `/svc/deepgram${other}`, headers: auth }),
    );
  // The token does not come from another service's header.
  const wrong = await s.get({
    method: "POST",
    path,
    headers: { "x-subscription-token": TOKEN, "x-api-key": TOKEN },
  });
  assert.equal(wrong.status, 401);
  assert.equal(s.stub.requests.length, 4);
});

test("Brave: X-Subscription-Token carries the token; only the two GET paths pass", async (t) => {
  const s = await door(t);
  const headers = { "x-subscription-token": TOKEN };
  for (const path of [
    "/res/v1/web/search?q=a",
    "/res/v1/llm/context?q=b",
    "/res/v1/web/search",
  ]) {
    assert.equal((await s.get({ path: `/svc/brave${path}`, headers })).status, 200, path);
    const sent = s.stub.requests.at(-1);
    assert.equal(sent.url, path);
    assert.equal(sent.headers["agentpier-vault-token"], REFS.brave);
  }
  await routeRefused(
    await s.get({ method: "POST", path: "/svc/brave/res/v1/web/search", headers }),
  );
  for (const other of ["/res/v1/news/search", "/res/v1/web/search/x", "/res/v1/web", ""])
    await routeRefused(await s.get({ path: `/svc/brave${other}`, headers }));
  const bearer = await s.get({
    path: "/svc/brave/res/v1/web/search",
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(bearer.status, 401);
  assert.equal(s.stub.requests.length, 3);
});

test("authorization, x-api-key and x-subscription-token never travel on", async (t) => {
  const s = await door(t);
  const extra = {
    authorization: `Bearer ${OTHER}`,
    "x-api-key": OTHER,
    "x-subscription-token": OTHER,
  };
  assert.equal((await s.get({ path: tg("/getMe"), headers: extra })).status, 200);
  assert.equal(
    (
      await s.get({
        method: "POST",
        path: "/svc/deepgram/v1/listen",
        headers: { ...extra, authorization: `Token ${TOKEN}` },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await s.get({
        path: "/svc/brave/res/v1/web/search?q=a",
        headers: { ...extra, "x-subscription-token": TOKEN },
      })
    ).status,
    200,
  );
  assert.equal(s.stub.requests.length, 3);
  for (const sent of s.stub.requests) {
    assert.equal(sent.headers.authorization, undefined);
    assert.equal(sent.headers["x-api-key"], undefined);
    assert.equal(sent.headers["x-subscription-token"], undefined);
    assert.doesNotMatch(JSON.stringify(sent), new RegExp(`${TOKEN}|${OTHER}`));
  }
});

test("check order: browser 403, PUT 404, unknown prefix 404, placeholder in the target 404, malformed bot segment 404 — all before the token", async (t) => {
  const s = await door(t);
  const asked = lookups.length;
  for (const browser of [{ origin: "null" }, { "sec-fetch-site": "cross-site" }])
    await expectRefusal(
      await s.get({ method: "PUT", path: "/svc/nothing", headers: browser }),
      403,
      "permission_error",
      "Browsers may not use AgentPier's service access.",
    );
  await routeRefused(await s.get({ method: "PUT", path: SEND }));
  await routeRefused(await s.get({ method: "DELETE", path: SEND }));
  await routeRefused(await s.get({ method: "OPTIONS", path: SEND }));
  for (const path of [
    "/svc/other/x",
    "/svc/telegramx/x",
    "/svc/",
    "/svc",
    "/svc/Brave/res/v1/web/search",
    // The placeholder anywhere in the target.
    "/svc/brave/res/v1/web/search?q=AGENTPIER_VAULT_TOKEN",
    "/svc/deepgram/v1/listen?x=AGENTPIER_VAULT_TOKEN",
    tg("/sendMessage?text=AGENTPIER_VAULT_TOKEN"),
    tg("/AGENTPIER_VAULT_TOKEN"),
    "/svc/telegram/botAGENTPIER_VAULT_TOKEN/getMe",
    `/svc/telegram/file/${botSegment(TOKEN)}/AGENTPIER_VAULT_TOKEN`,
    // The raw-path rules.
    "/svc/brave/res/v1/web/../search",
    "/svc/brave/res/v1/web/%2e%2e/search",
    "/svc/brave/res/v1/web//search",
    "/svc/brave/res/v1/web%2Fsearch",
    "/svc/brave/res/v1/web/search;x",
    "/svc/brave/res/v1/web/search#x",
    tg("/../getMe"),
    // No well-formed bot segment at its place.
    "/svc/telegram/getMe",
    "/svc/telegram/bot7000000001/getMe",
    `/svc/telegram/bot${["abc", TOKEN].join(":")}/getMe`,
    `/svc/telegram/bot${[BOT, "short"].join(":")}/getMe`,
    `/svc/telegram/bot${[BOT, TOKEN].join("%3B")}/getMe`,
    `/svc/telegram/bot${["1".repeat(21), TOKEN].join(":")}/getMe`,
    `/svc/telegram/bot${[BOT, "a.b".repeat(10)].join(":")}/getMe`,
    `/svc/telegram/Bot${[BOT, TOKEN].join(":")}/getMe`,
    `/svc/telegram/x/${botSegment(TOKEN)}/getMe`,
    "/svc/telegram/file/x/y",
    "/svc/telegram/file",
    "/svc/telegram",
  ])
    for (const headers of [{}, { authorization: `Token ${UNKNOWN}` }])
      await routeRefused(await s.get({ path, headers }));
  assert.equal(s.stub.requests.length, 0);
  assert.equal(lookups.length, asked);
  assert.ok(
    s.lines.every((line) =>
      /^Service door: - [a-z-]+ (route|method|browser)\.$/.test(line),
    ),
  );
});

test("check order: a bad token is 401 on a route that does not exist; a good token without the grant is 403 there; with the grant it is 404", async (t) => {
  const s = await door(t);
  const token = [
    "authentication_error",
    "AgentPier service access: invalid access token.",
  ];
  const grant = ["permission_error", "This agent may not use this service key."];
  const cases = [
    (key) => ({ path: tg("/setWebhook", key), method: "POST" }),
    (key) => ({ path: tg("/getMe/x", key) }),
    (key) => ({
      path: "/svc/deepgram/v1/speak",
      headers: { authorization: `Token ${key}` },
    }),
    (key) => ({ path: "/svc/brave/res/v1/x", headers: { "x-subscription-token": key } }),
  ];
  for (const request of cases) {
    await expectRefusal(await s.get(request(UNKNOWN)), 401, ...token);
    await expectRefusal(await s.get(request(NO_GRANT)), 403, ...grant);
    await routeRefused(await s.get(request(TOKEN)));
  }
  for (const headers of [
    {},
    { authorization: "Basic x" },
    { "x-subscription-token": "" },
  ])
    await expectRefusal(
      await s.get({ path: "/svc/brave/res/v1/web/search", headers }),
      401,
      ...token,
    );
  assert.equal(s.stub.requests.length, 0);
});

test("a session holder's token (no services) is 403; a non-model holder's token is 401", async (t) => {
  const s = await door(t);
  const grant = ["permission_error", "This agent may not use this service key."];
  await expectRefusal(await s.get({ path: tg("/getMe", SESSION) }), 403, ...grant);
  await expectRefusal(
    await s.get({
      method: "POST",
      path: "/svc/deepgram/v1/listen",
      headers: { authorization: `Bearer ${SESSION}` },
    }),
    403,
    ...grant,
  );
  await expectRefusal(
    await s.get({ path: tg("/getMe", GITHUB) }),
    401,
    "authentication_error",
    "AgentPier service access: invalid access token.",
  );
  assert.equal(s.stub.requests.length, 0);
});

test("the 97th request of one holder is 429 with retry-after 2; the 193rd at the door is 503", async (t) => {
  // Scaled: 3 per holder, 5 at the door.
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 3, maxRequests: 5 } });
  const open = [1, 2, 3].map(() => s.get({ path: tg("/getUpdates") }));
  await until(() => forwarder.held.length === 3);
  const over = await s.get({ path: tg("/getUpdates") });
  await expectRefusal(
    over,
    429,
    "rate_limit_error",
    "Too many service requests at once from this agent; retry in a few seconds.",
  );
  assert.equal(over.headers["retry-after"], "2");
  assert.deepEqual(JSON.parse(over.body).parameters, { retry_after: 2 });
  assert.deepEqual(Object.keys(JSON.parse(over.body)).at(-1), "parameters");
  open.push(
    s.get({ path: tg("/getUpdates", OTHER) }),
    s.get({ path: tg("/getUpdates", OTHER) }),
  );
  await until(() => forwarder.held.length === 5);
  const busy = await s.get({ path: tg("/getUpdates", THIRD) });
  await expectRefusal(
    busy,
    503,
    "overloaded_error",
    "AgentPier's service access is busy; retry shortly.",
  );
  assert.equal(busy.headers["retry-after"], undefined);
  forwarder.release();
  for (const answer of await Promise.all(open)) assert.equal(answer.status, 200);
  // Places are free again once the answers ended.
  const again = s.get({ path: tg("/getUpdates", THIRD) });
  await until(() => forwarder.held.length === 1);
  forwarder.release();
  assert.equal((await again).status, 200);
});

test("missing answers 502 with the re-enter text, no-vault 502 not reachable, a null target 404", async (t) => {
  const s = await door(t);
  await expectRefusal(
    await s.get({ path: tg("/getMe", TOKEN, "7000000002") }),
    502,
    "api_error",
    "The key for this service is no longer in the key vault. Enter it again in AgentPier.",
  );
  await expectRefusal(
    await s.get({ path: tg("/getMe", TOKEN, "7000000003") }),
    502,
    "api_error",
    "The key vault is not reachable.",
  );
  await routeRefused(await s.get({ path: tg("/getMe", TOKEN, "7000000004") }));
  // Without a token the route answers 401 first.
  assert.equal((await s.get({ path: tg("/getMe", UNKNOWN, "7000000002") })).status, 401);
  assert.equal(s.stub.requests.length, 0);
});

test("missing and no-vault are answered after admission", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 1, maxRequests: 5 } });
  const open = s.get({ path: tg("/getUpdates") });
  await until(() => forwarder.held.length === 1);
  assert.equal((await s.get({ path: tg("/getMe", TOKEN, "7000000002") })).status, 429);
  assert.equal((await s.get({ path: tg("/getMe", TOKEN, "7000000003") })).status, 429);
  forwarder.release();
  await open;
});

test("vault failures map: unknown-token 502 missing, busy 503, timeout 504, too-large 413, tls 502", async (t) => {
  let code;
  const forwarder = await startStubForwarder(t, {
    answer(_req, res) {
      res.writeHead(502, { [VAULT_ERROR_HEADER]: code, "content-type": "text/plain" });
      res.end("vault text\n");
    },
  });
  const s = await door(t, { forwarder });
  const unreached = "The service could not be reached through the key vault.";
  const expected = {
    "unknown-token": [
      502,
      "api_error",
      "The key for this service is no longer in the key vault. Enter it again in AgentPier.",
    ],
    busy: [503, "overloaded_error", "AgentPier's service access is busy; retry shortly."],
    timeout: [504, "api_error", "The service did not answer in time."],
    "too-large": [
      413,
      "request_too_large",
      "The request is too large for the key vault.",
    ],
    tls: [502, "api_error", unreached],
    unreachable: [502, "api_error", unreached],
    "Some Thing!": [502, "api_error", unreached],
    "access-denied": [503, "api_error", enSsh.vaultAccessDenied],
  };
  for (const [vaultCode, [status, type, message]] of Object.entries(expected)) {
    code = vaultCode;
    const answer = await s.get({ path: tg("/getMe") });
    await expectRefusal(answer, status, type, message);
    assert.equal(answer.headers[VAULT_ERROR_HEADER.toLowerCase()], undefined);
    assert.doesNotMatch(answer.body, /vault text/);
  }
  assert.ok(s.lines.includes("Service door: gateway telegram busy."));
  assert.ok(s.lines.includes("Service door: gateway telegram other."));
});

test("a forwarder that does not answer is 502 not reachable", async (t) => {
  const forwarder = await startStubForwarder(t);
  const s = await door(t, {
    forwarder: { ...forwarder, socket: "/tmp/apm-none/f.sock" },
  });
  await expectRefusal(
    await s.get({ path: tg("/getMe") }),
    502,
    "api_error",
    "The key vault is not reachable.",
  );
});

test("the service's own answer passes unchanged, a 409 of Telegram included", async (t) => {
  const conflict =
    '{"ok":false,"error_code":409,"description":"Conflict: terminated by other getUpdates request"}';
  const forwarder = await startStubForwarder(t, {
    answer(_req, res) {
      res.writeHead(409, { "content-type": "application/json", "x-service": "own" });
      res.end(conflict);
    },
  });
  const s = await door(t, { forwarder });
  const answer = await s.get({ path: tg("/getUpdates?timeout=30") });
  assert.equal(answer.status, 409);
  assert.equal(answer.body, conflict);
  assert.equal(answer.headers["x-service"], "own");
  assert.equal(s.lines.length, 0);
});

test("an upgrade request to /svc/deepgram/v1/listen is a plain GET and gets 404", async (t) => {
  const s = await door(t);
  const answer = await s.get({
    path: "/svc/deepgram/v1/listen?model=nova-3",
    headers: {
      authorization: `Token ${TOKEN}`,
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": randomBytes(16).toString("base64"),
    },
  });
  await routeRefused(answer);
  assert.equal(s.stub.requests.length, 0);
});

test("no log line carries the token, the bot id, the path or the query", async (t) => {
  let code = null;
  const forwarder = await startStubForwarder(t, {
    answer(_req, res) {
      res.writeHead(code ? 502 : 200, code ? { [VAULT_ERROR_HEADER]: code } : {});
      res.end();
    },
  });
  const s = await door(t, { forwarder });
  await s.get({ path: SEND, headers: { origin: "null" } });
  await s.get({ method: "PUT", path: SEND });
  await s.get({ path: tg("/sendMessage?q=AGENTPIER_VAULT_TOKEN") });
  await s.get({ path: tg("/setWebhook?url=secret-place") });
  await s.get({ path: tg("/getMe?x=1", UNKNOWN) });
  await s.get({ path: tg("/getMe?x=1", NO_GRANT) });
  await s.get({ path: tg("/getMe?x=1", TOKEN, OTHER_BOT) });
  await s.get({ path: tg("/getMe?x=1", TOKEN, "7000000002") });
  await s.get({ path: "/svc/brave/res/v1/web/search?q=private-words" });
  code = "timeout";
  await s.get({ path: tg("/sendMessage?x=1") });
  await s.get({
    path: "/svc/brave/res/v1/web/search?q=private-words",
    headers: { "x-subscription-token": TOKEN },
  });
  assert.equal(s.lines.length, 11);
  for (const line of s.lines) {
    assert.match(line, /^Service door: [a-z-]+ (telegram|deepgram|brave|-) [a-z-]+\.$/);
    for (const secret of [TOKEN, UNKNOWN, NO_GRANT, BOT, OTHER_BOT, "7000000002"])
      assert.ok(!line.includes(secret), line);
    for (const part of ["getMe", "sendMessage", "setWebhook", "secret-place", "x=1"])
      assert.ok(!line.includes(part), line);
    assert.ok(!line.includes("private-words"), line);
  }
  assert.deepEqual(s.lines, [
    "Service door: - - browser.",
    "Service door: - - method.",
    "Service door: - telegram route.",
    "Service door: gateway telegram route.",
    "Service door: - telegram token.",
    "Service door: agent telegram grant.",
    "Service door: gateway telegram grant.",
    "Service door: gateway telegram missing.",
    "Service door: - brave token.",
    "Service door: gateway telegram timeout.",
    "Service door: gateway brave timeout.",
  ]);
});

// A request the client gives up on; resolves once the door's side of it has closed.
function abandon(s, path) {
  const before = s.closed.count;
  const req = http.request({ host: "127.0.0.1", port: s.port, path, agent: false });
  req.on("error", () => {});
  req.end();
  return {
    async cancel() {
      req.destroy();
      await until(() => s.closed.count > before);
    },
  };
}

test("a client that leaves while the record is looked up takes no place and is not forwarded", async (t) => {
  const s = await door(t, { limits: { maxPerHolder: 1, maxRequests: 5 } });
  let settle;
  let asked = false;
  slowTarget = () => {
    asked = true;
    return new Promise((resolve) => {
      settle = () => resolve({ ref: REFS[`t-${BOT}`], origin: "https://x.test" });
    });
  };
  t.after(() => (slowTarget = () => null));
  const left = abandon(s, tg("/getUpdates", TOKEN, SLOW_BOT));
  await until(() => asked);
  await left.cancel();
  settle();
  await new Promise((resolve) => setImmediate(resolve));
  const next = await s.get({ path: tg("/getMe") });
  assert.equal(next.status, 200);
  assert.equal(s.stub.requests.length, 1);
  assert.equal(s.stub.requests[0].url, "/botAGENTPIER_VAULT_TOKEN/getMe");
  // The client that left is neither answered nor logged.
  assert.deepEqual(s.lines, []);
});

test("a client that leaves while held at the forwarder frees its place", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await door(t, { forwarder, limits: { maxPerHolder: 1, maxRequests: 5 } });
  const left = abandon(s, tg("/getUpdates"));
  await until(() => forwarder.held.length === 1);
  await left.cancel();
  const next = s.get({ path: tg("/getMe") });
  await until(() => forwarder.held.length === 2);
  forwarder.release();
  assert.equal((await next).status, 200);
});

test("an access token repeated elsewhere in the target or in a Referer never travels on", async (t) => {
  const s = await door(t);
  for (const path of [
    `/svc/telegram/file/${botSegment(TOKEN)}/photos/${TOKEN}.jpg`,
    tg(`/getMe?t=${TOKEN}`),
    tg(`/getMe?t=${"%61" + TOKEN.slice(1)}`),
    // Before the token: a repeated token that is unknown is refused the same.
    tg(`/getMe?t=${UNKNOWN}`, UNKNOWN),
  ])
    await routeRefused(await s.get({ path }));
  const header = { "x-subscription-token": TOKEN };
  await routeRefused(
    await s.get({ path: `/svc/brave/res/v1/web/search?q=${TOKEN}`, headers: header }),
  );
  await routeRefused(
    await s.get({
      method: "POST",
      path: `/svc/deepgram/v1/listen?k=${TOKEN}`,
      headers: { authorization: `Token ${TOKEN}` },
    }),
  );
  assert.equal(s.stub.requests.length, 0);
  const referer = `http://127.0.0.1:${s.port}${tg("/getMe")}`;
  assert.equal((await s.get({ path: tg("/getMe"), headers: { referer } })).status, 200);
  assert.equal(
    (
      await s.get({
        path: "/svc/brave/res/v1/web/search?q=a",
        headers: { ...header, referer },
      })
    ).status,
    200,
  );
  for (const sent of s.stub.requests) {
    assert.equal(sent.headers.referer, undefined);
    assert.doesNotMatch(JSON.stringify(sent), new RegExp(TOKEN));
  }
});

test("Telegram takes the token from the path only", async (t) => {
  const s = await door(t);
  const answer = await s.get({
    path: tg("/getMe"),
    headers: { authorization: `Bearer ${NO_GRANT}` },
  });
  assert.equal(answer.status, 200);
  assert.equal(s.stub.requests[0].headers["agentpier-vault-token"], REFS[`t-${BOT}`]);
  // A granted header token does not stand in for a path token of a holder without it.
  const denied = await s.get({
    path: tg("/getMe", NO_GRANT),
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(denied.status, 403);
});

test("the service prefix ends at a segment: /svc/bravex is 404 before the token", async (t) => {
  const s = await door(t);
  for (const path of [
    "/svc/bravex/res/v1/web/search",
    "/svc/deepgramx/v1/listen",
    "/svc/brave-/res/v1/web/search",
  ])
    await routeRefused(await s.get({ path }));
  assert.equal(s.stub.requests.length, 0);
});

test("a POST with Upgrade headers reaches the vault as a plain request", async (t) => {
  const s = await door(t);
  const answer = await s.get({
    method: "POST",
    path: "/svc/deepgram/v1/listen",
    headers: {
      authorization: `Token ${TOKEN}`,
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": randomBytes(16).toString("base64"),
      "content-type": "audio/ogg",
    },
    body: "spoken-words-for-a-test",
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.body, '{"ok":true}\n');
  const [sent] = s.stub.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.body, "spoken-words-for-a-test");
  assert.equal(sent.headers.upgrade, undefined);
  assert.doesNotMatch(String(sent.headers.connection ?? ""), /upgrade/i);
});

test("a malformed escape does not switch the repeat check off", async (t) => {
  const s = await door(t);
  const encoded = "%61" + TOKEN.slice(1);
  for (const query of [`x=%zz&y=${TOKEN}`, `x=%zz&y=${encoded}`, `y=${encoded}&z=%`]) {
    await routeRefused(await s.get({ path: tg(`/getMe?${query}`) }));
    await routeRefused(
      await s.get({
        path: `/svc/brave/res/v1/web/search?${query}`,
        headers: { "x-subscription-token": TOKEN },
      }),
    );
    await routeRefused(
      await s.get({
        method: "POST",
        path: `/svc/deepgram/v1/listen?${query}`,
        headers: { authorization: `Token ${TOKEN}` },
      }),
    );
  }
  assert.equal(s.stub.requests.length, 0);
  // A malformed escape alone passes on unchanged.
  assert.equal((await s.get({ path: tg("/getMe?x=%zz&y=%") })).status, 200);
  assert.equal(s.stub.requests[0].url, "/botAGENTPIER_VAULT_TOKEN/getMe?x=%zz&y=%");
});

test("an unknown header token repeated in the query is 401, not 404", async (t) => {
  const s = await door(t);
  const token = [
    "authentication_error",
    "AgentPier service access: invalid access token.",
  ];
  for (const value of [UNKNOWN, "a"]) {
    await expectRefusal(
      await s.get({
        path: `/svc/brave/res/v1/web/search?q=${value}`,
        headers: { "x-subscription-token": value },
      }),
      401,
      ...token,
    );
    await expectRefusal(
      await s.get({
        method: "POST",
        path: `/svc/deepgram/v1/listen?k=${value}`,
        headers: { authorization: `Token ${value}` },
      }),
      401,
      ...token,
    );
  }
  assert.equal(s.stub.requests.length, 0);
});
