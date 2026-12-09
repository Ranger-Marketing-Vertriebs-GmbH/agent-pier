import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_TELEGRAM_KIND,
  BRAVE_KIND,
  DEEPGRAM_KIND,
  MAX_FORWARD_REFS,
  MCP_HEADER_KIND,
  MIN_GITHUB_TOKEN_LENGTH,
  MIN_MODEL_KEY_LENGTH,
  MIN_SERVICE_KEY_LENGTH,
  MODEL_KEY_KIND,
  OAUTH_KIND,
  OAUTH_PLACEMENT,
  OAUTH_RECORD_VERSION,
  MIN_OAUTH_TOKEN_LENGTH,
  VAULT_ERRORS,
  VAULT_GENERATION_HEADER,
  VAULT_RENEW_HEADER,
  SERVICE_KEY_KINDS,
  basicToken,
  forwardRefs,
  forwarderSocketFor,
  oauthBinding,
  oauthLimits,
  oauthListed,
  oauthRecord,
  renewNumber,
  sameOAuthBinding,
  tokenEndpoint,
  sameBinding,
  tokenOrigin,
  tokenLimits,
  tokenPlacement,
  tokenRecord,
  validKind,
  validRef,
  validSecret,
} from "../../server/features/ssh/vault-token-wire.js";

test("forwarderSocketFor derives the socket beside the agent socket", () => {
  assert.equal(forwarderSocketFor("/run/v/501-a.sock"), "/run/v/501-a.http.sock");
  assert.equal(forwarderSocketFor("run/501-a.sock"), null);
  assert.equal(forwarderSocketFor("/run/v/501-a.socket"), null);
  assert.equal(forwarderSocketFor(`/${"x".repeat(96)}.sock`), null); // 107 bytes with .http.sock
});

test("tokenOrigin accepts https and loopback http origins only", () => {
  for (const ok of [
    "https://api.telegram.org",
    "https://plane.example.com:8443",
    "http://127.0.0.1:8080",
    "http://localhost:3000",
    "http://[::1]:9",
  ])
    assert.equal(tokenOrigin(ok), ok);
  for (const bad of [
    "https://api.telegram.org/",
    "https://user@example.com",
    "https://EXAMPLE.com",
    "https://example.com:443",
    "http://example.com",
    "http://127.0.0.2",
    "ftp://example.com",
    "https://example.com/x",
    "",
    null,
    `https://${"a".repeat(300)}.com`,
  ])
    assert.equal(tokenOrigin(bad), null);
});

test("tokenPlacement: header names and prefixes", () => {
  assert.deepEqual(
    tokenPlacement({ in: "header", name: "authorization", prefix: "Bearer ", extra: 1 }),
    { in: "header", name: "authorization", prefix: "Bearer " },
  );
  assert.deepEqual(tokenPlacement({ in: "header", name: "x-api-key", prefix: "" }), {
    in: "header",
    name: "x-api-key",
    prefix: "",
  });
  for (const name of [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
    "te",
    "trailer",
    "expect",
    "proxy-authorization",
    "accept-encoding",
    "keep-alive",
    "agentpier-vault-token",
    "agentpier-vault-error",
    "X-API-Key",
    "bad name",
    "",
    "a".repeat(65),
  ])
    assert.equal(tokenPlacement({ in: "header", name, prefix: "" }), null);
  assert.equal(
    tokenPlacement({ in: "header", name: "x-a", prefix: "p".repeat(33) }),
    null,
  );
  assert.equal(tokenPlacement({ in: "header", name: "x-a", prefix: "a\tb" }), null);
});

test("tokenPlacement: path prefixes", () => {
  assert.deepEqual(tokenPlacement({ in: "path", prefix: "bot" }), {
    in: "path",
    prefix: "bot",
  });
  assert.deepEqual(tokenPlacement({ in: "path", prefix: "" }), {
    in: "path",
    prefix: "",
  });
  for (const prefix of ["a/b", "a b", "~", "p".repeat(33), 5])
    assert.equal(tokenPlacement({ in: "path", prefix }), null);
  assert.equal(tokenPlacement({ in: "query", prefix: "" }), null);
});

test("validSecret follows the placement", () => {
  const header = { in: "header", name: "x-a", prefix: "" };
  const path = { in: "path", prefix: "bot" };
  assert.equal(validSecret(header, "a b"), true);
  assert.equal(validSecret(header, "x".repeat(16384)), true);
  for (const bad of ["", " a", "a ", "ä", "a\nb", "x".repeat(16385), 5])
    assert.equal(validSecret(header, bad), false);
  assert.equal(validSecret(path, "123:AA_b-c.d~e"), true);
  assert.equal(validSecret(path, "x".repeat(4096)), true);
  for (const bad of ["", "a/b", "a b", "a?b", "a%2F", "x".repeat(4097)])
    assert.equal(validSecret(path, bad), false);
});

