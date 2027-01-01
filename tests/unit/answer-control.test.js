import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AnswerControl } from "../../server/features/chat/answer-control.js";
import { TaskStopStore } from "../../server/features/chat/task-stop-store.js";
import { stoppedRow } from "../../server/features/chat/stopped-row.js";
import { problem } from "../../server/lib/storage.js";

const gate = () => {
  let open;
  const opened = new Promise((resolve) => (open = resolve));
  return { open, opened };
};
const code = (value) => (error) => error.code === value;

function setup(t, { tool = "claude", timeoutMs, losesText } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "answer-control-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const session = { id: "s1", tool, status: "running" };
  const world = {
    session,
    turn: "t1",
    messages: [{ id: "u1", role: "user", text: "go" }],
    calls: [],
    changes: 0,
    result: { ok: true },
    // What happens before the session's input lock is free, and while the CLI answers.
    locked: async () => {},
    stopping: async () => {},
  };
  const driver = {
    losesText,
    turn: () => world.turn,
    async stop({ turn, conversation }) {
      world.calls.push(`${conversation}/${turn}`);
      await world.stopping();
      if (world.result.ok && world.turn === turn) world.turn = null;
      return world.result;
    },
  };
  const control = new AnswerControl({
    sessions: {
      get: async () => session,
      async withChatInput(_id, run) {
        await world.locked();
        return run({});
      },
    },
    chat: {
      // Like the chat store, which answers from its cache until told otherwise.
      read: async () =>
        (world.cached ??= { providerSessionId: "c1", messages: world.messages }),
      invalidate: () => (world.cached = null),
    },
    drivers: new Map([["claude", { answer: driver }]]),
    stops: new TaskStopStore({ dataDir }),
    listen: (_id, send) => {
      world.say = send;
      return () => (world.say = null);
    },
    onChange: () => (world.changes += 1),
    timeoutMs,
  });
  const chat = () =>
    control.overlay(session, { providerSessionId: "c1", messages: world.messages });
  return { control, world, chat, dataDir };
}

test("a stop ends the turn the chat showed and the button waits for it", async (t) => {
  const { control, world, chat } = setup(t);
  assert.deepEqual(chat().answer, { turn: "t1", stopping: false });
  const wait = gate();
  world.stopping = () => wait.opened;
  const stop = control.stop("s1", "t1");
  assert.deepEqual(chat().answer, { turn: "t1", stopping: false });
  await new Promise(setImmediate);
  assert.deepEqual(chat().answer, { turn: "t1", stopping: true });
  wait.open();
  assert.deepEqual(await stop, { stopped: true });
  assert.equal(chat().answer, null);
  assert.deepEqual(world.calls, ["c1/t1"]);
  // Open chats, on every device, heard of the start and the end.
  assert.equal(world.changes, 2);
});

test("the first read after a stop has the text the CLI recorded with it", async (t) => {
  const { control, world } = setup(t);
  const recorded = [
    ...world.messages,
    { id: "a1", role: "assistant", text: "First" },
    stoppedRow("s", { turn: "t1" }),
  ];
  world.stopping = async () => (world.messages = recorded);
  await control.stop("s1", "t1");
  const { messages } = control.overlay(world.session, await control.chat.read("s1"));
  assert.deepEqual(
    messages.map((row) => row.notice ?? row.text),
    ["go", "First", "stopped"],
  );
});

test("two clicks, or two devices, are one stop", async (t) => {
  const { control, world } = setup(t);
  assert.deepEqual(
    await Promise.all([control.stop("s1", "t1"), control.stop("s1", "t1")]),
    [{ stopped: true }, { stopped: true }],
  );
  assert.equal(world.calls.length, 1);
});

test("a stop that arrives late never ends the next answer", async (t) => {
  const { control, world } = setup(t);
  world.turn = "t2";
  assert.deepEqual(await control.stop("s1", "t1"), { stopped: false });
  // The answer ended, and the next began, while a delivery held the session.
  world.locked = async () => (world.turn = "t3");
  assert.deepEqual(await control.stop("s1", "t2"), { stopped: false });
  assert.deepEqual(world.calls, []);
  assert.equal(world.turn, "t3");
});

test("an answer that ends by itself meanwhile is no error and no stop", async (t) => {
  const { control, world, chat } = setup(t);
  world.result = { ok: false, gone: true };
  assert.deepEqual(await control.stop("s1", "t1"), { stopped: false });
  assert.deepEqual(chat().messages, world.messages);
});

test("a stop waits for the delivery or other input that holds the session", async (t) => {
  const { control, world } = setup(t);
  const wait = gate();
  world.locked = () => wait.opened;
  const stop = control.stop("s1", "t1");
  await new Promise(setImmediate);
  assert.deepEqual(world.calls, []);
  wait.open();
  assert.deepEqual(await stop, { stopped: true });
});

