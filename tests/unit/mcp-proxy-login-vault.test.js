import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mcpRoute } from "../../server/features/mcp-servers/mcp-proxy.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { startDestination, startForwarder } from "../helpers/vault-forwarder-fixture.js";

// The `/mcp/<id>` route of the runtime proxy for an OAuth server whose login is in the
// key vault (mcp-proxy.js path c): every request goes through the vault's forwarder
// (an in-process one here) with the login's record, which places the access token and
// renews it; a 401 of the server is retried once with the generation it answered to.

const firstAccess = "plain-words-first-access";
const secondAccess = "plain-words-second-access";
const firstRenewal = "plain-words-first-renewal";
const nextRenewal = "plain-words-next-renewal";
const serverId = "srv-login";
const hour = 3_600_000;

const json = (res, status, value, headers = {}) => {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
};

/**
 * A forwarder, an MCP server (`upstream`) that accepts the access tokens in
 * `state.accepted`, a token endpoint whose answer `state.grant()` gives, one login
 * record in the vault, and the proxy route with a stub `logins` and `oauth`.
 */
async function loginProxy(t) {
  const f = await startForwarder(t);
  const state = {
    accepted: new Set([firstAccess]),
    // While set, refused requests wait until this many arrived.
    holdRefused: 0,
    refusedWaiting: [],
    grant: () => [
      200,
      { access_token: secondAccess, refresh_token: nextRenewal, expires_in: 7200 },
    ],
    vaulted: true,
    token: async () => assert.fail("no file token for a login in the vault"),
  };
  const upstream = await startDestination(t, (req, res) => {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (state.accepted.has(bearer))
      return json(res, 200, { jsonrpc: "2.0", id: 1, result: { echo: "ok" } });
    const refuse = () =>
      json(
        res,
        401,
        { error: "invalid_token" },
        { "www-authenticate": 'Bearer realm="docs"', location: "/elsewhere" },
      );
    if (!state.holdRefused) return refuse();
    state.refusedWaiting.push(refuse);
    if (state.refusedWaiting.length >= state.holdRefused) {
      state.holdRefused = 0;
      for (const answer of state.refusedWaiting.splice(0)) answer();
    }
  });
  const tokenEndpoint = await startDestination(t, (_req, res) =>
    json(res, ...state.grant()),
  );
  const login = () => {
    const ref = randomUUID();
    f.tokens.put({
      ref,
      kind: "oauth",
      origin: upstream.origin,
      tokenEndpoint: `${tokenEndpoint.origin}/token`,
      clientId: "agentpier-test-client",
      access: firstAccess,
      refresh: firstRenewal,
      expiresAt: Date.now() + hour,
    });
    state.target = async () => ({
      refs: [ref],
      names: ["authorization"],
      origin: upstream.origin,
      socket: f.socket,
    });
    return ref;
  };
  const ref = login();
  const server = {
    id: serverId,
    name: "docs",
    url: `${upstream.origin}/mcp`,
    transport: "http",
    auth: "oauth",
  };
  const relogins = [];
  const warnings = [];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-proxy-login-"));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  proxy.route(
    "mcp",
    mcpRoute({
      servers: { definition: (id) => (id === serverId ? server : null) },
      oauth: { held: () => true, token: (...args) => state.token(...args) },
      logins: {
        vaulted: () => state.vaulted,
        target: (definition) => state.target(definition),
        noteRelogin: (id) => relogins.push(id),
      },
      // The CLI consumer is allowed here: only the route's own `cli:` rule may refuse it.
      authorize: async (_id, consumer) =>
        consumer === "agent-a" || consumer === "cli:claude",
      warn: (message) => warnings.push(message),
    }),
  );
  const url = await proxy.start();
  t.after(async () => {
    await proxy.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const credential = proxy.credential(["mcp", serverId, "agent-a"]);
  const post = (message, { headers = {}, consumer } = {}) =>
    fetch(`${url}/mcp/${serverId}`, {
      method: "POST",
      body: JSON.stringify(message),
      headers: {
        authorization: `Bearer ${consumer ? proxy.credential(["mcp", serverId, consumer]) : credential}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
    });
  return {
    f,
    ref,
    state,
    upstream,
    tokenEndpoint,
    server,
    relogins,
    warnings,
    credential,
    login,
    post,
  };
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
const errorOf = async (res) => (await res.json()).error.code;

test("a vault login passes through the forwarder", async (t) => {
  const { upstream, tokenEndpoint, credential, post } = await loginProxy(t);
  const answer = await post(initialize, {
    headers: {
      cookie: "session=client-cookie",
      // A client never asks the vault for a renewal.
      "agentpier-vault-renew": "1",
      "agentpier-vault-generation": "1",
    },
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get("agentpier-vault-generation"), null);
  assert.deepEqual(await answer.json(), {
    jsonrpc: "2.0",
    id: 1,
    result: { echo: "ok" },
  });
  const [seen] = upstream.requests;
  assert.equal(seen.headers.authorization, `Bearer ${firstAccess}`);
  assert.equal(seen.headers.cookie, undefined);
  assert.deepEqual(JSON.parse(seen.body), initialize);
  const raw = JSON.stringify(seen.headers);
  assert.equal(raw.includes(credential), false);
  assert.equal(raw.includes("client-cookie"), false);
  assert.equal(tokenEndpoint.requests.length, 0);
});

test("a 401 is retried once with the renew header", async (t) => {
  const { state, upstream, tokenEndpoint, post } = await loginProxy(t);
  state.accepted = new Set([secondAccess]);
  const sentBody = JSON.stringify(initialize);
  const answer = await post(initialize);
  assert.equal(answer.status, 200);
  await answer.text();
  assert.equal(tokenEndpoint.requests.length, 1);
  assert.equal(upstream.requests.length, 2);
  assert.equal(upstream.requests[0].headers.authorization, `Bearer ${firstAccess}`);
  assert.equal(upstream.requests[1].headers.authorization, `Bearer ${secondAccess}`);
  // The buffered body went again.
  assert.equal(upstream.requests[1].body.toString(), sentBody);
  for (const seen of upstream.requests)
    assert.equal(seen.headers["agentpier-vault-renew"], undefined);
});

test("a second 401 passes to the client without another retry", async (t) => {
  const { state, upstream, tokenEndpoint, post } = await loginProxy(t);
  state.accepted = new Set();
  const answer = await post(initialize);
  assert.equal(answer.status, 401);
  assert.equal(answer.headers.get("agentpier-vault-generation"), null);
  assert.deepEqual(await answer.json(), { error: "invalid_token" });
  assert.equal(upstream.requests.length, 2);
  assert.equal(tokenEndpoint.requests.length, 1);
});

test("two clients retrying the same generation renew once", async (t) => {
  const { state, upstream, tokenEndpoint, post } = await loginProxy(t);
  state.accepted = new Set([secondAccess]);
  // Both first requests are refused together, with generation 1.
  state.holdRefused = 2;
  const answers = await Promise.all([post(initialize), post(initialize)]);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    [200, 200],
  );
  await Promise.all(answers.map((answer) => answer.text()));
  assert.equal(tokenEndpoint.requests.length, 1);
  assert.equal(upstream.requests.length, 4);
});

test("vault answers map to the proxy's answers", async (t) => {
  const { f, state, upstream, login, post, relogins } = await loginProxy(t);
  // The token endpoint refuses the refresh token: only a new login helps.
  state.accepted = new Set();
  state.grant = () => [400, { error: "invalid_grant" }];
  const relogin = await post(initialize);
  assert.equal(relogin.status, 401);
  const reloginBody = await relogin.json();
  assert.equal(reloginBody.error.code, "agentpier_login_required");
  assert.equal(reloginBody.error.message, "Sign in to this MCP server in AgentPier.");
  assert.deepEqual(relogins, [serverId]);
  // A renewal that fails for now.
  login();
  state.grant = () => [503, { error: "temporarily_unavailable" }];
  const failed = await post(initialize);
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("retry-after"), "30");
  assert.equal(await errorOf(failed), "agentpier_refresh_failed");
  assert.deepEqual(relogins, [serverId]);
  // A record the vault no longer has.
  const removed = login();
  f.tokens.remove(removed);
  const unknown = await post(initialize);
  assert.equal(unknown.status, 401);
  assert.equal(await errorOf(unknown), "agentpier_login_required");
  assert.deepEqual(relogins, [serverId]);
  // What the login vault already knows.
  const before = upstream.requests.length;
  state.target = async () => "missing";
  const missing = await post(initialize);
  assert.equal(missing.status, 401);
  assert.equal(await errorOf(missing), "agentpier_login_required");
  assert.deepEqual(relogins, [serverId]);
  for (const answer of ["no-vault", "update-needed", null]) {
    state.target = async () => answer;
    const none = await post(initialize);
    assert.equal(none.status, 502, String(answer));
    assert.equal(await errorOf(none), "agentpier_vault_unreachable");
  }
  // A stopped forwarder.
  login();
  const target = await state.target();
  state.target = async () => ({ ...target, socket: `${target.socket}.gone` });
  const gone = await post(initialize);
  assert.equal(gone.status, 502);
  assert.equal(await errorOf(gone), "agentpier_vault_unreachable");
  assert.equal(upstream.requests.length, before);
});

test("a cli consumer never reaches a vault login", async (t) => {
  const { upstream, post } = await loginProxy(t);
  const answer = await post(initialize, { consumer: "cli:claude" });
  assert.equal(answer.status, 403);
  assert.equal(await errorOf(answer), "forbidden");
  assert.equal(upstream.requests.length, 0);
});

test("WWW-Authenticate and Location never reach the client", async (t) => {
  const { state, post } = await loginProxy(t);
  state.accepted = new Set();
  const answer = await post(initialize);
  assert.equal(answer.status, 401);
  assert.equal(answer.headers.get("www-authenticate"), null);
  assert.equal(answer.headers.get("location"), null);
  assert.equal(answer.headers.get("agentpier-vault-generation"), null);
  await answer.text();
});

test("refusals log the server id and code only", async (t) => {
  const { state, post, warnings, ref } = await loginProxy(t);
  state.accepted = new Set();
  state.grant = () => [400, { error: "invalid_grant" }];
  for (let i = 0; i < 2; i++) assert.equal((await post(initialize)).status, 401);
  state.target = async () => "no-vault";
  assert.equal((await post(initialize)).status, 502);
  assert.deepEqual(warnings, [
    `AgentPier's MCP proxy refused a request for server ${serverId} (agentpier_login_required).`,
    `AgentPier's MCP proxy refused a request for server ${serverId} (agentpier_vault_unreachable).`,
  ]);
  const logged = warnings.join("\n");
  for (const word of [firstAccess, secondAccess, firstRenewal, nextRenewal, ref])
    assert.equal(logged.includes(word), false, word);
});

test("a file login moved by its renewal is served through the vault", async (t) => {
  const { state, upstream, post } = await loginProxy(t);
  // The file login's renewal sealed it into the vault while this request waited.
  state.vaulted = false;
  let asked = 0;
  state.token = async () => {
    asked += 1;
    throw Object.assign(new Error("IN_VAULT"), { code: "IN_VAULT" });
  };
  const sentBody = JSON.stringify(initialize);
  const answer = await post(initialize);
  assert.equal(answer.status, 200);
  await answer.text();
  assert.equal(asked, 1);
  assert.equal(upstream.requests.length, 1);
  assert.equal(upstream.requests[0].headers.authorization, `Bearer ${firstAccess}`);
  assert.equal(upstream.requests[0].body.toString(), sentBody);
});

test("an IN_VAULT on the stale-token retry is served through the vault too", async (t) => {
  const { state, upstream, post } = await loginProxy(t);
  state.vaulted = false;
  const asked = [];
  state.token = async (_server, options) => {
    asked.push(options?.stale);
    // The first token is stale; its renewal then moved the login into the vault.
    if (options?.stale) throw Object.assign(new Error("IN_VAULT"), { code: "IN_VAULT" });
    return "plain-words-stale-access";
  };
  const answer = await post(initialize);
  assert.equal(answer.status, 200);
  await answer.text();
  assert.deepEqual(asked, [undefined, "plain-words-stale-access"]);
  assert.equal(upstream.requests.length, 2);
  assert.equal(upstream.requests[1].headers.authorization, `Bearer ${firstAccess}`);
  assert.equal(upstream.requests[1].body.toString(), JSON.stringify(initialize));
});

test("an IN_VAULT without a login vault answers 502 upstream_unreachable", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-proxy-login-"));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  const server = {
    id: serverId,
    name: "docs",
    url: "http://127.0.0.1:9/mcp",
    auth: "oauth",
  };
  proxy.route(
    "mcp",
    mcpRoute({
      servers: { definition: () => server },
      oauth: {
        held: () => true,
        token: async () => {
          throw Object.assign(new Error("IN_VAULT"), { code: "IN_VAULT" });
        },
      },
      authorize: async () => true,
      warn: () => {},
    }),
  );
  const url = await proxy.start();
  t.after(async () => {
    await proxy.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const answer = await fetch(`${url}/mcp/${serverId}`, {
    method: "POST",
    body: JSON.stringify(initialize),
    headers: {
      authorization: `Bearer ${proxy.credential(["mcp", serverId, "agent-a"])}`,
      "content-type": "application/json",
    },
  });
  assert.equal(answer.status, 502);
  assert.equal(await errorOf(answer), "upstream_unreachable");
});
