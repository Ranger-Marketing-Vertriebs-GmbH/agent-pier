import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ProviderCatalog } from "../../server/features/providers/provider-catalog.js";
import { prepareProviderLaunch } from "../../server/features/providers/provider-launch.js";
import { validateEndpoint } from "../../server/features/providers/endpoint-config.js";
import { runCodex } from "../helpers/codex-cli.js";

const codex = spawnSync("codex", ["--version"], { encoding: "utf8" });
const installed = codex.status === 0;

test(
  "the installed Codex CLI accepts the generated endpoint model catalog",
  { skip: installed ? false : "codex CLI is not installed" },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-codex-catalog-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    // Refuses every turn, so a Codex that accepted its configuration asks once and ends.
    const asked = [];
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      if (req.method === "POST")
        asked.push([req.url, JSON.parse(Buffer.concat(chunks).toString("utf8")).model]);
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "refused by the fixture" } }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const endpoint = validateEndpoint({
      preset: "custom",
      openaiBaseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      anthropicBaseUrl: null,
      protocols: { messages: false, responses: true, chatCompletions: false },
      authHeader: null,
      models: [
        {
          modelId: "fixture-model",
          label: "Fixture",
          contextTokens: 32768,
          outputTokens: null,
          source: "manual",
          contextEdited: true,
        },
      ],
      lastTest: null,
    });
    const launch = prepareProviderLaunch(
      {
        kind: "managed",
        tool: "codex",
        provider: { id: "endpoint", modelId: "fixture-model" },
      },
      null,
      { command: "codex", args: [], env: { PATH: process.env.PATH, HOME: root } },
      { root, catalog: new ProviderCatalog(), endpoint, connectionName: "Fixture" },
    );
    const result = await runCodex(
      t,
      ["exec", "--skip-git-repo-check", ...launch.args, "ping"],
      { cwd: root, env: launch.env },
    );
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(/model_catalog_json|unknown variant/i.test(output), false, output);
    // Neither an argument it rejects (2) nor the time limit (null) ends it like this.
    assert.equal(result.status, 1, output);
    assert.deepEqual(asked, [["/v1/responses", "fixture-model"]], output);
    // The curated plugin sync (git processes that outlived the test) never started.
    const plugins = path.join(launch.env.CODEX_HOME, ".tmp", "plugins");
    assert.equal(fs.existsSync(plugins), false, `${plugins} exists`);
  },
);
