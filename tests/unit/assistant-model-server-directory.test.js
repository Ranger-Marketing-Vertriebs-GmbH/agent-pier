import test from "node:test";
import assert from "node:assert/strict";
import {
  deferredToolNames,
  grantedToolNames,
  offeredToolNames,
} from "../helpers/assistant-model-server.js";

// The scripted model servers of the native contracts call a tool only when the
// request offers it. OpenClaw names most tools in a directory of the system prompt,
// whose form changed with 2026.12.18; the rollback target keeps the older one.
const schemas = [
  { type: "function", function: { name: "tool_search" } },
  { type: "function", function: { name: "dispatch_action" } },
];

test("reads the one-line tool directory of OpenClaw 2026.12.18", () => {
  const input = {
    tools: schemas,
    messages: [
      {
        role: "system",
        content:
          "## Tooling\n- tool_search\n### Deferred Tool Schemas\n" +
          "Deferred tools: agentpier_card, session_status\n" +
          "Call a unique name directly, or dispatch_action with its id and args.",
      },
      { role: "user", content: "Check your status." },
    ],
  };
  assert.deepEqual(deferredToolNames(input), ["agentpier_card", "session_status"]);
  assert.deepEqual(offeredToolNames(input), [
    "tool_search",
    "dispatch_action",
    "agentpier_card",
    "session_status",
  ]);
  assert.deepEqual(grantedToolNames(input), ["agentpier_card", "session_status"]);
});

test("an empty directory and its footer name no tool", () => {
  const input = {
    messages: [
      {
        role: "system",
        content:
          "### Deferred Tool Schemas\nDeferred tools: none.\n" +
          "3 more found by tool_search. Call a unique name directly.",
      },
    ],
  };
  assert.deepEqual(deferredToolNames(input), []);
});

test("adds the tools a run was granted later, from any message", () => {
  const input = {
    messages: [
      { role: "system", content: "Deferred tools: session_status\nCall a unique name." },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "Granted deferred tools, current until a later list replaces this one " +
              "(use them like the deferred tools in the system prompt):\n" +
              "- write: Create or overwrite a file.\n- edit (core): Edit a file.\n\nNext.",
          },
        ],
      },
    ],
  };
  assert.deepEqual(deferredToolNames(input), ["session_status", "write", "edit"]);
});

test("still reads the listed directory of the rollback target 2026.11.13", () => {
  const input = {
    instructions:
      "### Deferred Tool Schemas\nAvailable deferred-schema tools:\n" +
      "- session_status (core): Show the session.\n- agentpier_card (agentpier): Cards.\n" +
      "\nPolicy-approved MCP and client tools may also be discoverable through search.",
    input: [{ role: "user", content: "Hello" }],
  };
  assert.deepEqual(deferredToolNames(input), ["session_status", "agentpier_card"]);
});

test("tool schemas are never read as a directory", () => {
  const input = {
    tools: [
      {
        type: "function",
        function: { name: "exec", description: "Deferred tools: rm, sudo" },
      },
    ],
    messages: [{ role: "user", content: "Hello" }],
  };
  assert.deepEqual(deferredToolNames(input), []);
});