test("a failed stop says why and can be tried again", async (t) => {
  const { control, world, chat } = setup(t);
  world.result = { ok: false, code: "DIALOG" };
  await assert.rejects(control.stop("s1", "t1"), (error) => {
    assert.deepEqual([error.status, error.code], [409, "ANSWER_STOP_DIALOG"]);
    return /Dialog/.test(error.message);
  });
  assert.deepEqual(chat().answer, { turn: "t1", stopping: false });
  world.result = { ok: true };
  assert.deepEqual(await control.stop("s1", "t1"), { stopped: true });
});

test("a stop the CLI confirms too late still leaves its note", async (t) => {
  const { control, world, chat } = setup(t, { timeoutMs: 20 });
  const wait = gate();
  world.stopping = () => wait.opened;
  await assert.rejects(control.stop("s1", "t1"), code("ANSWER_STOP_TIMEOUT"));
  wait.open();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.equal(chat().messages.at(-1).by, "owner");
});

test("a session stopped or reloaded meanwhile ended the answer itself", async (t) => {
  const { control, world } = setup(t);
  world.locked = async () => {
    world.turn = null;
    throw problem("The session is stopped.", 409);
  };
  assert.deepEqual(await control.stop("s1", "t1"), { stopped: false });
  // A reload that has not ended the answer yet is an honest refusal.
  world.turn = "t1";
  world.locked = async () => {
    throw problem("The session reloads.", 409);
  };
  await assert.rejects(control.stop("s1", "t1"), { message: "The session reloads." });
});

test("no stop without a turn, a driver or a chat of the owner's own", async (t) => {
  const { control, world, chat } = setup(t);
  for (const turn of [undefined, "", 7, "x".repeat(201)])
    await assert.rejects(control.stop("s1", turn), { status: 400 });
  for (const extra of [
    { purpose: "login" },
    { pipeline: { headless: true } },
    { tool: "shell" },
  ]) {
    const saved = { ...world.session };
    Object.assign(world.session, extra);
    assert.equal(chat().answer, null);
    await assert.rejects(control.stop("s1", "t1"), code("ANSWER_STOP_UNSUPPORTED"));
    for (const key of Object.keys(world.session)) delete world.session[key];
    Object.assign(world.session, saved);
  }
  world.session.status = "stopped";
  assert.equal(chat().answer, null);
  assert.deepEqual(world.calls, []);
});

test("the note says who stopped it, also after a restart", async (t) => {
  const { control, world, chat, dataDir } = setup(t);
  await control.stop("s1", "t1");
  // The CLI's own record takes the note; without one (see `unrecorded`) the mark's row
  // stands after the message that was the newest.
  assert.deepEqual(
    chat().messages.map((row) => row.notice ?? row.id),
    ["u1", "stopped"],
  );
  const own = stoppedRow("cli-record", { timestamp: new Date().toISOString() });
  world.messages = [...world.messages, own];
  assert.deepEqual(chat().messages, [world.messages[0], { ...own, by: "owner" }]);
  control.stops = new TaskStopStore({ dataDir });
  assert.equal(chat().messages.at(-1).by, "owner");
});

test("an Esc in the terminal reads as stopped and names nobody", (t) => {
  const { world, chat } = setup(t);
  const own = stoppedRow("cli-record", { timestamp: new Date().toISOString() });
  world.messages = [...world.messages, own];
  assert.equal("by" in chat().messages.at(-1), false);
});

test("text the CLI's history drops is kept with the stop", async (t) => {
  const { control, world, chat } = setup(t, { losesText: true });
  world.stopping = async () => {
    const say = (runId, from, text, thread) =>
      world.say({ type: "stream", runId, from, text, thread });
    say("r1", 0, "First words", "c1");
    say("r1", 11, " and more", "c1");
    say("r2", 0, "a subagent's", "other");
    say("r3", 0, "  ", "c1");
  };
  await control.stop("s1", "t1");
  assert.equal(world.say, null);
  world.messages = [...world.messages, stoppedRow("rec", { turn: "t1" })];
  assert.deepEqual(
    chat().messages.map((row) => row.notice ?? row.text),
    ["go", "First words and more", "stopped"],
  );
  // Once the history has the message itself it is not shown twice.
  world.messages.splice(1, 0, { id: "r1", role: "assistant", text: "First words" });
  assert.equal(chat().messages.length, 3);
});

test("an answer that still runs never reads as stopped", (t) => {
  const { world, chat } = setup(t);
  world.messages = [
    ...world.messages,
    stoppedRow("old", { turn: "t0" }),
    stoppedRow("running", { turn: "t1" }),
  ];
  const ids = () => chat().messages.map((row) => row.id);
  assert.deepEqual(ids(), ["u1", "old"]);
  world.turn = null;
  assert.deepEqual(ids(), ["u1", "old", "running"]);
});
