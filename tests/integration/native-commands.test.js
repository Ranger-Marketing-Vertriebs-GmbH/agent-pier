import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { nativePushValue } from "../../server/features/requests/native-push.js";
import { RequestBroker } from "../../server/features/requests/request-broker.js";
import { NativeRequestChannel } from "../../server/features/requests/native-channel.js";
import { followOpenCode } from "../../server/features/requests/opencode-events.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";
import { send } from "../../server/features/requests/wire.js";
import { NativeCommands } from "../../server/features/requests/native-commands.js";
import { openCodeTaskDriver } from "../../server/features/chat/opencode-task-driver.js";
import { TaskControl } from "../../server/features/chat/task-control.js";

// Server-originated commands on the native request channel (OpenCode and Codex).
async function fixture(t, ids = ["fixture"]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-commands-"));
  const sessions = new Map(
    ids.map((id) => [
      id,
      {
        id,
        tool: "opencode",
        accountId: "account",
        status: "running",
        nativeRequests: { enabled: true },
      },
    ]),
  );
  const broker = new RequestBroker({
    dataDir: root,
    sessions: { get: async (id) => sessions.get(id) },
  });
  const changes = [];
  broker.commands.onChange = (id) => changes.push(id);
  const launches = {};
  for (const id of ids)
    launches[id] = await broker.prepare({
      id,
      account: { id: "account", tool: "opencode" },
      cwd: root,
      launch: { command: "/fixture/cli", args: [], env: {} },
    });
  const channels = [];
  const open = async (id = ids[0], options = { commands: true }) => {
    const channel = new NativeRequestChannel({ env: launches[id].env, ...options });
    channels.push(channel);
    channel.env = launches[id].env;
    await channel.ready;
    await until(() => !options.commands || broker.commands.connected(id));
    return channel;
  };
  t.after(async () => {
    for (const channel of channels) channel.close();
    await broker.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  /** Another launch of the session, as a reload prepares it. */
  const relaunch = async (id = ids[0]) => {
    await fs.rm(broker.file(id), { force: true });
    launches[id] = await broker.prepare({
      id,
      account: { id: "account", tool: "opencode" },
      cwd: root,
      launch: { command: "/fixture/cli", args: [], env: {} },
    });
  };
  return { broker, open, relaunch, sessions, changes, root };
}
async function until(predicate) {
  const end = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > end) throw Error("Timed out");
    await delay(5);
  }
}
/** The command lines the server wrote to `channel`. */
function sniff(channel) {
  const seen = [];
  channel.socket.on("data", (chunk) => {
    for (const line of String(chunk).split("\n").filter(Boolean)) {
      const value = JSON.parse(line);
      if (value.type === "command") seen.push(value);
    }
  });
  return seen;
}

test("a command reaches the session's channel and its result comes back", async (t) => {
  const { broker, open, changes } = await fixture(t);
  const channel = await open();
  assert.deepEqual(changes, ["fixture"]);
  channel.onCommand = async (name, params) => ({ name, params });
  assert.deepEqual(
    await broker.commands.send("fixture", { name: "x", params: { a: 1 } }),
    { ok: true, data: { name: "x", params: { a: 1 } } },
  );
  channel.onCommand = async () => {
    throw Error("nope");
  };
  assert.deepEqual(await broker.commands.send("fixture", { name: "x", params: {} }), {
    ok: false,
    reason: "nope",
  });
  channel.onCommand = () => new Promise(() => {});
  const pending = broker.commands.send("fixture", { name: "x", params: {} });
  await delay(20);
  channel.socket.destroy(); // CLI restarted mid-stop
  await assert.rejects(pending, { code: "TASK_STOP_CHANNEL_DOWN" });
  await until(() => changes.length === 2);
});

const serverOf = (port, pid = process.pid) => ({
  url: `http://127.0.0.1:${port}`,
  password: String(port % 10).repeat(64),
  pid,
});

