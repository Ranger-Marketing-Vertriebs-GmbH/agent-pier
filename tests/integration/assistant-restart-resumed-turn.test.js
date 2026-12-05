import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantService } from "../../server/features/assistants/assistant-service.js";
import {
  endedRun,
  resumedRun,
  resumePending,
  resumeWindowMs,
} from "../../server/features/assistants/resume-adoption.js";
import { withOpenClawEntries } from "../../server/features/assistants/runtimes/openclaw/openclaw-sessions.js";

const key = "agent:home:resume";
const restart = { kind: "internal_system", sourceTool: "restart" };
const resumeInput = {
  role: "user",
  content: "The Gateway restarted while you were working. Resume your work: …",
  provenance: restart,
};

// A Gateway whose turn runs; a restart (a new launch id) ends it: its run is gone
// (`agent.wait` times out) and OpenClaw may write its resume input into the
// transcript and run it as `runs[id]`. `calls` records every call.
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
  const gateway = {
    runs: {},
    transcript: [],
    calls: [],
    aborts: [],
    session: { status: "running" },
  };
  const client = new EventEmitter();
  client.ready = true;
  client.subscribe = (f) => {
    client.on("event", f);
    return () => client.off("event", f);
  };
  client.call = async (method, params) => {
    gateway.calls.push(method);
    if (method === "sessions.send") return { runId: params.idempotencyKey };
    if (method === "sessions.messages.subscribe") return {};
    if (method === "chat.history") return { messages: gateway.transcript };
    if (method === "sessions.get") return { messages: gateway.transcript };
    if (method === "sessions.describe") return { session: gateway.session };
    if (method === "agent.wait")
      return gateway.runs[params.runId] || { runId: params.runId, status: "timeout" };
    if (method === "sessions.abort") {
      gateway.aborts.push(params.runId);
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
  let now = 1_000_000;
  const service = new AssistantService({
    store,
    runtime,
    models: { listCapabilities: () => [], resolve: () => ({ release() {} }) },
    config: { apply: async () => {}, reset() {} },
    now: () => now,
  });
  t.after(() => (service.closed ? undefined : service.close()));
  const send = async (text) => {
    const sent = await service.send(conversation.id, { clientRequestId: text, text });
    gateway.transcript.push({
      role: "user",
      content: text,
      idempotencyKey: `${sent.attempt.id}:user`,
      __openclaw: { id: `u-${text}` },
    });
    return sent.attempt;
  };
  // A run event of the session, as the Gateway pushes it.
  const event = (runId) =>
    client.emit("event", {
      type: "event",
      event: "agent",
      payload: { runId, sessionKey: key, stream: "lifecycle", data: { phase: "start" } },
    });
  const later = (ms) => (now += ms);
  return { service, gateway, conversation, runtime, send, event, later };
}

test("the run OpenClaw takes a turn up again with after a restart is adopted", async (t) => {
  const { service, gateway, conversation, runtime, send, event } = setup(t);
  const attempt = await send("Sort the photos");
  // While the turn's launch runs, the transcript is not even read.
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "accepted");
  assert.equal(gateway.calls.includes("sessions.get"), false);
  // A restart ended the run; before OpenClaw's resume nothing changes.
  runtime.generationId = "launch-2";
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "accepted");
  // OpenClaw resumed the session: its input is written, its run starts.
  gateway.transcript.push(resumeInput);
  event("resume-1");
  await service.reconcile();
  let current = service.ledger.getAttempt(attempt.id);
  assert.deepEqual(
    [current.state, current.runtimeRunId, current.reviewedAt],
    ["running", "resume-1", null],
  );
  // The turn ends with the resumed run's outcome, its reply in the chat.
  gateway.transcript.push({
    role: "assistant",
    content: "Sorted by date.",
    __openclaw: { id: "a1", runId: "resume-1" },
  });
  gateway.runs["resume-1"] = { runId: "resume-1", status: "ok" };
  await service.reconcile();
  current = service.ledger.getAttempt(attempt.id);
  assert.deepEqual([current.state, current.runtimeRunId], ["completed", "resume-1"]);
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

test("a resumed run that already wrote its reply is adopted from the transcript", async (t) => {
  const { service, gateway, runtime, send } = setup(t);
  // A crash: the turn's outcome became unknown, then OpenClaw resumed it.
  const attempt = await send("Sort the photos");
  service.ledger.transition(attempt.id, "uncertain");
  runtime.generationId = "launch-2";
  gateway.transcript.push(resumeInput, {
    role: "assistant",
    content: "Sorted by date.",
    __openclaw: { id: "a1", runId: "resume-1" },
  });
  gateway.runs["resume-1"] = { runId: "resume-1", status: "ok" };
  await service.reconcile();
  await service.reconcile();
  const current = service.ledger.getAttempt(attempt.id);
  assert.deepEqual([current.state, current.runtimeRunId], ["completed", "resume-1"]);
});

test("without a resume a turn the restart ended is interrupted after the window", async (t) => {
  const { service, gateway, runtime, send, later } = setup(t);
  const attempt = await send("Sort the photos");
  runtime.generationId = "launch-2";
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "accepted");
  later(resumeWindowMs - 1000);
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "accepted");
  later(2000);
  await service.reconcile();
  const settled = service.ledger.getAttempt(attempt.id);
  assert.deepEqual([settled.state, settled.reviewedAt], ["interrupted", null]);
  // The transcript is no longer read every pass.
  const reads = gateway.calls.filter((m) => m === "sessions.get").length;
  await service.reconcile();
  assert.equal(gateway.calls.filter((m) => m === "sessions.get").length, reads);
});