test("a path token never becomes a dot segment", () => {
  const record = (prefix, secret) => ({
    ref: "0f8fad5b-d9cb-469f-a165-70867728950e",
    kind: "telegram-channel",
    origin: "https://api.telegram.org",
    placement: { in: "path", prefix },
    secret,
  });
  for (const [prefix, secret] of [
    ["", "."],
    ["", ".."],
    [".", "."],
  ]) {
    assert.equal(validSecret({ in: "path", prefix }, secret), false);
    assert.equal(tokenRecord(record(prefix, secret)), null);
  }
  assert.equal(validSecret({ in: "path", prefix: "bot" }, ".."), true);
  assert.notEqual(tokenRecord(record("bot", "..")), null);
});

test("validRef and validKind", () => {
  assert.equal(validRef("0f8fad5b-d9cb-469f-a165-70867728950e"), true);
  assert.equal(validRef("0F8FAD5B-D9CB-469F-A165-70867728950E"), false);
  assert.equal(validKind("telegram-channel"), true);
  for (const bad of ["Plane", "a_b", "", "k".repeat(33)])
    assert.equal(validKind(bad), false);
});

test("sameBinding compares origin and placement, not kind or secret", () => {
  const base = {
    ref: "0f8fad5b-d9cb-469f-a165-70867728950e",
    kind: "plane",
    origin: "https://a.example",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "one",
  };
  assert.equal(
    sameBinding(base, { ...base, kind: "speech", secret: "two", ref: "other" }),
    true,
  );
  assert.equal(sameBinding(base, { ...base, origin: "https://b.example" }), false);
  assert.equal(sameBinding(base, { ...base, origin: "https://a.example:8443" }), false);
  assert.equal(
    sameBinding(base, { ...base, placement: { ...base.placement, name: "x-other" } }),
    false,
  );
  assert.equal(
    sameBinding(base, { ...base, placement: { in: "path", prefix: "" } }),
    false,
  );
  assert.equal(sameBinding(base, { ...base, origin: "nope" }), false);
  assert.equal(tokenRecord({ ...base, extra: 1 }).extra, undefined);
});

test("basicToken reads the password of a Basic value", () => {
  const encode = (text) => Buffer.from(text).toString("base64");
  assert.equal(basicToken(encode("x-access-token:ghp_abc")), "ghp_abc");
  assert.equal(basicToken(encode("x-access-token:a:b")), "a:b");
  assert.equal(basicToken("not base64 !"), null);
  assert.equal(basicToken(encode("nocolon")), null);
  // An empty password would match every response.
  assert.equal(basicToken(encode("user:")), null);
  assert.equal(basicToken(""), null);
  assert.equal(basicToken(undefined), null);
});

test("a github record's Basic secret needs a token the server would take, of a few characters at least", () => {
  const encode = (text) => Buffer.from(text).toString("base64");
  const placement = { in: "header", name: "authorization", prefix: "Basic " };
  const record = (secret, kind = "github") => ({
    ref: "8d0bc0d6-3c3f-4f43-9f7f-5d2c4bd4b6a1",
    kind,
    origin: "https://github.com",
    placement,
    secret,
  });
  assert.equal(MIN_GITHUB_TOKEN_LENGTH, 4);
  for (const token of ["ghp_abc", "abcd", "a b c d", "x".repeat(1000)])
    assert.ok(tokenRecord(record(encode(`x-access-token:${token}`))), token.slice(0, 10));
  for (const token of ["", "a", "abc", " abcd", "abcd ", "ab\tcd", "ab\u007fcd"]) {
    const secret = encode(`x-access-token:${token}`);
    assert.equal(tokenRecord(record(secret)), null, JSON.stringify(token.slice(0, 10)));
    assert.equal(validSecret(placement, secret, "github"), false);
  }
  // No Basic value at all.
  assert.equal(tokenRecord(record("ghp_plain")), null);
  // Other kinds keep the plain rule.
  assert.ok(tokenRecord(record(encode("x-access-token:a"), "telegram")));
  assert.equal(validSecret(placement, encode("x-access-token:a")), true);
});

