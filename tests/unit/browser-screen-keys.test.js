import test from "node:test";
import assert from "node:assert/strict";
import { primaryShortcut } from "../../web/features/assistants/browser/browser-keys.js";

// The live view says whether a key came with the shortcut modifier of the computer it
// runs on, so that the server can press the one of the browser's computer.
const event = (held) => ({ ctrlKey: false, metaKey: false, ...held });
const mac = { platform: "MacIntel" };
const windows = { userAgentData: { platform: "Windows" } };
const linux = { platform: "Linux x86_64" };

test("the shortcut modifier is Command on a Mac and Control elsewhere", () => {
  assert.equal(primaryShortcut(event({ metaKey: true }), mac), true);
  assert.equal(primaryShortcut(event({ ctrlKey: true }), mac), false);
  for (const other of [windows, linux]) {
    assert.equal(primaryShortcut(event({ ctrlKey: true }), other), true);
    assert.equal(primaryShortcut(event({ metaKey: true }), other), false);
  }
  // Both held, or none: no shortcut of that kind.
  for (const browser of [mac, windows, linux]) {
    assert.equal(
      primaryShortcut(event({ ctrlKey: true, metaKey: true }), browser),
      false,
    );
    assert.equal(primaryShortcut(event({}), browser), false);
  }
});
