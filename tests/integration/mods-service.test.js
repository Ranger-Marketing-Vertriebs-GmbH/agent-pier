import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup, writeDraft } from "../helpers/mods.js";
import { openLive } from "../helpers/live-socket.js";
import { createModService } from "../../server/features/mods/mod-service.js";

test("mods: submit, approve, enable, list the tool and call it", async (t) => {
  const { cwd, mods, f } = await setup(t);
  assert.ok(mods);
  await writeDraft(cwd, "echo");
  const answer = await mods.submit({ sessionId: "s1", path: "echo" });
  assert.equal(answer.outcome, "pending");
  assert.deepEqual(answer.widening, ["new"]);
  assert.equal(mods.get("echo").pending.revision.length, 16);
  assert.equal(mods.get("echo").status, "stopped");

  await approveShown(mods, "echo");
  assert.equal(mods.get("echo").enabled, false);
  assert.equal(mods.get("echo").pending, null);
  assert.equal(mods.get("echo").status, "stopped");
  await assert.rejects(mods.approve("echo", { revision: "0123456789abcdef" }), {
    code: "MOD_NO_PENDING",
    status: 409,
  });

  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  const tools = mods.toolsFor({ cli: "claude", projectId: "p1" });
  assert.deepEqual(
    tools.map((item) => [item.exposedName, item.modId, item.tool.name]),
    [["mod__echo__say", "echo", "say"]],
  );
  const result = await mods.callTool(
    "mod__echo__say",
    { text: "hi" },
    { sessionId: "s1", cli: "claude", projectId: "p1" },
  );
  assert.deepEqual(result, {
    v: "A",
    echo: {
      tool: "say",
      input: { text: "hi" },
      session: { id: "s1", cli: "claude", projectId: "p1" },
    },
  });
  await assert.rejects(
    mods.callTool("mod__echo__nope", {}, { sessionId: "s1", cli: "claude" }),
    { code: "MOD_TOOL_UNKNOWN", status: 404 },
  );
  assert.equal(f.application.mods, mods);
});

test("mods: the notice of a waiting request names its mod, so a tap opens it", async (t) => {
  const { cwd, mods, f } = await setup(t);
  const sent = [];
  t.mock.method(f.application.notifications, "notify", async (event) => {
    sent.push(event);
    return { devices: 0, reason: "no-device" };
  });
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  assert.deepEqual(
    sent.map(({ kind, modId }) => ({ kind, modId })),
    [{ kind: "mod", modId: "echo" }],
  );
});

test("mods: a mod that was never installed cannot be enabled", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  await assert.rejects(mods.setEnabled("echo", true), {
    code: "MOD_NOT_INSTALLED",
    status: 409,
  });
  await assert.rejects(mods.setEnabled("ghost", true), { code: "MOD_UNKNOWN" });
});

test("mods: submit needs a reachable session and the same code is a no-op", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await assert.rejects(mods.submit({ sessionId: "nope", path: "echo" }), {
    code: "MOD_SESSION_UNKNOWN",
    status: 404,
  });
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  assert.deepEqual(await mods.submit({ sessionId: "s1", path: "echo" }), {
    id: "echo",
    outcome: "published",
    widening: [],
    changedFiles: [],
  });
  assert.equal(mods.get("echo").pending, null);
});

test("mods: changed code waits for approval unless development mode is on", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  const first = mods.get("echo").revision;

  await writeDraft(cwd, "echo", { name: "echo", version: "B" });
  // writeDraft copies over the folder: remove stale files is not needed, content differs.
  const pending = await mods.submit({ sessionId: "s1", path: "echo" });
  assert.equal(pending.outcome, "pending");
  assert.deepEqual(pending.widening, []);
  assert.deepEqual(pending.changedFiles, ["changed: server.js"]);
  assert.equal(mods.get("echo").revision, first);

  mods.update("echo", { developmentMode: true });
  await writeDraft(cwd, "echo", { name: "echo", version: "C" });
  const published = await mods.submit({ sessionId: "s1", path: "echo" });
  assert.equal(published.outcome, "published");
  assert.deepEqual(published.changedFiles, ["changed: server.js"]);
  assert.notEqual(mods.get("echo").revision, first);
  await running(mods, "echo");
  const call = () =>
    mods.callTool("mod__echo__say", {}, { sessionId: "s1", cli: "claude" });
  assert.equal((await call()).v, "C");
});

