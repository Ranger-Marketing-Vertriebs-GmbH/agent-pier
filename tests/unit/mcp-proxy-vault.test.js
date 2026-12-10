import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mcpRoute } from "../../server/features/mcp-servers/mcp-proxy.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { MCP_HEADER_KIND } from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";
import { startFakeMcpUpstream } from "../helpers/fake-mcp-upstream.js";
import { vaultUpstream } from "../../server/features/mcp-servers/vault-upstream.js";

// The `/mcp/<id>` route of the runtime proxy for a header server whose values are in
// the key vault (mcp-proxy.js path b): every request goes through the vault's
// forwarder (an in-process one here) with the server's records; the client's own
// credentials never travel on.

const firstValue = "plain-words-for-alpha";
const secondValue = "plain-words-for-beta";
const thirdValue = "plain-words-for-gamma";
const names = ["x-alpha", "x-beta", "authorization"];
const values = [firstValue, secondValue, thirdValue];
const serverId = "srv-headers";

async function vaultProxy(t, { transport = "http", limits, digest } = {}) {
  const f = await startForwarder(t, { ...(limits ? { limits } : {}), digest });
  const up = await startFakeMcpUpstream(t);
  const refs = names.map((name, i) => {
    const ref = randomUUID();
    f.tokens.put({
      ref,
      kind: MCP_HEADER_KIND,
      origin: up.origin,
      placement: { in: "header", name, prefix: "" },
      secret: values[i],
    });
    return ref;
  });
  const server = {
    id: serverId,
    name: "docs",
    url: `${up.origin}${transport === "sse" ? "/sse" : "/mcp"}`,
    transport,
    auth: "headers",
  };
  const state = {
    target: async () => ({ refs, names, origin: up.origin, socket: f.socket }),
  };
  const warnings = [];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-proxy-vault-"));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  proxy.route(
    "mcp",
    mcpRoute({
      servers: { definition: (id) => (id === serverId ? server : null) },
      oauth: {
        held: () => false,
        token: async () => assert.fail("no OAuth token for a header server"),
      },
      headers: { vaulted: () => true, target: (id) => state.target(id) },
      authorize: async () => true,
      warn: (message) => warnings.push(message),
    }),
  );
  const url = await proxy.start();
  t.after(async () => {
    await proxy.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const credential = proxy.credential(["mcp", serverId, "cli:claude"]);
  const call = (route = `/mcp/${serverId}`, init = {}) =>
    fetch(`${url}${route}`, {
      ...init,
      headers: { authorization: `Bearer ${credential}`, ...init.headers },
    });
  const post = (message, init = {}) =>
    call(init.route, {
      method: "POST",
      body: JSON.stringify(message),
      ...init,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...init.headers,
      },
    });
  return { f, up, refs, server, state, warnings, credential, call, post };
}

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
const seenValues = (entry) => names.map((name) => entry.headers[name]);

async function errorOf(res) {
  return (await res.json()).error.code;
}

