import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { as, chatFixture, sharedAgentOfTwo, userAgent } from "../helpers/user-chats.js";
import { signedInUser, upgradeStatus } from "../helpers/users.js";
import {
  handBackNotes,
  noteBrowserHandBack,
} from "../../server/features/assistants/browser-hand-back.js";
import { dispatchQueued } from "../../server/features/assistants/queued-dispatch.js";
import { turnAudience } from "../../server/features/assistants/reminder-audience.js";
import { directTurn } from "../../server/features/assistants/memory-write-policy.js";
import {
  foreignOrigin,
  restrictedUserTurn,
} from "../../server/features/assistants/owner-runs.js";
import { peerTurn } from "../../server/features/assistants/peer-request-rules.js";
import { sessionContext } from "../../server/features/assistants/coding-sessions/session-turns.js";
import { deviceOrigin } from "../../server/features/assistants/agent-device-origin.js";
import { writeRefusals } from "../../server/features/assistants/team-plugin/tool-guard.js";

const stream = (agentId) => `/api/assistants/${agentId}/browser-stream`;
const opens = (f, endpoint, cookie) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(f.url.replace("http", "ws") + endpoint, {
      headers: { cookie, origin: f.url },
    });
    socket.on("open", () => resolve(socket));
    socket.on("unexpected-response", (_req, res) =>
      reject(new Error(`refused ${res.statusCode}`)),
    );
    socket.on("error", () => {});
  });
// The close code, or "open" when the socket stayed open.
const closing = (socket) =>
  Promise.race([
    new Promise((resolve) => socket.on("close", resolve)),
    new Promise((resolve) => setTimeout(() => resolve("open"), 3000).unref()),
  ]);

// A shared agent whose users each have a turn running in their own chat.
async function busyFamily(f) {
  const family = await sharedAgentOfTwo(f);
  const turn = async ({ cookie }) => {
    const request = as(f, cookie);
    const { id } = await (
      await request(`/api/me/agents/${family.agent.id}/conversation`, { method: "POST" })
    ).json();
    await request(`/api/me/conversations/${id}/messages`, {
      method: "POST",
      body: { clientRequestId: `turn-${id}`, text: "Look this up" },
    });
    return f.application.assistants.store.getConversation(id);
  };
  const annaChat = await turn(family.anna);
  const benChat = await turn(family.ben);
  // What the tool guard reports when a turn calls the browser (team-bridge.js).
  const drive = (chat) =>
    f.application.assistantTeams.bridge.noteDriver({
      agentId: family.agent.runtimeAgentId,
      sessionKey: chat.runtimeSessionKey,
    });
  return { ...family, annaChat, benChat, drive };
}

test("A watches the shared agent's browser while her turn drives it; B and the owner are refused", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, ben, agent, annaChat, drive } = await busyFamily(f);
  // Nobody's turn drives it yet: the owner may watch, the users not.
  assert.equal(await upgradeStatus(f, stream(agent.id), anna.cookie), 404);
  drive(annaChat);
  assert.equal(f.application.assistants.liveView.driver(agent.id), anna.user.id);
  const socket = await opens(f, stream(agent.id), anna.cookie);
  socket.terminate();
  assert.equal(await upgradeStatus(f, stream(agent.id), ben.cookie), 404);
  assert.equal(await upgradeStatus(f, stream(agent.id), f.cookie), 404);
  const status = await (
    await as(f, anna.cookie)(`/api/me/agents/${agent.id}/browser`)
  ).json();
  assert.equal(status.watchable, true);
  const other = await (
    await as(f, ben.cookie)(`/api/me/agents/${agent.id}/browser`)
  ).json();
  assert.equal(other.watchable, false);
});

test("after B's turn takes the browser, A is refused", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, ben, agent, annaChat, benChat, drive } = await busyFamily(f);
  drive(annaChat);
  const socket = await opens(f, stream(agent.id), anna.cookie);
  const closed = new Promise((resolve) => socket.on("close", resolve));
  drive(benChat);
  assert.equal(await closed, 1008);
  assert.equal(await upgradeStatus(f, stream(agent.id), anna.cookie), 404);
  const own = await opens(f, stream(agent.id), ben.cookie);
  own.terminate();
});

test("a user's hold on the shared browser ends after the hand-back lease", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, agent, annaChat, drive } = await busyFamily(f);
  const live = f.application.assistants.liveView;
  live.driverMs = 50;
  drive(annaChat);
  const socket = await opens(f, stream(agent.id), anna.cookie);
  const closed = new Promise((resolve) => socket.on("close", resolve));
  assert.equal(await upgradeStatus(f, stream(agent.id), f.cookie), 404);
  // Her turn made no browser call since: the browser is the owner's again.
  assert.equal(await closed, 1008);
  assert.equal(live.driver(agent.id), null);
  assert.equal(await upgradeStatus(f, stream(agent.id), anna.cookie), 404);
  const owner = await opens(f, stream(agent.id), f.cookie);
  owner.terminate();
});

