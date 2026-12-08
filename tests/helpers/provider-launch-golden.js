// Launch cases for the provider-launch golden fixtures (tests/fixtures/provider-launch-golden/).
// Each case runs prepareProviderLaunch in a fresh temp root and returns the launch result
// plus every file it wrote, with the root and the random adapter token normalised.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProviderCatalog } from "../../server/features/providers/provider-catalog.js";
import { prepareProviderLaunch } from "../../server/features/providers/provider-launch.js";
import { validateEndpoint } from "../../server/features/providers/endpoint-config.js";

export const GOLDEN_DIR = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  "../fixtures/provider-launch-golden",
);
export const GOLDEN_KEY = "golden-upstream-key-0001";
const catalog = new ProviderCatalog();

const endpoint = (extra = {}) =>
  validateEndpoint({
    preset: "custom",
    openaiBaseUrl: "https://llm.example/v1",
    anthropicBaseUrl: "https://llm.example",
    protocols: { messages: true, responses: true, chatCompletions: true },
    authHeader: null,
    models: [
      {
        modelId: "qwen3",
        label: "Qwen",
        contextTokens: 65536,
        outputTokens: 8192,
        source: "manual",
        contextEdited: true,
        images: true,
      },
    ],
    lastTest: null,
    ...extra,
  });

const catalogCase = (id) => (tool) => ({
  account: {
    kind: "managed",
    tool,
    provider: {
      id,
      modelId: id === "openrouter" ? "anthropic/claude-sonnet-4.6" : "glm-5.3",
      ...(tool === "codex" && id !== "openrouter" ? { responsesAccess: true } : {}),
    },
  },
});
const endpointCase = (extra) => (tool) => ({
  account: { kind: "managed", tool, provider: { id: "endpoint", modelId: "qwen3" } },
  endpoint: endpoint(extra),
  connectionName: "GPU",
});
const HEADER = { authHeader: "X-Api-Key" };

/** name -> (tool) -> { account, endpoint?, connectionName? }, per tool. */
export const GOLDEN_CASES = {
  claude: {
    openrouter: catalogCase("openrouter"),
    zai: catalogCase("zai"),
    endpoint: endpointCase(),
    "endpoint-header": endpointCase(HEADER),
    adapter: endpointCase({ routing: { claude: "adapter:chatCompletions" } }),
  },
  codex: {
    openrouter: catalogCase("openrouter"),
    zai: catalogCase("zai"),
    endpoint: endpointCase(),
    "endpoint-header": endpointCase(HEADER),
    adapter: endpointCase({ routing: { codex: "adapter:chatCompletions" } }),
  },
  opencode: {
    openrouter: catalogCase("openrouter"),
    zai: catalogCase("zai"),
    endpoint: endpointCase(),
    "endpoint-header": endpointCase(HEADER),
    "endpoint-messages-header": endpointCase({
      ...HEADER,
      routing: { opencode: "messages" },
    }),
    "endpoint-chat-header": endpointCase({
      ...HEADER,
      routing: { opencode: "chatCompletions" },
    }),
  },
};

/** A managed account on the CLI vendor's own key: never a provider launch. */
export const vendorAccount = (tool) => ({ kind: "managed", tool, provider: null });

function readTree(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(root, full)] = fs.readFileSync(full, "utf8");
    }
  };
  walk(root);
  return files;
}

/** Runs one case; `options` are extra prepareProviderLaunch options (e.g. `door`). */
export function runGoldenCase(tool, spec, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-launch-golden-"));
  try {
    const result = prepareProviderLaunch(
      spec.account,
      { apiKey: GOLDEN_KEY },
      {
        command: `/opt/${tool}`,
        args: ["--fixture-flag"],
        env: { PATH: "/bin", HOME: root, NO_PROXY: "corp.example" },
      },
      {
        root,
        catalog,
        cliVersion: "2.1.337",
        endpoint: spec.endpoint,
        connectionName: spec.connectionName,
        ...options,
      },
    );
    let text = JSON.stringify({ result, files: readTree(root) }, null, 2);
    text = text.split(root).join("<ROOT>");
    const token = result.adapter?.token;
    if (token) text = text.split(token).join("<ADAPTER_TOKEN>");
    return `${text}\n`;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export const goldenFile = (tool, name) => path.join(GOLDEN_DIR, `${tool}-${name}.json`);