test("a model key shorter than 8 characters is outside the limits", () => {
  const placement = { in: "header", name: "authorization", prefix: "Bearer " };
  assert.equal(MODEL_KEY_KIND, "model-key");
  assert.equal(MIN_MODEL_KEY_LENGTH, 8);
  assert.equal(validSecret(placement, "sk-1234", MODEL_KEY_KIND), false);
  assert.equal(validSecret(placement, "sk-12345", MODEL_KEY_KIND), true);
  const record = (secret) => ({
    ref: "0f8fad5b-d9cb-469f-a165-70867728950e",
    kind: MODEL_KEY_KIND,
    origin: "https://api.example.test",
    placement,
    secret,
  });
  assert.equal(tokenRecord(record("sk-1234")), null);
  assert.ok(tokenRecord(record("sk-12345")));
  // Other kinds keep the plain rule.
  assert.equal(validSecret(placement, "sk-1234", "plane"), true);
});

test("the three service kinds need 8 characters", () => {
  assert.deepEqual(SERVICE_KEY_KINDS, [AGENT_TELEGRAM_KIND, DEEPGRAM_KIND, BRAVE_KIND]);
  assert.deepEqual(SERVICE_KEY_KINDS, ["agent-telegram", "deepgram", "brave"]);
  assert.ok(Object.isFrozen(SERVICE_KEY_KINDS));
  assert.equal(MIN_SERVICE_KEY_LENGTH, 8);
  const header = { in: "header", name: "x-subscription-token", prefix: "" };
  const path = { in: "path", prefix: "bot" };
  for (const kind of SERVICE_KEY_KINDS) {
    assert.equal(validSecret(header, "seven77", kind), false);
    assert.equal(validSecret(header, "eight888", kind), true);
  }
  assert.equal(validSecret(path, "1:short", AGENT_TELEGRAM_KIND), false);
  assert.equal(validSecret(header, "seven77", "speech"), true);
});

test("an mcp-header record is a header without a prefix", () => {
  assert.equal(MCP_HEADER_KIND, "mcp-header");
  assert.equal(tokenLimits.maxTokens, 2000);
  const base = {
    ref: "11111111-2222-4333-8444-555555555555",
    kind: MCP_HEADER_KIND,
    origin: "https://mcp.example.test",
    secret: "x",
  };
  assert.deepEqual(
    tokenRecord({ ...base, placement: { in: "header", name: "x-alpha", prefix: "" } }),
    { ...base, placement: { in: "header", name: "x-alpha", prefix: "" } },
  );
  for (const placement of [
    { in: "path", prefix: "" },
    { in: "header", name: "authorization", prefix: "Bearer " },
  ])
    assert.equal(tokenRecord({ ...base, placement }), null);
  // Other kinds keep their placements.
  assert.ok(
    tokenRecord({ ...base, kind: "plane", placement: { in: "path", prefix: "" } }),
  );
});

test("forwardRefs reads one to sixteen distinct refs", () => {
  const refs = Array.from(
    { length: 17 },
    (_, i) => `11111111-2222-4333-8444-${String(i).padStart(12, "0")}`,
  );
  const [a, b] = refs;
  assert.equal(MAX_FORWARD_REFS, 16);
  assert.deepEqual(forwardRefs(a), [a]);
  assert.deepEqual(forwardRefs(`${a},${b}`), [a, b]);
  assert.deepEqual(forwardRefs(refs.slice(0, 16).join(",")), refs.slice(0, 16));
  for (const bad of [
    refs.join(","),
    `${a},${a}`,
    `${a},,${b}`,
    `${a},`,
    `,${a}`,
    `${a}, ${b}`,
    ` ${a}`,
    `${a},not-a-ref`,
    "a,b",
    "",
    null,
    undefined,
    42,
  ])
    assert.equal(forwardRefs(bad), null, String(bad));
});

const oauthFull = {
  ref: "11111111-2222-4333-8444-555555555555",
  kind: OAUTH_KIND,
  origin: "https://mcp.example.test",
  placement: OAUTH_PLACEMENT,
  tokenEndpoint: "https://auth.example.test/oauth/token",
  clientId: "plain-client",
  resource: "https://mcp.example.test/mcp",
  scope: "read write",
  access: "plain-words-first-access",
  refresh: "plain-words-first-renewal",
  expiresAt: 1_800_000_000_000,
  generation: 1,
  state: "ok",
};

