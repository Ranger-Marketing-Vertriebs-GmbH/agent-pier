import test from "node:test";
import assert from "node:assert/strict";
import { forbiddenReached, importGraph } from "../helpers/import-graph.js";

test("the manual SSH helper reaches no store, grants, vault or enrollment module", () => {
  const graph = importGraph("server/ssh.mjs");
  assert.ok(graph.has("server/features/ssh/ssh-helper-file.js"));
  assert.ok(graph.has("server/features/ssh/ssh-client-args.js"));
  assert.deepEqual(forbiddenReached("server/ssh.mjs"), []);
});