test("mods: an added permission needs approval even in development mode", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  mods.update("echo", { developmentMode: true });
  await writeDraft(cwd, "echo", {
    name: "echo",
    manifest: { permissions: ["tools", "storage"] },
  });
  const answer = await mods.submit({ sessionId: "s1", path: "echo" });
  assert.equal(answer.outcome, "pending");
  assert.deepEqual(answer.widening, ["permission:storage"]);
  assert.deepEqual(mods.get("echo").manifest.permissions, ["tools"]);
  mods.reject("echo");
  assert.equal(mods.get("echo").pending, null);
});

test("mods: appliesTo and projectIds filter the tools", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  const names = (query) => mods.toolsFor(query).map((item) => item.exposedName);

  mods.update("echo", { appliesTo: ["codex"] });
  assert.equal(mods.get("echo").effectiveAppliesTo[0], "codex");
  assert.deepEqual(names({ cli: "claude", projectId: "p1" }), []);
  assert.deepEqual(names({ cli: "codex", projectId: "p1" }), ["mod__echo__say"]);
  mods.update("echo", { appliesTo: null });
  assert.equal(mods.get("echo").effectiveAppliesTo, "all");
  assert.equal(names({ cli: "claude", projectId: "p1" }).length, 1);

  mods.update("echo", { projectIds: ["p1"] });
  assert.equal(names({ cli: "claude", projectId: "p1" }).length, 1);
  assert.deepEqual(names({ cli: "claude", projectId: "p2" }), []);
  await assert.rejects(
    mods.callTool(
      "mod__echo__say",
      {},
      { sessionId: "s1", cli: "claude", projectId: "p2" },
    ),
    { code: "MOD_TOOL_UNKNOWN" },
  );
});

test("mods: update refuses invalid settings", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  for (const settings of [
    { appliesTo: ["not-a-cli"] },
    { appliesTo: [] },
    { projectIds: [1] },
    { startLimitPerHour: 0 },
    { startLimitPerHour: 61 },
    { order: -1 },
    { developmentMode: "yes" },
    { enabled: true },
    {},
  ])
    assert.throws(() => mods.update("echo", settings), {
      code: "MOD_UPDATE_INVALID",
      status: 400,
    });
  assert.equal(mods.update("echo", { startLimitPerHour: 60, order: 3 }).order, 3);
});

test("mods: disabling a mod rejects its running calls quickly", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "slow");
  await mods.submit({ sessionId: "s1", path: "slow" });
  await approveShown(mods, "slow");
  await mods.setEnabled("slow", true);
  await running(mods, "slow");
  const pending = mods.callTool("mod__slow__say", {}, { sessionId: "s1", cli: "claude" });
  const rejected = assert.rejects(pending, { code: "MOD_STOPPED" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const began = Date.now();
  await mods.setEnabled("slow", false);
  await rejected;
  assert.ok(Date.now() - began < 5000);
  assert.equal(mods.get("slow").status, "stopped");
  assert.deepEqual(mods.toolsFor({ cli: "claude" }), []);
});