test("oauth names and limits", () => {
  assert.equal(OAUTH_KIND, "oauth");
  assert.equal(OAUTH_RECORD_VERSION, 2);
  assert.equal(VAULT_GENERATION_HEADER, "AgentPier-Vault-Generation");
  assert.equal(VAULT_RENEW_HEADER, "AgentPier-Vault-Renew");
  assert.equal(MIN_OAUTH_TOKEN_LENGTH, 8);
  assert.deepEqual(oauthLimits, {
    maxRefreshLength: 16384,
    maxClientIdLength: 512,
    maxUrlLength: 2048,
    maxScopeLength: 2048,
  });
  assert.equal(VAULT_ERRORS.relogin, 502);
  assert.equal(VAULT_ERRORS["refresh-failed"], 502);
  assert.equal(
    tokenPlacement({ in: "header", name: "agentpier-vault-renew", prefix: "" }),
    null,
  );
  assert.equal(
    tokenPlacement({ in: "header", name: "agentpier-vault-generation", prefix: "" }),
    null,
  );
});

test("an oauth record needs its whole binding and both tokens", () => {
  assert.deepEqual(oauthRecord(oauthFull).placement, {
    in: "header",
    name: "authorization",
    prefix: "Bearer ",
  });
  assert.deepEqual(oauthRecord(oauthFull), oauthFull);
  for (const drop of [
    "origin",
    "tokenEndpoint",
    "clientId",
    "access",
    "refresh",
    "expiresAt",
    "generation",
    "state",
  ])
    assert.equal(oauthRecord({ ...oauthFull, [drop]: undefined }), null, drop);
  const { resource: _r, scope: _s, ...bare } = oauthFull;
  assert.deepEqual(oauthRecord(bare), bare);
  assert.equal(oauthRecord({ ...oauthFull, state: "relogin" }).state, "relogin");
  assert.equal(oauthRecord({ ...oauthFull, state: "other" }), null);
  assert.equal(oauthRecord({ ...oauthFull, generation: 0 }), null);
  assert.equal(oauthRecord({ ...oauthFull, generation: 1.5 }), null);
  assert.equal(oauthRecord({ ...oauthFull, access: "short" }), null);
  assert.equal(oauthRecord({ ...oauthFull, refresh: "short" }), null);
  assert.equal(oauthRecord({ ...oauthFull, refresh: "plain\nwords-renewal" }), null);
  assert.equal(oauthRecord({ ...oauthFull, expiresAt: 0 }), null);
  assert.equal(oauthRecord({ ...oauthFull, expiresAt: 1.5 }), null);
  assert.equal(oauthRecord({ ...oauthFull, clientSecret: "x" }).clientSecret, undefined);
  assert.equal(
    oauthRecord({ ...oauthFull, placement: { in: "header", name: "x", prefix: "" } })
      .placement.name,
    "authorization",
  );
  const v1 = {
    ref: oauthFull.ref,
    kind: "oauth",
    origin: oauthFull.origin,
    placement: OAUTH_PLACEMENT,
    secret: "plain-words-first-access",
  };
  assert.equal(tokenRecord(v1), null);
});

test("the token endpoint is https or loopback http, without credentials or fragment", () => {
  const good = [
    "https://auth.example.test/oauth/token",
    "https://auth.example.test:8443/t?x=1",
    "http://127.0.0.1:9000/token",
    "http://localhost/token",
  ];
  for (const value of good) assert.equal(tokenEndpoint(value), value);
  for (const bad of [
    "http://auth.example.test/token",
    "https://user:pass@auth.example.test/token",
    "https://auth.example.test/token#frag",
    "/relative",
    "ftp://auth.example.test/token",
    `https://auth.example.test/${"a".repeat(2048)}`,
    "",
    null,
    42,
  ])
    assert.equal(tokenEndpoint(bad), null, String(bad));
  assert.equal(
    oauthRecord({ ...oauthFull, tokenEndpoint: "http://auth.example.test/t" }),
    null,
  );
});

test("an endpoint or resource with whitespace or control characters is refused", () => {
  const { origin, tokenEndpoint: endpoint, clientId } = oauthFull;
  for (const bad of [
    "https://auth.example.test/\ttoken",
    " https://auth.example.test/token",
    "https://auth.example.test/token ",
    "https://auth.example.test/token\n",
    "https://auth.example.test/to\rken",
    "https://auth.example.test/to ken",
    "https://auth.example.test/to\u0000ken",
    "https://auth.example.test/to\u007fken",
  ]) {
    assert.equal(tokenEndpoint(bad), null, JSON.stringify(bad));
    assert.equal(
      oauthBinding({ origin, tokenEndpoint: endpoint, clientId, resource: bad }),
      null,
      JSON.stringify(bad),
    );
  }
});

