import test from "node:test";
import assert from "node:assert/strict";
import { agentDevicesFixture } from "../helpers/agent-devices-fixture.js";
import {
  handBackNotes,
  noteBrowserHandBack,
} from "../../server/features/assistants/browser-hand-back.js";
import { dispatchQueued } from "../../server/features/assistants/queued-dispatch.js";
import { permits, sshOrigin } from "../../server/features/assistants/agent-ssh-origin.js";
import { sftpPermits } from "../../server/features/assistants/agent-sftp-policy.js";
import {
  mailOrigin,
  mailPermits,
} from "../../server/features/assistants/mail/agent-mail-origin.js";
import { turnAudience } from "../../server/features/assistants/reminder-audience.js";
import { ownerTurn } from "../../server/features/assistants/owner-runs.js";
import { directOwnerTurn } from "../../server/features/assistants/goal-turns.js";
import { written } from "../../server/features/assistants/chat-titles.js";
import { internalKinds } from "../../server/features/assistants/conversations.js";

// The note that tells an agent its browser is back after the owner's takeover
// (browser-hand-back.js) is AgentPier's, not the owner's message: it is queued and
// recorded as `browser-hand-back`, and its turn opens no gate that needs the owner's
// own word. Each test sends the note through the real queue and dispatch and reads
// what AgentPier recorded for its turn.
const origin = "browser-hand-back";

// Queues the note for `agent` and lets the real dispatch send it into `chat`:
// `{ request, context, inv }`, the turn's request, its recorded origin and the
// invocation a tool call of that turn carries.
async function noteTurn(f, { agent = f.lead(), chat = f.chat, reason = "owner" } = {}) {
  f.settle();
  assert.ok(noteBrowserHandBack(f.assistants, agent.id, reason), "the note is queued");
  await delivered(f, chat);
  const request = f.assistants.ledger.latestRequest(chat.id);
  assert.equal(request.text, handBackNotes[reason]);
  return {
    request,
    context: f.service.store.context(request.id),
    inv: {
      attemptId: f.assistants.ledger.attemptFor(request.id).id,
      toolCallId: crypto.randomUUID(),
      assertCurrent() {},
    },
  };
}

