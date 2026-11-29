import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  registerToolGuard,
  writeRefusals,
} from "../../server/features/assistants/team-plugin/tool-guard.js";

// The plugin's write guard against a bridge that answers every write with `answer`;
// returns the block reason of a write, or undefined when it may go ahead.
async function guarded(t, answer) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const hooks = [];
  registerToolGuard({
    pluginConfig: {
      workspaces: "/w",
      url: `http://127.0.0.1:${server.address().port}`,
      token: "t",
    },
    on: (name, fn, opts) => hooks.push({ name, fn, opts }),
  });
  const write = hooks.find(
    (h) => h.name === "before_tool_call" && h.opts.matcher?.includes("write"),
  );
  const result = await write.fn(
    { toolName: "write", params: { path: "MEMORY.md" } },
    { agentId: "ap-a1", sessionKey: "k" },
  );
  return result?.blockReason;
}

test("a write refused in a restricted user's chat names her messages, not the owner's", async (t) => {
  assert.equal(await guarded(t, { allow: false, reason: "user" }), writeRefusals.user);
  assert.doesNotMatch(writeRefusals.user, /owner/i);
});

test("any other refused write keeps the owner's text, and an allowed one passes", async (t) => {
  assert.equal(await guarded(t, { allow: false }), writeRefusals.owner);
  assert.equal(await guarded(t, { allow: false, reason: "other" }), writeRefusals.owner);
  assert.equal(await guarded(t, { allow: true }), undefined);
});
