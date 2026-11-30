import test from "node:test";
import assert from "node:assert/strict";
import { leftoverOf } from "../../scripts/measure-device-bridge-ios.mjs";

// After a create whose answer did not come, the measurement deletes the simulator
// it made in this run, found by its unique name, and nothing else.
const name = "measure-0a1b2c3d";

test("a leftover of this run is its device, else the Mac's created simulator of that name", () => {
  const devices = [
    { id: "d-1", name: "measure-ffffffff", kind: "simulator", owned: true },
    { id: "d-2", name, kind: "simulator", owned: true },
  ];
  assert.deepEqual(leftoverOf(name, { devices, listed: [] }), { deviceId: "d-2" });
  const listed = [
    { udid: "A", name, created: false },
    { udid: "B", name: "measure-ffffffff", created: true },
    { udid: "C", name, created: true, deviceId: null },
  ];
  assert.deepEqual(leftoverOf(name, { devices: [], listed }), { udid: "C" });
  // Not one the owner made under that name, nor a found device.
  assert.equal(
    leftoverOf(name, {
      devices: [{ id: "d-3", name, kind: "simulator", owned: false }],
      listed: listed.slice(0, 2),
    }),
    null,
  );
});
