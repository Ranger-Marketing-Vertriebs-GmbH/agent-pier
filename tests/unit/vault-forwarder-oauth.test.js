import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import test from "node:test";
import {
  MCP_HEADER_KIND,
  VAULT_TOKEN_HEADER,
} from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import {
  forwarderRequest,
  startDestination,
  startForwarder,
} from "../helpers/vault-forwarder-fixture.js";

const firstAccess = "plain-words-first-access";
const secondAccess = "plain-words-second-access";
const firstRenewal = "plain-words-first-renewal";
const nextRenewal = "plain-words-next-renewal";
const hour = 3_600_000;

const vaultError = (res) => res.headers["agentpier-vault-error"];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await delay(10);
  }
}

const json = (res, status, value) => {
  const body = JSON.stringify(value);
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
 * A forwarder with scaled limits, an MCP destination (`mcp`) and a token endpoint
 * (`endpoint`) whose answer `state.reply(entry)` gives, or that holds every answer
 * while `state.hold` is set until `release()`.
 */
async function setup(t, { limits = {}, mcpHandler } = {}) {
  const f = await startForwarder(t, {
    limits: {
      ...forwarderLimits,
      ...limits,
      kinds: { ...forwarderLimits.kinds, ...limits.kinds },
    },
  });
  const mcp = await startDestination(t, mcpHandler);
  const state = { reply: () => [200, granted], hold: false, waiting: [] };
  const endpoint = await startDestination(t, (_req, res, entry) => {
    const answer = () => json(res, ...state.reply(entry));
    if (state.hold) state.waiting.push(answer);
    else answer();
  });
  const release = () => {
    state.hold = false;
    for (const answer of state.waiting.splice(0)) answer();
  };
  const login = (overrides = {}) => {
    const ref = randomUUID();
    f.tokens.put({
      ref,
      kind: "oauth",
      origin: mcp.origin,
      tokenEndpoint: `${endpoint.origin}/oauth/token`,
      clientId: "agentpier-test-client",
      access: firstAccess,
      refresh: firstRenewal,
      expiresAt: Date.now() + hour,
      ...overrides,
    });
    return ref;
  };
  const send = (ref, headers = {}) =>
    forwarderRequest(f.socket, {
      path: "/mcp",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref), ...headers },
    });
  return { f, mcp, endpoint, state, release, login, send };
}

test("oauth has the bounds of mcp-header and the connections grow by its budget", () => {
  assert.equal(forwarderLimits.maxConnections, 864);
  assert.deepEqual(forwarderLimits.kinds.oauth, forwarderLimits.kinds[MCP_HEADER_KIND]);
});

test("a forward places the access token and answers the generation", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const answer = await s.send(ref);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.toString(), "ok");
  const [seen] = s.mcp.requests;
  assert.equal(seen.headers.authorization, `Bearer ${firstAccess}`);
  assert.equal(answer.headers["agentpier-vault-generation"], "1");
  assert.equal(s.endpoint.requests.length, 0);
});

test("a client Authorization and the control headers never go upstream", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const answer = await s.send(ref, {
    Authorization: "Bearer client-words",
    "AgentPier-Vault-Renew": "1",
    "AgentPier-Vault-Generation": "5",
  });
  assert.equal(answer.status, 200);
  // The renew header asked for a renewal, so the renewed token went out.
  const [seen] = s.mcp.requests;
  assert.equal(seen.headers.authorization, `Bearer ${secondAccess}`);
  const names = seen.rawHeaders.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase());
  assert.equal(names.filter((name) => name === "authorization").length, 1);
  for (const name of [
    "agentpier-vault-token",
    "agentpier-vault-renew",
    "agentpier-vault-generation",
  ])
    assert.ok(!names.includes(name), name);
  // For another kind the renew header is ignored and dropped too.
  const plane = randomUUID();
  s.f.tokens.put({
    ref: plane,
    kind: "plane",
    origin: s.mcp.origin,
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "plain-words-plane-secret",
  });
  const other = await s.send(plane, { "AgentPier-Vault-Renew": "not a number" });
  assert.equal(other.status, 200);
  assert.equal(other.headers["agentpier-vault-generation"], undefined);
  assert.equal(s.mcp.requests[1].headers["agentpier-vault-renew"], undefined);
});

test("a due token is renewed before the forward", async (t) => {
  const s = await setup(t);
  const ref = s.login({ expiresAt: Date.now() + 30_000 });
  const answer = await s.send(ref);
  assert.equal(answer.status, 200);
  assert.equal(s.endpoint.requests.length, 1);
  assert.equal(s.mcp.requests[0].headers.authorization, `Bearer ${secondAccess}`);
  assert.equal(answer.headers["agentpier-vault-generation"], "2");
  const audit = s.f.auditLines().find((line) => line.action === "token-renew");
  assert.deepEqual(
    { ref: audit.ref, outcome: audit.outcome, host: audit.host },
    { ref, outcome: "renewed", host: "127.0.0.1" },
  );
  const text = JSON.stringify(s.f.auditLines()) + s.f.logLines.join("\n");
  for (const token of [firstAccess, secondAccess, firstRenewal, nextRenewal])
    assert.ok(!text.includes(token));
});