test("the owner cannot watch an own user agent's browser without opt-in", async (t) => {
  const { f } = await chatFixture(t);
  const { anna } = await sharedAgentOfTwo(f);
  const created = await f.request("/api/user-agents", {
    method: "POST",
    body: {
      name: "Own",
      instructions: "",
      model: f.application.assistants.store.listAssistants()[0].model,
      userAccess: { mode: "own", members: [{ userId: anna.user.id, level: "chat" }] },
    },
  });
  const agent = await created.json();
  assert.equal(await upgradeStatus(f, stream(agent.id), f.cookie), 404);
  const socket = await opens(f, stream(agent.id), anna.cookie);
  socket.terminate();
  await f.request(`/api/users/${anna.user.id}/owner-may-read`, {
    method: "PUT",
    body: { enabled: true },
  });
  const owner = await opens(f, stream(agent.id), f.cookie);
  owner.terminate();
});

test("hand-back notes land in the driver's chat", async (t) => {
  const { f } = await chatFixture(t);
  const { agent, annaChat, benChat, drive } = await busyFamily(f);
  drive(benChat);
  const assistants = f.application.assistants;
  assert.ok(noteBrowserHandBack(assistants, agent.id, "owner"));
  assert.ok(assistants.queued.get(benChat.id));
  // AgentPier's note, not his message: queued under its own origin, as in the
  // owner's chat (browser-hand-back.js).
  assert.equal(assistants.queued.get(benChat.id).origin, "browser-hand-back");
  assert.equal(assistants.queued.get(annaChat.id), null);
});

