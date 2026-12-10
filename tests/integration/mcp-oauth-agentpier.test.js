import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import {
  AgentPierMcpOAuth,
  McpOAuthVault,
} from "../../server/features/mcp-servers/mcp-oauth-agentpier.js";
import {
  loginFileReason,
  loginRef,
  staleLoginRef,
} from "../../server/features/mcp-servers/mcp-login-rules.js";
import { McpOAuthHolders } from "../../server/features/mcp-servers/mcp-oauth-holders.js";
import { mcpRoute } from "../../server/features/mcp-servers/mcp-proxy.js";
import { proxiedServers } from "../../server/features/mcp-servers/mcp-inputs.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { approve, oauthMcpServer } from "../helpers/mcp-oauth-test-server.js";

const redirectUrl = "http://127.0.0.1:4380/api/mcp-servers/oauth/callback";

/** AgentPier's MCP OAuth and proxy around one fake OAuth MCP server. */
async function agentPierMcp(t, { legacy = {}, everConnected = false, sse = false } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-oauth-agentpier-"));
  const oauth = await oauthMcpServer();
  const server = {
    id: "srv-1",
    name: "docs",
    url: sse ? oauth.sseUrl : oauth.url,
    transport: sse ? "sse" : "http",
    auth: "oauth",
    oauthScope: null,
  };
  const calls = [];
  const servers = {
    get: (id) => (id === server.id ? server : null),
    definitions: () => [server],
    oauthMemory: () => ({ everConnected }),
  };
  const agentpier = new AgentPierMcpOAuth({ dataDir });
  const holders = new McpOAuthHolders({
    legacy: {
      definition: (id) => servers.get(id),
      decorate: async (list) => list.map((s) => ({ ...s, oauthStatus: "connected" })),
      forget: async (id) => calls.push(["forget", id]),
      invalidate: () => {},
      resetBackoff: async () => calls.push(["resetBackoff"]),
      complete: async () => calls.push(["legacy-complete"]),
      beforeRemove: async (id) => calls.push(["legacy-beforeRemove", id]),
      ...legacy,
    },
    agentpier,
    servers,
    redirectUrl: () => redirectUrl,
    reapply: async () => calls.push(["reapply"]),
    warn: () => {},
  });
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  proxy.route(
    "mcp",
    mcpRoute({
      servers: { definition: servers.get },
      oauth: agentpier,
      // Stands in for proxy-access.js: only agent-a is bound to srv-1.
      authorize: (serverId, consumer) => serverId === "srv-1" && consumer === "agent-a",
    }),
  );
  const url = await proxy.start();
  t.after(async () => {
    await proxy.close();
    await oauth.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const login = async () => {
    const started = await holders.start(server.id, {
      requestOrigin: "http://127.0.0.1:4380",
    });
    const callback = await approve(started.authorizationUrl);
    return holders.complete(Object.fromEntries(callback.searchParams));
  };
  // What a runtime compiles: the proxy URL and credential, never the tokens.
  const compiled = () =>
    proxiedServers(
      { servers: [server], secrets: { [server.id]: { headers: {}, env: {} } } },
      {
        url,
        credentialFor: (id) => proxy.credential(["mcp", id, "agent-a"]),
        held: (id) => agentpier.held(id),
      },
    );
  const connect = async () => {
    const {
      servers: [entry],
      secrets,
    } = compiled();
    const client = new Client({ name: "runtime", version: "1" });
    const headers = secrets[server.id].headers;
    await client.connect(
      sse
        ? new SSEClientTransport(new URL(entry.url), {
            requestInit: { headers },
            eventSourceInit: {
              fetch: (url, init) =>
                fetch(url, { ...init, headers: { ...init?.headers, ...headers } }),
            },
          })
        : new StreamableHTTPClientTransport(new URL(entry.url), {
            requestInit: { headers },
          }),
    );
    t.after(() => client.close().catch(() => {}));
    return client;
  };
  return {
    dataDir,
    oauth,
    server,
    agentpier,
    holders,
    proxy,
    url,
    login,
    compiled,
    connect,
    calls,
  };
}

test("AgentPier runs the MCP OAuth login itself and holds the tokens owner-only", async (t) => {
  const { oauth, holders, agentpier, server, dataDir, login, calls } = await agentPierMcp(
    t,
    {
      everConnected: true,
    },
  );
  await assert.rejects(
    holders.start(server.id, { requestOrigin: "http://192.168.1.4:4380" }),
    { code: "plain-http-remote" },
  );
  const done = await login();
  assert.deepEqual(done, { serverId: "srv-1", result: "connected" });
  assert.equal(agentpier.held(server.id), true);
  // Registered as AgentPier's own public client for the existing callback.
  const [client] = [...oauth.clients.values()];
  assert.equal(client.client_name, "AgentPier");
  assert.deepEqual(client.redirect_uris, [redirectUrl]);
  const file = path.join(dataDir, "model-logins", "mcp-oauth.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // OpenClaw's earlier login of this server goes; both runtimes recompile.
  assert.deepEqual(calls, [["forget", "srv-1"], ["reapply"], ["resetBackoff"]]);
  const [decorated] = await holders.decorate([server]);
  assert.equal(decorated.oauthStatus, "connected");
  assert.equal(decorated.oauthHolder, "agentpier");
  // A used state completes nothing a second time (it goes to OpenClaw's own logins).
  await holders.complete({ state: "unknown", code: "x" });
  assert.deepEqual(calls.at(-1), ["legacy-complete"]);
});

test("runtimes reach the server through the proxy with its credential only", async (t) => {
  const { oauth, login, compiled, connect, proxy } = await agentPierMcp(t);
  await login();
  const {
    servers: [entry],
    secrets,
  } = compiled();
  assert.equal(entry.auth, "headers");
  assert.match(entry.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/srv-1$/);
  assert.match(secrets["srv-1"].headers.Authorization, /^Bearer apx1\./);
  const client = await connect();
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "echo"));
  const result = await client.callTool({ name: "echo", arguments: { text: "hi" } });
  assert.match(JSON.stringify(result.content), /hi/);
  // Another agent's credential for the same server is refused.
  const other = await fetch(entry.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${proxy.credential(["mcp", "srv-1", "agent-b"])}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(other.status, 403);
  // The MCP server saw AgentPier's OAuth token, never the proxy credential.
  const call = oauth.calls.at(-1);
  assert.match(call.bearer, /^at-/);
  assert.ok(!JSON.stringify(oauth.log).includes(proxy.key));
});

test("an expired token is renewed once and replayed; a revoked login asks for a new one", async (t) => {
  const { oauth, login, connect, holders, server, url, proxy } = await agentPierMcp(t);
  await login();
  const client = await connect();
  oauth.expireAccessTokens();
  const result = await client.callTool({ name: "echo", arguments: { text: "renewed" } });
  assert.match(JSON.stringify(result.content), /renewed/);
  const refreshes = oauth.log.filter(
    (e) => e.path === "/token" && e.grant === "refresh_token",
  );
  assert.equal(refreshes.length, 1);
  // Revoked: the runtime gets a plain 401 without WWW-Authenticate, so it never
  // starts an OAuth flow of its own.
  oauth.revokeRefreshTokens();
  oauth.expireAccessTokens();
  const refused = await fetch(`${url}/mcp/srv-1`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${proxy.credential(["mcp", "srv-1", "agent-a"])}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }),
  });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), null);
  const [decorated] = await holders.decorate([server]);
  assert.equal(decorated.oauthStatus, "login-required");
  // A logout keeps the server AgentPier's: the next login is AgentPier's again.
  await holders.logout(server.id);
  assert.equal((await holders.decorate([server]))[0].oauthHolder, "agentpier");
});

