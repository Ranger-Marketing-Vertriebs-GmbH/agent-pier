import test from "node:test";
import assert from "node:assert/strict";
import { importGraph } from "../helpers/import-graph.js";

// Modules that read the store, the session records, the capability digests, the vault
// or its enrollment; none of them may run inside a session (plan-rulings.md).
const FORBIDDEN = [
  "server/features/ssh/ssh-access-store.js",
  "server/features/ssh/ssh-sessions.js",
  "server/features/ssh/ssh-capability.js",
  "server/features/ssh/ssh-catalog.js",
  "server/features/ssh/key-backend.js",
  "server/features/ssh/key-backend-file.js",
  "server/features/ssh/key-backend-vault.js",
  "server/features/ssh/password-backend.js",
  "server/features/ssh/password-backend-vault.js",
  "server/features/ssh/vault-client.js",
  "server/features/ssh/vault-enrollment.js",
];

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
  assert.deepEqual(
    FORBIDDEN.filter((file) => graph.has(file)),
    [],
  );
});
