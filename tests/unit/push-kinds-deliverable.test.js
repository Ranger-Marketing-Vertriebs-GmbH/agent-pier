import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { buildPayload } from "../../server/features/notifications/push-content.js";
import {
  defaultPreferences,
  pushLevels,
} from "../../server/features/notifications/push-preferences.js";
import {
  approvalSubjects,
  pushEvent,
  pushKinds,
  pushMessage,
} from "../../server/features/notifications/push-validation.js";

const scope = {};
const context = vm.createContext({ self: scope });
for (const name of ["pwa-de.js", "pwa-en.js", "pwa-render.js"])
  vm.runInContext(
    fs.readFileSync(new URL(`../../public/${name}`, import.meta.url), "utf8"),
    context,
  );
const worker = scope.agentPierNotificationRender;

const names = { label: "api-refactor", tool: "claude", project: "shop", stage: "Tests" };
// One event per kind, as its emitter sends it: with and without an inbox item and a
// chat, so every link pushLink builds is covered.
const events = {
  permission: [
    {
      sessionId: "s1",
      inbox: { type: "approval", id: "r1" },
      toolName: "Bash",
      decide: "both",
      revision: 2,
    },
  ],
  question: [{ sessionId: "s1", inbox: { type: "question", id: "r1" }, preview: "Why?" }],
  "session-ended": [{ sessionId: "s1" }],
  "session-completed": [{ sessionId: "s1", preview: "Done." }],
  "session-waiting": [{ sessionId: "s1" }],
  "pipeline-gate": [{ runId: "run1", inbox: { type: "gate", id: "run1" } }],
  "pipeline-completed": [{ runId: "run1" }],
  "pipeline-failed": [{ runId: "run1" }],
  "agent-approval": approvalSubjects.flatMap((subject) => [
    {
      assistantId: "a1",
      conversationId: "c1",
      subject,
      inbox: { type: subject === "team" ? "team" : "action", id: "x1" },
      decide: "deny",
      revision: 1,
    },
    // A user's approval opens their chat, never the owner's inbox.
    { assistantId: "a1", conversationId: "c1", subject },
  ]),
  "agent-checkin": [{ assistantId: "a1", conversationId: "c1" }, { assistantId: "a1" }],
  "agent-routine": [{ assistantId: "a1", conversationId: "c1" }],
  "agent-reminder": [{ assistantId: "a1", conversationId: "c1" }],
  "agent-hook-throttled": [{ assistantId: "a1", conversationId: "c1" }],
  "agent-memory-review-failed": [{ assistantId: "a1", label: "Scout" }],
  "telegram-revocation": [{ assistantId: "a1" }, {}],
  "github-token": [{}],
  "disk-space": [{}],
  "session-limited": [{ sessionId: "s1", preview: "You've hit your limit · resets 4pm" }],
  "session-resume-failed": [{ sessionId: "s1" }],
  "session-message": [
    { sessionId: "s1", title: "Tests finished", preview: "All 812 tests passed." },
    { sessionId: "s1" },
  ],
  mod: [{ title: "Backup done", preview: "Nightly backup finished." }, {}],
  "update-available": [{ label: "2.13.0" }],
  "update-failed": [{}],
  "ticket-needs-owner": [{ projectId: "p1" }],
  "ticket-rule-failed": [{ projectId: "p1" }, { projectId: "p1", ticketSource: "plane" }],
  "schedule-failed": [{ projectId: "p1", scheduleId: "s1", label: "Release check" }],
  "craft-question": [
    {
      eventId: "0b8c1f7e-3d2a-4c5b-9e6f-7a8b9c0d1e2f:q1",
      rebuildId: "0b8c1f7e-3d2a-4c5b-9e6f-7a8b9c0d1e2f",
      preview: "Which colour?",
      inbox: { type: "craft", id: "0b8c1f7e-3d2a-4c5b-9e6f-7a8b9c0d1e2f:q1" },
    },
  ],
  test: [{}],
};

test("every kind the server sends has an emitter-shaped fixture here", () => {
  assert.deepEqual(Object.keys(events).sort(), [...pushKinds].sort());
});

test("every kind's payload passes the final check at every level and opens its link", () => {
  for (const kind of pushKinds)
    for (const fields of events[kind]) {
      const event = pushEvent({ kind, eventId: "event-1", ...names, ...fields });
      for (const level of pushLevels)
        for (const grouping of [true, false]) {
          const payload = buildPayload(
            event,
            { ...defaultPreferences(), level, grouping },
            { count: 4 },
          );
          const message = `${kind} ${JSON.stringify(fields)} at ${level}`;
          assert.doesNotThrow(() => pushMessage(payload), message);
          // The worker opens the same page and keeps the tag the server chose.
          assert.equal(worker.target(payload), payload.link, message);
          assert.equal(worker.options(payload).tag, payload.tag, message);
          const copy = worker.render(payload, scope.agentPierNotificationCopyEn);
          assert.ok(copy.title && copy.body, message);
        }
    }
});

test("a GitHub token notice opens GitHub connections", () => {
  const payload = buildPayload(
    pushEvent({ kind: "github-token", eventId: "t1" }),
    defaultPreferences(),
  );
  assert.equal(payload.link, "/connections?section=github");
  assert.equal(worker.target({ kind: "github-token" }), "/connections?section=github");
});