test("a server OpenClaw still holds stays OpenClaw's and is marked for a new login", async (t) => {
  const { holders, server, compiled, calls } = await agentPierMcp(t);
  const [decorated] = await holders.decorate([server]);
  assert.equal(decorated.oauthHolder, "openclaw");
  // Not held: compiled as before, as an OAuth server OpenClaw logs in to.
  assert.equal(compiled().servers[0].auth, "oauth");
  await holders.beforeRemove(server.id);
  assert.deepEqual(calls.at(-1), ["legacy-beforeRemove", "srv-1"]);
});

test("an SSE server's stream and messages pass the proxy; its endpoint stays behind it", async (t) => {
  const { oauth, login, compiled, connect, holders, server } = await agentPierMcp(t, {
    sse: true,
  });
  assert.equal(holders.ours(server), true, "AgentPier logs in to SSE servers too");
  assert.deepEqual(await login(), { serverId: "srv-1", result: "connected" });
  const {
    servers: [entry],
  } = compiled();
  assert.equal(entry.transport, "sse");
  assert.match(entry.url, /\/mcp\/srv-1$/);
  const client = await connect();
  const result = await client.callTool({ name: "echo", arguments: { text: "over-sse" } });
  assert.match(JSON.stringify(result.content), /over-sse/);
  // The message went through the proxy with AgentPier's token.
  assert.match(oauth.calls.at(-1).bearer, /^at-/);
  // An expired token on the stream's messages: renewed once and replayed.
  oauth.expireAccessTokens();
  const again = await client.callTool({ name: "echo", arguments: { text: "renewed" } });
  assert.match(JSON.stringify(again.content), /renewed/);
  assert.deepEqual(
    oauth.log.filter((e) => e.path === "/token").map((e) => e.grant),
    ["authorization_code", "refresh_token"],
  );
});

