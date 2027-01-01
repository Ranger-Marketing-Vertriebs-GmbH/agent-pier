import { promptTextHash } from "../../server/features/chat/delivery-acceptance.js";
import test from "node:test";
import assert from "node:assert/strict";
import { followOpenCode } from "../../server/features/requests/opencode-events.js";
import { nativePushValue } from "../../server/features/requests/native-push.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";

// The events of a session's OpenCode server as the launch passes them on. Shapes as
// recorded from 2.7.0.
const OWN = "ses_own";
const CHILD = "ses_child";
const OTHER = "ses_other";
const MESSAGE = "msg_1";

// Still runs where a test mocks the timers.
const realTimeout = globalThis.setTimeout;

async function until(check, what) {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    if (check()) return;
    await new Promise((resolve) => realTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** Records what the follower tells the channel, checked as the broker checks it. */
function recorder() {
  const calls = [];
  const record =
    (name) =>
    (...args) =>
      calls.push([name, ...args]);
  return {
    calls,
    activity: record("activity"),
    streamText(id, text, meta) {
      assert.ok(nativePushValue({ type: "stream", runId: id, from: 0, text, ...meta }));
      calls.push(["streamText", id, text, meta]);
    },
    streamEnd: record("streamEnd"),
    prompt(event) {
      assert.ok(nativePushValue(event));
      calls.push(["prompt", event]);
    },
    preparing(name) {
      nativePushValue({ type: "preparing", ...(name ? { name } : {}) });
      calls.push(["preparing", name]);
    },
    tasks(state) {
      calls.push(["tasks", nativePushValue({ type: "tasks", ...state }).turns]);
    },
  };
}

async function follow(t, { prepare = () => {}, ...options } = {}) {
  const server = await fakeOpenCodeServer();
  const client = openCodeClient(server);
  await client.post("/api/session", { id: OWN });
  await client.post("/api/session", { id: OTHER });
  await prepare(server, client);
  server.requests.length = 0;
  const channel = recorder();
  const updates = [];
  const stop = followOpenCode({
    client,
    channel,
    sessionId: OWN,
    directory: "/fake/project",
    onActivity: (update) => updates.push(update),
    ...options,
  });
  t.after(async () => {
    stop();
    await server.close();
  });
  const { calls } = channel;
  const last = (name) => calls.findLast((call) => call[0] === name);
  await until(() => last("tasks"), "the first report");
  let marks = 0;
  const f = {
    server,
    client,
    channel,
    calls,
    updates,
    stop,
    last,
    count: (name) => calls.filter((call) => call[0] === name).length,
    run: (id, type, data = {}) =>
      server.emit(`session.execution.${type}`, { sessionID: id, ...data }),
    text: (part, data = {}, sessionID = OWN) =>
      server.emit(`session.text.${part}`, {
        sessionID,
        assistantMessageID: MESSAGE,
        ordinal: 0,
        ...data,
      }),
    tool: (part, id, data = {}) =>
      server.emit(`session.tool.${part}`, {
        sessionID: OWN,
        assistantMessageID: MESSAGE,
        id,
        ...data,
      }),
    child: (parentID = OWN, sessionID = CHILD) =>
      server.emit("session.created", {
        sessionID,
        parentID,
        location: { directory: "/fake/project" },
        title: "sub task",
        agent: "general",
      }),
    /** Waits until every event sent so far is handled. */
    async settled(sessionID = OWN) {
      const id = `mark${++marks}`;
      f.tool("input.started", id, { name: id, sessionID });
      await until(() => last("preparing")?.[1] === id, "the mark");
      f.tool("called", id, { input: {}, executed: false, sessionID });
      await until(() => last("preparing")?.[1] !== id, "the mark's end");
    },
  };
  return f;
}
const states = (updates) => updates.map(({ state, event }) => [state, event]);

test("an execution is one turn: working, then idle", async (t) => {
  const f = await follow(t);
  assert.deepEqual(states(f.updates), [["idle", "thread/status/changed"]]);
  f.updates.length = 0;
  f.run(OWN, "started");
  f.run(OWN, "succeeded");
  f.run(OWN, "started");
  f.run(OWN, "interrupted", { reason: "user" });
  await until(() => f.updates.length === 4, "both turns");
  assert.deepEqual(states(f.updates), [
    ["working", "turn/started"],
    ["idle", "turn/completed"],
    ["working", "turn/started"],
    ["idle", "turn/completed"],
  ]);
  assert.ok(f.updates.every(({ at, failure }) => at > 0 && failure === undefined));
  const pushed = f.calls.filter(([name]) => name === "activity").slice(1);
  assert.deepEqual(
    pushed.map(([, event]) => event),
    f.updates.map(({ event }) => event),
  );
});

test("a failed turn names its failure; a used-up limit is the usage limit", async (t) => {
  const f = await follow(t);
  const cases = [
    ["provider.quota", "usage-limit"],
    ["provider.rate-limit", "usage-limit"],
    ["provider.auth", "provider.auth"],
  ];
  for (const [type, failure] of cases) {
    f.updates.length = 0;
    f.run(OWN, "started");
    f.run(OWN, "failed", { error: { type, message: "m".repeat(600), status: 402 } });
    await until(() => f.updates.length === 2, type);
    const { state, event, ...rest } = f.updates[1];
    assert.deepEqual([state, event], ["idle", "turn/completed"]);
    assert.equal(rest.failure, failure);
    assert.equal(rest.detail, "m".repeat(500));
    const pushed = nativePushValue({ type: "activity", event, ...f.last("activity")[2] });
    assert.equal(pushed.failure, failure === "usage-limit" ? failure : undefined);
  }
});

test("each text of a message is one run that grows and ends whole", async (t) => {
  const f = await follow(t);
  f.text("started");
  f.text("delta", { delta: "Hello" });
  f.text("delta", { delta: " world" });
  f.text("ended", { text: "Hello world!" });
  f.text("started", { ordinal: 1 });
  f.text("delta", { ordinal: 1, delta: "More" });
  f.run(OWN, "succeeded");
  await until(() => f.count("streamEnd") === 2, "both ends");
  const meta = { turn: MESSAGE };
  assert.deepEqual(
    f.calls.filter(([name]) => name.startsWith("stream")),
    [
      ["streamText", "msg_1:0", "Hello", meta],
      ["streamText", "msg_1:0", "Hello world", meta],
      ["streamText", "msg_1:0", "Hello world!", meta],
      ["streamEnd", "msg_1:0"],
      ["streamText", "msg_1:1", "More", meta],
      ["streamEnd", "msg_1:1"],
    ],
  );
});

test("events of another session reach nothing", async (t) => {
  const f = await follow(t);
  f.calls.length = 0;
  f.updates.length = 0;
  f.run(OTHER, "started");
  f.text("started", {}, OTHER);
  f.text("delta", { delta: "foreign" }, OTHER);
  f.text("ended", { text: "foreign" }, OTHER);
  f.server.emit("session.tool.input.started", {
    sessionID: OTHER,
    assistantMessageID: MESSAGE,
    id: "call_x",
    name: "webfetch",
  });
  f.run(OTHER, "succeeded");
  await f.settled();
  assert.deepEqual(f.updates, []);
  assert.deepEqual(
    f.calls.map(([name, value]) => [name, value]),
    [
      ["preparing", "mark1"],
      ["preparing", null],
    ],
  );
});

test("a call being written shows by name until it runs; the newest one first", async (t) => {
  const f = await follow(t);
  f.calls.length = 0;
  f.tool("input.started", "call_a", { name: "read" });
  f.tool("input.started", "call_b", { name: "edit\n" });
  f.tool("input.ended", "call_b", { text: '{"path":"secret"}' });
  f.tool("called", "call_b", { input: { path: "secret" }, executed: false });
  f.tool("failed", "call_a", { error: { type: "aborted", message: "x" } });
  await until(() => f.calls.length === 4, "both calls");
  assert.deepEqual(f.calls, [
    ["preparing", "read"],
    ["preparing", "edit "],
    ["preparing", "read"],
    ["preparing", null],
  ]);
});

test("text, the message's end and the turn's end clear a call being written", async (t) => {
  const f = await follow(t);
  const step = { sessionID: OWN, assistantMessageID: MESSAGE };
  const ends = [
    () => f.text("started"),
    () => f.server.emit("session.step.failed", { ...step, error: { type: "aborted" } }),
    () => f.run(OWN, "interrupted", { reason: "user" }),
  ];
  for (const [index, end] of ends.entries()) {
    f.tool("input.started", "call_a", { name: `tool${index}` });
    await until(() => f.last("preparing")[1] === `tool${index}`, `call ${index}`);
    end();
    await until(() => f.last("preparing")[1] === null, `end ${index}`);
  }
});

test("a running child session is a task until it ends", async (t) => {
  const f = await follow(t);
  assert.deepEqual(f.last("tasks")[1], []);
  f.child();
  f.child(OTHER, "ses_foreignchild");
  f.run("ses_foreignchild", "started");
  f.run(CHILD, "started");
  await until(() => f.last("tasks")[1].length, "the task");
  assert.deepEqual(f.last("tasks")[1], [{ threadId: CHILD, turnId: CHILD }]);
  f.run(CHILD, "succeeded");
  await until(() => !f.last("tasks")[1].length, "its end");
});

test("the session works until its last subagent ends", async (t) => {
  const f = await follow(t);
  f.updates.length = 0;
  f.child();
  f.child(OWN, "ses_child2");
  f.run(OWN, "started");
  f.run(CHILD, "started");
  f.run("ses_child2", "started");
  f.run(OWN, "succeeded");
  f.run(CHILD, "succeeded");
  await f.settled();
  assert.deepEqual(states(f.updates), [["working", "turn/started"]]);
  f.run("ses_child2", "succeeded");
  await until(() => f.updates.length === 2, "the end of all work");
  await f.settled();
  assert.deepEqual(states(f.updates).slice(1), [["idle", "turn/completed"]]);
});

/** A follower on mocked timers whose last subagent just ended, its parent before it. */
async function afterLastChild(t) {
  const f = await follow(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.updates.length = 0;
  f.child();
  f.run(OWN, "started");
  f.run(CHILD, "started");
  f.run(OWN, "succeeded");
  f.run(CHILD, "succeeded");
  await f.settled();
  assert.deepEqual(states(f.updates), [["working", "turn/started"]]);
  return f;
}

test("a parent that takes its subagent's result at once stays working", async (t) => {
  const f = await afterLastChild(t);
  t.mock.timers.tick(299);
  f.run(OWN, "started");
  await f.settled();
  t.mock.timers.tick(1000);
  await f.settled();
  assert.equal(f.updates.length, 1);
  // No subagent is involved in this end: it is reported without a wait.
  f.run(OWN, "succeeded");
  await f.settled();
  assert.deepEqual(states(f.updates).slice(1), [["idle", "turn/completed"]]);
});

test("the last subagent's end completes the work once the grace is over", async (t) => {
  const f = await afterLastChild(t);
  // Another session's turn is not the parent's.
  f.run(OTHER, "started");
  await f.settled();
  t.mock.timers.tick(299);
  await f.settled();
  assert.equal(f.updates.length, 1);
  t.mock.timers.tick(1);
  await f.settled();
  t.mock.timers.tick(1000);
  await f.settled();
  assert.deepEqual(states(f.updates).slice(1), [["idle", "turn/completed"]]);
});

test("a switch during the grace does not report idle early", async (t) => {
  const f = await follow(t, { onSession: () => true });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.child();
  f.run(CHILD, "started");
  f.run(CHILD, "succeeded");
  f.server.emit("session.viewed", { sessionID: OTHER, idle: 1 });
  await f.settled(OTHER);
  assert.deepEqual(states(f.updates).slice(1), [
    ["working", "turn/started"],
    ["working", "thread/status/changed"],
  ]);
  t.mock.timers.tick(300);
  await f.settled(OTHER);
  assert.equal(f.updates.at(-1).state, "idle");
});

test("a reread during the grace that finds work running reports no end", async (t) => {
  const f = await follow(t);
  f.child();
  f.run(CHILD, "started");
  await until(() => f.last("tasks")[1].length, "the subagent");
  f.run(CHILD, "succeeded");
  await until(() => !f.last("tasks")[1].length, "the subagent's end");
  // Its parent starts again while the stream is down: that start is never heard.
  f.server.dropEvents();
  f.server.sessions.get(OWN).running = true;
  f.updates.length = 0;
  await until(() => f.updates.length, "the reread");
  await new Promise((resolve) => realTimeout(resolve, 350));
  assert.deepEqual(states(f.updates), [["working", "thread/status/changed"]]);
  f.run(OWN, "succeeded");
  await until(() => f.updates.length === 2, "the real end");
  assert.deepEqual(states(f.updates).at(-1), ["idle", "turn/completed"]);
});

test("a stop during the grace reports nothing and leaves no timer", async (t) => {
  const set = t.mock.method(globalThis, "setTimeout");
  const clear = t.mock.method(globalThis, "clearTimeout");
  const f = await follow(t);
  f.child();
  f.run(CHILD, "started");
  f.run(CHILD, "succeeded");
  const grace = () => set.mock.calls.find((call) => call.arguments[1] === 300)?.result;
  await until(grace, "the grace period");
  f.stop();
  assert.ok(clear.mock.calls.some((call) => call.arguments[0] === grace()));
  await new Promise((resolve) => realTimeout(resolve, 350));
  assert.equal(f.updates.at(-1).state, "working");
});

test("a subagent's own subagent counts and can be stopped", async (t) => {
  const nested = "ses_nested";
  const f = await follow(t, {
    prepare: async (_server, client) => {
      await client.post("/api/session", { id: CHILD, parentID: OWN });
      await client.post("/api/session", { id: nested, parentID: CHILD });
    },
  });
  f.server.sessions.get(nested).running = true;
  f.updates.length = 0;
  f.run(OWN, "started");
  f.run(CHILD, "started");
  f.run(nested, "started");
  f.run(OWN, "succeeded");
  f.run(CHILD, "succeeded");
  await f.settled();
  assert.deepEqual(states(f.updates), [["working", "turn/started"]]);
  const task = [{ threadId: nested, turnId: nested }];
  assert.deepEqual(f.last("tasks")[1], task);
  // Its parent no longer runs, so a reread has to ask for the link.
  f.calls.length = 0;
  f.server.dropEvents();
  await until(() => f.count("tasks"), "the reread");
  assert.deepEqual(f.last("tasks")[1], task);
  assert.equal(f.updates.at(-1).state, "working");
  await f.channel.onCommand("session.abort", { sessionID: nested });
  assert.equal(f.server.sessions.get(nested).running, false);
  await until(() => f.updates.at(-1).state === "idle", "the end of all work");
});

test("a turn that fails while a subagent runs is reported at once and at the end", async (t) => {
  const f = await follow(t);
  f.updates.length = 0;
  f.child();
  f.run(OWN, "started");
  f.run(CHILD, "started");
  f.run(OWN, "failed", { error: { type: "provider.quota", message: "used up" } });
  f.run(CHILD, "succeeded");
  await until(() => f.updates.length === 3, "both reports");
  const limit = { failure: "usage-limit", detail: "used up" };
  assert.deepEqual(
    f.updates.map(({ at, ...update }) => (assert.ok(at), update)),
    [
      { state: "working", event: "turn/started" },
      { state: "working", event: "turn/completed", ...limit },
      // Without it this end would read as a turn that lifted the limit.
      { state: "idle", event: "turn/completed", ...limit },
    ],
  );
  f.run(OWN, "started");
  f.run(OWN, "succeeded");
  await until(() => f.updates.length === 5, "the next turn");
  assert.equal(f.updates[4].failure, undefined);
});

test("a reread that finds only a subagent running reports working", async (t) => {
  const f = await follow(t);
  await f.client.post("/api/session", { id: CHILD, parentID: OWN });
  f.server.sessions.get(CHILD).running = true;
  f.updates.length = 0;
  f.server.dropEvents();
  await until(() => f.updates.length, "the report");
  assert.deepEqual(states(f.updates), [["working", "thread/status/changed"]]);
});

test("a session left running in the terminal UI still counts after a switch", async (t) => {
  const f = await follow(t, { onSession: () => true });
  f.run(OWN, "started");
  f.server.emit("session.viewed", { sessionID: OTHER, idle: 1 });
  f.run(OTHER, "started");
  f.run(OTHER, "succeeded");
  await f.settled(OTHER);
  assert.ok(f.updates.slice(1).every(({ state }) => state === "working"));
  f.run(OWN, "succeeded");
  await until(() => f.updates.at(-1).state === "idle", "the end of all work");
});

test("a request relay that throws does not cost the event its report", async (t) => {
  const f = await follow(t);
  const published = [];
  f.channel.publish = (key) => published.push(key);
  f.channel.resolve = () => {
    throw Error("fixture");
  };
  f.tool("input.started", "call_1", { name: "shell" });
  f.server.emit("permission.asked", {
    id: "per_1",
    sessionID: OWN,
    action: "edit",
    resources: ["a.txt"],
    source: { type: "tool", messageID: MESSAGE, id: "call_1" },
  });
  await until(() => published.length, "the request");
  f.tool("failed", "call_1", { error: { type: "tool.execution", message: "x" } });
  await until(() => f.last("preparing")[1] === null, "the call's end");
});

test("activity does not wait for the lookup of a command", async (t) => {
  const f = await follow(t);
  f.channel.publish = () => assert.fail("not before the lookup ends");
  f.server.stalled.add(`/api/session/${OWN}/message/${MESSAGE}`);
  f.updates.length = 0;
  f.run(OWN, "started");
  f.server.emit("permission.asked", {
    id: "per_1",
    sessionID: OWN,
    action: "shell",
    resources: ["ls"],
    source: { type: "tool", messageID: MESSAGE, id: "call_1" },
  });
  const asked = Date.now();
  f.run(OWN, "succeeded");
  await until(() => f.updates.length === 2, "the turn's end");
  assert.ok(Date.now() - asked < 1500);
  f.stop();
});

test("an id that is no session id is ignored", async (t) => {
  const f = await follow(t);
  f.calls.length = 0;
  f.child(OWN, "ses_a-b");
  f.run("ses_a-b", "started");
  await f.settled();
  assert.equal(f.count("tasks"), 0);
});

test("a child that runs again after a reconnect is asked about", async (t) => {
  const f = await follow(t, {
    prepare: (_server, client) =>
      client.post("/api/session", { id: CHILD, parentID: OWN }),
  });
  f.run(CHILD, "started");
  await until(() => f.last("tasks")[1].length, "the task");
});

test("a reconnect reads the state again and ends open runs", async (t) => {
  const f = await follow(t);
  f.text("started");
  f.text("delta", { delta: "Hel" });
  await until(() => f.count("streamText"), "the run");
  await f.client.post("/api/session", { id: CHILD, parentID: OWN });
  f.server.sessions.get(OWN).running = true;
  f.server.sessions.get(CHILD).running = true;
  f.calls.length = 0;
  f.updates.length = 0;
  f.server.dropEvents();
  await until(() => f.count("tasks"), "the report after the reconnect");
  assert.deepEqual(states(f.updates), [["working", "thread/status/changed"]]);
  assert.deepEqual(f.last("streamEnd"), ["streamEnd", "msg_1:0"]);
  const own = () => f.last("tasks")[1].find(({ threadId }) => threadId === OWN)?.turnId;
  const answer = own();
  assert.deepEqual(f.last("tasks")[1], [
    { threadId: CHILD, turnId: CHILD },
    { threadId: OWN, turnId: answer },
  ]);
  // What was lost would leave a gap: only the whole text shows again.
  f.text("delta", { delta: "ld" });
  f.text("ended", { text: "Hello world" });
  await until(() => f.count("streamEnd") === 2, "the whole text");
  assert.deepEqual(
    f.calls.filter(([name]) => name === "streamText").map((call) => call[2]),
    ["Hello world"],
  );
  // Unchanged, it is reported again all the same.
  f.updates.length = 0;
  f.server.dropEvents();
  await until(() => f.updates.length, "the second report");
  assert.equal(f.updates[0].state, "working");
  // It may be a later answer by now, so a stop of the one shown before finds none.
  assert.notEqual(own(), answer);
});

test("session.abort interrupts a child and nothing else", async (t) => {
  const f = await follow(t);
  const { onCommand } = f.channel;
  f.child();
  f.child(OTHER, "ses_foreignchild");
  await f.client.post("/api/session", { id: CHILD, parentID: OWN });
  f.server.sessions.get(CHILD).running = true;
  f.run(CHILD, "started");
  await until(() => f.last("tasks")[1].length, "the task");
  f.server.requests.length = 0;
  for (const sessionID of [OTHER, OWN, "ses_foreignchild", "ses_../x", 42, undefined])
    await assert.rejects(onCommand("session.abort", { sessionID }), {
      message: "not a child",
    });
  await assert.rejects(onCommand("session.abort"), { message: "not a child" });
  for (const name of ["session.delete", undefined, "__proto__", "toString"])
    await assert.rejects(onCommand(name, { sessionID: CHILD }), {
      message: "unknown command",
    });
  assert.ok(f.server.requests.every(({ method }) => method === "GET"));
  assert.ok(f.server.requests.every(({ path }) => !path.includes("..")));
  f.server.requests.length = 0;

  await onCommand("session.abort", { sessionID: CHILD });
  assert.deepEqual(
    f.server.requests.map(({ method, path }) => `${method} ${path}`),
    [`POST /api/session/${CHILD}/interrupt`],
  );
  await until(() => !f.last("tasks")[1].length, "the child's end");
  await assert.rejects(onCommand("session.abort", { sessionID: CHILD }), {
    message: "session not running",
  });
});

test("session.abort ends the followed session's own answer, never a later one", async (t) => {
  const f = await follow(t);
  const { onCommand } = f.channel;
  const own = () => f.last("tasks")[1].find(({ threadId }) => threadId === OWN)?.turnId;
  const abort = (turnId, sessionID = OWN) =>
    onCommand("session.abort", { sessionID, turnId });
  const posts = () =>
    f.server.requests
      .filter(({ method }) => method === "POST")
      .map(({ path, search }) => path + search);
  f.server.sessions.get(OWN).running = true;
  f.run(OWN, "started");
  await until(own, "the first answer");
  const first = own();
  // Another session's answer, or a turn it never had, is not stopped.
  for (const [turnId, sessionID] of [
    [first, OTHER],
    ["made-up", OWN],
    [null, OWN],
  ])
    await assert.rejects(abort(turnId, sessionID), { message: "session not running" });
  // The answer ended and the next one began before the command arrived.
  f.run(OWN, "succeeded");
  f.run(OWN, "started");
  await until(() => own() && own() !== first, "the second answer");
  await assert.rejects(abort(first), { message: "session not running" });
  assert.deepEqual(posts(), []);
  await abort(own());
  // With `resume`, prompts that waited in the inbox are answered next.
  assert.deepEqual(posts(), [`/api/session/${OWN}/interrupt?resume=true`]);
});

test("a child that ended before a reconnect is not running, not foreign", async (t) => {
  const f = await follow(t, {
    prepare: (_server, client) =>
      client.post("/api/session", { id: CHILD, parentID: OWN }),
  });
  await assert.rejects(f.channel.onCommand("session.abort", { sessionID: CHILD }), {
    message: "session not running",
  });
});

test("an unknown own session does not open the way to another folder", async (t) => {
  const asked = [];
  const f = await follow(t, {
    prepare(server) {
      server.sessions.delete(OWN);
      server.sessions.get(OTHER).info.location = { directory: "/else" };
    },
    onSession: (id) => asked.push(id) > 0,
  });
  f.server.emit("session.viewed", { sessionID: OTHER, idle: 1 });
  await f.settled();
  assert.deepEqual(asked, []);
});

for (const [name, show] of [
  ["viewed", (f, id) => f.server.emit("session.viewed", { sessionID: id, idle: 1 })],
  [
    "prompted",
    (f, id) =>
      f.server.emit("session.inbox.enqueued", {
        sessionID: id,
        inboxID: "msg_2",
        item: { type: "user", payload: { text: "Hi" }, delivery: "steer" },
      }),
  ],
])
  test(`another session ${name} in the terminal UI is followed once bound`, async (t) => {
    const bound = [];
    const f = await follow(t, {
      onSession: async (id) => bound.push(id) > 0,
    });
    f.text("started");
    f.text("delta", { delta: "Hel" });
    show(f, OTHER);
    // The turn starts while the switch is still looked up.
    f.run(OTHER, "started");
    f.text("started", {}, OTHER);
    f.text("delta", { delta: "New" }, OTHER);
    f.text("delta", { delta: "lo" });
    await until(() => f.last("streamText")?.[2] === "New", "the other reply");
    assert.deepEqual(bound, [OTHER]);
    assert.deepEqual(f.last("streamEnd"), ["streamEnd", "msg_1:0"]);
    assert.deepEqual(states(f.updates).slice(-2), [
      ["idle", "thread/status/changed"],
      ["working", "turn/started"],
    ]);
    show(f, OWN);
    await until(() => bound.length === 2, "the way back");
    assert.equal(bound[1], OWN);
  });

test("a subagent, a foreign folder or a refused binding is not followed", async (t) => {
  const asked = [];
  const f = await follow(t, {
    prepare: async (server, client) => {
      await client.post("/api/session", { id: "ses_elsewhere" });
      server.sessions.get("ses_elsewhere").info.location = { directory: "/else" };
    },
    onSession(id) {
      asked.push(id);
      throw Error("refused");
    },
  });
  f.child();
  for (const sessionID of [CHILD, "ses_elsewhere", "ses_gone", OTHER])
    f.server.emit("session.viewed", { sessionID, idle: 1 });
  // A background result is not the user's prompt.
  f.server.emit("session.inbox.enqueued", {
    sessionID: OTHER,
    inboxID: "msg_3",
    item: { type: "synthetic", payload: { text: "done" }, delivery: "steer" },
  });
  f.updates.length = 0;
  f.run(OTHER, "started");
  await f.settled();
  assert.deepEqual(asked, [OTHER]);
  assert.deepEqual(f.updates, [], "still about its own session");
});

test("without a binding the follower keeps its session", async (t) => {
  const f = await follow(t);
  f.server.emit("session.viewed", { sessionID: OTHER, idle: 1 });
  f.run(OTHER, "started");
  await f.settled();
  assert.equal(f.updates.length, 1);
});

test("a stopped follower ends its runs and reports nothing more", async (t) => {
  const f = await follow(t);
  f.text("started");
  f.text("delta", { delta: "Hel" });
  await until(() => f.count("streamText"), "the run");
  f.stop();
  assert.deepEqual(f.last("streamEnd"), ["streamEnd", "msg_1:0"]);
  await until(() => f.server.openStreams() === 0, "the stream's end");
  assert.equal(f.updates.length, 1);
});

test("session.model switches the followed session's model", async (t) => {
  const f = await follow(t);
  const { onCommand } = f.channel;
  f.server.requests.length = 0;
  for (const params of [undefined, {}, { providerID: "a" }, { providerID: "a", id: 1 }])
    await assert.rejects(onCommand("session.model", params), {
      message: "invalid model",
    });
  assert.deepEqual(f.server.requests, []);
  // Only the followed session, whatever the command names.
  await assert.rejects(
    onCommand("session.model", { providerID: "a", id: "b", variant: 5 }),
    { message: "invalid model" },
  );
  await onCommand("session.model", { sessionID: OTHER, providerID: "a", id: "b/c" });
  assert.deepEqual(
    f.server.requests.map(({ method, path, body }) => [method, path, body]),
    [["POST", `/api/session/${OWN}/model`, { model: { providerID: "a", id: "b/c" } }]],
  );
  assert.deepEqual(f.server.sessions.get(OWN).info.model, {
    providerID: "a",
    id: "b/c",
  });
});

test("a prompt the server takes for the session is reported as accepted", async (t) => {
  const f = await follow(t);
  const reported = () =>
    f.calls.filter(([name]) => name === "prompt").map(([, event]) => event);
  assert.deepEqual(reported(), [{ type: "prompt-ready" }]);
  const enqueue = (inboxID, item, sessionID = OWN) =>
    f.server.emit("session.inbox.enqueued", { sessionID, inboxID, item });
  const user = (text, files = []) => ({ type: "user", payload: { text, files } });
  await f.channel.onCommand("session.prompt", {
    sessionID: OWN,
    id: "msg_wake",
    text: "New message",
  });
  enqueue("msg_other", user("elsewhere"), OTHER);
  enqueue("msg_synthetic", { type: "synthetic", payload: { text: "note" } });
  const files = [{ mime: "image/png" }, { mime: "text/plain" }];
  enqueue("msg_one", user("[Image 1]  describe", files));
  await f.settled();
  assert.deepEqual(reported().slice(1), [
    {
      type: "prompt",
      kind: "accepted",
      imageCount: 1,
      textHash: promptTextHash("[Image 1] describe"),
    },
  ]);
});

test("session.prompt reaches only the conversation it names", async (t) => {
  const f = await follow(t);
  const { onCommand } = f.channel;
  const prompt = { id: "msg_notice", text: "New message", delivery: "queue" };
  // Following the session reads from the server in the background.
  const sent = () =>
    f.server.requests
      .filter(({ method }) => method !== "GET")
      .map(({ method, path, body }) => [method, path, body]);
  f.server.requests.length = 0;
  for (const params of [undefined, { sessionID: OWN }, { sessionID: OWN, text: 1 }])
    await assert.rejects(onCommand("session.prompt", params), {
      message: "invalid prompt",
    });
  for (const sessionID of [OTHER, CHILD, undefined])
    await assert.rejects(onCommand("session.prompt", { ...prompt, sessionID }), {
      message: "another conversation is open",
    });
  assert.deepEqual(sent(), []);
  await onCommand("session.prompt", { ...prompt, sessionID: OWN });
  await onCommand("session.prompt", { ...prompt, sessionID: OWN, resume: false });
  assert.deepEqual(sent(), [
    ["POST", `/api/session/${OWN}/prompt`, prompt],
    ["POST", `/api/session/${OWN}/prompt`, { ...prompt, resume: false }],
  ]);
});
