import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantService } from "../../server/features/assistants/assistant-service.js";
import { resumedAfter } from "../../server/features/assistants/run-reconciler.js";
import { withOpenClawEntries } from "../../server/features/assistants/runtimes/openclaw/openclaw-sessions.js";

const key = "agent:home:resume";
const restart = { kind: "internal_system", sourceTool: "restart" };
const resumeInput = {
  role: "user",
  content: "The Gateway restarted while you were working. Resume your work: …",
  provenance: restart,
};

// A Gateway whose turn runs (`active` names its runs), then a restart ends it: the
// run is gone (`agent.wait` times out) and OpenClaw may write its resume input into
// the transcript. `calls` records every call.
function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-resumed-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new AssistantStore({ dataDir });
  const assistant = store.createAssistant({
    name: "Home",
    model: { connectionId: "c", modelId: "m" },
  });
  const conversation = store.saveConversation({
    assistantId: assistant.id,
    runtimeSessionKey: key,
  });
  const gateway = { active: [], transcript: [], calls: [] };
  const client = new EventEmitter();
  client.ready = true;
  client.subscribe = (f) => {
    client.on("event", f);
    return () => client.off("event", f);
  };
  client.call = async (method, params) => {
    gateway.calls.push(method);
    if (method === "sessions.send") {
      gateway.active.push(params.idempotencyKey);
      return { runId: params.idempotencyKey };
    }
    if (method === "sessions.messages.subscribe") return {};
    if (method === "chat.history") return { messages: gateway.transcript };
    if (method === "sessions.get") return { messages: gateway.transcript };
    if (method === "sessions.describe")
      return { session: { status: "done", activeRunIds: gateway.active } };
    if (method === "agent.wait") return { runId: params.runId, status: "timeout" };
    if (method === "sessions.abort") {
      gateway.active = gateway.active.filter((id) => id !== params.runId);
      return {};
    }
    assert.fail(method);
  };
  const runtime = new EventEmitter();
  runtime.client = client;
  runtime.generationId = "launch-1";
  runtime.close = async () => {};
  runtime.setState = () => {};
  runtime.stop = async () => gateway.calls.push("stop");
  runtime.start = async () => gateway.calls.push("start");
  const service = new AssistantService({
    store,
    runtime,
    models: { listCapabilities: () => [], resolve: () => ({ release() {} }) },
    config: { apply: async () => {}, reset() {} },
  });
  t.after(() => (service.closed ? undefined : service.close()));
  const send = async (text) => {
    const sent = await service.send(conversation.id, {
      clientRequestId: text,
      text,
    });
    gateway.transcript.push({
      role: "user",
      content: text,
      idempotencyKey: `${sent.attempt.id}:user`,
      __openclaw: { id: `u-${text}` },
    });
    return sent.attempt;
  };
  return { service, gateway, conversation, send };
}

test("a turn OpenClaw took up again after a restart is settled as resumed", async (t) => {
  const { service, gateway, conversation, send } = setup(t);
  const attempt = await send("Sort the photos");
  // While its run is active, the transcript is not even read.
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "accepted");
  assert.equal(gateway.calls.includes("sessions.get"), false);
  // A restart ended the run; before OpenClaw's resume nothing is decided.
  gateway.active = [];
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).reviewedAt, null);
  // OpenClaw resumed the session in a run of its own.
  gateway.transcript.push(resumeInput, {
    role: "assistant",
    content: "Sorted by date.",
    __openclaw: { id: "a1", runId: "resume-1" },
  });
  await service.reconcile();
  const settled = service.ledger.getAttempt(attempt.id);
  assert.deepEqual(
    [settled.state, settled.resumed, !!settled.reviewedAt],
    ["interrupted", true, true],
  );
  // Nothing is sent again, the chat takes new turns, and the resumed reply shows.
  assert.equal(gateway.calls.filter((m) => m === "sessions.send").length, 1);
  assert.equal(service.ledger.unresolved().length, 0);
  const history = await service.history(conversation.id);
  assert.ok(history.messages.some((m) => m.text === "Sorted by date."));
  assert.equal(
    history.messages.some((m) => m.text.includes("The Gateway restarted")),
    false,
    "OpenClaw's resume input is no owner message",
  );
  const next = await send("Thanks");
  assert.equal(service.ledger.getAttempt(next.id).state, "accepted");
});

test("a resume before the turn's own message proves nothing", () => {
  const messages = withOpenClawEntries([
    { role: "user", content: "Earlier", idempotencyKey: "old:user" },
    resumeInput,
    { role: "user", content: "Sort the photos", idempotencyKey: "turn:user" },
  ]);
  assert.equal(resumedAfter(messages, "old"), true);
  assert.equal(resumedAfter(messages, "turn"), false);
  assert.equal(resumedAfter(messages, "missing"), false);
  assert.equal(resumedAfter(null, "turn"), false);
});

// The owner's recovery restarts the service and lets OpenClaw continue the turn
// afterwards (owner decision): it aborts nothing first.
test("recovery restarts the service and records the review", async (t) => {
  const { service, gateway, send } = setup(t);
  const attempt = await send("Sort the photos");
  // The Gateway connection broke while the turn ran.
  service.ledger.transition(attempt.id, "uncertain");
  gateway.calls.length = 0;
  await service.recover(attempt.id, { acknowledgeUnknownOutcome: true });
  assert.deepEqual(
    gateway.calls.filter((m) => ["sessions.abort", "stop", "start"].includes(m)),
    ["stop", "start"],
  );
  assert.ok(service.ledger.getAttempt(attempt.id).reviewedAt);
});
