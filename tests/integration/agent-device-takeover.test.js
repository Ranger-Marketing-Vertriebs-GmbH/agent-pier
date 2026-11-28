import test from "node:test";
import assert from "node:assert/strict";
import { agentDevicesFixture } from "../helpers/agent-devices-fixture.js";
import {
  announceDeviceHandBack,
  deviceHandBackNote,
  sessionHandBackNote,
  withoutHandBackNote,
} from "../../server/features/devices/device-hand-back.js";
import { dispatchQueued } from "../../server/features/assistants/queued-dispatch.js";
import { toolError } from "../../server/features/assistants/tool-errors.js";

// An agent asks the owner to take a device over (agentpier_device action
// request_takeover), waits while the owner holds it and hears of the hand-back
// (device-hand-back.js), through the real team bridge on a device source in memory.
const owner = { kind: "owner" };
const viewer = () => ({ state() {}, frame() {}, end() {} });

// One call of the bound turn that names `runId`: OpenClaw names the attempt's run,
// Hermes names none.
async function callOfRun(f, runId, input) {
  const { ticket } = f.bridge.prepare({
    agentId: f.lead().runtimeAgentId,
    sessionKey: f.chat.runtimeSessionKey,
    toolCallId: crypto.randomUUID(),
    action: "device",
    ...(runId && { runId }),
  });
  return f.bridge.invoke({ ticket, action: "device", input });
}

for (const [runtime, named] of [
  ["OpenClaw (the call names its run)", true],
  ["Hermes (the call names no run)", false],
])
  test(`an agent asks for a takeover and hears of the hand-back: ${runtime}`, async (t) => {
    const f = await agentDevicesFixture(t);
    const pixel = await f.device("Pixel");
    f.assign(f.lead(), pixel);
    await f.devices.startDevice(pixel.id, { caller: owner });
    const turn = f.turn("Please sign in to the shop on the phone");
    const run = named ? turn.attemptId : null;
    const asked = await callOfRun(f, run, {
      action: "request_takeover",
      device: "Pixel",
      reason: "The shop asks for your password",
    });
    assert.deepEqual(
      { ...asked, note: undefined },
      {
        requested: true,
        held: false,
        device: { id: pixel.id, name: "Pixel" },
        link: `agentpier:device-takeover/${pixel.id}`,
        markdown: `[Take over the device](agentpier:device-takeover/${pixel.id})`,
        note: undefined,
      },
    );
    assert.match(asked.note, /wait/);
    // The owner's views show who asks and why; the agent's own view says so too.
    assert.deepEqual(
      f.devices
        .device(pixel.id)
        .takeoverRequests.map(({ kind, id, name, reason }) => [kind, id, name, reason]),
      [["agent", f.lead().id, f.lead().name, "The shop asks for your password"]],
    );
    assert.equal(
      f.devices.involvement({ kind: "agent", id: f.lead().id }, pixel.id)
        .takeoverRequested,
      true,
    );
    // The owner takes the device: the agent's calls wait.
    const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), {
      holder: "login-1",
    });
    view.take();
    assert.deepEqual(f.devices.device(pixel.id).takeoverRequests, []);
    assert.equal(
      await f.code(callOfRun(f, run, { action: "tap", device: "Pixel", x: 1, y: 1 })),
      "DEVICE_HELD",
    );
    f.settle();
    assert.equal(f.assistants.queued.get(f.chat.id), null);
    // The hand-back queues the note in the chat that asked.
    view.handBack();
    const queued = f.assistants.queued.get(f.chat.id);
    assert.equal(queued.text, deviceHandBackNote({ name: "Pixel" }, "owner"));
    assert.match(queued.text, /handed the Android device "Pixel" back to you/);
    view.close();
  });