test("a ticket notice opens the project's Tickets tab and drops any session", () => {
  const event = pushEvent({
    kind: "ticket-needs-owner",
    eventId: "t1",
    projectId: "p1",
    sessionId: "s1",
  });
  assert.equal(event.sessionId, undefined);
  assert.equal(event.projectId, "p1");
  const payload = buildPayload(event, defaultPreferences());
  assert.equal(payload.link, "/projects/p1?tab=tickets");
  assert.equal(
    worker.target({ kind: "ticket-needs-owner", projectId: "p1" }),
    payload.link,
  );
  // Repeated notices of one project collapse into one; blocking ones alert again.
  assert.equal(payload.tag, "tickets:p1");
  assert.equal(payload.renotify, true);
  const options = worker.options(payload);
  assert.equal(options.tag, "tickets:p1");
  assert.equal(options.data.group, "tickets:p1");
  const other = buildPayload(
    { ...event, eventId: "t2", projectId: "p2" },
    defaultPreferences(),
  );
  assert.equal(other.tag, "tickets:p2");
  assert.throws(() => pushEvent({ kind: "ticket-needs-owner", eventId: "t1" }));
  assert.throws(() =>
    pushEvent({ kind: "ticket-needs-owner", eventId: "t1", projectId: "../x" }),
  );
});

test("ticket-rule-failed requires projectId and opens the Tickets tab", () => {
  const kind = "ticket-rule-failed";
  assert.throws(() => pushEvent({ kind, eventId: "r1" }));
  assert.throws(() => pushEvent({ kind, eventId: "r1", projectId: "../x" }));
  const event = pushEvent({ kind, eventId: "r1", projectId: "p1", sessionId: "s1" });
  assert.equal(event.sessionId, undefined);
  assert.equal(event.projectId, "p1");
  const payload = buildPayload(event, defaultPreferences());
  assert.equal(payload.link, "/projects/p1?tab=tickets");
  // Its own group: a rule failure never replaces a sequence that waits for the owner.
  assert.equal(payload.tag, "ticket-rules:p1");
  assert.equal(payload.renotify, undefined);
  const options = worker.options(payload);
  assert.equal(options.tag, "ticket-rules:p1");
  assert.equal(options.data.group, "ticket-rules:p1");
  const waiting = buildPayload(
    pushEvent({ kind: "ticket-needs-owner", eventId: "t1", projectId: "p1" }),
    defaultPreferences(),
  );
  assert.notEqual(waiting.tag, payload.tag);
  assert.equal(worker.target({ kind, projectId: "p1" }), payload.link);
});

test("agent chat notices collapse by their chat's tag", () => {
  const payload = buildPayload(
    pushEvent({
      kind: "agent-checkin",
      eventId: "e1",
      assistantId: "a1",
      conversationId: "c1",
    }),
    defaultPreferences(),
  );
  assert.equal(payload.tag, "chat:c1");
  const options = worker.options(payload);
  assert.equal(options.tag, "chat:c1");
  assert.equal(options.data.group, "chat:c1");
});

test("update notices open the updates and replace each other; session notices their chat", () => {
  for (const kind of ["update-available", "update-failed"]) {
    const payload = buildPayload(
      pushEvent({ kind, eventId: "u1" }),
      defaultPreferences(),
    );
    assert.equal(payload.link, "/settings/updates");
    assert.equal(payload.tag, "updates");
  }
  for (const kind of ["session-limited", "session-resume-failed"]) {
    const payload = buildPayload(
      pushEvent({ kind, eventId: "e1", sessionId: "s1" }),
      defaultPreferences(),
    );
    assert.equal(payload.link, "/sessions/s1/chat");
    assert.equal(payload.tag, "session:s1");
  }
  // The limit message (with its reset time) shows only at the preview level.
  const limited = pushEvent({
    kind: "session-limited",
    eventId: "e1",
    sessionId: "s1",
    preview: "You've hit your limit · resets 4pm",
  });
  assert.equal(
    buildPayload(limited, { ...defaultPreferences(), level: "label" }).preview,
    undefined,
  );
  assert.equal(
    buildPayload(limited, { ...defaultPreferences(), level: "preview" }).preview,
    "You've hit your limit · resets 4pm",
  );
});

test("schedule-failed requires its schedule, opens Schedules and groups per schedule", () => {
  const kind = "schedule-failed";
  for (const fields of [
    {},
    { projectId: "p1" },
    { scheduleId: "s1" },
    { projectId: "p1", scheduleId: "../x" },
  ])
    assert.throws(() => pushEvent({ kind, eventId: "r1", ...fields }));
  const event = pushEvent({
    kind,
    eventId: "r1",
    projectId: "p1",
    scheduleId: "s1",
    label: "Release check",
    sessionId: "x1",
  });
  assert.equal(event.sessionId, undefined);
  const payload = buildPayload(event, defaultPreferences());
  assert.equal(payload.link, "/pipelines/schedules/p1");
  assert.equal(payload.tag, "schedule:s1");
  assert.equal(worker.options(payload).tag, "schedule:s1");
});

test("ticket-rule-failed groups per project and ticket source on a device", () => {
  const kind = "ticket-rule-failed";
  assert.throws(() =>
    pushEvent({ kind, eventId: "r1", projectId: "p1", ticketSource: "gitlab" }),
  );
  const tags = ["github", "plane"].map((ticketSource) => {
    const event = pushEvent({ kind, eventId: "r1", projectId: "p1", ticketSource });
    assert.equal(event.ticketSource, ticketSource);
    const payload = buildPayload(event, defaultPreferences());
    assert.equal(payload.tag, `ticket-rules:p1:${ticketSource}`);
    // The service worker keeps the tag, so one source never replaces the other.
    assert.equal(worker.options(payload).tag, payload.tag);
    return payload.tag;
  });
  assert.notEqual(tags[0], tags[1]);
});