const vaultRef = "11111111-2222-4333-8444-555555555555";

test("a completed login records where its tokens came from", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  await login();
  const record = agentpier.vault.get(server.id);
  assert.equal(new URL(record.grant.tokenEndpoint).pathname, "/token");
  assert.equal(new URL(record.grant.tokenEndpoint).origin, new URL(oauth.url).origin);
  // What the code exchange sent.
  assert.equal(record.grant.resource, oauth.url);
});

test("a renewal by the server records the endpoint of an older login", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  await login();
  // A login made before AgentPier recorded the grant, now past its expiry.
  agentpier.vault.patch(server.id, {
    grant: undefined,
    obtainedAt: Date.now() - 7_200_000,
  });
  assert.equal(agentpier.vault.get(server.id).grant, undefined);
  await agentpier.token(server);
  assert.equal(oauth.log.filter((entry) => entry.grant === "refresh_token").length, 1);
  const { grant } = agentpier.vault.get(server.id);
  assert.equal(new URL(grant.tokenEndpoint).pathname, "/token");
  assert.equal(grant.resource, oauth.url);
});

test("seal replaces the tokens only while they are the ones put", async (t) => {
  const { login, agentpier, server, dataDir } = await agentPierMcp(t);
  await login();
  const store = agentpier.vault;
  const id = server.id;
  const file = path.join(dataDir, "model-logins", "mcp-oauth.json");
  const put = store.get(id);
  const { tokens } = put;
  assert.equal(
    store.seal(id, vaultRef, {
      ...put,
      tokens: { ...tokens, access_token: "changed-words" },
    }),
    false,
  );
  // An invalid ref is refused without touching the record.
  assert.equal(store.seal(id, "not-a-ref", put), false);
  assert.equal(store.get(id), put);
  // So is a seal while the server renews the login.
  const renewed = store.renewal(id);
  assert.equal(store.seal(id, vaultRef, put), false);
  renewed();
  assert.equal(store.get(id), put);
  assert.equal(store.seal(id, vaultRef, put), true);
  assert.deepEqual(Object.keys(store.get(id)).sort(), [
    "client",
    "grant",
    "held",
    "name",
    "serverId",
    "url",
    "vault",
  ]);
  assert.deepEqual(store.get(id).vault, { ref: vaultRef });
  assert.ok(!fs.readFileSync(file, "utf8").includes(tokens.access_token));
  assert.ok(!fs.readFileSync(file, "utf8").includes(tokens.refresh_token));
  assert.deepEqual(
    store.all().map((record) => record.serverId),
    [id],
  );
  // A marker is sealed once; a second seal changes nothing.
  assert.equal(store.seal(id, vaultRef, put), false);
  // A fresh store reads the marker back from the file.
  const reloaded = new McpOAuthVault({ dataDir });
  assert.equal(loginRef(reloaded.get(id)), vaultRef);
  assert.equal(reloaded.get(id).tokens, undefined);
  // The take-in brings the tokens back as a file login.
  const back = store.unseal(id, tokens, 1_000);
  assert.deepEqual(back.tokens, tokens);
  assert.equal(back.obtainedAt, 1_000);
  assert.equal(back.vault, undefined);
  assert.equal(store.unseal("unknown", tokens, 1_000), null);
  // A removed login is not sealed.
  store.remove(id);
  assert.equal(store.seal(id, vaultRef, put), false);
  assert.equal(store.get(id), null);
});

test("an expiry beyond the date range never breaks the status", async (t) => {
  const { login, agentpier, server } = await agentPierMcp(t);
  await login();
  const { tokens } = agentpier.vault.get(server.id);
  // A hostile authorization server's lifetime: past the largest date.
  agentpier.vault.patch(server.id, { tokens: { ...tokens, expires_in: 9e12 } });
  assert.deepEqual(agentpier.status(server), { oauthStatus: "connected" });
});