test("streamable HTTP through the vault with three headers", async (t) => {
  const { up, call, post } = await vaultProxy(t);
  const res = await post(initialize);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("mcp-session-id"), "session-one");
  assert.deepEqual(await res.json(), {
    jsonrpc: "2.0",
    id: 1,
    result: { echo: "initialize" },
  });
  const [seen] = up.requests;
  assert.equal(seen.method, "POST");
  assert.equal(seen.url, "/mcp");
  assert.deepEqual(seenValues(seen), values);
  assert.deepEqual(JSON.parse(seen.body), initialize);
  // The session continues: the id goes back to the server, the session ends.
  const next = await post(
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { headers: { "mcp-session-id": "session-one" } },
  );
  assert.equal(next.status, 200);
  await next.text();
  assert.equal(up.requests[1].headers["mcp-session-id"], "session-one");
  const end = await call(`/mcp/${serverId}`, {
    method: "DELETE",
    headers: { "mcp-session-id": "session-one" },
  });
  assert.equal(end.status, 200);
  await end.text();
  assert.equal(up.requests[2].method, "DELETE");
  assert.deepEqual(seenValues(up.requests[2]), values);
  // The server's own event stream opens through the vault as well.
  const abort = new AbortController();
  const stream = await call(`/mcp/${serverId}`, {
    headers: { accept: "text/event-stream" },
    signal: abort.signal,
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  abort.abort();
  assert.deepEqual(seenValues(up.requests[3]), values);
});

test("client credentials never reach the server", async (t) => {
  const { up, post, credential } = await vaultProxy(t);
  const res = await post(initialize, {
    headers: { cookie: "session=client-cookie", "x-alpha": "client-said" },
  });
  assert.equal(res.status, 200);
  await res.text();
  const [seen] = up.requests;
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(seen.headers["x-alpha"], firstValue);
  assert.equal(seen.headers.authorization, thirdValue);
  const raw = JSON.stringify(seen.headers);
  assert.equal(raw.includes(credential), false);
  assert.equal(raw.includes("client-said"), false);
  assert.equal(raw.includes("client-cookie"), false);
});

test("legacy SSE: the endpoint is rewritten and messages go through the vault", async (t) => {
  const { up, call, post } = await vaultProxy(t, { transport: "sse" });
  const abort = new AbortController();
  t.after(() => abort.abort());
  const stream = await call(`/mcp/${serverId}`, {
    headers: { accept: "text/event-stream" },
    signal: abort.signal,
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  let text = "";
  while (!/\n\n/.test(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += Buffer.from(value).toString("utf8");
  }
  const endpoint = /data: (.*)\n/.exec(text)[1];
  assert.ok(endpoint.startsWith(`/mcp/${serverId}/message?target=`), endpoint);
  assert.deepEqual(seenValues(up.requests[0]), values);
  const message = await post(
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
    { route: endpoint },
  );
  assert.equal(message.status, 202);
  await message.text();
  const sent = up.requests.find((entry) => entry.method === "POST");
  assert.equal(sent.url, "/messages?session=one");
  assert.deepEqual(seenValues(sent), values);
  abort.abort();
});

test("redirects", async (t) => {
  const { up, server, post, warnings } = await vaultProxy(t);
  up.answers.set("/plain", (_req, res) => res.end("plain answer"));
  // 307 keeps the method and replays the body.
  up.redirects.set("/start", { status: 307, location: "/mcp" });
  server.url = `${up.origin}/start`;
  const kept = await post(initialize);
  assert.equal(kept.status, 200);
  assert.equal(kept.headers.get("location"), null);
  await kept.text();
  const replayed = up.requests.find((entry) => entry.url === "/mcp");
  assert.equal(replayed.method, "POST");
  assert.deepEqual(JSON.parse(replayed.body), initialize);
  assert.deepEqual(seenValues(replayed), values);
  // 303 asks for a GET, without the body's headers.
  up.redirects.set("/see", { status: 303, location: "/plain" });
  server.url = `${up.origin}/see`;
  const seeOther = await post(initialize);
  assert.equal(seeOther.status, 200);
  assert.equal(await seeOther.text(), "plain answer");
  const got = up.requests.find((entry) => entry.url === "/plain");
  assert.equal(got.method, "GET");
  assert.equal(got.body, "");
  assert.equal(got.headers["content-type"], undefined);
  assert.deepEqual(seenValues(got), values);
  // Another origin is never asked.
  const other = await startFakeMcpUpstream(t);
  up.redirects.set("/away", { status: 302, location: `${other.origin}/mcp` });
  server.url = `${up.origin}/away`;
  const away = await post(initialize);
  assert.equal(away.status, 502);
  assert.equal(away.headers.get("location"), null);
  assert.equal(await errorOf(away), "upstream_redirect_refused");
  assert.equal(other.requests.length, 0);
  // Five redirects are followed, the sixth is not.
  for (let hop = 0; hop < 6; hop++)
    up.redirects.set(`/h${hop}`, { status: 307, location: `/h${hop + 1}` });
  up.answers.set("/h6", (_req, res) => res.end("far"));
  server.url = `${up.origin}/h1`;
  const five = await post(initialize);
  assert.equal(five.status, 200);
  assert.equal(await five.text(), "far");
  server.url = `${up.origin}/h0`;
  const six = await post(initialize);
  assert.equal(six.status, 502);
  assert.equal(six.headers.get("location"), null);
  assert.equal(await errorOf(six), "upstream_redirect_refused");
  assert.deepEqual(warnings, [
    `AgentPier's MCP proxy refused a request for server ${serverId} (upstream_redirect_refused).`,
  ]);
});

test("missing record answers 502", async (t) => {
  const { f, up, refs, state, post } = await vaultProxy(t);
  f.tokens.remove(refs[1]);
  const res = await post(initialize);
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error.code, "agentpier_header_missing");
  assert.equal(
    body.error.message,
    "A header of this MCP server is no longer in the key vault. Enter the header again in AgentPier.",
  );
  assert.equal(up.requests.length, 0);
  // The store already knows: the same answer without asking the vault.
  state.target = async () => "missing";
  const again = await post(initialize);
  assert.equal(again.status, 502);
  assert.equal(await errorOf(again), "agentpier_header_missing");
});

test("vault failures map to answers", async (t) => {
  const own = forwarderLimits.kinds[MCP_HEADER_KIND];
  const limits = {
    ...forwarderLimits,
    kinds: {
      ...forwarderLimits.kinds,
      [MCP_HEADER_KIND]: { ...own, maxRequests: 1, maxBodyBytes: 1024, headersMs: 300 },
    },
  };
  const { up, state, call, post } = await vaultProxy(t, { limits });
  // Too large for the vault, and too large for the proxy itself.
  const large = await post({ jsonrpc: "2.0", id: 1, method: "x".repeat(2000) });
  assert.equal(large.status, 413);
  const largeBody = await large.json();
  assert.equal(largeBody.error.code, "request_too_large");
  assert.equal(largeBody.error.message, "The request is too large for the key vault.");
  const huge = await call(`/mcp/${serverId}`, {
    method: "POST",
    body: Buffer.alloc(32 * 1024 * 1024 + 1, 32),
  });
  assert.equal(huge.status, 413);
  assert.equal(await errorOf(huge), "request_too_large");
  // No head in time.
  up.answers.set("/mcp", () => {});
  const slow = await post(initialize);
  assert.equal(slow.status, 504);
  const slowBody = await slow.json();
  assert.equal(slowBody.error.code, "upstream_timeout");
  assert.equal(slowBody.error.message, "The MCP server did not answer in time.");
  up.answers.delete("/mcp");
  // Busy: one event stream holds the only forward the scaled vault allows.
  const abort = new AbortController();
  t.after(() => abort.abort());
  const held = await call(`/mcp/${serverId}`, {
    headers: { accept: "text/event-stream" },
    signal: abort.signal,
  });
  assert.equal(held.status, 200);
  const busy = await post(initialize);
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "2");
  const busyBody = await busy.json();
  assert.equal(busyBody.error.code, "agentpier_vault_busy");
  assert.equal(busyBody.error.message, "The key vault is busy; retry shortly.");
  abort.abort();
  // A stopped forwarder, and no vault at all.
  const target = await state.target();
  state.target = async () => ({ ...target, socket: `${target.socket}.gone` });
  const gone = await post(initialize);
  assert.equal(gone.status, 502);
  const goneBody = await gone.json();
  assert.equal(goneBody.error.code, "agentpier_vault_unreachable");
  assert.equal(goneBody.error.message, "The key vault is not reachable.");
  state.target = async () => "no-vault";
  const none = await post(initialize);
  assert.equal(none.status, 502);
  assert.equal(await errorOf(none), "agentpier_vault_unreachable");
});

test("WWW-Authenticate and Set-Cookie never reach the client", async (t) => {
  const { up, post } = await vaultProxy(t);
  up.answers.set("/mcp", (_req, res) => {
    res.writeHead(401, {
      "www-authenticate": 'Bearer realm="docs"',
      "set-cookie": "server=cookie-words",
      "content-type": "application/json",
    });
    res.end("{}");
  });
  const res = await post(initialize);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("www-authenticate"), null);
  assert.equal(res.headers.get("set-cookie"), null);
  await res.text();
  // No replay: a header server has no login to renew.
  assert.equal(up.requests.length, 1);
});

test("refusals log the server id and code only", async (t) => {
  const { f, refs, state, post, warnings } = await vaultProxy(t);
  f.tokens.remove(refs[0]);
  for (let i = 0; i < 2; i++) assert.equal((await post(initialize)).status, 502);
  state.target = async () => "no-vault";
  assert.equal((await post(initialize)).status, 502);
  assert.deepEqual(warnings, [
    `AgentPier's MCP proxy refused a request for server ${serverId} (agentpier_header_missing).`,
    `AgentPier's MCP proxy refused a request for server ${serverId} (agentpier_vault_unreachable).`,
  ]);
  const logged = warnings.join("\n");
  for (const word of [...values, ...names])
    assert.equal(logged.includes(word), false, word);
});

test("a client's vault control headers never reach the vault", async (t) => {
  const { up, refs, post } = await vaultProxy(t);
  const res = await post(initialize, {
    headers: { "agentpier-vault-token": refs[0], "agentpier-vault-error": "busy" },
  });
  assert.equal(res.status, 200);
  await res.text();
  assert.deepEqual(seenValues(up.requests[0]), values);
  // What vaultUpstream hands the socket: its own refs only, no failure header.
  const sent = [];
  const request = (options, onResponse) => {
    sent.push(options.headers);
    const req = new EventEmitter();
    req.end = () => onResponse({ statusCode: 204, headers: {}, resume() {}, on() {} });
    return req;
  };
  const origin = "http://127.0.0.1:9";
  await vaultUpstream({ socket: "/nowhere", refs: ["a", "b"], origin, request })(
    `${origin}/mcp`,
    {
      method: "GET",
      headers: { "agentpier-vault-token": "c", "AgentPier-Vault-Error": "busy" },
    },
  );
  const names = Object.keys(sent[0]).map((name) => name.toLowerCase());
  assert.equal(names.filter((name) => name === "agentpier-vault-token").length, 1);
  assert.equal(names.includes("agentpier-vault-error"), false);
  assert.equal(sent[0]["AgentPier-Vault-Token"], "a,b");
});

test("a vault that refuses the access key is named, not the MCP server", async (t) => {
  // The forwarder knows the digest of another key than the one the proxy sends.
  const other = accessDigest(randomBytes(32).toString("base64url"));
  const { post } = await vaultProxy(t, { digest: other });
  const refused = await post(initialize);
  assert.equal(refused.status, 503);
  const body = await refused.json();
  assert.equal(body.error.code, "agentpier_vault_access_denied");
  assert.match(body.error.message, /refuses the access key/);
});