test("the request passes the run gate like any use of a device", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  const input = { action: "request_takeover", device: "Pixel" };
  // No device assigned: there is none to ask for.
  assert.equal(await f.code(f.call(input)), "DEVICE_NOT_FOUND");
  assert.equal(await f.code(f.call({ ...input, device: pixel.id })), "DEVICE_FORBIDDEN");
  f.assign(f.lead(), pixel);
  // A turn on someone else's content asks for nothing.
  assert.equal(
    await f.code(f.call(input, { kind: "telegram", forwarded: true })),
    "DEVICE_RUN_FORBIDDEN",
  );
  for (const bad of [
    { ...input, reason: "" },
    { ...input, reason: "x".repeat(301) },
    { ...input, x: 1 },
    { action: "request_takeover" },
  ])
    assert.equal(await f.code(f.call(bad)), "DEVICE_INPUT_INVALID");
  assert.deepEqual(f.devices.device(pixel.id).takeoverRequests, []);
  // Nothing was started or run for it.
  assert.equal((await f.call(input)).requested, true);
  assert.equal(f.devices.device(pixel.id).state, "stopped");
  assert.deepEqual(f.adb, []);
  // While the owner holds the device, the request is noted as waiting.
  await f.devices.startDevice(pixel.id, { caller: owner });
  const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  view.take();
  assert.equal((await f.call(input)).held, true);
  assert.deepEqual(f.devices.device(pixel.id).takeoverRequests, []);
  view.handBack();
  assert.ok(f.assistants.queued.get(f.chat.id));
});

test("a hand-back note goes only to who waited, and never over the owner's message", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  f.assign(f.lead(), pixel);
  await f.devices.startDevice(pixel.id, { caller: owner });
  const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  // Nobody asked and nobody was refused: no chat is woken.
  view.take();
  view.handBack();
  assert.equal(f.assistants.queued.get(f.chat.id), null);
  // An agent that lost the device meanwhile is not told that it is back.
  await f.call({ action: "request_takeover", device: "Pixel" });
  view.take();
  f.grants.set(f.lead().id, { devices: [], create: false });
  view.handBack();
  assert.equal(f.assistants.queued.get(f.chat.id), null);
  f.assign(f.lead(), pixel);
  // The owner queued a message of their own meanwhile: it stays as it is.
  await f.call({ action: "request_takeover", device: "Pixel" });
  view.take();
  f.assistants.queue(f.chat.id, { text: "And then open the cart" });
  view.handBack();
  assert.equal(f.assistants.queued.get(f.chat.id).text, "And then open the cart");
  // A lease that ran out says so in other words.
  assert.match(
    deviceHandBackNote({ name: "Pixel" }, "timeout"),
    /available to you again: the owner no longer uses it/,
  );
  // A reset under the hold: the truth about the device, and nothing to continue on it.
  const reset = deviceHandBackNote({ name: "Pixel" }, "reset");
  assert.match(reset, /has reset the Android device "Pixel"/);
  assert.match(reset, /its apps, data and settings are gone/);
  assert.match(reset, /It is stopped/);
  assert.doesNotMatch(reset, /Continue where you left off/);
});

test("a session's hand-back note is a prompt through the chat delivery, once per takeover", async () => {
  const sent = [];
  const session = {
    id: "s1",
    accountId: "local-codex",
    tool: "codex",
    createdAt: 5,
  };
  const services = {
    devices: { permission: (caller) => ({ use: caller.id !== "s2" }) },
    sessions: {
      get: async (id) => {
        if (id === "gone") throw Object.assign(Error("gone"), { status: 404 });
        return { ...session, id };
      },
    },
    chatDelivery: { send: async (id, body) => sent.push({ id, ...body }) },
  };
  const device = { id: "d-0123456789ab", name: 'Pix"el' };
  const callers = ["s1", "s2", "gone"].map((id) => ({ kind: "session", id, name: "" }));
  await announceDeviceHandBack(services, { device, reason: "owner", callers });
  // Only the session that still may use the device and still exists.
  assert.equal(sent.length, 1);
  const [note] = sent;
  assert.equal(note.id, "s1");
  assert.equal(note.submit, true);
  assert.equal(note.text, sessionHandBackNote(device, "owner"));
  assert.match(
    note.text,
    /^\[AgentPier\] The owner has handed the Android device "Pix\\"el"/,
  );
  assert.match(
    note.deliveryId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  assert.equal(note.deliveryScope, JSON.stringify(["s1", "local-codex", "codex", 5]));
  // A failing delivery never fails the hand-back.
  services.chatDelivery.send = async () => {
    throw Object.assign(Error("no"), { status: 503 });
  };
  const error = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(
      await announceDeviceHandBack(services, { device, reason: "timeout", callers }),
      [null, null],
    );
  } finally {
    console.error = error;
  }
});

