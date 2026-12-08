import test from "node:test";
import assert from "node:assert/strict";
import {
  accountSlots,
  connectionSlots,
  credentialName,
  doorUrl,
  parseCredentialName,
  slotForOrigin,
  slotOrigins,
  urlFileReason,
} from "../../server/features/providers/model-key-slots.js";
import { PROVIDERS } from "../../server/features/providers/provider-definitions.js";

const BEARER = { in: "header", name: "authorization", prefix: "Bearer " };

test("an OpenRouter connection has one main slot on openrouter.ai", () => {
  const [slot] = connectionSlots({ id: "x", providerId: "openrouter" });
  assert.equal(slot.slot, "main");
  assert.equal(new URL(slot.origin).hostname, "openrouter.ai");
  assert.deepEqual(slot.basePaths, ["/api", "/api/v1"]);
  assert.deepEqual(slot.placement, BEARER);
  assert.equal(slot.reachPath, "/api/v1/models");
});

test("Z.ai and the Coding Plan each cover their own OpenCode path", () => {
  const [zai] = connectionSlots({ id: "z", providerId: "zai" });
  assert.equal(zai.origin, "https://api.z.ai");
  assert.deepEqual(zai.basePaths, ["/api/anthropic", "/api/paas/v4", "/api/v1"]);
  assert.equal(zai.reachPath, "/api/paas/v4/models");
  const [plan] = connectionSlots({ id: "p", providerId: "zai-coding-plan" });
  assert.equal(plan.origin, "https://api.z.ai");
  assert.deepEqual(plan.basePaths, ["/api/anthropic", "/api/coding/paas/v4", "/api/v1"]);
  assert.equal(plan.reachPath, "/api/paas/v4/models");
});

test("catalog providers carry the OpenCode base URLs without sharing endpoints", () => {
  assert.equal(PROVIDERS.openrouter.endpoints.opencode, "https://openrouter.ai/api/v1");
  assert.equal(PROVIDERS.zai.endpoints.opencode, "https://api.z.ai/api/paas/v4");
  assert.equal(
    PROVIDERS["zai-coding-plan"].endpoints.opencode,
    "https://api.z.ai/api/coding/paas/v4",
  );
  assert.notEqual(PROVIDERS.zai.endpoints, PROVIDERS["zai-coding-plan"].endpoints);
  assert.equal(
    PROVIDERS.zai.endpoints.messages,
    PROVIDERS["zai-coding-plan"].endpoints.messages,
  );
});

test("an endpoint with its own header has both slots with that header", () => {
  const slots = connectionSlots({
    id: "e",
    providerId: "endpoint",
    endpoint: {
      openaiBaseUrl: "https://llm.example.test/v1",
      anthropicBaseUrl: "https://llm.example.test/anthropic",
      authHeader: "X-Api-Key",
    },
  });
  assert.deepEqual(
    slots.map((s) => s.slot),
    ["anthropic", "openai"],
  );
  const header = { in: "header", name: "x-api-key", prefix: "" };
  assert.deepEqual(slots[0].placement, header);
  assert.deepEqual(slots[1].placement, header);
  assert.deepEqual(slots[0].basePaths, ["/anthropic"]);
  assert.deepEqual(slots[1].basePaths, ["/v1"]);
  assert.equal(slots[0].reachPath, "/anthropic/v1/models");
  assert.equal(slots[1].reachPath, "/v1/models");
  assert.equal(urlFileReason(slots), null);
});

test("an endpoint without header uses Bearer; a bare origin has an empty base path", () => {
  const slots = connectionSlots({
    id: "e",
    providerId: "endpoint",
    endpoint: {
      openaiBaseUrl: "https://llm.example.test",
      anthropicBaseUrl: null,
      authHeader: null,
    },
  });
  assert.equal(slots.length, 1);
  assert.equal(slots[0].slot, "openai");
  assert.deepEqual(slots[0].placement, BEARER);
  assert.deepEqual(slots[0].basePaths, [""]);
  assert.equal(slots[0].reachPath, "/models");
});

test("an http endpoint, loopback included, is plain-http", () => {
  const slots = connectionSlots({
    id: "l",
    providerId: "endpoint",
    endpoint: {
      openaiBaseUrl: "http://127.0.0.1:11434/v1",
      anthropicBaseUrl: null,
      authHeader: null,
    },
  });
  assert.equal(urlFileReason(slots), "plain-http");
});

test("vendor-key and connection-backed accounts have no slots", () => {
  assert.deepEqual(accountSlots({ kind: "managed", tool: "claude" }), []);
  assert.deepEqual(
    accountSlots({
      kind: "managed",
      tool: "codex",
      provider: { id: "openrouter" },
      internal: { connectionId: "c1" },
    }),
    [],
  );
  assert.deepEqual(
    accountSlots({ kind: "imported", tool: "codex", provider: { id: "zai" } }),
    [],
  );
  assert.deepEqual(
    accountSlots({ kind: "managed", tool: "codex", provider: { id: "endpoint" } }),
    [],
  );
  assert.deepEqual(
    accountSlots({ kind: "managed", tool: "codex", provider: { id: "nope" } }),
    [],
  );
  assert.equal(
    accountSlots({ kind: "managed", tool: "codex", provider: { id: "zai" } }).length,
    1,
  );
});

test("slot origins are keyed by slot in sorted order and looked up by origin", () => {
  const slots = connectionSlots({
    id: "e",
    providerId: "endpoint",
    endpoint: {
      openaiBaseUrl: "https://b.example.test/v1",
      anthropicBaseUrl: "https://a.example.test",
      authHeader: null,
    },
  });
  const origins = slotOrigins(slots);
  assert.deepEqual(Object.keys(origins), ["anthropic", "openai"]);
  assert.deepEqual(origins, {
    anthropic: "https://a.example.test",
    openai: "https://b.example.test",
  });
  assert.equal(slotForOrigin(slots, "https://b.example.test"), "openai");
  assert.equal(slotForOrigin(slots, "https://c.example.test"), null);
});

test("credential names round-trip and refuse other shapes", () => {
  assert.deepEqual(parseCredentialName(credentialName("connection", "abc")), {
    type: "connection",
    id: "abc",
  });
  assert.deepEqual(parseCredentialName(credentialName("account", "A_1-z")), {
    type: "account",
    id: "A_1-z",
  });
  assert.equal(parseCredentialName("x-abc"), null);
  assert.equal(parseCredentialName("c-a/b"), null);
  assert.equal(parseCredentialName("c-"), null);
  assert.equal(parseCredentialName(`a-${"x".repeat(65)}`), null);
  assert.equal(parseCredentialName(null), null);
});

test("doorUrl", () => {
  assert.equal(
    doorUrl(4999, "c-x", "main", "/api/v1"),
    "http://127.0.0.1:4999/model/c-x/main/api/v1",
  );
  assert.equal(doorUrl(4999, "a-y", "openai"), "http://127.0.0.1:4999/model/a-y/openai");
});
