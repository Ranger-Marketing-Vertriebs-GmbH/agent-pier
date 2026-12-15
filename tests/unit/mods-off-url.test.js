// The addresses that start a tab without mods and turn them on again.
import test from "node:test";
import assert from "node:assert/strict";
import { withModsOff, withoutModsOff } from "../../web/lib/mods/mods-off.js";

const base = "http://127.0.0.1:4380";

test("withModsOff adds mods=off and keeps other parameters and the hash", () => {
  assert.equal(withModsOff(`${base}/mods/echo`, base), "/mods/echo?mods=off");
  assert.equal(
    withModsOff(`${base}/sessions/a?x=1&mods=on#top`, base),
    "/sessions/a?x=1&mods=off#top",
  );
});

test("withoutModsOff removes only the mods parameter", () => {
  assert.equal(withoutModsOff(`${base}/mods?mods=off`, base), "/mods");
  assert.equal(withoutModsOff(`${base}/m/x?a=1&mods=off#h`, base), "/m/x?a=1#h");
  assert.equal(withoutModsOff(`${base}/m/x`, base), "/m/x");
});