test("the hand-back note's turn uses the device and never manages one", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  f.assign(f.lead(), pixel, { manage: true, create: true });
  await f.devices.startDevice(pixel.id, { caller: owner });
  await f.call({ action: "request_takeover", device: "Pixel" });
  const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  view.take();
  view.handBack();
  view.close();
  // The note is queued as AgentPier's, not as the owner's message.
  assert.equal(f.assistants.queued.get(f.chat.id).origin, "device-hand-back");
  // It goes out through the real dispatch and is recorded with an origin of its own.
  f.settle();
  await dispatchQueued(f.assistants, f.chat.id);
  for (let i = 0; i < 200 && f.assistants.queued.get(f.chat.id); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(f.assistants.queued.get(f.chat.id), null);
  const request = f.assistants.ledger.latestRequest(f.chat.id);
  assert.equal(request.text, deviceHandBackNote({ name: "Pixel" }, "owner"));
  assert.equal(f.service.store.context(request.id).kind, "device-hand-back");
  // That turn uses the device ...
  const turn = (input) => f.invoke(f.lead(), f.chat.runtimeSessionKey, input);
  assert.ok((await turn({ action: "list" })).devices.some((d) => d.id === pixel.id));
  // ... and creates, resets and deletes none: the owner wrote no message.
  for (const input of [
    { action: "reset", device: "Pixel" },
    { action: "delete", device: "Pixel" },
    { action: "create", name: "Second" },
  ])
    assert.equal(await f.code(turn(input)), "DEVICE_OWNER_TURN_REQUIRED", input.action);
  f.settle();
  // What the owner adds to a waiting note makes it a message of their own.
  await f.call({ action: "request_takeover", device: "Pixel" });
  const again = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  again.take();
  f.turn("Still working");
  again.handBack();
  again.close();
  assert.equal(f.assistants.queued.get(f.chat.id).origin, "device-hand-back");
  f.assistants.queue(f.chat.id, { text: "Reset it when you are done" });
  const joined = f.assistants.queued.get(f.chat.id);
  assert.equal(joined.origin, null);
  // Only their own words count as written by them (the chat's title).
  assert.equal(withoutHandBackNote(joined.text).trim(), "Reset it when you are done");
  for (const reason of ["owner", "timeout", "reset"])
    assert.equal(
      withoutHandBackNote(deviceHandBackNote({ name: 'A "quoted" one' }, reason)),
      "",
    );
  assert.equal(withoutHandBackNote("Please reset the device"), "Please reset the device");
});

// A session of the agent's that is no chat's: a routine's or a hook's run.
const cronKey = (agent) => `agent:${agent.runtimeAgentId}:cron:job-1:run:r1`;
const runs = {
  // A routine of the agent's own, whose conversation is the agent's chat.
  routine(f) {
    const agent = f.lead();
    f.store.updateAssistant(
      agent.id,
      { capabilities: { ...agent.capabilities, memory: true, reminders: true } },
      agent.revision,
    );
    f.assistants.routines = {
      results: { forConversation: () => [] },
      runOrigin: (a, key) =>
        a.id === agent.id && key === cronKey(a)
          ? {
              binding: { id: "b1", assistantId: a.id, definition: {} },
              conversation: f.chat,
            }
          : null,
    };
    return cronKey(f.lead());
  },
  // A hook's run, whose conversation is the agent's main chat.
  hook(f) {
    const agent = f.lead();
    const key = cronKey(agent);
    const event = { id: "e1", hookId: "h1", assistantId: agent.id, status: "running" };
    const origin = { hook: { id: "h1", enabled: true }, event, conversation: f.chat };
    f.assistants.routines = {
      hooks: {
        events: { byJob: (job) => (job === "job-1" ? event : null) },
        runOrigin: (a, session) => (a.id === agent.id && session === key ? origin : null),
      },
    };
    return key;
  },
  // A run of the owner's chat without a turn: the follow-up after an ended turn.
  "owner-run"(f) {
    f.turn("Start the build", { kind: "owner" });
    f.settle();
    return f.chat.runtimeSessionKey;
  },
};

