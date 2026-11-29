import test from "node:test";
import assert from "node:assert/strict";
import {
  deviceHandBackNote,
  sessionHandBackNote,
  withoutHandBackNote,
} from "../../server/features/devices/device-hand-back.js";

// What the agents and sessions that waited for a phone hear when the owner's
// takeover ended because the phone went offline (device-hand-back.js).
test("a takeover that ended because the phone went offline says so, not that it is free", () => {
  const note = deviceHandBackNote({ name: "Pixel 8" }, "offline");
  assert.match(note, /^The Android device "Pixel 8" went offline/);
  assert.doesNotMatch(note, /available to you again/);
  assert.doesNotMatch(note, /Continue where you left off/);
  assert.match(note, /wait/i);
  assert.match(note, /tell the owner/);
  assert.equal(
    sessionHandBackNote({ name: "Pixel 8" }, "offline"),
    `[AgentPier] ${note}`,
  );
  // Joined to the owner's words, it is not their writing.
  assert.equal(withoutHandBackNote(`${note}\nThen open the cart`), "Then open the cart");
});