// Ends the running turn of `chat` and sends what its queue holds.
async function finishTurn(f, gateway, chat) {
  const assistants = f.application.assistants;
  const request = assistants.ledger.latestRequest(chat.id);
  const attempt = assistants.ledger.attemptFor(request.id);
  gateway.runs[attempt.runtimeRunId] = { status: "ok" };
  await assistants.reconcile();
  await dispatchQueued(assistants, chat.id);
  for (let i = 0; i < 200 && assistants.queued.get(chat.id)?.state === "sending"; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const sent = assistants.ledger.latestRequest(chat.id);
  return { request: sent, context: assistants.teams.store.context(sent.id) };
}

test("the browser note's turn in a user's chat keeps her id, not her own message's rights", async (t) => {
  const { f, gateway } = await chatFixture(t);
  const { ben, agent, benChat, drive } = await busyFamily(f);
  const assistants = f.application.assistants;
  const store = assistants.store;
  store.updateAssistant(
    agent.id,
    { capabilities: { memory: true, reminders: true, browser: true } },
    store.getAssistant(agent.id).revision,
  );
  drive(benChat);
  assert.ok(noteBrowserHandBack(assistants, agent.id, "timeout"));
  const { request, context } = await finishTurn(f, gateway, benChat);
  assert.equal(request.text, handBackNotes.userTimeout);
  assert.deepEqual(
    { kind: context.kind, userId: context.userId, teamAllowed: context.teamAllowed },
    { kind: "browser-hand-back", userId: ben.user.id, teamAllowed: false },
  );
  // Not his own message: no memory written, no reminder or routine listed or
  // changed, and what is closed to his own turns stays closed.
  const current = store.getAssistant(agent.id);
  assert.equal(directTurn(context, current), false);
  for (const write of [true, false])
    assert.throws(
      () => turnAudience(current, benChat, context, write),
      (error) => error.status === 403,
    );
  assert.equal(restrictedUserTurn(context), true);
  assert.equal(foreignOrigin(context), true);
  assert.equal(peerTurn(null, { origin: context }), false);
  assert.equal(deviceOrigin(context), false);
  // The browser task goes on: his chat's turn reaches the agent's folders like
  // his own message does (workspace-calls.js) ...
  const inv = {
    attemptId: assistants.ledger.attemptFor(request.id).id,
    assertCurrent() {},
  };
  const ctx = assistants.workflows.context(inv);
  assert.equal(ctx.conversationId, benChat.id);
  assert.equal(ctx.origin.kind, "browser-hand-back");
  // ... but starts no coding session, as his own turn starts none.
  assert.throws(
    () => sessionContext(assistants.workflows, inv),
    (error) => error.status === 403,
  );
  // Through the real write guard's policy: the agent's workspace files are written
  // as his own turn writes them, its memory is not, and the refusal names his own
  // messages, not the owner's, with the chat's note that it was not saved.
  const bridge = f.application.assistantTeams.bridge;
  await bridge.start();
  t.after(() => bridge.close());
  const write = (target) =>
    bridge.toolPolicy({
      agentId: current.runtimeAgentId,
      sessionKey: benChat.runtimeSessionKey,
      toolName: "write",
      path: target,
    });
  assert.deepEqual(await write("flights/booking.md"), { allow: true });
  for (const target of ["MEMORY.md", "memory/2026-11-29.md"])
    assert.deepEqual(await write(target), { allow: false, reason: "user" }, target);
  assert.doesNotMatch(writeRefusals.user, /owner/i);
  const notes = (
    await (await as(f, ben.cookie)(`/api/me/conversations/${benChat.id}/messages`)).json()
  ).messages.filter((m) => m.event === "memory-note");
  assert.deepEqual(
    notes.map((m) => m.reason),
    ["automatic"],
  );
  // Once he no longer uses the agent, it does not.
  const members = current.userAccess.members.filter((m) => m.userId !== ben.user.id);
  const removed = await f.request(`/api/user-agents/${agent.id}/access`, {
    method: "PUT",
    body: {
      userAccess: { mode: "shared", members },
      revision: store.getAssistant(agent.id).revision,
    },
  });
  assert.equal(removed.status, 200, await removed.clone().text());
  assert.throws(
    () => assistants.workflows.context(inv),
    (error) => error.status === 403,
  );
});

test("the browser note shows in her chat as an event line, not her message", async (t) => {
  const { f, gateway } = await chatFixture(t);
  const { ben, agent, benChat, drive } = await busyFamily(f);
  drive(benChat);
  assert.ok(noteBrowserHandBack(f.application.assistants, agent.id, "owner"));
  const { request } = await finishTurn(f, gateway, benChat);
  const history = await (
    await as(f, ben.cookie)(`/api/me/conversations/${benChat.id}/messages`)
  ).json();
  const listed = history.requests.find((r) => r.id === request.id);
  assert.equal(listed.internal, "browser-hand-back");
  assert.equal(listed.text, undefined);
});

test("what she adds to the waiting browser note makes it her own message", async (t) => {
  const { f, gateway } = await chatFixture(t);
  const { ben, agent, benChat, drive } = await busyFamily(f);
  const assistants = f.application.assistants;
  drive(benChat);
  assert.ok(noteBrowserHandBack(assistants, agent.id, "owner"));
  const added = await as(f, ben.cookie)(`/api/me/conversations/${benChat.id}/queued`, {
    method: "POST",
    body: { text: "Then book the window seat" },
  });
  assert.equal(added.status, 200, await added.clone().text());
  const joined = assistants.queued.get(benChat.id);
  assert.equal(joined.origin, null);
  assert.equal(joined.text, `${handBackNotes.user}\nThen book the window seat`);
  const { request, context } = await finishTurn(f, gateway, benChat);
  assert.equal(request.text, joined.text);
  assert.equal(context.kind, "user");
  assert.equal(context.userId, ben.user.id);
});

test("a browser note waits behind the message already queued in the chat", async (t) => {
  const { f, gateway } = await chatFixture(t);
  const { ben, agent, benChat, drive } = await busyFamily(f);
  const assistants = f.application.assistants;
  drive(benChat);
  // His own message waits for the running turn.
  const queued = await as(f, ben.cookie)(`/api/me/conversations/${benChat.id}/queued`, {
    method: "POST",
    body: { text: "And compare the prices" },
  });
  assert.equal(queued.status, 200, await queued.clone().text());
  // The note neither replaces nor joins it, and is not dropped: it waits behind.
  assert.equal(noteBrowserHandBack(assistants, agent.id, "owner"), null);
  const waiting = assistants.queued.get(benChat.id);
  assert.equal(waiting.text, "And compare the prices");
  assert.equal(waiting.origin, null);
  // His message goes out first, as his own turn ...
  const first = await finishTurn(f, gateway, benChat);
  assert.equal(first.request.text, "And compare the prices");
  assert.equal(first.context.kind, "user");
  // ... and the note takes the queue's place, under its own origin.
  const note = assistants.queued.get(benChat.id);
  assert.equal(note.text, handBackNotes.user);
  assert.equal(note.origin, "browser-hand-back");
  const second = await finishTurn(f, gateway, benChat);
  assert.equal(second.request.text, handBackNotes.user);
  assert.equal(second.context.kind, "browser-hand-back");
  assert.equal(second.context.userId, ben.user.id);
  assert.equal(assistants.queued.get(benChat.id), null);
});

test("a user's routine on a shared agent hands the browser to her, not the owner", async (t) => {
  const { f } = await chatFixture(t);
  const anna = await signedInUser(f, "Anna");
  const ben = await signedInUser(f, "Ben");
  const agent = await userAgent(
    f,
    {
      mode: "shared",
      members: [
        { userId: anna.user.id, level: "personalize" },
        { userId: ben.user.id, level: "personalize" },
      ],
    },
    { capabilities: { memory: false, reminders: true } },
  );
  const request = as(f, anna.cookie);
  await request(`/api/me/agents/${agent.id}/conversation`, { method: "POST" });
  const created = await request(`/api/me/agents/${agent.id}/routines`, {
    method: "POST",
    body: {
      clientRequestId: "bank-request",
      name: "bank",
      prompt: "Check my bank",
      trigger: { kind: "cron", expr: "0 9 * * *", tz: "Europe/Berlin" },
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const binding = f.application.assistants.reminders.bindings.get(
    (await created.json()).id,
  );
  const runtimeAgentId = f.application.assistants.store.getAssistant(
    agent.id,
  ).runtimeAgentId;
  f.application.assistantTeams.bridge.noteDriver({
    agentId: runtimeAgentId,
    sessionKey: `agent:${runtimeAgentId}:cron:${binding.nativeId}:run:r1`,
  });
  assert.equal(f.application.assistants.liveView.driver(agent.id), anna.user.id);
  assert.equal(await upgradeStatus(f, stream(agent.id), f.cookie), 404);
  const socket = await opens(f, stream(agent.id), anna.cookie);
  socket.terminate();
});

// Anna's own agent under her opt-in, its browser open in the owner's view.
async function ownersView(f) {
  const anna = await signedInUser(f, "Anna");
  const agent = await userAgent(f, {
    mode: "own",
    members: [{ userId: anna.user.id, level: "chat" }],
  });
  await f.request(`/api/users/${anna.user.id}/owner-may-read`, {
    method: "PUT",
    body: { enabled: true },
  });
  return { anna, agent, socket: await opens(f, stream(agent.id), f.cookie) };
}

test("under the opt-in the owner watches a user's own agent's browser, never drives it", async (t) => {
  const { f } = await chatFixture(t);
  const { socket } = await ownersView(f);
  const errors = [];
  socket.on("message", (data, binary) => {
    if (binary) return;
    const message = JSON.parse(String(data));
    if (message.type === "error") errors.push(message.code);
  });
  // Stopping the browser is driving it too.
  const types = ["take", "start", "stop", "handBack", "key"];
  for (const type of types) socket.send(JSON.stringify({ type, key: "a" }));
  for (let i = 0; i < 100 && errors.length < types.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  socket.terminate();
  assert.deepEqual(
    errors,
    types.map(() => "VIEW_ONLY"),
  );
});

// The first state message a new view of `endpoint` gets.
const firstState = (f, endpoint, cookie) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(f.url.replace("http", "ws") + endpoint, {
      headers: { cookie, origin: f.url },
    });
    socket.on("message", (data, binary) => {
      if (binary) return;
      const message = JSON.parse(String(data));
      if (message.type !== "state") return;
      socket.terminate();
      resolve(message.state);
    });
    socket.on("unexpected-response", (_req, res) =>
      reject(new Error(`refused ${res.statusCode}`)),
    );
    socket.on("error", () => {});
  });

test("the owner's view of a user's own agent's browser says it only watches", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, agent, socket } = await ownersView(f);
  socket.terminate();
  assert.equal((await firstState(f, stream(agent.id), f.cookie)).viewOnly, true);
  // She drives her own agent's browser: her view is not view-only.
  assert.equal((await firstState(f, stream(agent.id), anna.cookie)).viewOnly, undefined);
});

test("under the opt-in the owner's view never moves a user's own agent's browser tab", async (t) => {
  const { f } = await chatFixture(t);
  const { agent, socket } = await ownersView(f);
  const errors = [];
  socket.on("message", (data, binary) => {
    if (binary) return;
    const message = JSON.parse(String(data));
    if (message.type === "error") errors.push(message.code);
  });
  socket.send(JSON.stringify({ type: "select", targetId: "tab-b" }));
  socket.send(JSON.stringify({ type: "follow" }));
  for (let i = 0; i < 100 && errors.length < 2; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  socket.terminate();
  assert.deepEqual(errors, ["VIEW_ONLY", "VIEW_ONLY"]);
  assert.equal(
    f.application.assistants.liveView.streams.get(agent.id)?.pinned ?? null,
    null,
  );
});

test("a hand-back note reaches a user's own agent without a recorded driver", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, agent, socket } = await ownersView(f);
  socket.terminate();
  const request = as(f, anna.cookie);
  const { id } = await (
    await request(`/api/me/agents/${agent.id}/conversation`, { method: "POST" })
  ).json();
  const assistants = f.application.assistants;
  assert.equal(assistants.liveView.driver(agent.id), null);
  assert.ok(noteBrowserHandBack(assistants, agent.id, "owner"));
  assert.ok(assistants.queued.get(id));
});