test("a member's turn on a task may ask for a takeover and earns no turn of its own chat", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  f.assign(f.lead(), pixel);
  await f.devices.startDevice(pixel.id, { caller: owner });
  const member = f.permanent;
  // A task of the lead's that passes the device on; the member's turn on it runs.
  f.settle();
  const inv = f.turn("Please have the app checked on the phone", { kind: "owner" });
  await f.service.delegate(inv, {
    memberId: member.id,
    task: "Check the app on the phone",
    access: { devices: ["Pixel"] },
  });
  const chat = f.chatOf(member);
  const run = (input) => f.invoke(f.agentOf(member), chat.runtimeSessionKey, input);
  const asked = await run({ action: "request_takeover", device: "Pixel" });
  assert.equal(asked.requested, true);
  assert.match(asked.note, /no message/i);
  const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  view.take();
  assert.equal(
    await f.code(run({ action: "tap", device: "Pixel", x: 1, y: 1 })),
    "DEVICE_HELD",
  );
  // The note would start a turn of the member's own chat, which is not the task's.
  view.handBack();
  view.close();
  assert.equal(f.assistants.queued.get(chat.id), null);
  assert.equal(f.assistants.queued.get(f.chat.id), null);
});

for (const kind of Object.keys(runs))
  test(`a ${kind}'s run may ask for a takeover and earns no turn in the chat for it`, async (t) => {
    const f = await agentDevicesFixture(t);
    const pixel = await f.device("Pixel");
    f.assign(f.lead(), pixel);
    await f.devices.startDevice(pixel.id, { caller: owner });
    const key = runs[kind](f);
    const run = (input) => f.invoke(f.lead(), key, input);
    // The request is allowed and shows to the owner; its answer promises no message.
    const asked = await run({ action: "request_takeover", device: "Pixel" });
    assert.equal(asked.requested, true);
    assert.doesNotMatch(asked.note, /A message tells you/);
    assert.match(asked.note, /no message/i);
    assert.equal(f.devices.device(pixel.id).takeoverRequests.length, 1);
    const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
    view.take();
    // Refused while the owner holds the device, again without the promise.
    const refused = await run({ action: "tap", device: "Pixel", x: 1, y: 1 }).then(
      () => null,
      (error) => toolError(error),
    );
    assert.equal(refused.code, "DEVICE_HELD");
    assert.doesNotMatch(refused.reason, /you get a message/);
    // The run is over when the device is back: no note, so no further turn that
    // would be the main chat's, with that chat's rights.
    view.handBack();
    view.close();
    assert.equal(f.assistants.queued.get(f.chat.id), null);
  });

test("a chat turn that waits still hears of the hand-back after a hook's run was refused", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  f.assign(f.lead(), pixel);
  await f.devices.startDevice(pixel.id, { caller: owner });
  await f.call({ action: "request_takeover", device: "Pixel" });
  const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  view.take();
  const key = runs.hook(f);
  assert.equal(
    await f.code(f.invoke(f.lead(), key, { action: "tap", device: "Pixel", x: 1, y: 1 })),
    "DEVICE_HELD",
  );
  view.handBack();
  view.close();
  assert.equal(f.assistants.queued.get(f.chat.id)?.origin, "device-hand-back");
});

