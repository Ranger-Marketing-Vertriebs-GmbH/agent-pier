import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../../web/lib/i18n/index.js";
import {
  changedGrants,
  creatorIds,
  deviceAgentEntries,
  deviceAgentIds,
  deviceManageRows,
  grantsDraft,
  grantsStep,
  validGrants,
  withCreators,
  withDeviceAgents,
  withDeviceManage,
} from "../../web/features/devices/agent-grants.js";
import { runSaveChain } from "../../web/lib/settings/save-chain.js";

// The agents' grants on the Devices page (web/features/devices/agent-grants.js).
const scout = { id: "a1", name: "Scout" };
const home = { id: "a2", name: "Home" };
const agents = [home, scout];
const pixel = { id: "d-000000000001", name: "Pixel", creator: { kind: "owner" } };
const tablet = {
  id: "d-000000000002",
  name: "Tablet",
  creator: { kind: "agent", id: scout.id },
};
const overview = {
  agents: [
    { ...home, create: true, devices: [] },
    {
      ...scout,
      create: false,
      devices: [
        { deviceId: tablet.id, manage: false },
        { deviceId: pixel.id, manage: true },
      ],
    },
  ],
};

test("the overview becomes one draft per agent, devices in one order", () => {
  assert.equal(validGrants(overview), true);
  for (const value of [null, {}, { agents: [{ id: "a1" }] }, { agents: "x" }])
    assert.equal(validGrants(value), false, JSON.stringify(value));
  assert.deepEqual(grantsDraft(overview), {
    a2: { devices: [], create: true },
    a1: {
      devices: [
        { deviceId: pixel.id, manage: true },
        { deviceId: tablet.id, manage: false },
      ],
      create: false,
    },
  });
});

test("a device's Access block lists the agents, its creator locked", () => {
  const draft = grantsDraft(overview);
  assert.deepEqual(deviceAgentIds(draft, agents, pixel.id), [scout.id]);
  assert.deepEqual(deviceAgentIds(draft, agents, "d-000000000009"), []);
  withLanguage("en", () =>
    assert.deepEqual(deviceAgentEntries(agents, tablet), [
      { id: home.id, name: "Home", locked: false, notes: [] },
      { id: scout.id, name: "Scout", locked: true, notes: ["created this device"] },
    ]),
  );
  // The creator has no switch: it always manages its own device.
  assert.deepEqual(deviceManageRows(draft, agents, pixel), [
    { id: scout.id, name: "Scout", manage: true },
  ]);
  assert.deepEqual(deviceManageRows(draft, agents, tablet), []);
});

test("granting a device changes only the agents whose grant changes", () => {
  const draft = grantsDraft(overview);
  const both = withDeviceAgents(draft, pixel.id, [home.id, scout.id]);
  assert.equal(both.a1, draft.a1, "Scout keeps its grant as it was");
  assert.deepEqual(both.a2, {
    devices: [{ deviceId: pixel.id, manage: false }],
    create: true,
  });
  const managed = withDeviceManage(both, pixel.id, home.id, true);
  assert.deepEqual(managed.a2.devices, [{ deviceId: pixel.id, manage: true }]);
  const none = withDeviceAgents(managed, pixel.id, []);
  assert.deepEqual(none.a1.devices, [{ deviceId: tablet.id, manage: false }]);
  assert.deepEqual(none.a2.devices, []);
  // An agent the draft does not know stays out of it.
  assert.equal(withDeviceManage(draft, pixel.id, "gone", true), draft);
});

test("Agents may create devices sets each agent's create", () => {
  const draft = grantsDraft(overview);
  assert.deepEqual(creatorIds(draft, agents), [home.id]);
  const next = withCreators(draft, [scout.id]);
  assert.deepEqual(creatorIds(next, agents), [scout.id]);
  assert.deepEqual(next.a1.devices, draft.a1.devices);
  assert.equal(withCreators(draft, [home.id]), draft);
});

test("a save sends each changed agent's whole grant through its route", async () => {
  const base = grantsDraft(overview);
  const values = withCreators(withDeviceAgents(base, pixel.id, [home.id]), []);
  // Scout loses Pixel, Home gains it and loses Create; a deleted device is left out.
  assert.deepEqual(changedGrants(values, base, [pixel]), [
    ["a2", { devices: [{ deviceId: pixel.id, manage: false }], create: false }],
    ["a1", { devices: [], create: false }],
  ]);
  assert.deepEqual(changedGrants(base, base, [pixel, tablet]), []);
  const sent = [];
  const step = grantsStep({
    save: async (changes) => sent.push(...changes),
    devices: () => [pixel, tablet],
  });
  const result = await runSaveChain({
    steps: [step],
    values: { agentGrants: values },
    base: { agentGrants: base },
  });
  assert.equal(result.status, "saved");
  assert.deepEqual(
    sent.map(([id]) => id),
    ["a2", "a1"],
  );
  assert.deepEqual(sent[1][1], {
    devices: [{ deviceId: tablet.id, manage: false }],
    create: false,
  });
  // Unchanged grants send nothing.
  sent.length = 0;
  await runSaveChain({
    steps: [step],
    values: { agentGrants: base },
    base: { agentGrants: base },
  });
  assert.equal(sent.length, 0);
  withLanguage("de", () => assert.equal(step.label, "Zugriff der Agenten"));
});

test("a save sends only the agents the owner touched, whatever changed elsewhere", () => {
  // The draft started from `base`; meanwhile another tab gave Home the Pixel and took
  // Create from it. The owner changed only Scout here.
  const base = grantsDraft(overview);
  const values = withCreators(base, [home.id, scout.id]);
  const elsewhere = {
    ...base,
    a2: { devices: [{ deviceId: pixel.id, manage: true }], create: false },
  };
  assert.deepEqual(changedGrants(values, base, [pixel, tablet]), [
    ["a1", { ...base.a1, create: true }],
  ]);
  // "Overwrite anyway" keeps Home's change from elsewhere: Home is not sent, also
  // when the base already follows the newer value for it.
  const followed = { ...values, a2: elsewhere.a2 };
  assert.deepEqual(
    changedGrants(followed, elsewhere, [pixel, tablet]).map(([id]) => id),
    ["a1"],
  );
});

test("a phone of a paired computer has no reset and delete switch for any agent", () => {
  const draft = grantsDraft(overview);
  assert.deepEqual(deviceManageRows(draft, agents, { ...pixel, kind: "phone" }), []);
});
