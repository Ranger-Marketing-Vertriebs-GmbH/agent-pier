import test from "node:test";
import assert from "node:assert/strict";
import { vaultLaunchInputs } from "../../server/features/providers/vault-launch.js";
import { launchTarget } from "../../server/features/providers/launch-description.js";
import { validateEndpoint } from "../../server/features/providers/endpoint-config.js";

const KEY = "upstream-secret-key-0001";
const TOKEN = "door-access-token-0001";
const door = { port: 4999, token: TOKEN, name: "c-ep" };

const endpointRecord = (extra = {}) =>
  validateEndpoint({
    preset: "custom",
    openaiBaseUrl: "https://llm.example/v1/",
    anthropicBaseUrl: "https://llm.example",
    protocols: { messages: true, responses: true, chatCompletions: true },
    authHeader: "X-Api-Key",
    models: [{ modelId: "qwen3", label: "Qwen", contextTokens: 65536, source: "manual" }],
    lastTest: null,
    ...extra,
  });

test("a catalog description routes every set URL through the main slot", () => {
  const description = {
    ...launchTarget({ tool: "opencode", provider: { id: "zai" } }),
    selection: { id: "zai", modelId: "glm-5.3" },
    model: { modelId: "glm-5.3" },
  };
  const out = vaultLaunchInputs({ description, secret: { apiKey: KEY } }, door);
  assert.deepEqual(out.description.endpoints, {
    messages: "http://127.0.0.1:4999/model/c-ep/main/api/anthropic",
    responses: "http://127.0.0.1:4999/model/c-ep/main/api/v1",
    opencode: "http://127.0.0.1:4999/model/c-ep/main/api/paas/v4",
    chatCompletions: null,
  });
  assert.equal(out.description.auth.header, null);
  assert.equal(out.description.auth.keyEnv, "ZHIPU_API_KEY");
  assert.deepEqual(out.description.door, { port: 4999 });
  assert.deepEqual(out.description.selection, description.selection);
  assert.equal(out.description.model, description.model);
  assert.equal(out.endpoint, undefined);
  assert.deepEqual(out.secret, { apiKey: TOKEN });
  assert.ok(!JSON.stringify(out).includes(KEY));
});

test("an endpoint description and record route through the anthropic and openai slots", () => {
  const endpoint = endpointRecord();
  const description = launchTarget(
    { tool: "claude", provider: { id: "endpoint" } },
    endpoint,
  );
  const out = vaultLaunchInputs({ description, endpoint, secret: { apiKey: KEY } }, door);
  assert.deepEqual(out.description.endpoints, {
    messages: "http://127.0.0.1:4999/model/c-ep/anthropic",
    responses: "http://127.0.0.1:4999/model/c-ep/openai/v1",
    chatCompletions: "http://127.0.0.1:4999/model/c-ep/openai/v1",
  });
  assert.equal(out.description.auth.header, null);
  assert.deepEqual(out.description.route, description.route);
  assert.equal(out.endpoint.openaiBaseUrl, "http://127.0.0.1:4999/model/c-ep/openai/v1");
  assert.equal(
    out.endpoint.anthropicBaseUrl,
    "http://127.0.0.1:4999/model/c-ep/anthropic",
  );
  assert.equal(out.endpoint.authHeader, null);
  assert.deepEqual(out.endpoint.models, endpoint.models);
  assert.deepEqual(out.secret, { apiKey: TOKEN });
  // The inputs are left untouched.
  assert.equal(endpoint.authHeader, "X-Api-Key");
  assert.equal(description.auth.header, "X-Api-Key");
});

test("an endpoint without an Anthropic URL keeps it unset", () => {
  const endpoint = endpointRecord({
    anthropicBaseUrl: null,
    protocols: { messages: false, responses: true, chatCompletions: true },
  });
  const description = launchTarget(
    { tool: "codex", provider: { id: "endpoint" } },
    endpoint,
  );
  const out = vaultLaunchInputs({ description, endpoint }, door);
  assert.equal(out.description.endpoints.messages, null);
  assert.equal(out.endpoint.anthropicBaseUrl, null);
  assert.equal(out.endpoint.openaiBaseUrl, "http://127.0.0.1:4999/model/c-ep/openai/v1");
});