test("a login file of the previous version parses as a file login", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-oauth-previous-"));
  try {
    const folder = path.join(dataDir, "model-logins");
    fs.mkdirSync(folder, { recursive: true });
    const url = "https://mcp.example.test/mcp";
    fs.writeFileSync(
      path.join(folder, "mcp-oauth.json"),
      JSON.stringify({
        version: 1,
        servers: [
          {
            serverId: "srv-1",
            name: "docs",
            url,
            held: true,
            client: { info: { client_id: "agentpier-client" }, redirectUrl, url },
            tokens: {
              access_token: "plain-words-older-access",
              refresh_token: "plain-words-older-renewal",
              token_type: "Bearer",
              expires_in: 600,
            },
            obtainedAt: 1_000_000,
          },
        ],
      }),
    );
    const record = new McpOAuthVault({ dataDir }).get("srv-1");
    assert.equal(loginRef(record), null);
    assert.equal(loginFileReason(record, 2_000_000), "endpoint-unknown");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("tokens win over a stale marker", async (t) => {
  const { login, agentpier, server } = await agentPierMcp(t);
  await login();
  const store = agentpier.vault;
  const { tokens } = store.get(server.id);
  // An older AgentPier kept `vault` through a new login after a downgrade.
  store.patch(server.id, { vault: { ref: vaultRef } });
  const record = store.get(server.id);
  assert.equal(loginRef(record), null);
  assert.equal(staleLoginRef(record), vaultRef);
  assert.equal(await agentpier.token(server), tokens.access_token);
  assert.equal(agentpier.status(server).oauthStatus, "connected");
  // The next write drops the stale member.
  store.patch(server.id, { name: "docs" });
  assert.equal(store.get(server.id).vault, undefined);
  assert.deepEqual(store.get(server.id).tokens, tokens);
});

test("a login in the vault is never renewed by the server", async (t) => {
  const { oauth, login, agentpier, server, holders } = await agentPierMcp(t);
  await login();
  const put = agentpier.vault.get(server.id);
  const { tokens } = put;
  assert.equal(agentpier.vault.seal(server.id, vaultRef, put), true);
  await assert.rejects(agentpier.token(server), { code: "IN_VAULT" });
  await assert.rejects(agentpier.token(server, { stale: tokens.access_token }), {
    code: "IN_VAULT",
  });
  assert.equal(oauth.log.filter((entry) => entry.grant === "refresh_token").length, 0);
  // Never read as "not signed in".
  assert.equal(agentpier.status(server).oauthStatus, "unknown");
  assert.equal(agentpier.held(server.id), true);
  // A new login starts in the browser; no renewal answers it.
  const started = await holders.start(server.id, {
    requestOrigin: "http://127.0.0.1:4380",
  });
  assert.ok(started.authorizationUrl);
  assert.equal(oauth.log.filter((entry) => entry.grant === "refresh_token").length, 0);
  // A logout ends the marker: the login is then plainly logged out.
  await agentpier.logout(server.id);
  assert.equal(agentpier.vault.get(server.id).vault, undefined);
  await assert.rejects(agentpier.token(server), { code: "LOGIN_REQUIRED" });
});

const refreshes = (oauth) =>
  oauth.log.filter((entry) => entry.path === "/token" && entry.grant === "refresh_token");

test("a passing failure of the token endpoint keeps the login and answers 503", async (t) => {
  const { oauth, login, agentpier, server, url, proxy, holders } = await agentPierMcp(t);
  await login();
  const { tokens } = agentpier.vault.get(server.id);
  const post = () =>
    fetch(`${url}/mcp/srv-1`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.credential(["mcp", "srv-1", "agent-a"])}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  oauth.expireAccessTokens();
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  // An OAuth `server_error` and a plain error page: the SDK reads both as a refresh
  // that did not work and asks for a browser; the tokens stay. A server's own OAuth
  // error counts on any status.
  for (const [status, error] of [
    [500, "server_error"],
    [502, null],
    [429, "slow_down"],
    [408, null],
    [400, "server_error"],
    [400, "temporarily_unavailable"],
  ]) {
    oauth.state.tokenFailure = status;
    oauth.state.grantFailureError = error;
    const failed = await post();
    assert.equal(failed.status, 503, `${status} ${error}`);
    assert.equal(failed.headers.get("retry-after"), "30");
    assert.equal((await failed.json()).error.code, "agentpier_refresh_failed");
    assert.deepEqual(agentpier.vault.get(server.id).tokens, tokens);
    assert.equal((await holders.decorate([server]))[0].oauthStatus, "connected");
  }
  assert.equal(refreshes(oauth).length, 6);
  // A token endpoint that does not answer at all.
  oauth.state.tokenFailure = null;
  agentpier.fetchFn = (target, init) =>
    target.pathname === "/token"
      ? Promise.reject(new TypeError("fetch failed"))
      : fetch(target, init);
  await assert.rejects(agentpier.token(server), { code: "REFRESH_FAILED" });
  assert.deepEqual(agentpier.vault.get(server.id).tokens, tokens);
  agentpier.fetchFn = undefined;
  // The next request after the outage renews with the same refresh token.
  oauth.state.tokenFailure = null;
  const answered = await post();
  assert.equal(answered.status, 200);
  await answered.body?.cancel();
  assert.equal(refreshes(oauth).length, 7);
  assert.notEqual(
    agentpier.vault.get(server.id).tokens.access_token,
    tokens.access_token,
  );
  // A refusal still asks for a new login.
  oauth.revokeRefreshTokens();
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  await assert.rejects(agentpier.token(server), { code: "LOGIN_REQUIRED" });
  assert.equal(agentpier.vault.get(server.id).tokens, undefined);
});

test("a logout or removal during a renewal wins over the renewed tokens", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  for (const end of ["logout", "forget"]) {
    await login();
    agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
    oauth.state.tokenDelayMs = 200;
    const before = refreshes(oauth).length;
    const renewing = agentpier.token(server);
    while (refreshes(oauth).length === before)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await agentpier[end](server.id);
    await assert.rejects(renewing, { code: "LOGIN_REQUIRED" }, end);
    oauth.state.tokenDelayMs = 0;
    const record = agentpier.vault.get(server.id);
    if (end === "logout") {
      assert.equal(record.tokens, undefined);
      assert.equal(record.held, true);
      assert.equal(agentpier.status(server).oauthStatus, "login-required");
    } else assert.equal(record, null);
  }
});

test("starting a login shares the renewal that runs", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  await login();
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  oauth.state.tokenDelayMs = 100;
  const before = refreshes(oauth).length;
  const [token, started] = await Promise.all([
    agentpier.token(server),
    agentpier.start(server, { redirectUrl }),
  ]);
  assert.deepEqual(started, { connected: true });
  assert.equal(refreshes(oauth).length, before + 1);
  assert.ok(refreshes(oauth).every((entry) => !entry.refused));
  assert.equal(token, agentpier.vault.get(server.id).tokens.access_token);
  // A start that finds no renewal running renews once itself.
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  const [again, second] = await Promise.all([
    agentpier.start(server, { redirectUrl }),
    agentpier.token(server),
  ]);
  assert.deepEqual(again, { connected: true });
  assert.equal(refreshes(oauth).length, before + 2);
  assert.equal(second, agentpier.vault.get(server.id).tokens.access_token);
});

