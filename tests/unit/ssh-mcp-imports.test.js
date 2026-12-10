import test from "node:test";
import assert from "node:assert/strict";
import { forbiddenReached, importGraph } from "../helpers/import-graph.js";

test("the walk follows static imports to repository files", () => {
  const graph = importGraph("server/features/ssh/ssh-management.js");
  for (const file of [
    "server/features/ssh/ssh-management.js",
    "server/features/ssh/ssh-access-store.js",
    "server/features/ssh/vault-client.js",
  ])
    assert.ok(graph.has(file), file);
});

test("the session's SSH MCP server reaches no store, grants, vault or enrollment module", () => {
  const graph = importGraph("server/features/ssh/ssh-mcp.js");
  assert.ok(graph.has("server/features/sftp/sftp-session-tools.js"));
  assert.ok(graph.has("server/features/sftp/sftp-client.js"));
  assert.deepEqual(forbiddenReached("server/features/ssh/ssh-mcp.js"), []);
});
