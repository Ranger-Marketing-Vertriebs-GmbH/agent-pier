import test from "node:test";
import assert from "node:assert/strict";
import {
  loginBinding,
  loginFileReason,
  loginRef,
  loginTokens,
  staleLoginRef,
} from "../../server/features/mcp-servers/mcp-login-rules.js";

const firstAccess = "plain-words-first-access";
const firstRenewal = "plain-words-first-renewal";
const ref = "11111111-2222-4333-8444-555555555555";
const now = 5_000_000;
const clientWords = "plain-words-client-words";

const full = () => ({
  serverId: "srv-1",
  name: "docs",
  url: "https://mcp.example.test/mcp",
  held: true,
  client: {
    info: { client_id: "agentpier-client" },
    redirectUrl: "http://127.0.0.1:4380/api/mcp-servers/oauth/callback",
    url: "https://mcp.example.test/mcp",
  },
  grant: {
    tokenEndpoint: "https://auth.example.test/token",
    resource: "https://mcp.example.test/mcp",
  },
  tokens: {
    access_token: firstAccess,
    refresh_token: firstRenewal,
    token_type: "Bearer",
    expires_in: 600,
    scope: "read write",
  },
  obtainedAt: 1_000_000,
});
/** `full()` with `changes` over its tokens. */
const withTokens = (changes) => {
  const record = full();
  Object.assign(record.tokens, changes);
  return record;
};
const tooShort = "short";

test("file reasons", () => {
  assert.equal(loginFileReason(full(), now), null);
  assert.equal(
    loginFileReason({ ...full(), url: "http://192.0.2.1/mcp" }, now),
    "insecure-url",
  );
  assert.equal(
    loginFileReason(
      { ...full(), grant: { tokenEndpoint: "http://192.0.2.1/token" } },
      now,
    ),
    "insecure-url",
  );
  assert.equal(loginFileReason({ ...full(), grant: undefined }, now), "endpoint-unknown");
  assert.equal(
    loginFileReason({ ...full(), grant: { tokenEndpoint: null } }, now),
    "endpoint-unknown",
  );
  const secretClient = full();
  secretClient.client.info.client_secret = clientWords;
  assert.equal(loginFileReason(secretClient, now), "confidential-client");
  const noRefresh = full();
  delete noRefresh.tokens.refresh_token;
  assert.equal(loginFileReason(noRefresh, now), "no-refresh");
  assert.equal(
    loginFileReason(withTokens({ access_token: tooShort }), now),
    "outside-limits",
  );
  const longClient = full();
  longClient.client.info.client_id = "c".repeat(600);
  assert.equal(loginFileReason(longClient, now), "outside-limits");
  // Loopback http passes the origin rule.
  const local = full();
  local.url = "http://127.0.0.1:9000/mcp";
  local.grant = { tokenEndpoint: "http://127.0.0.1:9000/token" };
  assert.equal(loginFileReason(local, now), null);
});

test("the binding and tokens of a login", () => {
  assert.deepEqual(loginBinding(full()), {
    origin: "https://mcp.example.test",
    tokenEndpoint: "https://auth.example.test/token",
    clientId: "agentpier-client",
    resource: "https://mcp.example.test/mcp",
    scope: "read write",
  });
  const plain = full();
  delete plain.grant.resource;
  delete plain.tokens.scope;
  assert.deepEqual(loginBinding(plain), {
    origin: "https://mcp.example.test",
    tokenEndpoint: "https://auth.example.test/token",
    clientId: "agentpier-client",
  });
  assert.equal(loginBinding({ ...full(), grant: undefined }), null);
  assert.equal(loginBinding({ ...full(), url: "not a url" }), null);
  assert.deepEqual(loginTokens(full(), now), {
    access: firstAccess,
    refresh: firstRenewal,
    expiresAt: 1_000_000 + 600_000,
  });
  const noLifetime = full();
  delete noLifetime.tokens.expires_in;
  assert.equal(loginTokens(noLifetime, now).expiresAt, now + 3_600_000);
  assert.equal(
    loginTokens(withTokens({ expires_in: null }), now).expiresAt,
    now + 3_600_000,
  );
  const noRefresh = full();
  delete noRefresh.tokens.refresh_token;
  assert.equal(loginTokens(noRefresh, now), null);
  assert.equal(loginTokens({ ...full(), tokens: undefined }, now), null);
});

test("the ref of a login in the vault", () => {
  assert.equal(loginRef(full()), null);
  assert.equal(loginRef({ ...full(), tokens: undefined, vault: { ref } }), ref);
  assert.equal(loginRef({ ...full(), vault: { ref: "not-a-ref" } }), null);
  assert.equal(loginRef(null), null);
  assert.equal(staleLoginRef({ ...full(), tokens: undefined, vault: { ref } }), null);
});

test("tokens win over a stale marker", () => {
  const both = { ...full(), vault: { ref } };
  assert.equal(loginRef(both), null);
  assert.equal(staleLoginRef(both), ref);
  assert.equal(loginFileReason(both, now), null);
  assert.equal(staleLoginRef(full()), null);
});