test("forwards of one ref wait for its renewal", async (t) => {
  const s = await setup(t);
  const ref = s.login({ expiresAt: Date.now() + 30_000 });
  s.state.hold = true;
  const answers = Array.from({ length: 4 }, () => s.send(ref));
  await until(() => s.state.waiting.length === 1, "the token request");
  await until(() => s.f.connections() === 4, "all four forwards");
  assert.equal(s.mcp.requests.length, 0);
  s.release();
  for (const answer of await Promise.all(answers)) {
    assert.equal(answer.status, 200);
    assert.equal(answer.headers["agentpier-vault-generation"], "2");
  }
  assert.equal(s.endpoint.requests.length, 1);
  assert.equal(s.mcp.requests.length, 4);
  for (const seen of s.mcp.requests)
    assert.equal(seen.headers.authorization, `Bearer ${secondAccess}`);
});

test("a stale renew number does not renew again", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const first = await s.send(ref, { "AgentPier-Vault-Renew": "1" });
  assert.equal(first.status, 200);
  assert.equal(first.headers["agentpier-vault-generation"], "2");
  const second = await s.send(ref, { "AgentPier-Vault-Renew": "1" });
  assert.equal(second.status, 200);
  assert.equal(second.headers["agentpier-vault-generation"], "2");
  assert.equal(s.endpoint.requests.length, 1);
  assert.equal(s.mcp.requests[1].headers.authorization, `Bearer ${secondAccess}`);
});

test("relogin and refresh-failed answer 502 with their code", async (t) => {
  const s = await setup(t);
  s.state.reply = () => [400, { error: "invalid_grant" }];
  const gone = s.login({ expiresAt: Date.now() + 30_000 });
  const relogin = await s.send(gone);
  assert.equal(relogin.status, 502);
  assert.equal(vaultError(relogin), "relogin");
  assert.equal(relogin.headers["agentpier-vault-generation"], undefined);
  // Once marked, no token request is made again.
  assert.equal(vaultError(await s.send(gone)), "relogin");
  assert.equal(s.endpoint.requests.length, 1);

  s.state.reply = () => [500, { error: "server_error" }];
  const flaky = s.login({ expiresAt: Date.now() + 30_000 });
  const failed = await s.send(flaky);
  assert.equal(failed.status, 502);
  assert.equal(vaultError(failed), "refresh-failed");
  assert.equal(s.mcp.requests.length, 0);
  s.state.reply = () => [200, granted];
  const later = await s.send(flaky);
  assert.equal(later.status, 200);
  assert.equal(s.mcp.requests[0].headers.authorization, `Bearer ${secondAccess}`);
});

test("a malformed renew header is a bad request", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  for (const value of ["abc", "0", "-1", "1.5", "2"]) {
    const answer = await s.send(ref, { "AgentPier-Vault-Renew": value });
    assert.equal(answer.status, 400, value);
    assert.equal(vaultError(answer), "bad-request", value);
  }
  assert.equal(s.endpoint.requests.length, 0);
  assert.equal(s.mcp.requests.length, 0);
});

test("a reflected refresh token is withheld", async (t) => {
  const echoes = [];
  const s = await setup(t, {
    mcpHandler: (_req, res) => {
      res.setHeader("X-Echo", echoes.shift());
      res.end("ok");
    },
  });
  const encoded = "plain-words/first+renewal";
  const access = "plain-words/first+access";
  const refs = [
    s.login(),
    s.login({ refresh: encoded }),
    s.login(),
    s.login({ access }),
    s.login({ refresh: encoded }),
  ];
  echoes.push(
    `token=${firstRenewal}`,
    encodeURIComponent(encoded),
    firstAccess,
    encodeURIComponent(access),
    `token=${encodeURIComponent(encoded)}`,
  );
  for (const ref of refs) {
    const answer = await s.send(ref);
    assert.equal(answer.status, 502);
    assert.equal(vaultError(answer), "reflected");
    assert.equal(answer.headers["x-echo"], undefined);
  }
});

test("an upstream cannot set the generation header", async (t) => {
  const s = await setup(t, {
    mcpHandler: (_req, res) => {
      res.setHeader("AgentPier-Vault-Generation", "99");
      res.end("ok");
    },
  });
  const ref = s.login();
  const answer = await s.send(ref);
  assert.equal(answer.headers["agentpier-vault-generation"], "1");
  const plane = randomUUID();
  s.f.tokens.put({
    ref: plane,
    kind: "plane",
    origin: s.mcp.origin,
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "plain-words-plane-secret",
  });
  const other = await s.send(plane);
  assert.equal(other.status, 200);
  assert.equal(other.headers["agentpier-vault-generation"], undefined);
});