// Two logins of one server: the record holds the first (due for renewal); the second
// is still valid at the authorization server and stands for a login that lands later.
async function twoLogins(t) {
  const setup = await agentPierMcp(t);
  const { login, agentpier, server } = setup;
  await login();
  const first = agentpier.vault.get(server.id).tokens;
  await agentpier.logout(server.id);
  await login();
  const second = agentpier.vault.get(server.id).tokens;
  agentpier.vault.patch(server.id, { tokens: first, obtainedAt: Date.now() - 7_200_000 });
  return { ...setup, first, second };
}

// Holds the next renewal's first request (discovery) until `release()`.
function holdDiscovery(agentpier) {
  let reached, release;
  const held = new Promise((resolve) => (reached = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  let first = true;
  agentpier.fetchFn = async (target, init) => {
    if (first) {
      first = false;
      reached();
      await gate;
    }
    return fetch(target, init);
  };
  return { held, release };
}

test("a login that lands during a renewal's discovery keeps its refresh token", async (t) => {
  const { oauth, agentpier, server, second } = await twoLogins(t);
  const before = refreshes(oauth).length;
  const { held, release } = holdDiscovery(agentpier);
  const renewing = agentpier.token(server);
  await held;
  agentpier.vault.patch(server.id, { tokens: second, obtainedAt: Date.now() });
  release();
  // The renewal sends nothing; its callers get the new login's token.
  assert.equal(await renewing, second.access_token);
  assert.equal(refreshes(oauth).length, before);
  assert.deepEqual(agentpier.vault.get(server.id).tokens, second);
  // The new login's refresh token still works.
  agentpier.fetchFn = undefined;
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  assert.notEqual(await agentpier.token(server), second.access_token);
  assert.ok(refreshes(oauth).every((entry) => !entry.refused));
});

test("a renewal that fails after a new login landed answers with that login", async (t) => {
  const { oauth, agentpier, server, second } = await twoLogins(t);
  const before = refreshes(oauth).length;
  oauth.state.tokenDelayMs = 100;
  oauth.state.tokenFailure = 400;
  const renewing = agentpier.token(server);
  while (refreshes(oauth).length === before)
    await new Promise((resolve) => setTimeout(resolve, 5));
  agentpier.vault.patch(server.id, { tokens: second, obtainedAt: Date.now() });
  assert.equal(await renewing, second.access_token);
  assert.deepEqual(agentpier.vault.get(server.id).tokens, second);
});

test("a renewal overtaken by a removal registers no client", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  await login();
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  const registrations = () => oauth.log.filter((entry) => entry.path === "/register");
  const before = registrations().length;
  const { held, release } = holdDiscovery(agentpier);
  const renewing = agentpier.token(server);
  await held;
  await agentpier.forget(server.id);
  release();
  await assert.rejects(renewing, { code: "LOGIN_REQUIRED" });
  assert.equal(registrations().length, before);
  assert.equal(agentpier.vault.get(server.id), null);
});

test("a browser login after a passing failure keeps the login and its client", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  await login();
  const held = agentpier.vault.get(server.id);
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  oauth.state.tokenFailure = 503;
  // AgentPier's redirect changed meanwhile: the browser login registers anew.
  const moved = "http://127.0.0.1:4390/api/mcp-servers/oauth/callback";
  const started = await agentpier.start(server, { redirectUrl: moved });
  assert.ok(started.authorizationUrl);
  const record = agentpier.vault.get(server.id);
  assert.deepEqual(record.tokens, held.tokens);
  assert.deepEqual(record.client, held.client);
  // Abandoned: the held login still renews with its own client.
  oauth.state.tokenFailure = null;
  assert.notEqual(await agentpier.token(server), held.tokens.access_token);
  assert.ok(
    refreshes(oauth).every(
      (entry) => !entry.refused || entry.refused.startsWith("status"),
    ),
  );
  // Completed: the new registration comes with the new tokens.
  const callback = await approve(started.authorizationUrl);
  const pending = agentpier.take(callback.searchParams.get("state"));
  await agentpier.complete(pending, server, callback.searchParams.get("code"));
  const done = agentpier.vault.get(server.id);
  assert.equal(done.client.redirectUrl, moved);
  assert.notEqual(done.client.info.client_id, held.client.info.client_id);
  agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
  assert.ok(await agentpier.token(server));
});

