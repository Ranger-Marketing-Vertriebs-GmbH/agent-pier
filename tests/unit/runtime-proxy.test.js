import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { chatgptRoute } from "../../server/features/model-logins/chatgpt-proxy.js";
import { ChatGptAuth } from "../../server/features/model-logins/chatgpt-auth.js";
import { ChatGptVault } from "../../server/features/model-logins/chatgpt-vault.js";
import {
  fakeAccess,
  startFakeChatgptOAuth,
  startFakeCodex,
} from "../helpers/fake-chatgpt.js";

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-proxy-"));
  const issuer = await startFakeChatgptOAuth();
  const codex = await startFakeCodex();
  const vault = new ChatGptVault({
    dataDir,
    auth: new ChatGptAuth({ issuer: issuer.url }),
    schedule: false,
    warn: () => {},
  });
  const pair = issuer.issue();
  const profileId = vault.save({
    access: pair.access_token,
    refresh: pair.refresh_token,
    expires: Date.now() + 3600_000,
    accountId: "acct-fixture",
    email: "owner@example.invalid",
    residency: "eu",
  });
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  const allowed = new Set(["agent-a"]);
  const asked = [];
  proxy.route(
    "chatgpt",
    chatgptRoute({
      vault,
      upstream: codex.url,
      authorize: (agentId, _profileId, how) => {
        asked.push(how);
        return allowed.has(agentId);
      },
      warn: () => {},
    }),
  );
  const url = await proxy.start();
  t.after(async () => {
    await proxy.close();
    vault.close();
    await codex.close();
    await issuer.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const credential = proxy.credential(["chatgpt", "agent-a", profileId]);
  const call = (pathname, { token = credential, method = "POST", body, headers } = {}) =>
    fetch(`${url}${pathname}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        "content-type": "application/json",
        ...headers,
      },
      ...(method === "POST" && { body: JSON.stringify(body ?? { input: [] }) }),
    });
  return {
    dataDir,
    issuer,
    codex,
    vault,
    proxy,
    url,
    credential,
    call,
    profileId,
    allowed,
    asked,
  };
}

const userTurn = (text) => ({
  model: "gpt-5.4",
  stream: true,
  input: [{ role: "user", content: [{ type: "input_text", text }] }],
});

test("the proxy swaps its credential for the account's token and streams SSE through", async (t) => {
  const { call, codex, vault, profileId, credential } = await fixture(t);
  const response = await call("/chatgpt/codex/responses", {
    body: userTurn("hello"),
    headers: {
      "chatgpt-account-id": "spoofed",
      originator: "codex_cli_rs",
      "accept-encoding": "zstd",
    },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const text = await response.text();
  assert.match(text, /CODEX: hello/);
  const [request] = codex.requests;
  assert.equal(request.url, "/backend-api/codex/responses");
  assert.equal(
    request.headers.authorization,
    `Bearer ${vault.accessOf(profileId).access}`,
  );
  assert.equal(request.headers["chatgpt-account-id"], "acct-fixture");
  assert.equal(request.headers["x-openai-internal-codex-residency"], "eu");
  assert.equal(request.headers.originator, "codex_cli_rs");
  assert.notEqual(request.headers["accept-encoding"], "zstd");
  assert.ok(!JSON.stringify(request.headers).includes(credential));
  // The model catalog passes its query through.
  const models = await call("/chatgpt/codex/models?client_version=0.160.0", {
    method: "GET",
  });
  assert.equal(models.status, 200);
  assert.equal((await models.json()).models[0].slug, "gpt-5.4");
  assert.equal(codex.requests[1].url, "/backend-api/codex/models?client_version=0.160.0");
});

test("a 401 from the backend renews the token once and replays the request", async (t) => {
  const { call, codex, vault, profileId, issuer } = await fixture(t);
  const old = vault.accessOf(profileId).access;
  codex.reject.add(old);
  const response = await call("/chatgpt/codex/responses", { body: userTurn("again") });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /CODEX: again/);
  assert.equal(issuer.state.refreshes, 1);
  assert.equal(codex.requests.length, 2);
  assert.notEqual(codex.requests[1].headers.authorization, `Bearer ${old}`);
  assert.deepEqual(codex.requests[1].body, codex.requests[0].body);
  // Still rejected after the renewal: the 401 reaches the runtime, without the
  // backend's WWW-Authenticate.
  codex.reject.add(vault.accessOf(profileId).access);
  codex.reject.add(fakeAccess());
  const second = await call("/chatgpt/codex/responses", { body: userTurn("x") });
  assert.equal(second.headers.get("www-authenticate"), null);
});

test("credentials, scopes, browsers and signed-out logins are refused", async (t) => {
  const { call, proxy, profileId, codex, allowed, vault } = await fixture(t);
  assert.equal((await call("/chatgpt/codex/responses", { token: "nope" })).status, 401);
  assert.equal((await call("/chatgpt/codex/responses", { token: null })).status, 401);
  // The MAC's first character changed: always a different MAC, never the real one by
  // chance (a fixed "AA" ending matched about one key in a thousand).
  const genuine = proxy.credential(["chatgpt", "agent-a", profileId]);
  const macAt = genuine.lastIndexOf(".") + 1;
  const forged =
    genuine.slice(0, macAt) +
    (genuine[macAt] === "A" ? "B" : "A") +
    genuine.slice(macAt + 1);
  assert.notEqual(forged, genuine);
  assert.equal((await call("/chatgpt/codex/responses", { token: forged })).status, 401);
  const mcp = proxy.credential(["mcp", "server"]);
  assert.equal((await call("/chatgpt/codex/responses", { token: mcp })).status, 401);
  assert.equal(
    (await call("/chatgpt/codex/responses", { headers: { origin: "https://evil" } }))
      .status,
    403,
  );
  assert.equal((await call("/chatgpt/other")).status, 404);
  allowed.delete("agent-a");
  assert.equal((await call("/chatgpt/codex/responses")).status, 403);
  allowed.add("agent-a");
  vault.remove(profileId);
  const gone = await call("/chatgpt/codex/responses");
  assert.equal(gone.status, 401);
  assert.equal((await gone.json()).error.code, "agentpier_login_required");
  assert.equal(codex.requests.length, 0);
  // A rotated key revokes every credential handed out before.
  const before = proxy.credential(["chatgpt", "agent-a", profileId]);
  proxy.rotate();
  assert.equal(proxy.verify(`Bearer ${before}`), null);
});

test("a credential with any one MAC character changed is refused, whatever the key", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-proxy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  // Enough keys that a MAC ending in "AA" (one in about 1024) shows up as well.
  for (let round = 0; round < 3000; round += 1) {
    proxy.key = crypto.randomBytes(32).toString("hex");
    const genuine = proxy.credential(["chatgpt", "agent-a", "profile"]);
    assert.deepEqual(proxy.verify(`Bearer ${genuine}`), [
      "chatgpt",
      "agent-a",
      "profile",
    ]);
    const macAt = genuine.lastIndexOf(".") + 1;
    for (const at of [macAt, genuine.length - 2, genuine.length - 1]) {
      const changed = genuine[at] === "A" ? "B" : "A";
      const forged = genuine.slice(0, at) + changed + genuine.slice(at + 1);
      assert.equal(proxy.verify(`Bearer ${forged}`), null);
    }
  }
});

test("the proxy keeps its port and key across restarts and listens on loopback only", async (t) => {
  const { proxy, url, dataDir } = await fixture(t);
  const file = path.join(dataDir, "model-logins", "proxy.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(proxy.server.address().address, "127.0.0.1");
  const credential = proxy.credential(["chatgpt", "a", "b"]);
  await proxy.close();
  const again = new RuntimeProxy({ dataDir });
  t.after(() => again.close());
  assert.equal(await again.start(), url);
  assert.deepEqual(again.verify(`Bearer ${credential}`), ["chatgpt", "a", "b"]);
  // A slow stream is not cut off by a request timeout.
  assert.equal(again.server.requestTimeout, 0);
  assert.equal(again.server.headersTimeout, 30_000);
});

test("the Codex images endpoints pass through for image creation only", async (t) => {
  const { call, codex, vault, profileId, asked } = await fixture(t);
  const response = await call("/chatgpt/codex/images/generations", {
    body: { prompt: "a red square", model: "gpt-image-2", n: 1 },
    headers: { "x-codex-image-turn-id": "turn-1" },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(typeof body.data[0].b64_json, "string");
  const [request] = codex.requests;
  assert.equal(request.url, "/backend-api/codex/images/generations");
  assert.equal(
    request.headers.authorization,
    `Bearer ${vault.accessOf(profileId).access}`,
  );
  assert.equal(request.headers["chatgpt-account-id"], "acct-fixture");
  assert.equal(request.headers["x-codex-image-turn-id"], "turn-1");
  assert.equal((await call("/chatgpt/codex/images/edits", { body: {} })).status, 200);
  // The access rule hears which Codex route is asked for (proxy-access.js).
  assert.deepEqual(asked, [
    { images: true, route: "codex/images/generations" },
    { images: true, route: "codex/images/edits" },
  ]);
  // Only POST, and only these two paths.
  assert.equal(
    (await call("/chatgpt/codex/images/generations", { method: "GET" })).status,
    404,
  );
  assert.equal(
    (await call("/chatgpt/codex/images/variations", { body: {} })).status,
    404,
  );
  assert.equal(codex.requests.length, 2);
});

test("route(name, null) removes it", async (t) => {
  const { call, proxy } = await fixture(t);
  assert.equal(
    (await call("/chatgpt/codex/responses", { body: userTurn("x") })).status,
    200,
  );
  proxy.route("chatgpt", null);
  const gone = await call("/chatgpt/codex/responses", { body: userTurn("x") });
  assert.equal(gone.status, 404);
  assert.equal((await gone.json()).error.message, "Unknown route.");
});

test("moved reports a taken saved port", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-proxy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "model-logins", "proxy.json");
  const first = new RuntimeProxy({ dataDir, warn: () => {} });
  await first.start();
  assert.equal(first.moved, false);
  const saved = first.port;
  // The saved port stays taken by the first proxy while the second starts.
  const second = new RuntimeProxy({ dataDir, warn: () => {} });
  t.after(() => Promise.all([first.close(), second.close()]));
  await second.start();
  assert.equal(second.moved, true);
  assert.notEqual(second.port, saved);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).port, second.port);
  // A free saved port: the proxy stays where it was.
  await second.close();
  const third = new RuntimeProxy({ dataDir, warn: () => {} });
  t.after(() => third.close());
  await third.start();
  assert.equal(third.moved, false);
  assert.equal(third.port, second.port);
});

test("the proxy never listens on a port of the instance's own block", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-proxy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "model-logins", "proxy.json");
  // An assigned port inside the block is given up: the first two the OS hands out
  // count as the block here.
  const refused = [];
  const reserved = (port) => {
    if (refused.includes(port)) return true;
    if (refused.length < 2) return refused.push(port) > 0;
    return false;
  };
  const first = new RuntimeProxy({ dataDir, warn: () => {}, reserved });
  t.after(() => first.close());
  await first.start();
  assert.equal(refused.length, 2);
  assert.ok(!refused.includes(first.port));
  assert.equal(first.moved, false);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).port, first.port);
  // A saved port inside the block is given up too, and the new one is saved.
  const saved = first.port;
  await first.close();
  const second = new RuntimeProxy({
    dataDir,
    warn: () => {},
    reserved: (port) => port === saved,
  });
  t.after(() => second.close());
  await second.start();
  assert.notEqual(second.port, saved);
  assert.equal(second.moved, true);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).port, second.port);
});

test("a close during the listen leaves no listener behind", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-proxy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  const listening = proxy.start();
  await proxy.close();
  const url = await listening;
  assert.equal(proxy.server, null);
  await assert.rejects(fetch(`${url}/mcp/x`), TypeError);
  // A start after the close listens again.
  t.after(() => proxy.close());
  const again = await proxy.start();
  assert.equal((await fetch(`${again}/mcp/x`)).status, 404);
});

test("a start during a close listens only after the close", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-proxy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  t.after(() => proxy.close());
  const listening = proxy.start();
  let closed = false;
  const closing = proxy.close().then(() => (closed = true));
  const again = await proxy.start();
  assert.equal(closed, true);
  await listening;
  await closing;
  assert.equal(proxy.url, again);
  assert.equal((await fetch(`${again}/mcp/x`)).status, 404);
});
