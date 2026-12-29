import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  modelRef,
  writeProviderConfig,
} from "../../server/features/clis/opencode/config-format.js";
import { catalogLaunch } from "../../server/features/clis/opencode/provider.js";

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function catalog(dir) {
  const env = { XDG_CONFIG_HOME: dir };
  return catalogLaunch(
    { env },
    {
      description: { auth: { keyEnv: "KEY" }, endpoints: {} },
      selection: { id: "openrouter" },
      model: { modelId: "v/m", label: "M", contextTokens: 1000, outputTokens: 100 },
      metadata: {},
      env,
    },
  );
}
const file = (dir) => path.join(dir, "opencode/opencode.json");
function seed(dir, content) {
  fs.mkdirSync(path.dirname(file(dir)), { recursive: true });
  fs.writeFileSync(file(dir), content);
}
const written = (dir) => JSON.parse(fs.readFileSync(file(dir), "utf8"));

const provider = {
  settings: { apiKey: "{env:KEY}" },
  models: { "v/m": { name: "M", limit: { context: 1000, output: 100 } } },
};

test("modelRef splits a provider model at the first slash, with its variant", () => {
  assert.deepEqual(modelRef("openrouter/anthropic/claude"), {
    providerID: "openrouter",
    model: "anthropic/claude",
  });
  assert.deepEqual(modelRef("a/b#high"), {
    providerID: "a",
    model: "b",
    variant: "high",
  });
  assert.equal(modelRef("gpt"), "gpt");
});

test("a new file gets the OpenCode 2 format", (t) => {
  const dir = home(t);
  const result = catalog(dir);
  const config = {
    $schema: "https://opencode.ai/config.json",
    model: { providerID: "openrouter", model: "v/m" },
    providers: { openrouter: provider },
  };
  assert.deepEqual(written(dir), config);
  assert.deepEqual(JSON.parse(result.env.OPENCODE_CONFIG_CONTENT), config);
});

test("an OpenCode 1 file gains the provider and keeps its other entries", (t) => {
  const dir = home(t);
  const own = { npm: "x", options: { apiKey: "own" } };
  const mcp = { docs: { type: "remote", url: "https://e.test", enabled: false } };
  seed(
    dir,
    JSON.stringify({
      model: "own/model",
      theme: "keep",
      provider: { own, openrouter: { options: { apiKey: "old" } } },
      mcp,
    }),
  );
  catalog(dir);
  assert.deepEqual(written(dir), {
    $schema: "https://opencode.ai/config.json",
    model: { providerID: "openrouter", model: "v/m" },
    theme: "keep",
    // Sections AgentPier does not write stay as they are.
    mcp,
    provider: { own },
    providers: { openrouter: provider },
  });
});

test("a file holding both formats is not refused: the written provider wins", (t) => {
  const dir = home(t);
  seed(
    dir,
    JSON.stringify({
      provider: { openrouter: { options: { apiKey: "old" } } },
      providers: { other: { name: "Other" }, openrouter: { name: "stale" } },
    }),
  );
  catalog(dir);
  const config = written(dir);
  assert.equal("provider" in config, false);
  assert.deepEqual(config.providers, {
    other: { name: "Other" },
    openrouter: provider,
  });
});

test("a file that is not JSON is refused and left alone", (t) => {
  const dir = home(t);
  seed(dir, "{ not json");
  assert.throws(() => catalog(dir), { status: 409 });
  assert.equal(fs.readFileSync(file(dir), "utf8"), "{ not json");
  assert.throws(() => writeProviderConfig(file(dir), { providers: {} }));
});