test("a browser login whose code exchange is refused keeps the login held", async (t) => {
  const { oauth, login, agentpier, server } = await agentPierMcp(t);
  await login();
  const held = agentpier.vault.get(server.id);
  const browserLogin = async (redirect) => {
    agentpier.vault.patch(server.id, { obtainedAt: Date.now() - 7_200_000 });
    oauth.state.tokenFailure = 503;
    const started = await agentpier.start(server, { redirectUrl: redirect });
    oauth.state.tokenFailure = null;
    const callback = await approve(started.authorizationUrl);
    return agentpier.take(callback.searchParams.get("state"));
  };
  // A code the authorization server no longer takes (`invalid_grant`).
  const expired = await browserLogin(redirectUrl);
  // The pending login carries the stored client it started with.
  assert.deepEqual(expired.client, held.client);
  await assert.rejects(agentpier.complete(expired, server, "code-expired"));
  assert.deepEqual(agentpier.vault.get(server.id).tokens, held.tokens);
  assert.deepEqual(agentpier.vault.get(server.id).client, held.client);
  // A registration the authorization server no longer knows (`invalid_client`).
  const moved = "http://127.0.0.1:4390/api/mcp-servers/oauth/callback";
  const pending = await browserLogin(moved);
  const info = { ...pending.client.info, client_id: "client-forgotten" };
  const forgotten = { ...pending, client: { ...pending.client, info } };
  await assert.rejects(agentpier.complete(forgotten, server, "code-expired"));
  assert.deepEqual(agentpier.vault.get(server.id).tokens, held.tokens);
  assert.deepEqual(agentpier.vault.get(server.id).client, held.client);
  assert.ok(await agentpier.token(server));
});
