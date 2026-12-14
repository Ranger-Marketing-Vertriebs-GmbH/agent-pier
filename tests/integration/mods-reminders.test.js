import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup, until } from "../helpers/mods.js";

// The reminder example of docs/mods/examples/, written only against the mod guide:
// the proof that a mod can take tools, keep a schedule and wake a session.
const EXAMPLE = new URL("../../docs/mods/examples/reminders/", import.meta.url).pathname;
const timeout = 60000;

async function installReminders(t) {
  const context = await setup(t);
  const { f, cwd, mods } = context;
  const delivered = [];
  f.application.chatDelivery.send = async (sessionId, body) => {
    delivered.push({ sessionId, text: body.text, submit: body.submit });
    return { ok: true };
  };
  const notices = [];
  f.application.notifications.notify = async (notice) => {
    notices.push(notice);
    return { sent: true };
  };
  await fs.cp(EXAMPLE, path.join(cwd, "reminders"), { recursive: true });
  const answer = await mods.submit({ sessionId: "s1", path: "reminders" });
  assert.equal(answer.outcome, "pending");
  // Only what the mod uses: sessions.start also reaches a running session.
  assert.deepEqual(mods.get("reminders").pending.manifest.permissions, [
    "tools",
    "storage",
    "notify",
    "sessions.start",
  ]);
  await approveShown(mods, "reminders");
  await mods.setEnabled("reminders", true);
  await running(mods, "reminders");
  const call = (tool, input, sessionId = "s1") =>
    mods.callTool(`mod__reminders__${tool}`, input, {
      sessionId,
      cli: "claude",
      projectId: null,
    });
  return { ...context, delivered, notices, call };
}

test(
  "reminders: a due session reminder is delivered to the session that set it",
  { timeout },
  async (t) => {
    const { call, delivered } = await installReminders(t);
    const set = await call("set", {
      text: "Run the tests",
      inMinutes: 0,
      target: "session",
    });
    assert.match(set.id, /^[a-z0-9]{6,}$/);
    assert.ok(!Number.isNaN(Date.parse(set.dueAt)));
    await until(() => delivered.length > 0);
    assert.deepEqual(delivered, [
      { sessionId: "s1", text: "Run the tests", submit: true },
    ]);
    await until(async () => (await call("list", {})).reminders.length === 0);
  },
);

test(
  "reminders: an owner reminder becomes a notification of kind mod",
  { timeout },
  async (t) => {
    const { call, notices, delivered } = await installReminders(t);
    await call("set", {
      text: "Stretch",
      at: new Date(0).toISOString(),
      target: "owner",
    });
    await until(() => notices.some((notice) => notice.preview === "Stretch"));
    const notice = notices.find((item) => item.preview === "Stretch");
    assert.equal(notice.kind, "mod");
    assert.deepEqual(delivered, []);
  },
);

test(
  "reminders: list and cancel stay with the session that set them",
  { timeout },
  async (t) => {
    const { call } = await installReminders(t);
    const { id } = await call("set", {
      text: "Later",
      inMinutes: 600,
      target: "session",
    });
    assert.deepEqual(
      (await call("list", {})).reminders.map((item) => [item.id, item.text]),
      [[id, "Later"]],
    );
    assert.deepEqual((await call("list", {}, "s2")).reminders, []);
    await assert.rejects(call("cancel", { id }, "s2"), /No reminder/);
    assert.deepEqual(await call("cancel", { id }), { cancelled: id });
    assert.deepEqual((await call("list", {})).reminders, []);
  },
);

test("reminders: set needs exactly one of at and inMinutes", { timeout }, async (t) => {
  const { call } = await installReminders(t);
  await assert.rejects(call("set", { text: "x", target: "owner" }), /Give either "at"/);
  await assert.rejects(
    call("set", { text: "x", target: "owner", inMinutes: 5, at: "2030-01-01T00:00:00Z" }),
    /Give either "at"/,
  );
  await assert.rejects(
    call("set", { text: "x", target: "owner", at: "tomorrow-ish" }),
    /ISO time/,
  );
});

test(
  "reminders: an overdue reminder fires once after a restart and is gone",
  { timeout },
  async (t) => {
    const { call, notices, mods, f } = await installReminders(t);
    await mods.setEnabled("reminders", false);
    const file = path.join(f.dataDir, "mods", "storage", "reminders", "kv.json");
    const overdue = {
      id: "overdue1",
      text: "Missed while down",
      dueAt: new Date(Date.now() - 3_600_000).toISOString(),
      target: "owner",
      sessionId: "s1",
    };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ reminders: [overdue] }));
    await mods.setEnabled("reminders", true);
    await running(mods, "reminders");
    await until(() => notices.some((notice) => notice.preview === "Missed while down"));
    await until(async () => (await call("list", {})).reminders.length === 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(notices.filter((n) => n.preview === "Missed while down").length, 1);
  },
);