// The write guard re-apply leaves an agent alone while OpenClaw resumes its turn: a
// change of its entry while the resumed run prepares fails that run
// (SESSION_WORK_START_CHANGED, write-guard-reapply.js).
test("an agent counts as resuming from the restart until its resumed run ends", async (t) => {
  const { service, gateway, conversation, runtime, send, event } = setup(t);
  const agent = conversation.assistantId;
  const attempt = await send("Sort the photos");
  // Its own run on the Gateway it was sent to: nothing to resume.
  assert.equal(resumePending(service, agent), false);
  runtime.generationId = "launch-2";
  // Before any pass found it and while it awaits OpenClaw's resume.
  assert.equal(resumePending(service, agent), true);
  await service.reconcile();
  assert.equal(resumePending(service, agent), true);
  assert.equal(resumePending(service, "another-agent"), false);
  // Adopted: its resumed run still prepares or works.
  gateway.transcript.push(resumeInput);
  event("resume-1");
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).runtimeRunId, "resume-1");
  assert.equal(service.ledger.getAttempt(attempt.id).resumed, true);
  assert.equal(resumePending(service, agent), true);
  gateway.runs["resume-1"] = { runId: "resume-1", status: "ok" };
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "completed");
  assert.equal(resumePending(service, agent), false);
});

test("an agent whose turn got no resume within the window no longer counts as resuming", async (t) => {
  const { service, conversation, runtime, send, later } = setup(t);
  const agent = conversation.assistantId;
  const attempt = await send("Sort the photos");
  runtime.generationId = "launch-2";
  await service.reconcile();
  later(resumeWindowMs - 1000);
  assert.equal(resumePending(service, agent), true);
  later(2000);
  assert.equal(resumePending(service, agent), false);
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "interrupted");
  // An interrupted turn stays adoptable for a late resume, but holds nothing back.
  assert.equal(resumePending(service, agent), false);
});

test("a turn whose run ended just before the restart completes from its transcript", async (t) => {
  const { service, gateway, runtime, send } = setup(t);
  const attempt = await send("Sort the photos");
  // Its final reply was written, but the end event and agent.wait went with the Gateway.
  gateway.transcript.push({
    role: "assistant",
    content: "Sorted by date.",
    stopReason: "stop",
    __openclaw: { id: "a1", runId: attempt.id },
  });
  runtime.generationId = "launch-2";
  await service.reconcile();
  const current = service.ledger.getAttempt(attempt.id);
  assert.deepEqual([current.state, current.runtimeRunId], ["completed", attempt.id]);
  // A reply that is no final one (a tool call) proves nothing.
  const next = await send("Rename them");
  gateway.transcript.push({
    role: "assistant",
    content: "Renaming.",
    stopReason: "toolUse",
    __openclaw: { id: "a2", runId: next.id },
  });
  runtime.generationId = "launch-3";
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(next.id).state, "accepted");
});

