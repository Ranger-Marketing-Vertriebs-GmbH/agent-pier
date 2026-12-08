import test from "node:test";
import assert from "node:assert/strict";
import { endpointCapability } from "../../server/features/assistants/assistant-provider-endpoint.js";

const connection = (fields) => ({
  hasSecret: false,
  endpoint: {
    protocols: { chatCompletions: true },
    openaiBaseUrl: "https://192.168.1.20/v1",
    models: [{ modelId: "local-model", label: "Local", contextTokens: 32000 }],
  },
  ...fields,
});

test("a keyless endpoint on a private address is offered to agents", () => {
  const capability = endpointCapability(connection({}));
  assert.equal(capability.available, true);
  assert.deepEqual(
    capability.models.map((model) => model.modelId),
    ["local-model"],
  );
});

test("a private-address endpoint whose key this instance cannot use is not offered keyless", () => {
  // A key-vault marker outside vault mode: the view shows no key and no launch.
  const capability = endpointCapability(connection({ launchable: false }));
  assert.equal(capability.available, false);
  assert.equal(capability.reason, "credentialsRequired");
});
