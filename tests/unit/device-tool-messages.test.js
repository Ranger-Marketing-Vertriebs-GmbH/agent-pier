import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  deviceCode,
  deviceToolMessage,
  messageCodes,
} from "../../server/features/devices/device-tool-messages.js";

// What a device tool tells an agent when it refuses (device-tool-messages.js).
const folder = fileURLToPath(new URL("../../server/features/devices/", import.meta.url));
// Every code the modules behind the tools throw, by the quoted literals in them.
function toolCodes() {
  const codes = new Set();
  for (const name of [
    "device-actions.js",
    "device-app-actions.js",
    "device-screen-actions.js",
    "device-input.js",
    "device-mcp.js",
    "host-area.js",
    "device-service.js",
    "device-access.js",
    "device-store.js",
    "ios/ios-actions.js",
    "ios/ios-app-actions.js",
    "ios/ios-input.js",
    "ios/ios-overview.js",
    "ios/app-package.js",
    "ios/simulator-placement.js",
  ])
    for (const [, code] of fs
      .readFileSync(`${folder}${name}`, "utf8")
      .matchAll(/["'`](DEVICE_[A-Z0-9_]+)["'`]/g))
      codes.add(code);
  return [...codes].sort();
}

test("every code a tool can answer has a sentence of its own", () => {
  const codes = toolCodes();
  for (const expected of [
    "DEVICE_FORBIDDEN",
    "DEVICE_HELD",
    "DEVICE_CREATE_FORBIDDEN",
    "DEVICE_ELEMENT_STALE",
    "DEVICE_TEXT_UNSUPPORTED",
    "DEVICE_PATH_OUTSIDE",
    "DEVICE_CALL_TIMEOUT",
    "DEVICE_LIMIT_RUNNING",
    "DEVICE_NAME_TAKEN",
  ])
    assert.ok(codes.includes(expected), expected);
  for (const code of codes) {
    assert.ok(messageCodes.includes(code), code);
    const text = deviceToolMessage({ code });
    assert.ok(text.length > 15 && /[.]$/.test(text), code);
    assert.doesNotMatch(text, /DEVICES?_[A-Z]/, code);
  }
});

test("a sentence says what to do, and carries the detail of its refusal", () => {
  assert.match(
    deviceToolMessage({ code: "DEVICE_TEXT_UNSUPPORTED" }),
    /control characters other than a line break and a tab/,
  );
  // The component is missing: who to tell, where, and what still works.
  const missing = deviceToolMessage({ code: "DEVICE_TEXT_COMPONENT_MISSING" });
  assert.match(missing, /Nothing was typed/);
  assert.match(missing, /under Devices\b/);
  assert.match(missing, /type printable ASCII only and press enter with device_key/);
  assert.match(
    deviceToolMessage({ code: "DEVICE_TEXT_COMPONENT_MISSING" }, "agent"),
    /agentpier_device \(action key\)/,
  );
  // Whatever failed after the text was sent: never "nothing was typed".
  const uncertain = deviceToolMessage({
    code: "DEVICE_TEXT_UNCERTAIN",
    detail: "The first 100 of 400 characters were typed.",
  });
  assert.match(
    uncertain,
    /in full, in part or not at all\. Look at the screen with device_ui/,
  );
  assert.match(uncertain, /type only what is missing/);
  assert.match(uncertain, /Detail: The first 100 of 400 characters were typed\.$/);
  assert.doesNotMatch(uncertain, /nothing was typed/i);
  // Too long for keys: how long a part may be, and who brings the component.
  const long = deviceToolMessage({ code: "DEVICE_TEXT_TOO_LONG" });
  assert.match(long, /at most 2000 characters of printable ASCII per call/);
  assert.match(long, /Nothing was typed\. Send the text in parts/);
  assert.match(long, /under Devices\b/);
  for (const code of ["DEVICE_HELPER_FAILED", "DEVICE_HELPER_TIMEOUT"])
    assert.match(deviceToolMessage({ code }), /nothing was typed/);
  assert.match(
    deviceToolMessage({ code: "DEVICE_ELEMENT_STALE" }),
    /Call device_ui again/,
  );
  assert.match(deviceToolMessage({ code: "DEVICE_FORBIDDEN" }), /Ask the owner/);
  assert.match(deviceToolMessage({ code: "DEVICE_PATH_OUTSIDE" }), /working folder/);
  assert.equal(
    deviceToolMessage({ code: "DEVICE_FILE_TOO_LARGE", limit: 50 * 2 ** 20 }),
    "The file is larger than the limit for this action. The limit is 50 MB.",
  );
  assert.equal(
    deviceToolMessage({ code: "DEVICE_COMMAND_FAILED", detail: "Error: no such app" }),
    "The device refused this. Detail: Error: no such app",
  );
  assert.match(
    deviceToolMessage({ code: "DEVICE_UNAVAILABLE", reason: "DEVICES_NOT_INSTALLED" }),
    /Reason: DEVICES_NOT_INSTALLED\.$/,
  );
  // A reason that is no code of ours is not repeated.
  assert.doesNotMatch(
    deviceToolMessage({ code: "DEVICE_UNAVAILABLE", reason: "rm -rf" }),
    /rm -rf/,
  );
  assert.equal(
    deviceToolMessage({ code: "DEVICE_NEW_CODE" }),
    "The device call was refused (DEVICE_NEW_CODE).",
  );
  assert.equal(
    deviceToolMessage({ code: "toString" }),
    "The device call was refused (UNKNOWN).",
  );
  assert.equal(deviceToolMessage(undefined), "The device call was refused (UNKNOWN).");
  assert.equal(deviceCode("DEVICE_HELD"), true);
  assert.equal(deviceCode("DEVICES_IN_USE"), true);
  assert.equal(deviceCode("PREVIEW_DISABLED"), false);
  assert.equal(deviceCode(undefined), false);
});

test("a phone's refusals say what a phone cannot do", () => {
  const unsupported = deviceToolMessage({
    code: "DEVICE_NOT_SUPPORTED",
    action: "reset",
  });
  assert.match(unsupported, /phone/);
  assert.match(unsupported, /reset/);
  assert.match(
    deviceToolMessage({ code: "DEVICE_LOCKED" }),
    /the phone is locked; ask the owner to unlock it, or wake it with device_key/,
  );
  assert.match(
    deviceToolMessage({ code: "DEVICE_LOCKED" }, "agent"),
    /wake it with agentpier_device \(action key\)/,
  );
});

test("an iPhone's own refusals have a sentence", () => {
  for (const code of [
    "DEVICE_IPHONE_FAILED",
    "DEVICE_BRIDGE_IPHONE_ADDED",
    "DEVICE_BRIDGE_IPHONE_NOT_FOUND",
    "DEVICE_BRIDGE_IPHONE_NOT_READY",
  ])
    assert.ok(messageCodes.includes(code), code);
  assert.match(deviceToolMessage({ code: "DEVICE_IPHONE_FAILED" }), /devicectl/);
});

test("an iPhone's starting UI driver tells the caller the owner may have to enter the passcode", () => {
  for (const audience of ["session", "agent"]) {
    const starting = deviceToolMessage(
      {
        code: "DEVICE_IPHONE_DRIVER_NOT_READY",
        detail: "starting",
        deviceKind: "iphone",
      },
      audience,
    );
    assert.match(starting, /asks for its passcode/);
    assert.match(starting, /Ask the owner to enter the passcode/);
    assert.match(starting, /try the screen again in a moment/);
    // Another detail keeps the general sentence.
    assert.doesNotMatch(
      deviceToolMessage(
        { code: "DEVICE_IPHONE_DRIVER_NOT_READY", detail: "trust", deviceKind: "iphone" },
        audience,
      ),
      /asks for its passcode/,
    );
    // A locked iPhone may follow the passcode prompt of the UI driver's first start.
    assert.match(
      deviceToolMessage({ code: "DEVICE_LOCKED", deviceKind: "iphone" }, audience),
      /passcode prompt iOS shows at the UI driver's first start/,
    );
  }
});

test("a phone that is away says whether its computer or the phone itself is gone", () => {
  const offline = deviceToolMessage({
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  assert.match(offline, /the computer it is connected to is not connected to AgentPier/);
  assert.match(offline, /Reason: DEVICE_BRIDGE_OFFLINE\.$/);
  const unplugged = deviceToolMessage(
    { code: "DEVICE_UNAVAILABLE", reason: "DEVICE_PHONE_DISCONNECTED" },
    "agent",
  );
  assert.match(unplugged, /its computer is online but does not see the phone/);
  assert.match(unplugged, /agentpier_device \(action list\)/);
  for (const reason of [
    "DEVICE_PHONE_UNAUTHORIZED",
    "DEVICE_BRIDGE_ADB_UNAVAILABLE",
    "DEVICE_BRIDGE_OUTDATED",
    "DEVICE_BRIDGE_UNPAIRED",
  ])
    assert.match(deviceToolMessage({ code: "DEVICE_UNAVAILABLE", reason }), /phone/);
  // An emulator's reason keeps the host's sentence.
  assert.match(
    deviceToolMessage({ code: "DEVICE_UNAVAILABLE", reason: "DEVICES_NOT_INSTALLED" }),
    /not available on this host/,
  );
});