test("a late resume is still adopted while the turn awaits its review", async (t) => {
  const { service, gateway, runtime, send, event, later } = setup(t);
  const attempt = await send("Sort the photos");
  runtime.generationId = "launch-2";
  await service.reconcile();
  later(resumeWindowMs + 1000);
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "interrupted");
  // OpenClaw's run shows up after all: its first event brings the reconciler.
  gateway.transcript.push(resumeInput);
  event("resume-late");
  await service.reconcile();
  const current = service.ledger.getAttempt(attempt.id);
  assert.deepEqual([current.state, current.runtimeRunId], ["running", "resume-late"]);
});

test("a user's acknowledgement stops the run that took her turn up again", async (t) => {
  const { service, gateway, runtime, send } = setup(t);
  const attempt = await send("Sort the photos");
  service.ledger.transition(attempt.id, "uncertain");
  runtime.generationId = "launch-2";
  gateway.transcript.push(resumeInput, {
    role: "assistant",
    content: "Looking at the photos.",
    __openclaw: { id: "a1", runId: "resume-1" },
  });
  await service.acknowledge(attempt.id, { acknowledgeUnknownOutcome: true });
  assert.deepEqual(gateway.aborts, ["resume-1"]);
  gateway.runs["resume-1"] = { runId: "resume-1", status: "aborted" };
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "cancelled");
});

test("only the run that follows the turn's resume input is adopted", () => {
  const attempt = { id: "turn", runtimeRunId: "turn" };
  const known = (id) => ["turn", "old"].includes(id);
  const page = (...messages) => withOpenClawEntries(messages);
  const own = { role: "user", content: "Sort", idempotencyKey: "turn:user" };
  const reply = (runId) => ({ role: "assistant", content: "x", __openclaw: { runId } });
  // Its first record names the run; before any record, the candidate does.
  assert.equal(
    resumedRun(page(own, resumeInput, reply("r1")), attempt, null, known),
    "r1",
  );
  assert.equal(resumedRun(page(own, resumeInput), attempt, "r2", known), "r2");
  // No candidate, a candidate a turn knows, a run a turn knows.
  assert.equal(resumedRun(page(own, resumeInput), attempt, null, known), null);
  assert.equal(resumedRun(page(own, resumeInput), attempt, "old", known), null);
  assert.equal(
    resumedRun(page(own, resumeInput, reply("old")), attempt, null, known),
    null,
  );
  // A resume before the turn's own message, or none at all.
  assert.equal(resumedRun(page(resumeInput, own), attempt, "r2", known), null);
  assert.equal(resumedRun(page(own, reply("r1")), attempt, "r2", known), null);
  // Another input after the resume input: which run serves it is unclear.
  const exec = {
    role: "user",
    content: "Exec completed",
    provenance: { kind: "internal_system", sourceTool: "exec" },
  };
  assert.equal(
    resumedRun(page(own, resumeInput, exec, reply("r1")), attempt, null, known),
    null,
  );
  assert.equal(resumedRun(page(own, resumeInput, exec), attempt, "r2", known), null);
  // The latest resume counts after a second restart.
  assert.equal(
    resumedRun(
      page(own, resumeInput, reply("r1"), resumeInput, reply("r3")),
      { id: "turn", runtimeRunId: "r1" },
      null,
      (id) => ["turn", "r1"].includes(id),
    ),
    "r3",
  );
  assert.equal(resumedRun(null, attempt, "r2", known), null);
});