test("a comma value with an oauth ref is a bad request", async (t) => {
  const s = await setup(t);
  const ref = s.login();
  const header = randomUUID();
  s.f.tokens.put({
    ref: header,
    kind: MCP_HEADER_KIND,
    origin: s.mcp.origin,
    placement: { in: "header", name: "x-team", prefix: "" },
    secret: "plain-words-team-value",
  });
  const answer = await s.send(`${header},${ref}`);
  assert.equal(answer.status, 400);
  assert.equal(vaultError(answer), "bad-request");
  assert.equal(s.mcp.requests.length, 0);
});

test("oauth has its own budget of 128 and waiting forwards count", async (t) => {
  assert.equal(forwarderLimits.kinds.oauth.maxRequests, 128);
  const s = await setup(t, {
    limits: { maxRequests: 1, kinds: { oauth: { maxRequests: 2 } } },
  });
  const ref = s.login({ expiresAt: Date.now() + 30_000 });
  s.state.hold = true;
  const waiting = [s.send(ref), s.send(ref)];
  await until(() => s.state.waiting.length === 1, "the token request");
  await until(() => s.f.connections() === 2, "both forwards admitted");
  const third = await s.send(ref);
  assert.equal(third.status, 503);
  assert.equal(vaultError(third), "busy");
  // The shared budget is not the one used.
  const plane = randomUUID();
  s.f.tokens.put({
    ref: plane,
    kind: "plane",
    origin: s.mcp.origin,
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "plain-words-plane-secret",
  });
  assert.equal((await s.send(plane)).status, 200);
  s.release();
  for (const answer of await Promise.all(waiting)) assert.equal(answer.status, 200);
});

test("a full renewal budget answers busy", async (t) => {
  const s = await setup(t, {
    limits: { renew: { ...forwarderLimits.renew, maxRenewals: 1 } },
  });
  s.state.hold = true;
  const first = s.send(s.login({ expiresAt: Date.now() + 30_000 }));
  await until(() => s.state.waiting.length === 1, "the token request");
  const other = await s.send(s.login({ expiresAt: Date.now() + 30_000 }));
  assert.equal(other.status, 503);
  assert.equal(vaultError(other), "busy");
  s.release();
  assert.equal((await first).status, 200);
});

test("a client that leaves during the renewal frees the budget", async (t) => {
  const s = await setup(t, { limits: { kinds: { oauth: { maxRequests: 1 } } } });
  const ref = s.login({ expiresAt: Date.now() + 30_000 });
  s.state.hold = true;
  const req = http.request({
    socketPath: s.f.socket,
    path: "/mcp",
    headers: { [VAULT_TOKEN_HEADER]: s.f.control(ref) },
    agent: false,
  });
  req.on("error", () => {});
  req.end();
  await until(() => s.state.waiting.length === 1, "the token request");
  req.destroy();
  await until(() => s.f.connections() === 0, "the client to be gone");
  const next = s.send(ref);
  await until(() => s.f.connections() === 1, "the next forward");
  s.release();
  const answer = await next;
  assert.equal(answer.status, 200);
  assert.equal(s.mcp.requests.length, 1, "the client that left started nothing");
  assert.equal(s.endpoint.requests.length, 1);
});

test("the wait for a renewal is bounded by the head bound", async (t) => {
  const s = await setup(t, {
    limits: { kinds: { oauth: { maxRequests: 1, headersMs: 200 } } },
  });
  const ref = s.login({ expiresAt: Date.now() + 30_000 });
  s.state.hold = true;
  const answer = await s.send(ref);
  assert.equal(answer.status, 504);
  assert.equal(vaultError(answer), "timeout");
  assert.equal(s.mcp.requests.length, 0);
  // The budget is free again.
  s.release();
  assert.equal((await s.send(ref)).status, 200);
});

test("a failure after the renewal closes that forward and the next is served", async (t) => {
  const s = await setup(t, { limits: { kinds: { oauth: { maxRequests: 1 } } } });
  const ref = s.login();
  const stored = s.f.tokens.get.bind(s.f.tokens);
  let reads = 0;
  // The admission reads the record as stored; the read after it is one nothing can reach.
  s.f.tokens.get = (key) => {
    const record = stored(key);
    return key === ref && ++reads === 2 ? { ...record, origin: "not an origin" } : record;
  };
  await assert.rejects(s.send(ref));
  await until(() => s.f.connections() === 0, "the socket to close");
  assert.equal(s.mcp.requests.length, 0);
  const next = await s.send(ref);
  assert.equal(next.status, 200);
  assert.equal(next.headers["agentpier-vault-generation"], "1");
  assert.ok(!s.f.logLines.join("\n").includes(firstAccess));
});