test("a reset under the owner's hold reaches the agent as a note of its own, after the reset", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  f.assign(f.lead(), pixel);
  await f.devices.startDevice(pixel.id, { caller: owner });
  await f.call({ action: "request_takeover", device: "Pixel" });
  const view = f.services.deviceLiveView.subscribe(pixel.id, viewer(), { holder: "h" });
  view.take();
  await f.devices.reset(pixel.id, { caller: owner });
  view.close();
  const queued = f.assistants.queued.get(f.chat.id);
  assert.equal(queued.text, deviceHandBackNote({ name: "Pixel" }, "reset"));
  assert.equal(queued.origin, "device-hand-back");
});

test("two devices handed back before the agent is idle make one note that names both", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  const tablet = await f.device("Tablet");
  f.assign(f.lead(), pixel);
  f.assign(f.lead(), tablet);
  await f.devices.startDevice(pixel.id, { caller: owner });
  await f.devices.startDevice(tablet.id, { caller: owner });
  await f.call({ action: "request_takeover", device: "Pixel" });
  await f.call({ action: "request_takeover", device: "Tablet" });
  const views = [pixel, tablet].map((device) =>
    f.services.deviceLiveView.subscribe(device.id, viewer(), { holder: "h" }),
  );
  for (const view of views) view.take();
  // The agent works: nothing queued goes out meanwhile.
  f.turn("Still working");
  views[0].handBack();
  views[1].handBack();
  const first = deviceHandBackNote({ name: "Pixel" }, "owner");
  const second = deviceHandBackNote({ name: "Tablet" }, "owner");
  const queued = f.assistants.queued.get(f.chat.id);
  assert.equal(queued.text, `${first}\n${second}`);
  assert.equal(queued.origin, "device-hand-back");
  // Neither note is the owner's writing (the chat's title).
  assert.equal(withoutHandBackNote(queued.text), "");
  assert.equal(withoutHandBackNote(`${queued.text}\nAnd reset it`), "And reset it");
  // The same device handed back again while its note waits is not named twice.
  views[0].take();
  assert.equal(
    await f.code(
      f.invoke(f.lead(), f.chat.runtimeSessionKey, {
        action: "tap",
        device: "Pixel",
        x: 1,
        y: 1,
      }),
    ),
    "DEVICE_HELD",
  );
  views[0].handBack();
  assert.equal(f.assistants.queued.get(f.chat.id).text, `${first}\n${second}`);
  for (const view of views) view.close();
});

test("a device note waits behind the owner's queued message instead of being dropped", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  const tablet = await f.device("Tablet");
  f.assign(f.lead(), pixel);
  f.assign(f.lead(), tablet);
  await f.devices.startDevice(pixel.id, { caller: owner });
  await f.devices.startDevice(tablet.id, { caller: owner });
  await f.call({ action: "request_takeover", device: "Pixel" });
  await f.call({ action: "request_takeover", device: "Tablet" });
  const views = [pixel, tablet].map((device) =>
    f.services.deviceLiveView.subscribe(device.id, viewer(), { holder: "h" }),
  );
  for (const view of views) view.take();
  f.turn("Still working");
  // The owner's own message waits in the chat: it is never joined with a note.
  f.assistants.queue(f.chat.id, { text: "And then open the cart" });
  for (const view of views) view.handBack();
  const owners = f.assistants.queued.get(f.chat.id);
  assert.equal(owners.text, "And then open the cart");
  assert.equal(owners.origin, null);
  // Once the owner's message has left the queue (sent, or taken back), the note for
  // both devices takes its place and goes out as AgentPier's.
  f.assistants.takeBackQueued(f.chat.id);
  const note = f.assistants.queued.get(f.chat.id);
  assert.equal(
    note.text,
    [pixel, tablet]
      .map((device) => deviceHandBackNote({ name: device.name }, "owner"))
      .join("\n"),
  );
  assert.equal(note.origin, "device-hand-back");
  // Nothing is left to queue again afterwards.
  f.assistants.takeBackQueued(f.chat.id);
  assert.equal(f.assistants.queued.get(f.chat.id), null);
  for (const view of views) view.close();
});
