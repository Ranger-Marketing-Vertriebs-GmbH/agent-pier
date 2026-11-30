import test from "node:test";
import assert from "node:assert/strict";
import {
  countItems,
  itemsSignature,
  terminalWaitItem,
} from "../../server/features/inbox/inbox-items.js";
import { collectItems, terminalWait } from "../../server/features/inbox/inbox-sources.js";

const since = "2026-11-30T10:00:00.000Z";
const session = (id, values = {}) => ({
  id,
  name: `Session ${id}`,
  tool: "claude",
  status: "running",
  ...values,
});
const reported = (event, source = "hook") => ({ state: "waiting", source, event, since });

/** collectItems over running sessions, their activity readings and open requests. */
async function collect({ sessions, activity, requests = [] }) {
  const read = [];
  const items = await collectItems({
    sessions: { list: async () => sessions },
    requests: { listAll: () => requests },
    activity: {
      reported: async (s) => hookOf(activity[s.id]),
      read: async (s) => {
        read.push(s.id);
        return activity[s.id] ?? { state: "idle", source: "hook", event: "Stop" };
      },
    },
  });
  return { items, read };
}

// The CLI's own report behind a reading: a reported dialog, else a finished turn.
const hookOf = (reading) =>
  reading?.source === "hook" && reading.state === "waiting"
    ? { state: "waiting", event: reading.event, at: Date.now() }
    : { state: "idle", event: "Stop", at: Date.now() };

test("a wait the CLI reported itself counts; a terminal reading alone does not", () => {
  assert.equal(terminalWait(reported("PermissionRequest")), "approval");
  assert.equal(terminalWait(reported("Elicitation")), "question");
  // Claude's AskUserQuestion: approved as a tool, or still at its PreToolUse hook.
  assert.equal(
    terminalWait({ ...reported("PermissionRequest"), question: true }),
    "question",
  );
  assert.equal(terminalWait(reported("PreToolUse")), "question");
  // The bridge mod reports turns only, never a dialog (preferModActivity).
  assert.equal(terminalWait(reported("PermissionRequest", "mod")), null);
  // A model picker or another dialog the owner opened is only seen on screen.
  assert.equal(terminalWait({ state: "waiting", source: "native-terminal" }), null);
  // An open AgentPier request is listed as itself.
  assert.equal(terminalWait({ state: "waiting", source: "request" }), null);
  assert.equal(
    terminalWait({ state: "working", source: "hook", event: "PreToolUse" }),
    null,
  );
  assert.equal(terminalWait({ state: "idle", source: "hook", event: "Stop" }), null);
  assert.equal(terminalWait(null), null);
});

test("a session waiting in its terminal is listed once, read only, opening the terminal", async () => {
  const { items } = await collect({
    sessions: [
      session("s1", { startedBy: { kind: "agent", assistantId: "a1", name: "Helper" } }),
      session("s2"),
    ],
    activity: { s1: reported("PermissionRequest"), s2: reported("Elicitation") },
  });
  assert.deepEqual(
    items.map((i) => [i.type, i.id, i.kind, i.tab]),
    [
      ["terminal", "s1", "approval", "approvals"],
      ["terminal", "s2", "question", "questions"],
    ],
  );
  const [first] = items;
  assert.equal(first.link, "/sessions/s1/terminal");
  assert.equal(first.source.kind, "session");
  assert.equal(first.source.name, "Session s1");
  assert.equal(first.createdAt, since);
  assert.equal(first.title, "");
  assert.deepEqual(first.agent, { id: "a1", name: "Helper" });
  assert.equal("questions" in first, false);
  assert.deepEqual(countItems(items), {
    all: 2,
    questions: 1,
    approvals: 1,
    gates: 0,
    agents: 0,
  });
});

test("screen-only dialogs, stopped and imported sessions and shells add nothing", async () => {
  const { items, read } = await collect({
    sessions: [
      session("picker"),
      session("stopped", { status: "stopped" }),
      session("imported", { imported: { historyOnly: true } }),
      session("shell", { tool: "shell" }),
      session("login", { purpose: "login" }),
    ],
    activity: {
      picker: { state: "waiting", source: "native-terminal", since },
      stopped: reported("PermissionRequest"),
      imported: reported("PermissionRequest"),
      shell: reported("PermissionRequest"),
      login: reported("PermissionRequest"),
    },
  });
  assert.deepEqual(items, []);
  // Only running coding sessions the CLI reported waiting are read from the screen.
  assert.deepEqual(read, []);
});

test("a session with an open request shows that request, not a second terminal item", async () => {
  const request = {
    id: "r1",
    sessionId: "s1",
    kind: "permission",
    source: "claude",
    status: "pending",
    revision: 1,
    subject: { tool: "Bash" },
    createdAt: since,
  };
  const { items, read } = await collect({
    sessions: [session("s1")],
    activity: { s1: reported("PermissionRequest") },
    requests: [request],
  });
  assert.deepEqual(
    items.map((i) => [i.type, i.id]),
    [["approval", "r1"]],
  );
  assert.deepEqual(read, []);
});

test("a reading that fails leaves the other sessions listed", async () => {
  const items = await collectItems({
    sessions: { list: async () => [session("bad"), session("good")] },
    activity: {
      reported: async () => ({ state: "waiting", event: "PermissionRequest" }),
      read: async (s) => {
        if (s.id === "bad") throw Error("capture failed");
        return reported("PermissionRequest");
      },
    },
  });
  assert.deepEqual(
    items.map((i) => i.id),
    ["good"],
  );
});

test("a session id that is no address is left out; a change of kind changes the signature", () => {
  assert.equal(terminalWaitItem(session("bad id"), reported("PermissionRequest")), null);
  const approval = terminalWaitItem(session("s1"), reported("PermissionRequest"));
  const question = terminalWaitItem(session("s1"), reported("Elicitation"), "question");
  assert.notEqual(itemsSignature([approval]), itemsSignature([question]));
});

test("slow screen captures of sessions not reported waiting never hold up the inbox", async () => {
  const sessions = Array.from({ length: 12 }, (_, i) => session(`s${i}`));
  const captured = [];
  const slowRead = async (s) => {
    captured.push(s.id);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return s.id === "s3" ? reported("PermissionRequest") : { state: "idle" };
  };
  const started = Date.now();
  const items = await collectItems({
    sessions: { list: async () => sessions },
    activity: {
      // The cheap report: only s3's CLI reported a dialog.
      reported: async (s) =>
        s.id === "s3"
          ? { state: "waiting", event: "PermissionRequest" }
          : { state: "working", event: "UserPromptSubmit" },
      read: slowRead,
    },
  });
  assert.deepEqual(captured, ["s3"]);
  assert.deepEqual(
    items.map((i) => i.id),
    ["s3"],
  );
  // One capture's time, not twelve.
  assert.ok(Date.now() - started < 2500);
});

test("terminal waits are read alongside the other sources, not after them", async () => {
  const order = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const items = collectItems({
    sessions: { list: async () => [session("s1")] },
    activity: {
      reported: async () => ({ state: "waiting", event: "Elicitation" }),
      read: async () => {
        order.push("capture started");
        await gate;
        return reported("Elicitation");
      },
    },
    craftRebuilds: {
      list: () => {
        order.push("rebuilds read");
        return [];
      },
    },
  });
  // The rebuilds are read while the capture is still running.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(order.sort(), ["capture started", "rebuilds read"]);
  release();
  assert.deepEqual(
    (await items).map((i) => [i.type, i.kind]),
    [["terminal", "question"]],
  );
});