// A send acknowledged late leaves the turn uncertain until its run proves it; once
// its own run confirms it on the running Gateway it awaits no resume any more.
test("a turn its run confirms after a late acknowledgement keeps running", async (t) => {
  const { service, gateway, send, event, later } = setup(t);
  const attempt = await send("Long work");
  // The busy Gateway has not started the run yet: nothing in the transcript.
  const own = gateway.transcript.pop();
  service.ledger.transition(attempt.id, "uncertain", {
    unconfirmed: "send",
    generation: "launch-1",
    code: "TIMEOUT",
  });
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "uncertain");
  // The run starts: its first event proves the send.
  gateway.transcript.push(own);
  event(attempt.id);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(service.ledger.getAttempt(attempt.id).state, "running");
  later(60_000);
  await service.reconcile();
  // It keeps working beyond the resume window on the same Gateway.
  later(resumeWindowMs);
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "running");
  assert.equal(service.resumeWaits?.has(attempt.id), false);
  // A later restart starts a fresh window instead of settling it at once.
  const { runtime } = service;
  runtime.generationId = "launch-2";
  await service.reconcile();
  later(resumeWindowMs - 1000);
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "running");
  later(2000);
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "interrupted");
});

// The 2026.11.6 rollback target resumes nothing: a crashed turn is settled on the
// first pass, as before OpenClaw resumed work, and its transcript is not read.
test("a runtime that resumes nothing settles a crashed turn at once", async (t) => {
  const { service, gateway, runtime, send } = setup(t);
  runtime.status = () => ({ version: "2026.11.6" });
  const attempt = await send("Sort the photos");
  service.ledger.transition(attempt.id, "uncertain");
  runtime.generationId = "launch-2";
  gateway.session = { status: "running", subagentRunState: "interrupted" };
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "interrupted");
  assert.equal(gateway.calls.includes("sessions.get"), false);
});

test("a runtime that resumes work keeps a crashed turn awaiting its resume", async (t) => {
  const { service, gateway, runtime, send } = setup(t);
  runtime.status = () => ({ version: "2026.11.13" });
  const attempt = await send("Sort the photos");
  service.ledger.transition(attempt.id, "uncertain");
  runtime.generationId = "launch-2";
  gateway.session = { status: "running", subagentRunState: "interrupted" };
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).state, "uncertain");
  assert.equal(gateway.calls.includes("sessions.get"), true);
});

// An adopted run that wrote its final reply right before a second restart ends the
// turn from the transcript, as the turn's own run does before any resume.
test("an adopted run that ended before a second restart completes the turn", async (t) => {
  const { service, gateway, runtime, send, event } = setup(t);
  const attempt = await send("Sort the photos");
  runtime.generationId = "launch-2";
  gateway.transcript.push(resumeInput);
  event("resume-1");
  await service.reconcile();
  assert.equal(service.ledger.getAttempt(attempt.id).runtimeRunId, "resume-1");
  gateway.transcript.push({
    role: "assistant",
    content: "Sorted by date.",
    stopReason: "stop",
    __openclaw: { id: "a1", runId: "resume-1" },
  });
  runtime.generationId = "launch-3";
  await service.reconcile();
  const current = service.ledger.getAttempt(attempt.id);
  assert.deepEqual([current.state, current.runtimeRunId], ["completed", "resume-1"]);
});

test("only the turn's latest run counts as ended before the restart", () => {
  const page = (...messages) => withOpenClawEntries(messages);
  const own = { role: "user", content: "Sort", idempotencyKey: "turn:user" };
  const final = (runId) => ({
    role: "assistant",
    content: "Done.",
    stopReason: "stop",
    __openclaw: { runId },
  });
  const fresh = { id: "turn", runtimeRunId: "turn" };
  const adopted = { id: "turn", runtimeRunId: "r1" };
  assert.equal(endedRun(page(own, final("turn")), fresh), "turn");
  // After a resume input only the run adopted for it counts.
  assert.equal(endedRun(page(own, resumeInput, final("r1")), adopted), "r1");
  assert.equal(endedRun(page(own, resumeInput, final("r1")), fresh), null);
  assert.equal(endedRun(page(own, resumeInput, final("turn")), fresh), null);
  // A newer resume input after the adopted run's reply: that run did not end the turn.
  assert.equal(endedRun(page(own, resumeInput, final("r1"), resumeInput), adopted), null);
  assert.equal(
    endedRun(page(own, resumeInput, final("r1"), resumeInput, final("r2")), adopted),
    null,
  );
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
