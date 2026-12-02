import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RequestBroker } from "../../server/features/requests/request-broker.js";
import { NativeRequestChannel } from "../../server/features/requests/native-channel.js";
import { SessionActivity } from "../../server/features/sessions/session-activity.js";
import { ChatEvents } from "../../server/features/chat/chat-events.js";
import { OwnerInbox } from "../../server/features/inbox/owner-inbox.js";
import { inboxTopic } from "../../server/features/inbox/live-topics.js";

const permission = {
  kind: "permission",
  options: [
    { id: "allow", label: "Allow" },
    { id: "deny", label: "Deny" },
  ],
  subject: { tool: "Bash", command: "npm test" },
};

async function until(read, predicate, message) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error(`Timed out waiting for ${message}`);
}

/**
 * One running Claude session wired as services.js wires it: the broker's requests,
 * the session activity (the CLI's hook report and a still screen) and the inbox.
 */
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-terminal-wait-"));
  const session = {
    id: "alpha",
    name: "Fix login",
    tool: "claude",
    accountId: "account",
    status: "running",
    nativeRequests: { enabled: true },
  };
  const sessions = { get: async () => session, list: async () => [session] };
  let inbox;
  const audit = [];
  const broker = new RequestBroker({
    dataDir: root,
    sessions,
    onEvent: (event) => {
      audit.push(event.action);
      inbox?.changed(event.sessionId);
    },
  });
  const launch = await broker.prepare({
    id: "alpha",
    account: { id: "account", tool: "claude" },
    cwd: root,
    launch: { command: "/fixture/cli", args: [], env: {} },
  });
  const channel = new NativeRequestChannel({ env: launch.env });
  await channel.ready;
  const chatEvents = new ChatEvents();
  // The CLI's latest hook report (native-session-activity.js).
  let hook = { state: "working", event: "UserPromptSubmit", at: Date.now() };
  const activity = new SessionActivity({
    sessions,
    screen: async () => "",
    hooks: async () => hook,
    pending: (id) => broker.hasPending(id),
  });
  const services = { sessions, requests: broker, activity, chatEvents };
  inbox = services.inbox = new OwnerInbox({
    services,
    intervalMs: 0,
    debounceMs: 5,
    maxAgeMs: 0,
  });
  const report = (next) => {
    hook = { ...next, at: Date.now() };
    chatEvents.publish("alpha", "native-activity");
  };
  t.after(async () => {
    inbox.close();
    channel.close();
    await broker.close();
    chatEvents.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { inbox, broker, channel, report, audit, services };
}

test("a handed-off approval waits in the inbox as the terminal's until answered there", async (t) => {
  const { inbox, broker, channel, report, audit, services } = await fixture(t);
  const pushed = [];
  t.after(inbox.subscribe((event) => pushed.push(event)));
  const delivered = [];
  channel.publish("permit", permission, async (answer) => delivered.push(answer));
  report({ state: "waiting", event: "PermissionRequest" });
  const asked = await until(
    () => inbox.snapshot(),
    (s) => s.items.some((i) => i.type === "approval"),
    "the approval",
  );
  // The open request is the only item: the wait is not listed twice.
  assert.deepEqual(
    asked.items.map((i) => i.type),
    ["approval"],
  );
  const request = asked.items[0];

  // Opening the Terminal tab hands the approval to Claude's own dialog.
  await broker.answer("alpha", request.id, { expectedRevision: 1 }, true);
  assert.deepEqual(delivered, [{ handoff: true }]);
  assert.ok(audit.includes("request.handed-off"));
  await until(
    async () => pushed,
    (p) => p.some((e) => e.counts.approvals === 1 && e.revision > asked.revision),
    "the pushed handoff",
  );
  const handed = await inbox.snapshot();
  assert.deepEqual(handed.counts, {
    all: 1,
    questions: 0,
    approvals: 1,
    gates: 0,
    agents: 0,
  });
  const [wait] = handed.items;
  assert.equal(wait.type, "terminal");
  assert.equal(wait.id, "alpha");
  assert.equal(wait.kind, "approval");
  assert.equal(wait.source.name, "Fix login");
  assert.equal(wait.link, "/sessions/alpha/terminal");
  // The live `inbox` topic reads the same value.
  const topic = inboxTopic(services);
  assert.deepEqual((await topic.read()).items, handed.items);
  // And so does the session's own reading: both say waiting.
  assert.equal((await services.activity.read("alpha")).state, "waiting");

  // The owner answers in the terminal; the CLI goes on and reports the turn's end.
  const before = pushed.length;
  report({ state: "idle", event: "Stop" });
  await until(
    async () => pushed.slice(before),
    (p) => p.some((e) => e.counts.all === 0),
    "the pushed end of the wait",
  );
  assert.deepEqual((await inbox.snapshot()).items, []);
});

test("a dialog only seen on screen adds nothing to the inbox", async (t) => {
  const { inbox, services, report } = await fixture(t);
  // A model picker the owner opened: the screen waits, the CLI reported no dialog.
  services.activity.screen = async () =>
    [
      " Select model",
      " ❯ 1. Default (recommended)",
      "   2. Opus",
      "",
      " Enter to confirm · Esc to cancel",
    ].join("\n");
  report({ state: "idle", event: "Stop" });
  const reading = await services.activity.read("alpha");
  assert.equal(reading.state, "waiting");
  assert.equal(reading.source, "native-terminal");
  assert.deepEqual((await inbox.snapshot()).items, []);
});

test("a listed session's report reads only its terminal wait, not every source", async (t) => {
  const { inbox, services, report } = await fixture(t);
  const pushed = [];
  t.after(inbox.subscribe((event) => pushed.push(event)));
  // The first computation lists the running sessions.
  assert.deepEqual((await inbox.snapshot()).items, []);
  let lists = 0;
  const list = services.sessions.list;
  services.sessions.list = async () => {
    lists += 1;
    return list();
  };
  report({ state: "waiting", event: "PermissionRequest" });
  await until(
    async () => pushed,
    (p) => p.some((e) => e.counts.approvals === 1),
    "the pushed terminal wait",
  );
  assert.equal(lists, 0);
  report({ state: "idle", event: "Stop" });
  await until(
    async () => pushed,
    (p) => p.at(-1).counts.all === 0,
    "the pushed end of the wait",
  );
  assert.equal(lists, 0);
  // An unknown session's report reads every source again.
  services.chatEvents.publish("beta", "native-activity");
  await until(
    async () => lists,
    (n) => n > 0,
    "a full computation",
  );
});