test("the OpenCode server a channel reports is known until the channel ends", async (t) => {
  const pushes = [];
  const { broker, open, root } = await fixture(t, ["fixture", "other"]);
  broker.onNative = (id, push) => pushes.push([id, push]);
  const channel = await open();
  const other = await open("other");
  const sent = [];
  for (const { socket } of [channel, other])
    socket.on("data", (chunk) => sent.push(String(chunk)));
  assert.equal(broker.commands.serverState("fixture"), null);
  const state = serverOf(4001);
  const heard = [];
  broker.commands.onServer = (id) => {
    heard.push([id, broker.commands.connected(id)]);
    throw Error("advisory");
  };
  channel.server(state);
  await until(() => broker.commands.serverState("fixture"));
  assert.deepEqual(broker.commands.serverState("fixture"), state);
  assert.equal(broker.commands.serverState("other"), null);
  assert.deepEqual(heard, [["fixture", true]]);
  // Nobody else hears of it, and it is in no file.
  assert.deepEqual(pushes, []);
  assert.ok(!sent.join("").includes(state.password));
  for (const entry of await fs.readdir(root, { recursive: true })) {
    const file = path.join(root, entry);
    if ((await fs.lstat(file)).isFile())
      assert.ok(!(await fs.readFile(file, "utf8")).includes(state.password), entry);
  }

  // A cut connection (a restarted AgentPier): the reconnect says it again.
  channel.socket.destroy();
  await until(() => !broker.commands.serverState("fixture"));
  await until(() => broker.commands.serverState("fixture"));
  assert.deepEqual(broker.commands.serverState("fixture"), state);

  // Its process is gone, though the channel is not.
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  channel.server(serverOf(4002, child.pid));
  await until(() => !broker.commands.serverState("fixture"));
  channel.server(state);
  await until(() => broker.commands.serverState("fixture"));
  channel.close();
  await until(() => !broker.commands.serverState("fixture"));
});

test("only the session's own commands socket names its server", async (t) => {
  const { broker, open } = await fixture(t);
  const channel = await open();
  const state = serverOf(4001);
  channel.server(state);
  await until(() => broker.commands.serverState("fixture"));
  // Whoever has the launch token can open one more channel.
  const second = new NativeRequestChannel({ env: channel.env, commands: true });
  t.after(() => second.close());
  await second.ready;
  second.server(serverOf(4002));
  const plain = new NativeRequestChannel({ env: channel.env });
  t.after(() => plain.close());
  await plain.ready;
  plain.server(serverOf(4003));
  await delay(50);
  assert.deepEqual(broker.commands.serverState("fixture"), state);
  second.close();
  plain.close();
  await delay(50);
  assert.deepEqual(broker.commands.serverState("fixture"), state);
});

test("a slow old launch neither keeps nor clears the server of the next one", async (t) => {
  const { broker, open, relaunch } = await fixture(t);
  const old = await open();
  old.server(serverOf(4001));
  await until(() => broker.commands.serverState("fixture"));
  await relaunch();
  assert.equal(broker.commands.serverState("fixture"), null);
  // Its socket is still open and says it again.
  old.server(serverOf(4001));
  await delay(30);
  assert.equal(broker.commands.serverState("fixture"), null);
  const next = await open();
  next.server(serverOf(4002));
  await until(() => broker.commands.serverState("fixture"));
  old.server(serverOf(4001));
  old.close();
  await delay(50);
  assert.deepEqual(broker.commands.serverState("fixture"), serverOf(4002));
  assert.equal(broker.commands.connected("fixture"), true);
});

