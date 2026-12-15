import test from "node:test";
import assert from "node:assert/strict";
import {
  HOOK_POINTS,
  MAX_HOOKS,
  hookPoint,
} from "../../server/features/mods/hook-points.js";

test("the hook point table", () => {
  assert.deepEqual(HOOK_POINTS, {
    "session.turnFinished": { kind: "event", version: 1 },
    "run.finished": { kind: "event", version: 1 },
    "notification.beforeSend": { kind: "filter", version: 1 },
  });
  assert.ok(Object.isFrozen(HOOK_POINTS));
  assert.equal(MAX_HOOKS, 10);
});

test("hookPoint looks a point up and knows no inherited names", () => {
  assert.deepEqual(hookPoint("run.finished"), { kind: "event", version: 1 });
  assert.equal(hookPoint("nope"), null);
  assert.equal(hookPoint("constructor"), null);
  assert.equal(hookPoint(undefined), null);
});
