import test from "node:test";
import assert from "node:assert/strict";
import { serverMessages } from "../../server/lib/i18n/de.js";

const native = await import("../../server/features/pipelines/native-command.js").catch(
  () => ({}),
);
const events = await import("../../server/features/pipelines/native-events.js").catch(
  () => ({}),
);
const launch = {
  command: "/fixture/cli",
  args: ["--model", "pinned"],
  env: { KEEP: "yes" },
};

test("pipeline turns use autonomous permissions even with interactive profile modes", () => {
  for (const [tool, mode] of [
    ["codex", "on-request"],
    ["claude", "acceptEdits"],
    ["opencode", "ask"],
  ]) {
    for (const resumeNativeId of [undefined, "native-42"]) {
      const result = native.nativeCommand({
        tool,
        launch,
        mode,
        sessionId: "first-42",
        resumeNativeId,
        headless: true,
      });
      if (tool === "codex") {
        assert.ok(result.args.includes("--dangerously-bypass-approvals-and-sandbox"));
        assert.ok(result.args.includes("--dangerously-bypass-hook-trust"));
        assert.equal(result.args.includes('approval_policy="on-request"'), false);
        assert.equal(result.args.includes('sandbox_mode="workspace-write"'), false);
      } else if (tool === "claude") {
        assert.equal(
          result.args[result.args.indexOf("--permission-mode") + 1],
          "bypassPermissions",
        );
      } else assert.ok(result.args.includes("--auto"));
      assert.equal(result.env.AGENTRUNNER_SANDBOX, "none");
    }
  }
});

test("standalone profile launches retain the selected native permission mode", () => {
  for (const [tool, mode] of [
    ["codex", "on-request"],
    ["claude", "acceptEdits"],
    ["opencode", "ask"],
  ]) {
    const result = native.nativeCommand({ tool, launch, mode, sessionId: "first-42" });
    assert.equal(
      result.args.includes("--dangerously-bypass-approvals-and-sandbox"),
      false,
    );
    assert.equal(result.args.includes("--dangerously-bypass-hook-trust"), false);
    if (tool === "codex") assert.ok(result.args.includes('approval_policy="on-request"'));
    else if (tool === "claude") assert.ok(result.args.includes("acceptEdits"));
    else assert.equal(result.args.includes("--auto"), false);
  }
});

for (const [tool, mode, prefix, resume] of [
  ["codex", "never", ["exec", "--json"], ["resume", "native-42", "-"]],
  [
    "claude",
    "acceptEdits",
    ["--print", "--output-format", "stream-json", "--verbose"],
    ["--resume", "native-42"],
  ],
  [
    "opencode",
    "auto",
    ["run", "--standalone", "--format", "json"],
    ["--session", "native-42"],
  ],
]) {
  test(`${tool} headless turn preserves provider pins and resumes explicit history`, () => {
    assert.equal(typeof native.nativeCommand, "function");
    const result = native.nativeCommand({
      tool,
      launch,
      mode,
      sessionId: "first-42",
      resumeNativeId: "native-42",
      headless: true,
    });
    assert.deepEqual(result.args.slice(0, prefix.length), prefix);
    assert.equal(result.args.includes("pinned"), true);
    for (const part of resume) assert.equal(result.args.includes(part), true);
    assert.equal(result.args.includes("--continue"), false);
    assert.equal(result.env.KEEP, "yes");
    assert.deepEqual(launch.args, ["--model", "pinned"]);
  });
  test(`${tool} runs publish the sandbox they are confined to`, () => {
    for (const headless of [true, false]) {
      const result = native.nativeCommand({
        tool,
        launch,
        mode,
        sessionId: "first-42",
        headless,
      });
      assert.equal(
        result.env.AGENTRUNNER_SANDBOX,
        tool === "codex" && !headless ? "workspace-write" : "none",
      );
      assert.equal(launch.env.AGENTRUNNER_SANDBOX, undefined);
    }
  });
}
test("native permission domains reject silent cross-CLI escalation", () => {
  assert.equal(typeof native.nativeCommand, "function");
  for (const [tool, mode] of [
    ["codex", "auto"],
    ["claude", "never"],
    ["opencode", "bypassPermissions"],
  ])
    assert.throws(
      () => native.nativeCommand({ tool, mode, launch, sessionId: "s", headless: true }),
      { message: serverMessages.pipelineProfiles.invalidNativePermissionMode(tool) },
    );
});
test("Codex usage and native identity come from structured events", () => {
  assert.equal(typeof events.reduceNativeEvent, "function");
  let state = events.reduceNativeEvent(
    "codex",
    {},
    { type: "thread.started", thread_id: "thread-1" },
  );
  state = events.reduceNativeEvent("codex", state, {
    type: "turn.completed",
    usage: { input_tokens: 10, cached_input_tokens: 6, output_tokens: 4 },
  });
  assert.equal(state.nativeId, "thread-1");
  assert.equal(state.result, "completed");
  assert.deepEqual(state.usage, { inputTokens: 10, outputTokens: 4 });
});
test("OpenCode tool steps cannot finish a turn and errors cannot be overwritten", () => {
  assert.equal(typeof events.reduceNativeEvent, "function");
  let state = events.reduceNativeEvent(
    "opencode",
    {},
    {
      type: "step_finish",
      sessionID: "ses_one",
      part: { reason: "tool-calls", tokens: { input: 10, output: 2 } },
    },
  );
  assert.equal(state.result, undefined);
  state = events.reduceNativeEvent("opencode", state, {
    type: "error",
    error: { data: { message: "rate limited", statusCode: 429 } },
  });
  state = events.reduceNativeEvent("opencode", state, {
    type: "step_finish",
    part: { reason: "stop", tokens: { input: 11, output: 3 } },
  });
  assert.equal(state.result, "failed");
  assert.equal(state.nativeId, "ses_one");
  assert.equal(state.error, "rate limited");
});
test("Claude result errors override a zero process exit without invented usage", () => {
  assert.equal(typeof events.reduceNativeEvent, "function");
  const state = events.reduceNativeEvent(
    "claude",
    {},
    {
      type: "result",
      session_id: "c-1",
      is_error: true,
      subtype: "error_max_turns",
      errors: ["turn limit"],
    },
  );
  assert.equal(state.result, "failed");
  assert.equal(state.nativeId, "c-1");
  assert.equal(state.usage, undefined);
});

test("Claude pipeline owns session identity when lifecycle supplies a new session ID", () => {
  for (const inherited of [["--session-id", "new-id"], ["--session-id=new-id"]]) {
    for (const headless of [true, false]) {
      for (const resumeNativeId of [undefined, "existing-id"]) {
        const input = { ...launch, args: [...launch.args, ...inherited] };
        const result = native.nativeCommand({
          tool: "claude",
          launch: input,
          mode: "acceptEdits",
          sessionId: "new-id",
          resumeNativeId,
          headless,
        });
        assert.deepEqual(input.args, [...launch.args, ...inherited]);
        assert.equal(result.args.includes("--session-id=new-id"), false);
        assert.equal(
          result.args.filter((arg) => arg === "--session-id").length,
          resumeNativeId ? 0 : 1,
        );
        assert.equal(result.args.includes("--resume"), Boolean(resumeNativeId));
        assert.equal(result.args.at(-1), resumeNativeId || "new-id");
      }
    }
  }
});
