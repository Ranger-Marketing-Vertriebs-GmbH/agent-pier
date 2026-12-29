import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { ProviderCatalog } from "../../server/features/providers/provider-catalog.js";
import { prepareProviderLaunch } from "../../server/features/providers/provider-launch.js";
import { validateEndpoint } from "../../server/features/providers/endpoint-config.js";
import codexDefinition from "../../server/features/clis/codex/definition.js";
import {
  GOLDEN_CASES,
  GOLDEN_KEY,
  goldenFile,
  runGoldenCase,
  vendorAccount,
} from "../helpers/provider-launch-golden.js";

const KEY = "upstream-secret-key-0001";
const TOKEN = "door-access-token-0001";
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
      },
    ],
    lastTest: null,
    ...extra,
  });

const tempRoot = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-door-launch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};

function launch(t, tool, provider, { door, block, launchExtra = {} } = {}) {
  const root = tempRoot(t);
  const result = prepareProviderLaunch(
    { kind: "managed", tool, provider },
    { apiKey: KEY },
    {
      command: `/opt/${tool}`,
      args: [],
      env: { PATH: "/bin", HOME: root },
      ...launchExtra,
    },
    {
      root,
      catalog,
      cliVersion: "2.1.340",
      endpoint: block,
      connectionName: block ? "GPU" : undefined,
      door,
    },
  );
  return { result, root };
}

const filesUnder = (root) =>
  fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");

const codexConfig = (result) =>
  parseToml(fs.readFileSync(path.join(result.env.CODEX_HOME, "config.toml"), "utf8"));
const openCodeConfig = (result) =>
  JSON.parse(
    fs.readFileSync(
      path.join(result.env.XDG_CONFIG_HOME, "opencode/opencode.json"),
      "utf8",
    ),
  );

const OPENROUTER = { id: "openrouter", modelId: "anthropic/claude-sonnet-4.6" };
const ENDPOINT = { id: "endpoint", modelId: "qwen3" };

test("Claude on OpenRouter gets the door URL and the token, no key", (t) => {
  const { result, root } = launch(t, "claude", OPENROUTER, {
    door: { port: 4999, token: TOKEN, name: "c-or1" },
  });
  assert.equal(
    result.env.ANTHROPIC_BASE_URL,
    "http://127.0.0.1:4999/model/c-or1/main/api",
  );
  assert.equal(result.env.ANTHROPIC_AUTH_TOKEN, TOKEN);
  assert.equal(result.env.ANTHROPIC_API_KEY, "");
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.ok(!filesUnder(root).includes(KEY));
  assert.deepEqual(result.openPorts, [4999]);
  assert.equal(result.env.NO_PROXY, "127.0.0.1,localhost");
  assert.equal(result.env.no_proxy, "127.0.0.1,localhost");
});

test("the door port joins the ports a launch already opens, once", (t) => {
  const { result } = launch(t, "claude", OPENROUTER, {
    door: { port: 4999, token: TOKEN, name: "c-or1" },
    launchExtra: { openPorts: [5000, 4999] },
  });
  assert.deepEqual(result.openPorts, [5000, 4999]);
});

test("Codex on Z.ai: base_url through the door, ZAI_API_KEY is the token", (t) => {
  const { result, root } = launch(
    t,
    "codex",
    { id: "zai", modelId: "glm-5.3", responsesAccess: true },
    { door: { port: 4999, token: TOKEN, name: "c-zai" } },
  );
  const config = codexConfig(result);
  const provider = config.model_providers[config.model_provider];
  assert.equal(provider.base_url, "http://127.0.0.1:4999/model/c-zai/main/api/v1");
  assert.equal(provider.env_key, "ZAI_API_KEY");
  assert.equal(result.env.ZAI_API_KEY, TOKEN);
  const argument = result.args.find((arg) => arg.startsWith("model_providers="));
  const fromArgs = parseToml(`v = ${argument.slice("model_providers=".length)}`).v;
  assert.equal(fromArgs.zai.base_url, provider.base_url);
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.ok(!filesUnder(root).includes(KEY));
  assert.deepEqual(result.openPorts, [4999]);
});

test("Codex endpoint with own header: no env_http_headers, env_key carries the token", (t) => {
  const { result, root } = launch(t, "codex", ENDPOINT, {
    block: endpoint({ authHeader: "X-Api-Key" }),
    door: { port: 4999, token: TOKEN, name: "c-ep" },
  });
  const provider = codexConfig(result).model_providers["agentpier-endpoint"];
  assert.equal(provider.base_url, "http://127.0.0.1:4999/model/c-ep/openai/v1");
  assert.equal(provider.env_http_headers, undefined);
  assert.equal(provider.env_key, "AGENTPIER_ENDPOINT_API_KEY");
  assert.equal(result.env.AGENTPIER_ENDPOINT_API_KEY, TOKEN);
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.ok(!filesUnder(root).includes(KEY));
});

test("OpenCode catalog gets options.baseURL through the door; file mode has none", (t) => {
  const vault = launch(t, "opencode", OPENROUTER, {
    door: { port: 4999, token: TOKEN, name: "c-or1" },
  }).result;
  const options = openCodeConfig(vault).providers.openrouter.settings;
  assert.equal(options.baseURL, "http://127.0.0.1:4999/model/c-or1/main/api/v1");
  assert.equal(options.apiKey, "{env:OPENROUTER_API_KEY}");
  assert.equal(vault.env.OPENROUTER_API_KEY, TOKEN);
  assert.equal(
    JSON.parse(vault.env.OPENCODE_CONFIG_CONTENT).providers.openrouter.settings.baseURL,
    options.baseURL,
  );
  const file = launch(t, "opencode", OPENROUTER).result;
  assert.equal(
    Object.hasOwn(openCodeConfig(file).providers.openrouter.settings, "baseURL"),
    false,
  );
  assert.equal(file.openPorts, undefined);
});

