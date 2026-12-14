import test from "node:test";
import assert from "node:assert/strict";
import { launchToolsSelection } from "../../web/features/mcp/launch-tools-selection.js";

test("the launch selection adds mods:author only when tools and the switch are on", () => {
  assert.equal(launchToolsSelection(false, true), false);
  assert.equal(launchToolsSelection(false, false), false);
  assert.equal(launchToolsSelection(true, false), true);
  assert.deepEqual(launchToolsSelection(true, true), {
    allResources: true,
    scopes: ["mods:author"],
  });
});
