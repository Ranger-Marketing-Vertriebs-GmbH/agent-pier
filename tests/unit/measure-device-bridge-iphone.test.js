import test from "node:test";
import assert from "node:assert/strict";
import { iphoneMac } from "../../scripts/measure-device-bridge-iphone.mjs";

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