test("OpenCode endpoint with own header: no custom header branch", (t) => {
  for (const source of ["chatCompletions", "responses", "messages"]) {
    const { result, root } = launch(t, "opencode", ENDPOINT, {
      block: endpoint({ authHeader: "X-Api-Key", routing: { opencode: source } }),
      door: { port: 4999, token: TOKEN, name: "c-ep" },
    });
    const options = openCodeConfig(result).providers["agentpier-endpoint"].settings;
    assert.equal(options.headers, undefined, source);
    const keyOption = source === "messages" ? "authToken" : "apiKey";
    assert.equal(options[keyOption], "{env:AGENTPIER_ENDPOINT_API_KEY}", source);
    assert.equal(
      options.baseURL,
      source === "messages"
        ? "http://127.0.0.1:4999/model/c-ep/anthropic/v1"
        : "http://127.0.0.1:4999/model/c-ep/openai/v1",
    );
    assert.equal(result.env.AGENTPIER_ENDPOINT_API_KEY, TOKEN);
    assert.ok(!JSON.stringify(result).includes(KEY));
    assert.ok(!filesUnder(root).includes(KEY));
  }
});

test("Claude endpoint with own header: no ANTHROPIC_CUSTOM_HEADERS", (t) => {
  const { result } = launch(t, "claude", ENDPOINT, {
    block: endpoint({ authHeader: "X-Api-Key" }),
    door: { port: 4999, token: TOKEN, name: "c-ep" },
  });
  assert.equal(
    result.env.ANTHROPIC_BASE_URL,
    "http://127.0.0.1:4999/model/c-ep/anthropic",
  );
  assert.equal(result.env.ANTHROPIC_AUTH_TOKEN, TOKEN);
  assert.equal(result.env.ANTHROPIC_CUSTOM_HEADERS, undefined);
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test("an adapter route's upstream is the door with the token and no auth header", (t) => {
  for (const tool of ["claude", "codex"]) {
    const { result: launched } = launch(t, tool, ENDPOINT, {
      block: endpoint({
        authHeader: "X-Api-Key",
        routing: { [tool]: "adapter:chatCompletions" },
      }),
      door: { port: 4999, token: TOKEN, name: "c-ep" },
    });
    assert.equal(
      launched.adapter.upstream.baseUrl,
      "http://127.0.0.1:4999/model/c-ep/openai/v1",
    );
    assert.equal(launched.adapter.upstream.apiKey, TOKEN);
    assert.equal(launched.adapter.upstream.authHeader, null);
    assert.notEqual(launched.adapter.token, TOKEN);
    assert.ok(!JSON.stringify(launched).includes(KEY));
    assert.deepEqual(launched.openPorts, [4999]);
  }
});

test("file mode launches are byte-identical to the pre-change output", () => {
  for (const [tool, cases] of Object.entries(GOLDEN_CASES)) {
    for (const [name, make] of Object.entries(cases))
      assert.equal(
        runGoldenCase(tool, make(tool)),
        fs.readFileSync(goldenFile(tool, name), "utf8"),
        `${tool}-${name}`,
      );
    assert.equal(
      runGoldenCase(tool, { account: vendorAccount(tool) }),
      fs.readFileSync(goldenFile(tool, "vendor"), "utf8"),
      `${tool}-vendor`,
    );
  }
});

// Every http(s) URL a text names, parsed.
const urlsIn = (text) =>
  [...text.matchAll(/https?:\/\/[^\s"'\\<>]+/g)].flatMap(([raw]) =>
    URL.canParse(raw) ? [new URL(raw)] : [],
  );
// The upstreams of the golden cases: the endpoint's host and the catalog providers'.
const UPSTREAM_HOSTS = new Set(["llm.example", "openrouter.ai", "api.z.ai"]);

test("vault mode leaves vendor-key accounts byte-identical and never writes the key", () => {
  const door = { door: { port: 4999, token: TOKEN, name: "c-x" } };
  for (const [tool, cases] of Object.entries(GOLDEN_CASES)) {
    assert.equal(
      runGoldenCase(tool, { account: vendorAccount(tool) }, door),
      fs.readFileSync(goldenFile(tool, "vendor"), "utf8"),
      `${tool}-vendor`,
    );
    for (const [name, make] of Object.entries(cases)) {
      const text = runGoldenCase(tool, make(tool), door);
      assert.equal(text.includes(GOLDEN_KEY), false, `${tool}-${name}`);
      assert.equal(text.includes(TOKEN), true, `${tool}-${name}`);
      // The launch names the door, by its parsed parts, and no upstream any more (the
      // catalog's records still name the model list they were fetched from).
      const urls = urlsIn(text.replace(/"(source|contextSource)": "[^"]*"/g, ""));
      assert.ok(
        urls.some(
          (url) =>
            url.protocol === "http:" &&
            url.hostname === "127.0.0.1" &&
            url.port === "4999" &&
            url.pathname.startsWith("/model/c-x/"),
        ),
        `${tool}-${name}`,
      );
      assert.deepEqual(
        urls.filter((url) => UPSTREAM_HOSTS.has(url.hostname)).map(String),
        [],
        `${tool}-${name}`,
      );
    }
  }
});

test("codex minVersion is 0.180.0", () =>
  assert.equal(codexDefinition.minVersion, "0.180.0"));