test("turning the opt-in off closes the owner's view of a user's own agent's browser", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, agent, socket } = await ownersView(f);
  const closed = closing(socket);
  const off = await f.request(`/api/users/${anna.user.id}/owner-may-read`, {
    method: "PUT",
    body: { enabled: false },
  });
  assert.equal(off.status, 200, await off.clone().text());
  assert.equal(await closed, 1008);
  assert.equal(await upgradeStatus(f, stream(agent.id), f.cookie), 404);
});

test("the owner's driving view closes once a shared agent becomes a user's own under her opt-in", async (t) => {
  const { f } = await chatFixture(t);
  const anna = await signedInUser(f, "Anna");
  const members = [{ userId: anna.user.id, level: "chat" }];
  const agent = await userAgent(f, { mode: "shared", members });
  await f.request(`/api/users/${anna.user.id}/owner-may-read`, {
    method: "PUT",
    body: { enabled: true },
  });
  // Nobody drives the shared agent: the owner's view may take over.
  const socket = await opens(f, stream(agent.id), f.cookie);
  const closed = closing(socket);
  const switched = await f.request(`/api/user-agents/${agent.id}/access`, {
    method: "PUT",
    body: {
      userAccess: { mode: "own", members },
      revision: f.application.assistants.store.getAssistant(agent.id).revision,
    },
  });
  assert.equal(switched.status, 200, await switched.clone().text());
  // Still admitted, now to watch: a close the page reconnects after.
  assert.equal(await closed, 4000);
  // He reconnects view-only: watching, never driving.
  const again = await opens(f, stream(agent.id), f.cookie);
  const error = new Promise((resolve) =>
    again.on("message", (data, binary) => {
      if (!binary && JSON.parse(String(data)).type === "error")
        resolve(JSON.parse(String(data)).code);
    }),
  );
  again.send(JSON.stringify({ type: "take" }));
  assert.equal(await error, "VIEW_ONLY");
  again.terminate();
});