async function delivered(f, chat) {
  await dispatchQueued(f.assistants, chat.id);
  for (let i = 0; i < 200 && f.assistants.queued.get(chat.id); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(f.assistants.queued.get(chat.id), null);
}

const status = (call) => {
  try {
    call();
    return null;
  } catch (error) {
    return error.status;
  }
};

test("the browser note is queued and recorded under its own origin", async (t) => {
  const f = await agentDevicesFixture(t);
  f.settle();
  for (const reason of ["owner", "timeout"]) {
    assert.ok(noteBrowserHandBack(f.assistants, f.lead().id, reason));
    assert.equal(f.assistants.queued.get(f.chat.id).origin, origin, reason);
    await delivered(f, f.chat);
    const request = f.assistants.ledger.latestRequest(f.chat.id);
    const context = f.service.store.context(request.id);
    assert.equal(context.kind, origin, reason);
    // No turn the owner started, and nothing a team may be built on.
    assert.equal(directOwnerTurn(context), false);
    assert.equal(context.teamAllowed, false);
    f.settle();
  }
  // The chat shows it as an event line, and it names no chat.
  assert.ok(internalKinds.has(origin));
  assert.equal(written.has(origin), false);
});

test("the browser note's turn goes on with the agent's work in the owner's chat", async (t) => {
  const f = await agentDevicesFixture(t);
  const pixel = await f.device("Pixel");
  f.assign(f.lead(), pixel, { manage: true, create: true });
  const { context } = await noteTurn(f);
  // Files, previews, projects and goals: any turn of the owner's chat that is not
  // someone else's content works with the agent's standing grants (owner-runs.js).
  assert.equal(ownerTurn(f.lead(), f.chat, context), true);
  // Devices: use only.
  const turn = (input) => f.invoke(f.lead(), f.chat.runtimeSessionKey, input);
  assert.ok((await turn({ action: "list" })).devices.some((d) => d.id === pixel.id));
  for (const input of [
    { action: "reset", device: "Pixel" },
    { action: "delete", device: "Pixel" },
    { action: "create", name: "Second" },
  ])
    assert.equal(await f.code(turn(input)), "DEVICE_OWNER_TURN_REQUIRED", input.action);
});

test("the browser note's turn gets no SSH, SFTP or mail and manages no reminder or routine", async (t) => {
  const f = await agentDevicesFixture(t);
  const { context } = await noteTurn(f);
  // SSH and SFTP: refused also on a trusted host, where the owner's turn runs
  // commands without a card.
  const ssh = sshOrigin({ context }).class;
  assert.equal(ssh, "refused");
  assert.equal(permits("trusted", ssh), "refuse");
  assert.equal(permits("approval", ssh), "refuse");
  for (const kind of ["read", "write", "delete"])
    assert.equal(sftpPermits("trusted", ssh, kind), "refuse", kind);
  // Mail: neither read nor sent, also to a recipient the rules allow.
  const mail = mailOrigin({ context }).class;
  assert.equal(mail, "refused");
  assert.equal(mailPermits("send", mail, "read", true), "refuse");
  assert.equal(mailPermits("send", mail, "send", true), "refuse");
  // Reminders and routines (reminder-tools.js, native-routines.js): not even listed.
  for (const write of [true, false])
    assert.equal(
      status(() => turnAudience(f.lead(), f.chat, context, write)),
      403,
    );
});

test("the browser note's turn starts no team under the standing authorization", async (t) => {
  const f = await agentDevicesFixture(t);
  const policy = f.service.store.policy(f.parent.id);
  f.service.store.savePolicy(f.parent.id, { autonomous: true }, policy.revision);
  for (const team of f.service.store.list(f.parent.id))
    if (team.kind === "team" && team.phase !== "completed")
      f.service.store.write(team, { phase: "completed" });
  const { inv } = await noteTurn(f);
  const proposed = await f.service.propose(inv, {
    objective: "Review",
    members: [{ name: "Checker", role: "Review", assignment: "Review the page" }],
  });
  const team = f.service.store.get(proposed.id);
  assert.equal(team.authorization, null);
  assert.equal(team.phase, "awaiting_approval");
});

test("an autonomous lead's task from the browser note's turn runs read-only", async (t) => {
  const f = await agentDevicesFixture(t);
  const policy = f.service.store.policy(f.parent.id);
  f.service.store.savePolicy(f.parent.id, { usage: "autonomous" }, policy.revision);
  const { inv } = await noteTurn(f);
  const { requestId } = await f.service.delegate(inv, {
    memberId: f.permanent.id,
    task: "Check the numbers",
  });
  const task = f.service.requests.store.get(requestId);
  assert.equal(task.autonomous, undefined);
  assert.equal(task.ownerProof, null);
  assert.equal(task.writeAllowed, false);
  assert.equal(task.origin.kind, origin);
});

test("a peer task from the browser note's turn in a member's own chat runs read-only", async (t) => {
  const f = await agentDevicesFixture(t);
  const member = f.agentOf(f.permanent);
  const { inv, context } = await noteTurn(f, {
    agent: member,
    chat: f.chatOf(f.permanent),
  });
  const task = f.peerDelegate(inv, f.second);
  const stored = f.service.requests.store.get(task.requestId ?? task.id);
  assert.equal(stored.peerWrites, undefined);
  assert.equal(stored.writeAllowed, false);
  assert.equal(context.kind, origin);
});

test("a goal set in the browser note's turn anchors to the owner's own message", async (t) => {
  const f = await agentDevicesFixture(t);
  f.settle();
  const owners = f.turn("Please book the flight in the browser");
  const own = f.assistants.ledger.getAttempt(owners.attemptId).requestId;
  const { inv, request } = await noteTurn(f);
  await f.service.goal(inv, { action: "set", title: "Flight", done: "Booked" });
  const goal = f.service.goals.store.open(f.chat.id);
  assert.equal(goal.setRequestId, request.id);
  assert.equal(goal.anchorRequestId, own);
});

test("what the owner adds to the waiting browser note makes it their own message", async (t) => {
  const f = await agentDevicesFixture(t);
  f.settle();
  // Held back by a running turn, so that the note waits.
  f.turn("Still working");
  assert.ok(noteBrowserHandBack(f.assistants, f.lead().id, "owner"));
  assert.equal(f.assistants.queued.get(f.chat.id).origin, origin);
  f.assistants.queue(f.chat.id, { text: "Then mail me the receipt" });
  const joined = f.assistants.queued.get(f.chat.id);
  assert.equal(joined.origin, null);
  assert.equal(joined.text, `${handBackNotes.owner}\nThen mail me the receipt`);
  f.settle();
  await delivered(f, f.chat);
  const request = f.assistants.ledger.latestRequest(f.chat.id);
  assert.equal(request.text, joined.text);
  assert.equal(f.service.store.context(request.id).kind, "owner");
});
