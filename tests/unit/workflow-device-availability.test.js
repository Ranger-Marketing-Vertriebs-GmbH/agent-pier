import test from "node:test";
import assert from "node:assert/strict";
import { workflowInstructionWiring } from "../../server/application/workflow-instruction-wiring.js";

// Whether an agent's runtime gets agentpier_device (workflow-instruction-wiring.js):
// while some device can be reached on this host, an emulator or a phone.
test("agentpier_device is offered while the host can reach a device", () => {
  const wiring = (devices) => workflowInstructionWiring({ s: { devices } });
  assert.equal(wiring(null).devicesAvailable(), false);
  assert.equal(wiring({ reachable: () => null }).devicesAvailable(), true);
  assert.equal(
    wiring({ reachable: () => "DEVICES_NOT_INSTALLED" }).devicesAvailable(),
    false,
  );
  // Asked for the whole host, not for one caller.
  const asked = [];
  wiring({ reachable: (caller) => asked.push(caller) && null }).devicesAvailable();
  assert.deepEqual(asked, [undefined]);
});
