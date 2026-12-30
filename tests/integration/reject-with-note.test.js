import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RequestBroker } from "../../server/features/requests/request-broker.js";
import { NativeRequestChannel } from "../../server/features/requests/native-channel.js";
import { claudeRequest } from "../../server/features/requests/claude-hook.js";
import { codexRequest } from "../../server/features/requests/codex-protocol.js";
import {
  answerValue,
  requestValue,
} from "../../server/features/requests/request-validation.js";
import { notesLimit } from "../../server/features/requests/question-limits.js";

// Rejecting a permission request with a note for the model. OpenCode's own reply is in
// opencode-requests.test.js.
const noted = (options) => options.filter(({ note }) => note).map(({ id }) => id);
const claudeAsk = (tool_name, tool_input) =>
  claudeRequest({
    hook_event_name: "PermissionRequest",
    tool_name,
    tool_input,
    cwd: "/fixture",
  });
const decisionOf = (output) => output.hookSpecificOutput.decision;

test("a note is taken only with the option that carries one", () => {
  const entry = requestValue({
    kind: "permission",
    options: [
      { id: "once", label: "Allow" },
      { id: "reject", label: "Deny", note: true },
      { id: "cancel", label: "Cancel", note: "yes" },
    ],
  });
  assert.deepEqual(noted(entry.options), ["reject"]);
  assert.deepEqual(answerValue(entry, { choice: "reject" }), { choice: "reject" });
  assert.deepEqual(answerValue(entry, { choice: "reject", message: " \n " }), {
    choice: "reject",
  });
  assert.deepEqual(answerValue(entry, { choice: "reject", message: " Use $(x)\n" }), {
    choice: "reject",
    message: "Use $(x)",
  });
  const longest = "x".repeat(notesLimit);
  assert.equal(
    answerValue(entry, { choice: "reject", message: longest }).message,
    longest,
  );
  // Refused, never dropped: the owner would believe the model had read it.
  for (const input of [
    { choice: "once", message: "Note" },
    { choice: "cancel", message: "Note" },
    { choice: "reject", message: `${longest}x` },
    { choice: "reject", message: "a\0b" },
    { choice: "reject", message: { text: "Note" } },
    { choice: "reject", message: null },
  ])
    assert.throws(() => answerValue(entry, input), { status: 400 });
});

test("Claude Code gets the note as the reason of the denial", () => {
  const request = claudeAsk("Bash", { command: "rm -rf build" });
  assert.deepEqual(noted(requestValue(request.view).options), ["deny"]);
  assert.deepEqual(decisionOf(request.answer({ choice: "deny" })), { behavior: "deny" });
  assert.deepEqual(
    decisionOf(request.answer({ choice: "deny", message: "Use npm run clean" })),
    {
      behavior: "deny",
      message: "The user denied this call in AgentPier chat and said: Use npm run clean",
    },
  );
});

test("a note on a Claude plan is feedback Claude goes on planning with", () => {
  const request = claudeAsk("ExitPlanMode", { plan: "# Plan" });
  assert.deepEqual(noted(requestValue(request.view).options), ["keep"]);
  assert.equal(decisionOf(request.answer({ choice: "keep" })).interrupt, true);
  const decision = decisionOf(request.answer({ choice: "keep", message: "Add tests" }));
  assert.equal(decision.behavior, "deny");
  assert.equal(decision.interrupt, undefined);
  assert.match(decision.message, /Stay in plan mode/);
  assert.match(decision.message, /The user said: Add tests$/);
});

test("Codex offers no note: its answers carry a decision alone", () => {
  for (const [method, params] of [
    ["item/commandExecution/requestApproval", { command: "ls" }],
    ["item/fileChange/requestApproval", {}],
    ["item/permissions/requestApproval", { permissions: {} }],
  ]) {
    const { view } = codexRequest({
      id: 1,
      method,
      params: { threadId: "t", ...params },
    });
    assert.deepEqual(noted(requestValue(view).options), [], method);
  }
});

test("the note travels from the answer to the CLI and into no event", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-reject-note-"));
  const session = {
    id: "fixture",
    tool: "claude",
    accountId: "account",
    status: "running",
    nativeRequests: { enabled: true },
  };
  const events = [];
  const broker = new RequestBroker({
    dataDir: root,
    sessions: { get: async () => session },
    onEvent: (event) => events.push(event),
  });
  const launch = await broker.prepare({
    id: session.id,
    account: { id: "account", tool: "claude" },
    cwd: root,
    launch: { command: "/fixture/cli", args: [], env: {} },
  });
  const channel = new NativeRequestChannel({ env: launch.env });
  t.after(async () => {
    channel.close();
    await broker.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await channel.ready;
  const { view } = claudeAsk("Bash", { command: "rm -rf build" });
  const delivered = [];
  channel.publish("one", view, async (answer) => delivered.push(answer));
  let entry;
  for (const end = Date.now() + 2000; !entry && Date.now() < end;) {
    entry = (await broker.list("fixture")).requests[0];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual(noted(entry.options), ["deny"]);
  const answer = { expectedRevision: 1, choice: "deny", message: "Private reason" };
  await assert.rejects(
    broker.answer("fixture", entry.id, { ...answer, choice: "allow" }),
    { status: 400 },
  );
  await broker.answer("fixture", entry.id, answer);
  assert.deepEqual(delivered, [{ choice: "deny", message: "Private reason" }]);
  assert.equal(events.at(-1).details.decision, "deny");
  assert.ok(!JSON.stringify(events).includes("Private reason"));
});