test("a resource is https or loopback http, without credentials or fragment", () => {
  const { origin, tokenEndpoint: endpoint, clientId } = oauthFull;
  const withResource = (resource) =>
    oauthBinding({ origin, tokenEndpoint: endpoint, clientId, resource });
  for (const good of [
    "https://mcp.example.test/api",
    "http://127.0.0.1:9000/mcp",
    "http://localhost/mcp",
  ])
    assert.equal(withResource(good).resource, good);
  for (const bad of [
    "javascript:alert(1)",
    "ftp://mcp.example.test/api",
    "http://mcp.example.test/api",
    "https://user:pass@mcp.example.test/api",
    "https://user@mcp.example.test/api",
    "https://mcp.example.test/api#frag",
    "https://mcp.example.test/api#",
    "/relative",
    42,
  ])
    assert.equal(withResource(bad), null, String(bad));
});

test("the oauth validators refuse input that is not an object", () => {
  for (const bad of [undefined, null, "text", 42, true]) {
    assert.equal(oauthBinding(bad), null, String(bad));
    assert.equal(oauthListed(bad), null, String(bad));
    assert.equal(oauthRecord(bad), null, String(bad));
  }
});

test("expiresAt and generation must be safe integers", () => {
  const unsafe = Number.MAX_SAFE_INTEGER + 2;
  assert.equal(oauthRecord({ ...oauthFull, expiresAt: unsafe }), null);
  assert.equal(oauthRecord({ ...oauthFull, generation: unsafe }), null);
  assert.equal(oauthListed({ ...oauthFull, expiresAt: unsafe }), null);
  assert.equal(oauthListed({ ...oauthFull, generation: unsafe }), null);
  assert.equal(oauthRecord({ ...oauthFull, expiresAt: Number.POSITIVE_INFINITY }), null);
  assert.equal(oauthRecord({ ...oauthFull, generation: Number.NaN }), null);
});

test("oauthBinding validates and leaves absent members out", () => {
  const { origin, tokenEndpoint: endpoint, clientId } = oauthFull;
  assert.deepEqual(oauthBinding({ origin, tokenEndpoint: endpoint, clientId }), {
    origin,
    tokenEndpoint: endpoint,
    clientId,
  });
  assert.equal(oauthBinding({ origin, tokenEndpoint: endpoint, clientId: "" }), null);
  assert.equal(
    oauthBinding({ origin, tokenEndpoint: endpoint, clientId: "a".repeat(513) }),
    null,
  );
  assert.equal(
    oauthBinding({ origin, tokenEndpoint: endpoint, clientId, resource: "nope" }),
    null,
  );
  assert.equal(
    oauthBinding({ origin, tokenEndpoint: endpoint, clientId, scope: "bad\u0001" }),
    null,
  );
  assert.equal(oauthBinding(null), null);
});

test("the binding compares origin, endpoint, client, resource and scope", () => {
  const a = oauthBinding(oauthFull);
  assert.equal(sameOAuthBinding(a, { ...a }), true);
  for (const change of [
    { origin: "https://other.example.test" },
    { tokenEndpoint: "https://auth.example.test/other" },
    { clientId: "other-client" },
    { resource: "https://mcp.example.test/other" },
    { scope: "read" },
  ])
    assert.equal(sameOAuthBinding(a, { ...a, ...change }), false);
  const { resource: _r, ...noResource } = a;
  assert.equal(sameOAuthBinding(a, noResource), false);
  assert.equal(sameOAuthBinding(noResource, { ...noResource, resource: "" }), false);
  assert.equal(sameOAuthBinding(null, a), false);
});

test("the list form carries no token", () => {
  const listed = oauthListed(oauthFull);
  assert.deepEqual(
    Object.keys(listed).filter((k) => ["access", "refresh"].includes(k)),
    [],
  );
  assert.equal(listed.generation, 1);
  assert.equal(listed.state, "ok");
  assert.equal(oauthListed({ ...oauthFull, state: "x" }), null);
});

test("a renew number is a positive integer", () => {
  assert.equal(renewNumber("3"), 3);
  assert.equal(renewNumber("1234567890123456"), 1234567890123456);
  assert.equal(renewNumber("9007199254740991"), Number.MAX_SAFE_INTEGER);
  for (const bad of ["9007199254740992", "9999999999999999"])
    assert.equal(renewNumber(bad), null, bad);
  for (const bad of ["0", "03", "-1", "1.5", "", "12345678901234567", " 3", null, 3])
    assert.equal(renewNumber(bad), null, String(bad));
});
