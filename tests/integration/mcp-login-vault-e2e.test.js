// test-runner-timeout-ms: 120000
// MCP OAuth logins through the key vault end to end: the real vault daemon (run
// unprivileged against temporary folders) holds each login as a record of kind oauth
// and renews it in its forwarder; a local OAuth MCP server (mcp-oauth-test-server.js)
// is the authorization server, token endpoint and MCP server on one loopback origin;
// the real AgentPierMcpOAuth, McpOAuthHolders and McpLoginVault make and seal the
// logins; the runtime proxy's `/mcp/<id>` route (mcp-proxy.js) carries the MCP SDK
// client, as a runtime would use it, through the vault's forwarder.
//
// Every test builds its own world (daemon, OAuth server, data folder, proxy). The
// worlds' data folders, log lines, daemon output and audit files stay until the last
// test, which sweeps them for every token the OAuth server handed out. Nothing touches
// an installed vault, the real home, port 4380 or a real upstream.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { proxiedServers } from "../../server/features/mcp-servers/mcp-inputs.js";
import { McpLoginVault } from "../../server/features/mcp-servers/mcp-login-vault.js";
import { loginRef } from "../../server/features/mcp-servers/mcp-login-rules.js";
import {
  AgentPierMcpOAuth,
  McpOAuthVault,
} from "../../server/features/mcp-servers/mcp-oauth-agentpier.js";
import { McpOAuthHolders } from "../../server/features/mcp-servers/mcp-oauth-holders.js";
import { mcpRoute } from "../../server/features/mcp-servers/mcp-proxy.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { approve, oauthMcpServer } from "../helpers/mcp-oauth-test-server.js";
import { filesBelow } from "../helpers/token-store-seed.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
// What the last test sweeps: every world's OAuth server, data folder and daemon.
const swept = { servers: [], dataDirs: [], vaults: [] };
const logs = [];
after(() => {
  for (const dataDir of swept.dataDirs)
    fs.rmSync(dataDir, { recursive: true, force: true });
  vault.cleanup();
});

const redirectUrl = "http://127.0.0.1:4380/api/mcp-servers/oauth/callback";
const consumer = "agent-a";
const keep = (line) => logs.push(String(line));
const log = { warn: keep, info: keep, error: keep };

