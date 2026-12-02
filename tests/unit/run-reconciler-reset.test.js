import test from "node:test";
import assert from "node:assert/strict";
import {
  resetRotated,
  terminalState,
} from "../../server/features/assistants/run-reconciler.js";

// OpenClaw 2026.11.13 ends a `/reset` or `/new` run with this refusal once the command
// rotated the session it was authorized against; the reset itself took effect.
const rotated = {
  status: "error",
  error:
    "SessionMutationAuthorizationChangedError: session changed before sessions.send; retry the request",
};

test("a reset or new command whose own rotation refused its run counts as done", () => {
  for (const text of ["/reset", "/new", "/new default", " /RESET "])
    assert.equal(resetRotated({ text }, rotated), true, text);
  // More text may be a message body the refused run lost: it stays failed.
  for (const text of ["/new gpt-6", "/new let's start over", "/reset soft keep going"])
    assert.equal(resetRotated({ text }, rotated), false, text);
  assert.equal(terminalState(rotated), "failed");
});

test("any other turn, or any other error, keeps its failure", () => {
  assert.equal(resetRotated({ text: "hello" }, rotated), false);
  assert.equal(resetRotated({ text: "/resetting" }, rotated), false);
  assert.equal(
    resetRotated({ text: "/reset" }, { status: "error", error: "401 Unauthorized" }),
    false,
  );
  assert.equal(resetRotated({ text: "/reset" }, { status: "ok" }), false);
});
