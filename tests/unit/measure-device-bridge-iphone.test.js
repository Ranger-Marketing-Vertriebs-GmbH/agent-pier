import test from "node:test";
import assert from "node:assert/strict";
import {
  inUseText,
  iphoneInstructions,
  iphoneMac,
  teamCommands,
} from "../../scripts/measure-device-bridge-iphone.mjs";

// scripts/measure-device-bridge.mjs --iphone waits for a Mac that can sign and
// lists the named iPhone as ready, and says what is missing meanwhile.
const UDID = "00008150-001A2B3C4D5E6F70";
const capability = (patch = {}) => ({
  team: { id: "ABCDE12345", name: "Test Person" },
  problem: null,
  ...patch,
});
const view = (ios, iphones, patch = {}) => ({
  bridges: [
    {
      id: "b1",
      name: "Mini",
      online: true,
      capabilities: { "ios-device": ios },
      iphones,
      ...patch,
    },
  ],
});

test("the measured iPhone needs its Mac able to sign and itself ready", () => {
  assert.equal(iphoneMac({ bridges: [] }, UDID).state, "not-found");
  assert.equal(iphoneMac(view(capability(), []), UDID).state, "not-found");
  const ready = iphoneMac(view(capability(), [{ udid: UDID, state: "ready" }]), UDID);
  assert.equal(ready.mac.id, "b1");
  assert.equal(ready.iphone.udid, UDID);
  assert.equal(
    iphoneMac(view(capability(), [{ udid: UDID, state: "unpaired" }]), UDID).state,
    "unpaired",
  );
  assert.equal(
    iphoneMac(view(capability({ team: null }), [{ udid: UDID, state: "ready" }]), UDID)
      .state,
    "TEAM_NOT_SET",
  );
  assert.equal(
    iphoneMac(
      view(capability({ problem: "XCODE_NO_ACCOUNT" }), [{ udid: UDID, state: "ready" }]),
      UDID,
    ).state,
    "XCODE_NO_ACCOUNT",
  );
  // An offline Mac is not taken.
  assert.equal(
    iphoneMac(
      view(capability(), [{ udid: UDID, state: "ready" }], { online: false }),
      UDID,
    ).mac,
    null,
  );
});

test("the iPhone measurement tells the owner to stop the paired bridge and to clean up", () => {
  const text = iphoneInstructions({
    code: "ABCD-1234",
    url: "http://127.0.0.1:4399",
    plain: "",
  });
  assert.match(text, /agentpier-device-bridge autostart off/);
  assert.match(text, /both would drive the iPhone/);
  assert.match(text, /export AGENTPIER_DEVICE_BRIDGE_HOME=\/tmp\/bridge-measure\n/);
  assert.match(
    text,
    /agentpier-device-bridge pair ABCD-1234 --url http:\/\/127\.0\.0\.1:4399 --no-autostart/,
  );
  assert.match(text, /rm -rf \/tmp\/bridge-measure/);
  assert.match(text, /agentpier-device-bridge autostart on/);
  assert.doesNotMatch(text, /4380/);
});

test("the team command names each paid team the measured Mac lists", () => {
  assert.deepEqual(teamCommands([{ id: "ABCDE12345", name: "Test Person" }]), [
    "AGENTPIER_DEVICE_BRIDGE_HOME=/tmp/bridge-measure agentpier-device-bridge ios team ABCDE12345   # Test Person",
  ]);
  assert.deepEqual(teamCommands([]), []);
  const waiting = iphoneMac(
    view(capability({ team: null, teams: [{ id: "ABCDE12345", name: "T" }] }), [
      { udid: UDID, state: "ready" },
    ]),
    UDID,
  );
  assert.equal(waiting.state, "TEAM_NOT_SET");
  assert.deepEqual(waiting.teams, [{ id: "ABCDE12345", name: "T" }]);
});

test("a measured iPhone that another driver uses is refused with the step to take", () => {
  assert.match(inUseText(), /Stop the Mac's paired bridge/);
});