/** One world: daemon, OAuth MCP server, login file, login vault, holders and proxy. */
async function world(t, { expiresIn = 3600 } = {}) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-mle2e-")));
  swept.dataDirs.push(dataDir);
  const oauth = await oauthMcpServer({ expiresIn });
  swept.servers.push(oauth);
  t.after(() => oauth.close());
  const v = await startTokenVault(t, vault);
  swept.vaults.push(v);
  const server = {
    id: "srv-1",
    name: "docs",
    url: oauth.url,
    transport: "http",
    auth: "oauth",
    oauthScope: null,
  };
  const store = new McpOAuthVault({ dataDir });
  const logins = new McpLoginVault({
    store,
    tokens: v.backend,
    forwarderSocket: v.forwarderSocket,
    log,
  });
  const agentpier = new AgentPierMcpOAuth({ dataDir, vault: store, logins });
  const servers = {
    get: (id) => (id === server.id ? server : null),
    definitions: () => [server],
    oauthMemory: () => ({ everConnected: false }),
  };
  const holders = new McpOAuthHolders({
    legacy: {
      definition: (id) => servers.get(id),
      decorate: async (list) => list,
      invalidate: () => {},
      resetBackoff: async () => {},
    },
    agentpier,
    servers,
    redirectUrl: () => redirectUrl,
    reapply: async () => {},
    warn: keep,
  });
  const proxy = new RuntimeProxy({ dataDir, warn: keep });
  proxy.route(
    "mcp",
    mcpRoute({
      servers: { definition: servers.get },
      oauth: agentpier,
      logins: {
        vaulted: (id) => logins.vaulted(id),
        target: (definition) => logins.target(definition),
        noteRelogin: (id) => logins.noteRelogin(id),
      },
      authorize: async (id, who) => id === server.id && who === consumer,
      warn: keep,
    }),
  );
  const url = await proxy.start();
  t.after(() => proxy.close());

  const login = async () => {
    const started = await holders.start(server.id, {
      requestOrigin: "http://127.0.0.1:4380",
    });
    const callback = await approve(started.authorizationUrl);
    return holders.complete(Object.fromEntries(callback.searchParams));
  };
  // A login as an AgentPier without the key vault made it: a file login.
  const fileLogin = async () => {
    const plain = new AgentPierMcpOAuth({ dataDir, vault: store });
    const started = await plain.start(server, { redirectUrl });
    const callback = await approve(started.authorizationUrl);
    await plain.complete(
      plain.take(callback.searchParams.get("state")),
      server,
      callback.searchParams.get("code"),
    );
  };
  // What a runtime compiles: the proxy URL and its credential, never a token.
  const compiled = () =>
    proxiedServers(
      { servers: [server], secrets: { [server.id]: { headers: {}, env: {} } } },
      {
        url,
        credentialFor: (id) => proxy.credential(["mcp", id, consumer]),
        held: (id) => agentpier.held(id),
      },
    );
  const connect = async () => {
    const {
      servers: [entry],
      secrets,
    } = compiled();
    const client = new Client({ name: "runtime", version: "1" });
    // The SDK opens its optional GET stream on its own after `initialized`; its forward
    // must not land inside a later count of renewals or refused requests.
    let stream = null;
    const tracked = (input, init) => {
      const answer = fetch(input, init);
      if (init?.method === "GET") stream ??= answer.catch(() => null);
      return answer;
    };
    // Closed after the test even when `connect` throws.
    t.after(() => client.close().catch(() => {}));
    await client.connect(
      new StreamableHTTPClientTransport(new URL(entry.url), {
        requestInit: { headers: secrets[server.id].headers },
        fetch: tracked,
      }),
    );
    const deadline = Date.now() + 5000;
    while (!stream) {
      assert.ok(Date.now() < deadline, "the client opened no GET stream");
      await new Promise((resolve) => setImmediate(resolve));
    }
    // The server answers the GET with 405 (no stream): the client goes on without one.
    assert.equal((await stream)?.status, 405);
    return client;
  };
  // One raw request through the proxy, to read the proxy's own answers.
  const post = () =>
    fetch(`${url}/mcp/${server.id}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.credential(["mcp", server.id, consumer])}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "raw", version: "1" },
        },
      }),
    });
  const echo = async (client, text) => {
    const result = await client.callTool({ name: "echo", arguments: { text } });
    assert.deepEqual(result.content, [{ type: "text", text: `echo:${text}` }]);
    return oauth.calls.find((call) => call.text === text);
  };
  const refreshes = () =>
    oauth.log.filter(
      (entry) => entry.path === "/token" && entry.grant === "refresh_token",
    );
  const refusedMcp = () => oauth.log.filter((entry) => entry.path === "/mcp").length;
  const oauthRecords = async () =>
    (await v.backend.list()).filter((record) => record.kind === "oauth");
  const fileText = () => fs.readFileSync(store.file, "utf8");
  const stored = (ref) => JSON.parse(fs.readFileSync(v.tokenFile(ref), "utf8"));
  return {
    dataDir,
    oauth,
    v,
    server,
    store,
    logins,
    agentpier,
    holders,
    login,
    fileLogin,
    connect,
    post,
    echo,
    refreshes,
    refusedMcp,
    oauthRecords,
    fileText,
    stored,
  };
}

/** The marker of the login, with neither of `values` in the login file. */
function sealedWithout(w, values) {
  const record = w.store.get(w.server.id);
  const ref = loginRef(record);
  assert.ok(ref, JSON.stringify(Object.keys(record ?? {})));
  assert.equal(record.tokens, undefined);
  const text = w.fileText();
  for (const value of values)
    assert.equal(text.includes(value), false, "file holds a token");
  return ref;
}

test("a login made in AgentPier is used through the vault", async (t) => {
  const w = await world(t);
  assert.deepEqual(await w.login(), { serverId: "srv-1", result: "connected" });
  const ref = sealedWithout(w, w.oauth.issued);
  const client = await w.connect();
  const call = await w.echo(client, "first-call");
  // The MCP server saw the vault's access token, which the file no longer holds.
  assert.match(call.bearer, /^at-/);
  assert.equal(call.bearer, w.stored(ref).access);
  assert.equal(w.fileText().includes(call.bearer), false);
  assert.deepEqual(w.refreshes(), []);
  const [decorated] = await w.holders.decorate([w.server]);
  assert.equal(decorated.oauthStatus, "connected");
  assert.equal(decorated.oauthStorage, "vault");
});

test("rotation: each renewal uses the token the last one returned", async (t) => {
  // Access tokens of 30 s are inside the vault's renew window: every forward renews.
  const w = await world(t, { expiresIn: 30 });
  await w.login();
  const ref = sealedWithout(w, w.oauth.issued);
  const client = await w.connect();
  const bearers = [];
  for (const text of ["turn-one", "turn-two", "turn-three"]) {
    const before = w.refreshes().length;
    const call = await w.echo(client, text);
    assert.equal(w.refreshes().length, before + 1, text);
    // The server deletes each refresh token it accepts: only the rotated one works.
    assert.equal(w.refreshes().at(-1).refused, undefined, text);
    bearers.push(call.bearer);
    assert.equal(call.bearer, w.stored(ref).access, text);
    assert.equal(w.stored(ref).refresh, w.oauth.issued.at(-1), text);
  }
  assert.equal(new Set(bearers).size, 3);
  assert.ok(w.refreshes().every((entry) => entry.refused === undefined));
  sealedWithout(w, w.oauth.issued);
});

test("concurrent forwards share one renewal", async (t) => {
  // The record holds a 30 s token (due); the renewal answers one of an hour.
  const w = await world(t, { expiresIn: 30 });
  await w.login();
  const ref = sealedWithout(w, w.oauth.issued);
  const client = await w.connect();
  const generation = (await w.oauthRecords()).find((r) => r.ref === ref).generation;
  w.oauth.state.expiresIn = 3600;
  w.oauth.state.tokenDelayMs = 400;
  const before = w.refreshes().length;
  const texts = ["one", "two", "three", "four", "five", "six"].map((n) => `burst-${n}`);
  const calls = await Promise.all(texts.map((text) => w.echo(client, text)));
  assert.equal(calls.length, 6);
  assert.equal(w.refreshes().length, before + 1);
  assert.equal(w.refreshes().at(-1).refused, undefined);
  // Every answer used the one renewed token.
  assert.equal(new Set(calls.map((call) => call.bearer)).size, 1);
  assert.equal(calls[0].bearer, w.stored(ref).access);
  const renewed = (await w.oauthRecords()).find((r) => r.ref === ref).generation;
  assert.equal(renewed, generation + 1);
});

test("a stale token is renewed after a 401", async (t) => {
  const w = await world(t);
  await w.login();
  const ref = sealedWithout(w, w.oauth.issued);
  const client = await w.connect();
  const generation = (await w.oauthRecords()).find((r) => r.ref === ref).generation;
  w.oauth.expireAccessTokens();
  const [refreshed, refused, answered] = [
    w.refreshes().length,
    w.refusedMcp(),
    w.oauth.calls.length,
  ];
  const call = await w.echo(client, "after-expiry");
  assert.equal(w.refreshes().length, refreshed + 1);
  assert.equal(w.refreshes().at(-1).refused, undefined);
  // Two requests reached /mcp: the refused one and the one with the renewed token.
  assert.equal(w.refusedMcp(), refused + 1);
  assert.equal(w.oauth.calls.length, answered + 1);
  assert.equal(call.bearer, w.stored(ref).access);
  assert.equal((await w.oauthRecords())[0].generation, generation + 1);
});

test("a transient failure answers 503 and the next call works", async (t) => {
  const w = await world(t);
  await w.login();
  const ref = sealedWithout(w, w.oauth.issued);
  const client = await w.connect();
  const generation = (await w.oauthRecords()).find((r) => r.ref === ref).generation;
  w.oauth.expireAccessTokens();
  w.oauth.state.tokenFailure = 503;
  const before = w.refreshes().length;
  const failed = await w.post();
  assert.equal(w.refreshes().length, before + 1);
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("retry-after"), "30");
  assert.equal((await failed.json()).error.code, "agentpier_refresh_failed");
  const [record] = await w.oauthRecords();
  assert.equal(record.state, "ok");
  assert.equal(record.generation, generation);
  w.oauth.state.tokenFailure = null;
  await w.echo(client, "after-outage");
  assert.equal(w.refreshes().length, before + 2);
  assert.equal((await w.oauthRecords())[0].generation, generation + 1);
  // Still the vault's login: the server never renewed it.
  assert.equal(loginRef(w.store.get(w.server.id)), ref);
});

test("a terminal failure asks for a new login", async (t) => {
  const w = await world(t);
  await w.login();
  const ref = sealedWithout(w, w.oauth.issued);
  w.oauth.expireAccessTokens();
  w.oauth.revokeRefreshTokens();
  const before = w.refreshes().length;
  const refused = await w.post();
  assert.equal(w.refreshes().length, before + 1);
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), null);
  assert.equal((await refused.json()).error.code, "agentpier_login_required");
  assert.equal(w.refreshes().at(-1).refused, "refresh token refused");
  const [record] = await w.oauthRecords();
  assert.equal(record.state, "relogin");
  const [decorated] = await w.holders.decorate([w.server]);
  assert.equal(decorated.oauthStatus, "login-required");
  assert.equal(decorated.oauthStorage, "vault");
  // A marker never falls back to a file.
  assert.equal(loginRef(w.store.get(w.server.id)), ref);
  // A new login replaces the record, and it works.
  assert.deepEqual(await w.login(), { serverId: "srv-1", result: "connected" });
  const next = sealedWithout(w, w.oauth.issued);
  assert.notEqual(next, ref);
  assert.deepEqual(
    (await w.oauthRecords()).map((one) => one.ref),
    [next],
  );
  const client = await w.connect();
  const call = await w.echo(client, "after-relogin");
  assert.equal(call.bearer, w.stored(next).access);
  assert.equal((await w.holders.decorate([w.server]))[0].oauthStatus, "connected");
});

test("a daemon restart keeps the rotated token", async (t) => {
  const w = await world(t, { expiresIn: 30 });
  await w.login();
  const ref = sealedWithout(w, w.oauth.issued);
  const client = await w.connect();
  await w.echo(client, "before-restart");
  const rotated = w.stored(ref).refresh;
  assert.equal(rotated, w.oauth.issued.at(-1));
  const before = w.refreshes().length;
  await w.v.restart();
  // The record still holds a 30 s token: the next forward renews with the rotated one.
  const call = await w.echo(client, "after-restart");
  assert.equal(w.refreshes().length, before + 1);
  assert.equal(w.refreshes().at(-1).refused, undefined);
  assert.equal(call.bearer, w.stored(ref).access);
  assert.notEqual(w.stored(ref).refresh, rotated);
});

test("a login made before this change moves at its next renewal, and that request is answered", async (t) => {
  const w = await world(t);
  await w.fileLogin();
  const client = await w.connect();
  // Served from the file (path a) while the token is fresh.
  await w.echo(client, "from-the-file");
  assert.equal(loginRef(w.store.get(w.server.id)), null);
  // An older AgentPier's login: no recorded grant, and its access token due.
  const record = w.store.get(w.server.id);
  w.store.patch(w.server.id, {
    grant: undefined,
    obtainedAt: Date.now() - record.tokens.expires_in * 1000,
  });
  assert.equal(w.store.get(w.server.id).grant, undefined);
  const before = w.refreshes().length;
  const calls = await Promise.all(
    ["moving-one", "moving-two", "moving-three"].map((text) => w.echo(client, text)),
  );
  // One server-side renewal, then the login was sealed and every call served.
  assert.equal(w.refreshes().length, before + 1);
  assert.equal(w.refreshes().at(-1).refused, undefined);
  const ref = sealedWithout(w, w.oauth.issued);
  assert.ok(w.store.get(w.server.id).grant.tokenEndpoint);
  assert.deepEqual(
    (await w.oauthRecords()).map((one) => one.ref),
    [ref],
  );
  for (const call of calls) assert.equal(call.bearer, w.stored(ref).access);
  // The next call goes straight through the vault.
  const next = await w.echo(client, "in-the-vault");
  assert.equal(next.bearer, w.stored(ref).access);
  assert.equal(w.refreshes().length, before + 1);
});

test("no token is anywhere but in the vault", () => {
  const values = swept.servers.flatMap((oauth) => oauth.issued);
  assert.ok(values.length >= 20, String(values.length));
  for (const dataDir of swept.dataDirs)
    for (const { file, bytes } of filesBelow(dataDir)) {
      const text = bytes.toString("latin1");
      for (const value of values) assert.equal(text.includes(value), false, file);
    }
  const output = [...logs, ...swept.vaults.map((v) => v.log())].join("\n");
  for (const value of values) assert.equal(output.includes(value), false, "log line");
  // The daemon's audit lines name refs, hosts and outcomes only.
  const allowed = new Set([
    "time",
    "action",
    "uid",
    "instanceId",
    "ref",
    "host",
    "outcome",
  ]);
  let renewals = 0;
  for (const v of swept.vaults) {
    const text = fs.readFileSync(path.join(v.layout.state, "audit.log"), "utf8");
    for (const value of values) assert.equal(text.includes(value), false, "audit line");
    for (const line of text.split("\n").filter(Boolean)) {
      const entry = JSON.parse(line);
      if (!String(entry.action).startsWith("token-")) continue;
      for (const key of Object.keys(entry)) assert.ok(allowed.has(key), key);
      assert.equal(entry.host, "127.0.0.1");
      if (entry.action === "token-renew") renewals += 1;
    }
  }
  assert.ok(renewals > 0);
});