test("her browser page tells an idle shared browser from one someone else drives", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, agent, benChat, drive } = await busyFamily(f);
  const status = async () =>
    (await as(f, anna.cookie)(`/api/me/agents/${agent.id}/browser`)).json();
  // Without the browser capability there is nothing to wait for.
  assert.deepEqual([(await status()).watchable, (await status()).reason], [false, "off"]);
  const store = f.application.assistants.store;
  const current = store.getAssistant(agent.id);
  store.updateAssistant(
    agent.id,
    { capabilities: { memory: false, reminders: false, browser: true } },
    current.revision,
  );
  // Nobody's turn drives it: idle, not someone else's.
  assert.equal((await status()).reason, "idle");
  drive(benChat);
  assert.equal((await status()).reason, "busy");
});

test("her browser page says busy while the owner's own chat drives a shared browser", async (t) => {
  const { f } = await chatFixture(t);
  const { anna, agent } = await busyFamily(f);
  const store = f.application.assistants.store;
  store.updateAssistant(
    agent.id,
    { capabilities: { memory: false, reminders: false, browser: true } },
    store.getAssistant(agent.id).revision,
  );
  const live = f.application.assistants.liveView;
  let clock = 1000;
  live.now = () => clock;
  const status = async () =>
    (await as(f, anna.cookie)(`/api/me/agents/${agent.id}/browser`)).json();
  assert.equal((await status()).reason, "idle");
  const ownerChat = store.saveConversation({
    assistantId: agent.id,
    runtimeSessionKey: "owner-browser",
  });
  f.application.assistantTeams.bridge.noteDriver({
    agentId: agent.runtimeAgentId,
    sessionKey: ownerChat.runtimeSessionKey,
  });
  assert.equal(live.driver(agent.id), null);
  assert.equal((await status()).reason, "busy");
  // Once his turn has not used it for the hold, it is idle again.
  clock += live.driverMs;
  assert.equal((await status()).reason, "idle");
});
