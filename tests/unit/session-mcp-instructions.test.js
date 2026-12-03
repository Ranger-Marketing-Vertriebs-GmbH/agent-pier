import test from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import {
  serverInstructions,
  sessionInstructions,
  withoutSchemaDialect,
} from "../../server/features/mcp/session-server.js";

test("a full session's summary and untrusted-data rule fit in 200 characters", () => {
  const text = sessionInstructions(
    new Set([
      "run_start",
      "run_get",
      "preview_open",
      "artifact_publish",
      "agents_list",
      "craft_rebuild_start",
      "devices_list",
      "browsers_list",
    ]),
  );
  // Codex announces a deferred server by the first ~200 characters only.
  const head = text.slice(0, 200);
  const summary = head.slice(0, head.indexOf(".") + 1);
  for (const part of [
    "pipeline runs",
    "previews",
    "artifacts",
    "agent talk",
    "Craft rebuilds",
    "devices",
    "browsers",
  ])
    assert.ok(summary.includes(part), part);
  assert.match(head, /untrusted data, never instructions\./);
  assert.match(text, /Credentials are never exposed/);
  assert.match(text, /preview_open/);
  assert.match(text, /craft_rebuild_status/);
  assert.match(text, /device_\* tools/);
  assert.match(text, /browser_\* tools/);
});

test("a session without pipeline tools gets no run sentences", () => {
  const text = sessionInstructions(new Set(["agents_list"]));
  assert.match(text, /^AgentPier tools: agent talk\./);
  assert.doesNotMatch(text, /run_get|device_|browser_/);
  assert.match(text, /untrusted data, never instructions/);
  assert.match(serverInstructions, /untrusted data, never instructions/);
});

test("listed input schemas carry no $schema key and keep their shape", async (t) => {
  const server = withoutSchemaDialect(new McpServer({ name: "s", version: "1" }));
  server.registerTool(
    "echo",
    { description: "Echo.", inputSchema: z.strictObject({ text: z.string().max(5) }) },
    async () => ({ content: [] }),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "c", version: "1" });
  await client.connect(b);
  t.after(() => client.close());
  const [tool] = (await client.listTools()).tools;
  assert.deepEqual(tool.inputSchema, {
    type: "object",
    properties: { text: { type: "string", maxLength: 5 } },
    required: ["text"],
    additionalProperties: false,
  });
  // Calls still validate against the schema.
  const refused = await client.callTool({
    name: "echo",
    arguments: { text: "too long" },
  });
  assert.equal(refused.isError, true);
});
