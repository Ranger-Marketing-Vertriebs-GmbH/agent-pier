import test from "node:test";
import assert from "node:assert/strict";
import { pushKinds } from "../../server/features/notifications/push-validation.js";
import {
  blockingKinds,
  modFilterableKinds,
  systemKinds,
} from "../../server/features/notifications/push-preferences.js";

// Kinds a mod's notification.beforeSend filter must never see: what waits for the
// owner (blockingKinds), system warnings (systemKinds), every failure, limit or
// problem, a due reminder, and the mods' own notices. A new push kind lands in
// neither list until someone decides, and this test fails until then.
// A session's end also reports a crash or a kill, an agent's check-in can say that the
// agent is blocked, and agents are outside the mods' scope: none of them is filtered.
const neverFiltered = [
  "session-ended",
  "agent-checkin",
  "agent-routine",
  "permission",
  "question",
  "session-waiting",
  "pipeline-gate",
  "pipeline-failed",
  "agent-approval",
  "agent-reminder",
  "agent-hook-throttled",
  "agent-memory-review-failed",
  "telegram-revocation",
  "github-token",
  "disk-space",
  "session-limited",
  "session-resume-failed",
  "update-failed",
  "ticket-needs-owner",
  "ticket-rule-failed",
  "schedule-failed",
  "craft-question",
  "mod",
  "test",
];

test("the filterable kinds are pinned: only plain information that went well", () => {
  assert.deepEqual([...modFilterableKinds].sort(), [
    "pipeline-completed",
    "session-completed",
    "session-message",
    "update-available",
  ]);
  assert.ok(Object.isFrozen(modFilterableKinds));
});

test("every push kind is decided: filterable or never filtered, never both", () => {
  for (const kind of pushKinds) {
    const filterable = modFilterableKinds.includes(kind);
    const never = neverFiltered.includes(kind);
    assert.ok(filterable || never, `"${kind}" is in neither list: decide it`);
    assert.ok(!(filterable && never), `"${kind}" is in both lists`);
  }
  for (const kind of [...modFilterableKinds, ...neverFiltered])
    assert.ok(pushKinds.includes(kind), `"${kind}" is not a push kind`);
});

test("approvals, warnings and the mods' own notices are never filterable", () => {
  for (const kind of [...systemKinds, ...blockingKinds, "mod"])
    assert.ok(!modFilterableKinds.includes(kind), kind);
  for (const kind of neverFiltered) assert.ok(!modFilterableKinds.includes(kind), kind);
});
