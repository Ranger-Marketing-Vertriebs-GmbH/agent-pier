import test from "node:test";
import assert from "node:assert/strict";
import {
  durableRefusal,
  registerToolGuard,
} from "../../server/features/assistants/team-plugin/tool-guard.js";

// OpenClaw 2026.11.10's durable exec outlives a Gateway stop, the shell level Off
// and the agent's deletion; the tool guard refuses it before the command runs.
function guard() {
  const hooks = [];
  registerToolGuard({
    pluginConfig: { workspaces: "/w", url: "http://127.0.0.1:1", token: "t" },
    on: (name, fn, opts) => hooks.push({ name, fn, opts }),
  });
  const exec = hooks.filter(
    (h) =>
      h.name === "before_tool_call" &&
      h.opts?.matcher?.length === 1 &&
      h.opts.matcher[0] === "exec",
  );
  assert.equal(exec.length, 1, "one hook only for exec");
  assert.equal(exec[0].opts.priority, 1000);
  return (event) => exec[0].fn({ toolName: "exec", ...event }, { agentId: "ap-a1" });
}

test("a durable exec call is refused with a message the model can act on", () => {
  const run = guard();
  for (const durable of [true, "true", 1, "yes", {}])
    assert.deepEqual(
      run({ params: { command: "sleep 60", background: true, durable } }),
      { block: true, blockReason: durableRefusal },
      String(durable),
    );
  assert.match(durableRefusal, /without durable/);
  assert.match(durableRefusal, /background: true or yieldMs/);
});

test("exec without durable, or with durable false, passes", () => {
  const run = guard();
  for (const params of [
    { command: "ls" },
    { command: "sleep 60", background: true },
    { command: "sleep 60", background: true, durable: false },
    { command: "sleep 60", yieldMs: 1000, durable: null },
  ])
    assert.equal(run({ params }), undefined, JSON.stringify(params));
  assert.equal(run({}), undefined);
  // A Code Mode cell runs no command itself; its nested exec calls are checked.
  assert.equal(
    run({ toolKind: "code_mode_exec", params: { code: "x", durable: true } }),
    undefined,
  );
});