test("a server push is a loopback address, a password and a process id", () => {
  const good = serverOf(4001);
  assert.deepEqual(nativePushValue({ type: "server", ...good, extra: 1 }), {
    type: "server",
    ...good,
  });
  for (const bad of [
    { url: "http://127.0.0.1" },
    { url: "http://127.0.0.1:0" },
    { url: "http://127.0.0.1:65536" },
    { url: "http://127.0.0.1:80/x" },
    { url: "http://127.0.0.1:80@example.com" },
    { url: "http://127.0.0.1:80\n" },
    { url: "https://127.0.0.1:80" },
    { url: "http://localhost:80" },
    { url: "http://10.0.0.1:80" },
    { url: ["http://127.0.0.1:80"] },
    { url: undefined },
    { password: "" },
    { password: "a".repeat(63) },
    { password: "a".repeat(65) },
    { password: "g".repeat(64) },
    { password: undefined },
    { pid: 1 },
    { pid: -5 },
    { pid: 1.5 },
    { pid: "77" },
    { pid: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.throws(
      () => nativePushValue({ type: "server", ...good, ...bad }),
      /^Error: Invalid native push$/,
      JSON.stringify(bad),
    );
});

test("a channel without commands is not connected and a send is refused", async (t) => {
  const { broker, open } = await fixture(t);
  await open("fixture", {});
  assert.equal(broker.commands.connected("fixture"), false);
  await assert.rejects(broker.commands.send("fixture", { name: "x", params: {} }), {
    code: "TASK_STOP_CHANNEL_DOWN",
  });
  assert.equal(broker.commands.connected("unknown"), false);
});

test("a repeated command id runs once and answers from the result cache", async (t) => {
  const { broker, open } = await fixture(t);
  const channel = await open();
  let calls = 0;
  channel.onCommand = async () => ({ calls: ++calls });
  const server = [...broker.clients].find((socket) => socket.owner?.id === "fixture");
  const results = [];
  server.on("data", (chunk) => {
    for (const line of String(chunk).split("\n").filter(Boolean))
      if (JSON.parse(line).type === "command-result") results.push(JSON.parse(line));
  });
  const command = { type: "command", id: "c-1", name: "x", params: {} };
  send(server, command);
  send(server, command);
  await until(() => results.length === 2);
  assert.equal(calls, 1);
  assert.deepEqual(results, [
    { type: "command-result", id: "c-1", ok: true, data: { calls: 1 } },
    { type: "command-result", id: "c-1", ok: true, data: { calls: 1 } },
  ]);
});

test("only a result for the id the server generated settles a command", async (t) => {
  const { broker, open } = await fixture(t);
  const channel = await open();
  const seen = sniff(channel);
  let release;
  const received = [];
  channel.onCommand = (name, params) => {
    received.push([name, params]);
    return new Promise((resolve) => (release = resolve));
  };
  let settled = false;
  const pending = broker.commands
    .send("fixture", { id: "chosen", name: "x", params: { a: 1 } })
    .finally(() => (settled = true));
  await until(() => seen.length === 1);
  assert.notEqual(seen[0].id, "chosen");
  assert.deepEqual(Object.keys(seen[0]).sort(), ["id", "name", "params", "type"]);
  assert.deepEqual(received, [["x", { a: 1 }]]);
  send(channel.socket, { type: "command-result", id: "chosen", ok: true });
  send(channel.socket, { type: "command-result", id: "guess", ok: true });
  await delay(30);
  assert.equal(settled, false);
  release("done");
  assert.deepEqual(await pending, { ok: true, data: "done" });
});

test("another session's channel neither receives nor answers a command", async (t) => {
  const { broker, open } = await fixture(t, ["fixture", "other"]);
  const mine = await open("fixture");
  const other = await open("other");
  const seenMine = sniff(mine);
  const seenOther = sniff(other);
  let otherCalls = 0;
  other.onCommand = async () => otherCalls++;
  let release;
  mine.onCommand = () => new Promise((resolve) => (release = resolve));
  let settled = false;
  const pending = broker.commands
    .send("fixture", { name: "x", params: {} })
    .finally(() => (settled = true));
  await until(() => seenMine.length === 1);
  // The other session's plugin learns the id somehow and answers it.
  send(other.socket, { type: "command-result", id: seenMine[0].id, ok: true });
  await delay(30);
  assert.equal(settled, false);
  assert.deepEqual(seenOther, []);
  assert.equal(otherCalls, 0);
  release();
  assert.deepEqual(await pending, { ok: true });
});

test("a command times out, and its late result is ignored", async (t) => {
  const { broker, open } = await fixture(t);
  const channel = await open();
  let release;
  channel.onCommand = () => new Promise((resolve) => (release = resolve));
  await assert.rejects(
    broker.commands.send("fixture", { name: "x", params: {} }, { timeoutMs: 40 }),
    { code: "TASK_STOP_TIMEOUT" },
  );
  release();
  await delay(30);
  // The channel is still up and the next command works.
  channel.onCommand = async () => "next";
  assert.deepEqual(await broker.commands.send("fixture", { name: "y", params: {} }), {
    ok: true,
    data: "next",
  });
});

const owners = (broker) => [...broker.clients].filter((socket) => socket.owner).length;

test("a second connection with another epoch neither receives nor answers commands", async (t) => {
  // Every process with the launch token (a shell the agent runs) could say hello.
  const { broker, open } = await fixture(t);
  const first = await open();
  const intruder = await open();
  await until(() => owners(broker) === 2);
  const seenFirst = sniff(first);
  const seenIntruder = sniff(intruder);
  let intruderCalls = 0;
  intruder.onCommand = async () => intruderCalls++;
  let release;
  first.onCommand = () => new Promise((resolve) => (release = resolve));
  let settled = false;
  const pending = broker.commands
    .send("fixture", { name: "x", params: {} })
    .finally(() => (settled = true));
  await until(() => seenFirst.length === 1);
  send(intruder.socket, { type: "command-result", id: seenFirst[0].id, ok: true });
  await delay(30);
  assert.equal(settled, false);
  assert.deepEqual(seenIntruder, []);
  assert.equal(intruderCalls, 0);
  release("first");
  assert.deepEqual(await pending, { ok: true, data: "first" });
  // While the first is open the intruder's channel is no command channel.
  intruder.close();
  await until(() => owners(broker) === 1);
  assert.equal(broker.commands.connected("fixture"), true);
});

test("a same-epoch reconnect takes the commands over", async (t) => {
  const { broker, open, changes } = await fixture(t);
  const first = await open();
  first.onCommand = async () => "first";
  // A successor of the same channel (claude-hook-handover.js does the same).
  first.release();
  const successor = await open("fixture", { commands: true, epoch: first.epoch });
  successor.onCommand = async () => "successor";
  await until(() => owners(broker) === 1);
  assert.equal(broker.commands.connected("fixture"), true);
  assert.deepEqual(await broker.commands.send("fixture", { name: "x", params: {} }), {
    ok: true,
    data: "successor",
  });
  // The channel never went down on the way.
  assert.deepEqual(changes, ["fixture"]);
});

test("after the commands channel closed a new one can join", async (t) => {
  const { broker, open } = await fixture(t);
  const first = await open();
  first.close();
  await until(() => !broker.commands.connected("fixture"));
  const next = await open();
  next.onCommand = async () => "next";
  assert.deepEqual(await broker.commands.send("fixture", { name: "x", params: {} }), {
    ok: true,
    data: "next",
  });
});

test("a commands socket of another launch clears the tasks the previous one reported", () => {
  const reports = [];
  const commands = new NativeCommands({
    onTasks: (id, push) => reports.push([id, push && push.turns.length]),
  });
  const socket = (epoch) => ({ owner: { id: "s", epoch }, destroyed: false });
  const push = { type: "tasks", turns: [{ threadId: "t", turnId: "u" }], terminals: [] };
  const first = socket("one");
  commands.joined(first, { commands: true });
  commands.tasks(first, push);
  // A reconnect of the same channel keeps them.
  const again = socket("one");
  commands.joined(again, { commands: true });
  assert.deepEqual(reports, [["s", 1]]);
  commands.tasks(again, push);
  // The old socket is gone, its close not yet seen, and another launch joins.
  again.destroyed = true;
  const next = socket("two");
  commands.joined(next, { commands: true });
  assert.deepEqual(reports, [
    ["s", 1],
    ["s", 1],
    ["s", null],
  ]);
  commands.left(again);
  commands.left(first);
  assert.equal(reports.length, 3);
  assert.equal(commands.connected("s"), true);
});

test("a command refused with a thrown object says why, not [object Object]", async (t) => {
  const { broker, open } = await fixture(t);
  const channel = await open();
  const refusals = [
    [{ data: { message: "Session not found" } }, "Session not found"],
    [{ name: "NotFoundError" }, "NotFoundError"],
    [{}, "refused"],
    ["plain text", "plain text"],
  ];
  for (const [thrown, reason] of refusals) {
    channel.onCommand = async () => {
      throw thrown;
    };
    assert.deepEqual(await broker.commands.send("fixture", { name: "x", params: {} }), {
      ok: false,
      reason,
    });
  }
});

test("the OpenCode driver stops a child session through the launch", async (t) => {
  const { broker, open, sessions } = await fixture(t);
  const channel = await open();
  const server = await fakeOpenCodeServer();
  const client = openCodeClient(server);
  await client.post("/api/session", { id: "ses_parent" });
  await client.post("/api/session", { id: "ses_child", parentID: "ses_parent" });
  await client.post("/api/session", { id: "ses_foreign" });
  for (const id of ["ses_child", "ses_foreign"]) server.sessions.get(id).running = true;
  let follows;
  const following = new Promise((resolve) => (follows = resolve));
  const stop = followOpenCode({
    client,
    channel,
    sessionId: "ses_parent",
    onActivity: follows,
  });
  t.after(async () => {
    stop();
    await server.close();
  });
  await following;
  const subagents = [
    { id: "ses_child", name: "general", status: "running" },
    { id: "ses_foreign", name: "general", status: "running" },
  ];
  const control = new TaskControl({
    sessions: { get: async (id) => sessions.get(id) },
    chat: { read: async () => ({ observability: { subagents, shells: [] } }) },
    reads: { flags: () => ({}) },
    stops: { has: () => false, get: () => null, record: () => {}, forget: () => {} },
    onChange: () => {},
  });
  control.register("opencode", openCodeTaskDriver({ commands: broker.commands }));
  const snapshot = control.overlay(sessions.get("fixture"), {
    observability: { subagents, shells: [] },
  });
  assert.deepEqual(
    snapshot.observability.subagents.map((entry) => entry.canStop),
    [true, true],
  );
  assert.deepEqual(await control.stop("fixture", "ses_child"), { stopped: true });
  const running = (id) => server.sessions.get(id).running;
  assert.equal(running("ses_child"), false);
  await assert.rejects(control.stop("fixture", "ses_foreign"), {
    code: "TASK_STOP_REFUSED",
    reason: "not a child",
  });
  assert.equal(running("ses_foreign"), true);
  // It ended by itself before the stop reached OpenCode.
  await assert.rejects(control.stop("fixture", "ses_child"), {
    code: "TASK_STOP_NOT_RUNNING",
  });
});
