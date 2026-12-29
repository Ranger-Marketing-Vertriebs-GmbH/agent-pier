import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  observeClaude,
  observeCodex,
  observeOpenCode,
  finalizeObservability,
} from "../../server/features/chat/chat-observability.js";
const fixture = (name) =>
  JSON.parse(
    fs.readFileSync(
      new URL(`../fixtures/observability/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

const opencode = () => ({
  messages: JSON.parse(
    fs.readFileSync(new URL("../fixtures/opencode2/messages.json", import.meta.url)),
  ),
});
test("Claude uses only the latest parent request input plus cache, and native agent identities", () => {
  const result = observeClaude(fixture("claude"));
  assert.equal(result.context.usedTokens, 60);
  assert.equal(result.context.limitTokens, null);
  assert.equal(result.context.remainingPercent, null);
  assert.equal(result.context.source, "last-api-request");
  assert.deepEqual(
    result.subagents.map((a) => [a.id, a.name, a.task, a.status]),
    [["native-claude-agent", "reviewer", "Review changes", "completed"]],
  );
  assert.equal(JSON.stringify(result).includes("Private"), false);
  const compacted = observeClaude([
    ...fixture("claude"),
    { type: "system", subtype: "compact_boundary" },
  ]);
  assert.equal(compacted.context.usedTokens, null);
});
test("Codex native token counts exclude cumulative totals and cache double counting", () => {
  const result = observeCodex({}, fixture("codex"));
  assert.equal(result.context.usedTokens, 70000);
  assert.equal(result.context.limitTokens, 128000);
  assert.equal(result.context.remainingPercent, 50);
  assert.equal(result.context.limitSource, "native");
  assert.deepEqual(
    result.subagents.map((a) => [a.id, a.status]),
    [
      ["native-agent-one", "completed"],
      ["native-agent-two", "running"],
    ],
  );
  assert.equal(JSON.stringify(result).includes("Private"), false);
  assert.equal(
    observeCodex({}, [...fixture("codex"), { type: "compacted", payload: {} }]).context
      .usedTokens,
    null,
  );
});
test("Codex tool completion does not complete a receiving agent without its own reported status", () => {
  const result = observeCodex({
    turns: [
      {
        items: [
          {
            type: "collabAgentToolCall",
            status: "completed",
            tool: "spawnAgent",
            receiverThreadIds: ["native-child"],
            prompt: "Review",
            agentsStates: {},
          },
          {
            type: "collabAgentToolCall",
            status: "completed",
            tool: "wait",
            receiverThreadIds: ["other-child"],
            agentsStates: { "other-child": { status: "running", message: "hidden" } },
          },
        ],
      },
    ],
  });
  assert.equal(result.subagents.find((a) => a.id === "native-child").status, "unknown");
  assert.equal(result.subagents.find((a) => a.id === "other-child").status, "running");
});
test("OpenCode reads the latest request's input and cache; a compaction empties it", () => {
  const { messages } = opencode();
  const { context } = observeOpenCode({ messages });
  assert.deepEqual(
    [context.usedTokens, context.limitTokens, context.modelId],
    [100, null, "mix/mix-model"],
  );
  const compaction = { type: "compaction", time: { created: 1 } };
  const after = (status) =>
    observeOpenCode({ messages: [...messages, { ...compaction, status }] }).context;
  assert.equal(after("failed").usedTokens, 100);
  assert.equal(after("completed").usedTokens, null);
});
test("an OpenCode subagent in the background ends with its result, not with its call", () => {
  const { messages } = opencode();
  const statuses = (content) =>
    observeOpenCode(content).subagents.map((agent) => [agent.task, agent.status]);
  assert.deepEqual(statuses({ messages }), [
    ["sub task", "completed"],
    ["stopped task", "stopped"],
  ]);
  const running = messages.filter((message) => message.type !== "synthetic");
  assert.deepEqual(statuses({ messages: running }), [
    ["sub task", "unknown"],
    ["stopped task", "unknown"],
  ]);
});
test("a running OpenCode subagent from an older page is listed, an ended one is not", () => {
  const child = (id) => ({
    id,
    agent: "general",
    title: id,
    time: { created: 1, busy: 2 },
  });
  const { subagents } = observeOpenCode({
    messages: [],
    children: [child("ses_running"), { ...child("ses_ended"), outcome: "succeeded" }],
    active: new Set(["ses_running", "ses_unrelated"]),
  });
  assert.deepEqual(
    subagents.map((agent) => [agent.id, agent.status, agent.task, agent.runStartedAt]),
    [["ses_running", "running", "ses_running", new Date(2).toISOString()]],
  );
});
test("configured limits are labeled separately and never survive a known model mismatch", () => {
  const content = observeOpenCode({ messages: opencode().messages });
  const session = {
    status: "running",
    provider: {
      assumedContextTokens: 200,
      cliModelId: "mix/mix-model",
      contextStatus: "configured",
    },
  };
  const result = finalizeObservability(content, session);
  assert.equal(result.context.limitSource, "configured");
  assert.equal(result.context.remainingPercent, 50);
  assert.equal(
    finalizeObservability(content, {
      ...session,
      provider: { ...session.provider, cliModelId: "mix/different" },
    }).context.limitTokens,
    null,
  );
  const native = finalizeObservability(observeCodex({}, fixture("codex")), session);
  assert.equal(native.context.limitTokens, 128000);
  assert.equal(native.context.limitSource, "native");
  assert.equal(
    finalizeObservability(
      { ...content, subagents: [{ id: "ses_child", status: "running" }] },
      { status: "stopped" },
    ).subagents[0].status,
    "unknown",
  );
});
test("malformed, quoted and cumulative-only records never invent usage or subagents", () => {
  const prose = {
    type: "assistant",
    message: {
      content: '{"input_tokens":9000,"agentId":"fake"}',
      usage: { input_tokens: -1 },
    },
  };
  for (const result of [
    observeClaude([
      null,
      prose,
      {
        type: "system",
        subtype: "task_started",
        task_id: "shell-task",
        task_type: "local_bash",
      },
    ]),
    observeCodex({}, [
      {
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 9000 } },
        },
      },
    ]),
    observeOpenCode({
      messages: [
        {
          type: "assistant",
          tokens: { input: NaN },
          content: [{ type: "subagent", id: "part-not-session", agent: "fake" }],
        },
      ],
    }),
  ]) {
    assert.equal(result.context.usedTokens, null);
    assert.deepEqual(result.subagents, []);
  }
});

test("structured Claude task notifications track agents only, never unrelated shell jobs", () => {
  const result = observeClaude([
    {
      type: "system",
      subtype: "task_started",
      task_id: "agent-task",
      task_type: "local_agent",
      description: "Native review",
    },
    {
      type: "system",
      subtype: "task_started",
      task_id: "shell-task",
      task_type: "local_bash",
      description: "Build",
    },
    {
      type: "system",
      subtype: "task_notification",
      task_id: "agent-task",
      status: "completed",
    },
    {
      type: "system",
      subtype: "task_notification",
      task_id: "shell-task",
      status: "completed",
    },
  ]);
  assert.deepEqual(
    result.subagents.map((a) => [a.id, a.status]),
    [["agent-task", "completed"]],
  );
});

test("Codex structured snapshot takes precedence over older rollout states and token counts", () => {
  const thread = {
    updatedAt: 1788775800,
    tokenUsage: {
      last: { inputTokens: 80000, totalTokens: 90000 },
      modelContextWindow: 160000,
    },
    turns: [
      {
        items: [
          {
            type: "collabAgentToolCall",
            receiverThreadIds: ["native-agent-two"],
            agentsStates: { "native-agent-two": { status: "completed" } },
            status: "completed",
          },
        ],
      },
    ],
  };
  const result = observeCodex(thread, fixture("codex"));
  assert.equal(
    result.subagents.find((a) => a.id === "native-agent-two").status,
    "completed",
  );
  assert.equal(result.context.usedTokens, 90000);
  assert.equal(result.context.limitTokens, 160000);
  const untimed = observeCodex({ ...thread, updatedAt: undefined }, fixture("codex"));
  assert.equal(
    untimed.subagents.find((a) => a.id === "native-agent-two").status,
    "completed",
  );
});
test("a rollout event demonstrably newer than the Codex snapshot remains authoritative", () => {
  const thread = {
    updatedAt: 1,
    tokenUsage: { last: { inputTokens: 10, totalTokens: 12 }, modelContextWindow: 100 },
    turns: [
      {
        items: [
          {
            type: "collabAgentToolCall",
            receiverThreadIds: ["native-agent-two"],
            agentsStates: { "native-agent-two": { status: "completed" } },
          },
        ],
      },
    ],
  };
  const result = observeCodex(thread, fixture("codex"));
  assert.equal(
    result.subagents.find((a) => a.id === "native-agent-two").status,
    "running",
  );
  assert.equal(result.context.usedTokens, 70000);
});

test("Codex context follows last total tokens and the native baseline-normalized percentage", () => {
  const context = observeCodex({}, [
    {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: {
            input_tokens: 12000,
            output_tokens: 6000,
            total_tokens: 18000,
            cached_input_tokens: 10000,
          },
          total_token_usage: { total_tokens: 999999 },
          model_context_window: 128000,
        },
      },
    },
  ]).context;
  assert.equal(context.usedTokens, 18000);
  assert.equal(context.remainingPercent, 95);
});
test("a Claude launch runs in the background", () => {
  const claude = observeClaude([
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            name: "Agent",
            id: "spawn-async",
            input: { description: "Work" },
          },
        ],
      },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "spawn-async" }] },
      toolUseResult: { agentId: "async-agent", isAsync: true, status: "launched" },
    },
  ]);
  // A background Claude launch runs until its notification or hand-back arrives;
  // a stopped session turns the unresolved state into unknown.
  assert.equal(claude.subagents[0].status, "running");
  assert.equal(
    finalizeObservability(claude, { status: "stopped" }).subagents[0].status,
    "unknown",
  );
});

test("Claude task and agent metadata correlate only through their shared native tool-use identifier", () => {
  const call = {
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: "shared-call",
          name: "Agent",
          input: { description: "One actual agent" },
        },
      ],
    },
  };
  const started = {
    type: "system",
    subtype: "task_started",
    task_id: "native-task-id",
    tool_use_id: "shared-call",
    task_type: "local_agent",
    description: "One actual agent",
  };
  const progress = {
    type: "progress",
    parentToolUseID: "shared-call",
    data: { type: "agent_progress", agentId: "native-agent-id" },
  };
  const completed = {
    type: "system",
    subtype: "task_notification",
    task_id: "native-task-id",
    tool_use_id: "shared-call",
    status: "completed",
  };
  for (const sequence of [
    [call, started, progress, completed],
    [call, progress, started, completed],
  ]) {
    const result = observeClaude(sequence);
    assert.equal(result.subagents.length, 1);
    assert.equal(result.subagents[0].id, "native-agent-id");
    assert.equal(result.subagents[0].status, "completed");
  }
});