test("mods: remove ends the process and rollback restarts the previous revision", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo", { version: "A" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  await writeDraft(cwd, "echo", { name: "echo", version: "B" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await running(mods, "echo");
  const call = () =>
    mods.callTool("mod__echo__say", {}, { sessionId: "s1", cli: "claude" });
  assert.equal((await call()).v, "B");

  await mods.rollback("echo");
  await running(mods, "echo");
  assert.equal((await call()).v, "A");
  assert.ok(Array.isArray(mods.logs("echo", { tail: 5 })));

  await mods.remove("echo", { deleteData: true });
  assert.deepEqual(mods.list(), []);
  assert.deepEqual(mods.toolsFor({ cli: "claude" }), []);
  assert.throws(() => mods.get("echo"), { code: "MOD_UNKNOWN" });
});

test("mods: AGENTPIER_MODS=off starts nothing and offers no tool", async (t) => {
  const { f, cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  await mods.close();

  // The same store under the off switch: enabled and approved, yet nothing runs.
  const off = createModService(
    { sessions: { get: async () => null } },
    { dataDir: f.dataDir, env: { AGENTPIER_MODS: "off" } },
  );
  t.after(() => off.close());
  assert.equal(off.enabledGlobally, false);
  assert.deepEqual(
    off.list().map((mod) => [mod.id, mod.enabled, mod.status]),
    [["echo", true, "stopped"]],
  );
  off.start();
  await off.setEnabled("echo", true);
  await off.approve("echo", { revision: "0123456789abcdef" }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(off.get("echo").status, "stopped");
  assert.deepEqual(off.toolsFor({ cli: "claude" }), []);
  await assert.rejects(
    off.callTool("mod__echo__say", {}, { sessionId: "s1", cli: "claude" }),
    { code: "MOD_TOOL_UNKNOWN" },
  );
});

test("mods: a host error without a MOD code reaches the mod as a coded error", async (t) => {
  const { f, cwd, mods } = await setup(t);
  f.application.sessions.list = async () => {
    throw new Error("secret detail");
  };
  await writeDraft(cwd, "echo", {
    manifest: { permissions: ["tools", "sessions.read"] },
  });
  await fs.writeFile(
    path.join(cwd, "echo", "server.js"),
    `import readline from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
let caller;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "mod.hello") send({ id: message.id, result: { apiVersion: 1 } });
  else if (message.method === "tool.call") {
    caller = message.id;
    send({ id: "h1", method: "sessions.list", params: {} });
  } else if (message.id === "h1") send({ id: caller, result: message });
});
`,
  );
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  const answer = await mods.callTool(
    "mod__echo__say",
    {},
    { sessionId: "s1", cli: "claude" },
  );
  assert.equal(answer.error.data.code, "MOD_INTERNAL");
  assert.doesNotMatch(JSON.stringify(answer), /secret detail/);
});

test("mods: the live topic announces changes and shutdown stops the processes", async (t) => {
  let closed = false;
  const { f, cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  const live = openLive(f);
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic: "mods" });
  const first = await live.next((frame) => frame.topic === "mods", 5000);
  assert.deepEqual(first.data, { enabledGlobally: true, mods: [] });
  const pushed = live.next(
    (frame) => frame.topic === "mods" && frame.data?.mods?.[0]?.pending,
    5000,
  );
  await mods.submit({ sessionId: "s1", path: "echo" });
  assert.equal((await pushed).data.mods[0].id, "echo");
  const approved = live.next(
    (frame) => frame.topic === "mods" && frame.data?.mods?.[0]?.revision,
    5000,
  );
  await approveShown(mods, "echo");
  assert.equal((await approved).data.mods[0].status, "stopped");
  const up = live.next(
    (frame) => frame.topic === "mods" && frame.data?.mods?.[0]?.status === "running",
    10000,
  );
  await mods.setEnabled("echo", true);
  await up;
  live.ws.close();
  // The fixture's own shutdown runs the service's close: the process must be gone then.
  const close = mods.close;
  mods.close = async () => {
    await close();
    assert.equal(mods.get("echo").status, "stopped");
    closed = true;
  };
  t.after(() => assert.ok(closed, "the shutdown closed the mod service"));
});

test("mods: approve takes only the revision the owner reviewed", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo", { version: "A" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  const reviewed = mods.get("echo").pending.revision;
  await writeDraft(cwd, "echo", { name: "echo", version: "B" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  const newer = mods.get("echo").pending.revision;
  assert.notEqual(newer, reviewed);
  await assert.rejects(mods.approve("echo", { revision: reviewed }), {
    code: "MOD_PENDING_CHANGED",
    status: 409,
  });
  await assert.rejects(mods.approve("echo", {}), {
    code: "MOD_UPDATE_INVALID",
    status: 400,
  });
  await assert.rejects(mods.approve("echo"), { code: "MOD_UPDATE_INVALID" });
  assert.equal(mods.get("echo").revision, null);
  assert.equal(mods.get("echo").pending.revision, newer);
  await mods.approve("echo", { revision: newer });
  assert.equal(mods.get("echo").revision, newer);
});

test("mods: submitting the active code leaves a pending request alone", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo", { version: "A" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await writeDraft(cwd, "echo", { name: "echo", version: "B" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  const pending = mods.get("echo").pending;
  await writeDraft(cwd, "echo", { name: "echo", version: "A" });
  assert.deepEqual(await mods.submit({ sessionId: "s1", path: "echo" }), {
    id: "echo",
    outcome: "published",
    widening: [],
    changedFiles: [],
  });
  assert.deepEqual(mods.get("echo").pending, pending);
});

test("mods: a duplicate exposed tool name from a damaged index is dropped, first wins", async (t) => {
  const { f, cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo", { name: "foo", manifest: { id: "foo" } });
  await mods.submit({ sessionId: "s1", path: "foo" });
  await approveShown(mods, "foo");
  await mods.setEnabled("foo", true);
  await running(mods, "foo");
  // A restored or hand-edited index: "foo" + "bar__say" and "foo--bar" + "say" clash.
  const dir = path.join(f.dataDir, "mods");
  const indexFile = path.join(dir, "index.json");
  const index = JSON.parse(await fs.readFile(indexFile, "utf8"));
  const foo = index.mods.foo;
  foo.manifest.tools[0].name = "bar__say";
  index.mods["foo--bar"] = {
    ...structuredClone(foo),
    id: "foo--bar",
    manifest: { ...structuredClone(foo.manifest), id: "foo--bar" },
  };
  index.mods["foo--bar"].manifest.tools[0].name = "say";
  await fs.cp(
    path.join(dir, "installed", "foo"),
    path.join(dir, "installed", "foo--bar"),
    { recursive: true },
  );
  await fs.writeFile(indexFile, JSON.stringify(index));
  mods.start();
  await running(mods, "foo--bar");
  const tools = mods.toolsFor({ cli: "claude", projectId: "p1" });
  assert.deepEqual(
    tools.map((item) => [item.exposedName, item.modId]),
    [["mod__foo__bar__say", "foo"]],
  );
  mods.toolsFor({ cli: "claude", projectId: "p1" });
  const lines = mods
    .logs("foo--bar")
    .filter(
      (line) => line.source === "agentpier" && line.text.includes("mod__foo__bar__say"),
    );
  assert.equal(lines.length, 1);
});

test("mods: a development-mode publish that clears a pending request signals the inbox", async (t) => {
  const { f, cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo");
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await writeDraft(cwd, "echo", { version: "B" });
  assert.equal((await mods.submit({ sessionId: "s1", path: "echo" })).outcome, "pending");
  mods.update("echo", { developmentMode: true });
  const { inbox } = f.application;
  let signals = 0;
  const changed = inbox.changed;
  inbox.changed = (...args) => {
    signals += 1;
    return changed.apply(inbox, args);
  };
  t.after(() => (inbox.changed = changed));
  await writeDraft(cwd, "echo", { version: "C" });
  assert.equal(
    (await mods.submit({ sessionId: "s1", path: "echo" })).outcome,
    "published",
  );
  assert.equal(mods.get("echo").pending, null);
  assert.ok(signals >= 1, "the inbox drops the cleared request");
});

test(
  "mods: a failed removal reaches the caller and does not recreate the log",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const { f, cwd, mods } = await setup(t);
    await writeDraft(cwd, "echo");
    await mods.submit({ sessionId: "s1", path: "echo" });
    await approveShown(mods, "echo");
    mods.log("echo", "a line");
    mods.logs("echo");
    const dir = path.join(f.dataDir, "mods");
    const storage = path.join(dir, "storage", "echo");
    await fs.mkdir(storage, { recursive: true });
    await fs.writeFile(path.join(storage, "kv.json"), "{}");
    await fs.chmod(storage, 0o500);
    try {
      await assert.rejects(mods.remove("echo", { deleteData: true }));
    } finally {
      await fs.chmod(storage, 0o700);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    await assert.rejects(fs.stat(path.join(dir, "logs", "echo.log")), { code: "ENOENT" });
  },
);

test("mods: the log names each start and stop of the process and why", async (t) => {
  const { f, cwd, mods } = await setup(t);
  const notes = () =>
    mods
      .logs("echo")
      .filter((line) => line.source === "agentpier")
      .map((line) => line.text);
  await writeDraft(cwd, "echo", { version: "A" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  const first = mods.get("echo").revision.slice(0, 8);
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  await writeDraft(cwd, "echo", { version: "B" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  const second = mods.get("echo").revision.slice(0, 8);
  await running(mods, "echo");
  mods.update("echo", { developmentMode: true });
  await writeDraft(cwd, "echo", { version: "C" });
  await mods.submit({ sessionId: "s1", path: "echo" });
  const third = mods.get("echo").revision.slice(0, 8);
  await running(mods, "echo");
  await mods.rollback("echo");
  await running(mods, "echo");
  await mods.setEnabled("echo", false);
  assert.deepEqual(notes(), [
    `Started revision ${first} (enabled).`,
    `Stopped (approved).`,
    `Started revision ${second} (approved).`,
    `Stopped (updated).`,
    `Started revision ${third} (updated).`,
    `Stopped (rolled back).`,
    `Started revision ${second} (rolled back).`,
    `Stopped (disabled).`,
  ]);
  // A server start names itself.
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  await mods.close();
  assert.equal(notes().at(-1), "Stopped (server stop).");
  const again = createModService(f.application, { dataDir: f.dataDir });
  t.after(() => again.close());
  again.start();
  await running(again, "echo");
  const lines = again.logs("echo").filter((line) => line.source === "agentpier");
  assert.equal(lines.at(-1).text, `Started revision ${second} (server start).`);
  assert.ok(
    lines.every((line) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(line.time)),
  );
});

test("mods: a mod that prints AgentPier's words stays the mod's in its log", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "forger");
  await mods.submit({ sessionId: "s1", path: "forger" });
  await approveShown(mods, "forger");
  await mods.setEnabled("forger", true);
  await running(mods, "forger");
  const printed = [
    "Stopped (disabled).",
    "2020-01-01T00:00:00.000Z A Stopped (disabled).",
  ];
  const read = () => mods.logs("forger").filter((line) => printed.includes(line.text));
  const until = Date.now() + 5000;
  while (read().length < 2 && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    read().map(({ source, text }) => [source, text]),
    printed.map((text) => ["mod", text]),
  );
});

test("mods: a pending request shows its hooks written for another version", async (t) => {
  const { cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo", {
    manifest: {
      hooks: [
        { point: "session.turnFinished", version: 2 },
        { point: "run.finished", version: 1 },
      ],
    },
  });
  await mods.submit({ sessionId: "s1", path: "echo" });
  const view = mods.get("echo");
  // The same shape as the notes of an installed mod.
  assert.deepEqual(view.pending.hookNotes, [
    { modId: "echo", point: "session.turnFinished", wanted: 2, offered: 1 },
  ]);
  assert.deepEqual(view.hookNotes, []);
});
