import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RequestApprovals } from "../../server/features/requests/request-approvals.js";
import { followOpenCode } from "../../server/features/requests/opencode-events.js";
import {
  answerValue,
  requestValue,
} from "../../server/features/requests/request-validation.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";

// Permission requests and questions of a session's OpenCode server in the chat. Shapes
// as recorded from 2.7.0.
const OWN = "ses_own";
const CHILD = "ses_child";
const OTHER = "ses_other";
const MESSAGE = "msg_1";
const CALL = "call_1";

// Still clears where a test counts the calls.
const realClear = globalThis.clearTimeout;

async function until(check, what) {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** Stands in for the channel and the broker: `answer` checks as the broker does. */
function recorder() {
  const requests = new Map();
  const log = [];
  const ignore = () => {};
  return {
    requests,
    log,
    activity: ignore,
    prompt: ignore,
    streamText: ignore,
    streamEnd: ignore,
    preparing: ignore,
    tasks: ignore,
    publish(key, request, deliver) {
      assert.ok(!requests.has(key), "published once");
      log.push(["publish", key]);
      requests.set(key, { view: requestValue(request), deliver });
    },
    resolve(key) {
      log.push(["resolve", key]);
      requests.delete(key);
    },
  };
}

const permission = (id, data = {}) => ({
  id,
  sessionID: OWN,
  action: "shell",
  resources: ["echo hi > a.txt"],
  save: ["echo *"],
  source: { type: "tool", messageID: MESSAGE, id: CALL },
  ...data,
});
const form = (id, fields, data = {}) => ({
  id,
  sessionID: OWN,
  title: "Questions",
  metadata: { kind: "question", tool: { messageID: MESSAGE, id: CALL } },
  fields,
  ...data,
});
const PICK = {
  key: "q0",
  title: "Pick",
  description: "Pick one",
  type: "string",
  options: [
    { value: "A", label: "A", description: "a" },
    { value: "B", label: "B", description: "b" },
  ],
  custom: true,
};
const MANY = { ...PICK, key: "q1", title: "", description: "Many", type: "multiselect" };

async function follow(t, { prepare = () => {}, ...options } = {}) {
  const server = await fakeOpenCodeServer();
  const client = openCodeClient(server);
  await client.post("/api/session", { id: OWN });
  await client.post("/api/session", { id: OTHER });
  await client.post("/api/session", { id: CHILD, parentID: OWN });
  await prepare(server);
  const channel = recorder();
  const stop = followOpenCode({
    client,
    channel,
    sessionId: OWN,
    directory: "/fake/project",
    ...options,
  });
  t.after(async () => {
    stop();
    await server.close();
  });
  const { requests } = channel;
  const lists = () =>
    server.requests.filter(({ path }) => path === `/api/session/${OWN}/form`).length;
  await until(() => lists() && server.openStreams(), "the first reading");
  const f = {
    server,
    channel,
    requests,
    stop,
    lists,
    /** The server asks: the request is pending and its event is sent. */
    ask(request) {
      const { permissions, forms } = server.sessions.get(request.sessionID);
      if (request.fields) {
        forms.push(request);
        server.emit("form.created", { form: request });
      } else {
        permissions.push(request);
        server.emit("permission.asked", request);
      }
    },
    /** The tool call a permission request names, as the message shows it. */
    call: (input, { name = "shell", sessionID = OWN } = {}) =>
      server.sessions.get(sessionID).messages.push({
        id: MESSAGE,
        type: "assistant",
        content: [
          { type: "text", text: "Let me" },
          { type: "tool", id: CALL, name, state: { status: "running", input } },
        ],
      }),
    published: async (key) => {
      await until(() => requests.has(key), `request ${key}`);
      return requests.get(key);
    },
    /** Answers as the chat does. */
    answer(key, input) {
      const { view, deliver } = requests.get(key);
      return deliver(answerValue(view, input));
    },
    replies: () =>
      server.requests
        .filter(({ path }) => path.endsWith("/reply"))
        .map(({ path, body }) => [path.replace("/api/session/", ""), body]),
  };
  return f;
}

test("a shell permission carries the whole command of its call", async (t) => {
  const f = await follow(t);
  // OpenCode's resources leave out `cd`, variables and loops.
  f.call({ command: "cd sub; echo hi > a.txt", description: "write" });
  f.ask(permission("per_1"));
  const { view } = await f.published("per_1");
  assert.equal(view.kind, "permission");
  assert.equal(view.subject.tool, "shell");
  assert.equal(view.subject.command, "cd sub; echo hi > a.txt");
  assert.equal(view.subject.cwd, undefined);
  assert.match(view.subject.description, /^echo hi > a\.txt\n/);
  // Read in both UI languages: OpenCode's own word for the answer, no sentence.
  assert.match(view.subject.description, /\nalways:\necho \*$/);
  assert.deepEqual(
    view.options.map(({ id, labelKey, scope }) => [id, labelKey, scope]),
    [
      ["once", "once", "once"],
      // OpenCode keeps it for the project, beyond this session.
      ["always", "always", "persistent"],
      ["reject", "deny", undefined],
    ],
  );
});

test("a command's own folder is named, a place elsewhere hides the command", async (t) => {
  const f = await follow(t);
  const cases = [
    ["sub", "/fake/project/sub"],
    ["/tmp", "/tmp"],
    ["box:/srv", undefined],
    ["~/x", undefined],
  ];
  for (const [i, [workdir, cwd]] of cases.entries()) {
    f.server.sessions.get(OWN).messages.length = 0;
    f.call({ command: "git status", workdir });
    f.ask(permission(`per_${i}`));
    const { subject } = (await f.published(`per_${i}`)).view;
    assert.equal(subject.cwd, cwd, workdir);
    // Without it no default and no remembered approval answers the request.
    assert.equal(subject.command, cwd && "git status", workdir);
    if (!cwd) assert.ok(subject.description.includes(`${workdir}\ngit status`));
  }
});

test("a shell permission without a readable command names none", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_1", { save: undefined }));
  const { view } = await f.published("per_1");
  assert.equal(view.subject.command, undefined);
  assert.equal(view.subject.description, "echo hi > a.txt");
  assert.deepEqual(
    view.options.map(({ id }) => id),
    ["once", "reject"],
  );
  // Another tool's input is not a command line.
  f.call({ command: "ls", code: "x" }, { name: "execute" });
  f.ask(permission("per_2"));
  assert.equal((await f.published("per_2")).view.subject.command, undefined);
});

test("another tool's permission shows its action, resources and input", async (t) => {
  const f = await follow(t);
  f.ask(
    permission("per_1", {
      action: "agentpier_agentbus_peers_list",
      resources: ["*"],
      metadata: { input: { all: true } },
    }),
  );
  const { subject } = (await f.published("per_1")).view;
  assert.equal(subject.tool, "agentpier_agentbus_peers_list");
  assert.equal(subject.command, undefined);
  assert.match(subject.description, /"all": true/);
  // A long patch must not cost the card its description.
  const files = [{ file: "a.txt", patch: "x".repeat(50000) }];
  f.ask(
    permission("per_2", { action: "edit", resources: ["a.txt"], metadata: { files } }),
  );
  const edit = (await f.published("per_2")).view.subject.description;
  assert.match(edit, /^a\.txt\n/);
  assert.match(edit, /echo \*$/);
});

test("a command too long for the card is cut there and never answered by a rule", async (t) => {
  const f = await follow(t);
  const command = `make ${"x".repeat(39995)}`;
  f.call({ command, workdir: "sub" });
  f.ask(
    permission("per_1", {
      resources: ["r".repeat(50000)],
      save: ["s".repeat(50000)],
      metadata: { files: "m".repeat(50000) },
    }),
  );
  const { view } = await f.published("per_1");
  const { subject } = view;
  assert.equal(subject.command, undefined);
  assert.ok(subject.description.length < 32000);
  assert.ok(subject.description.includes(`/fake/project/sub\n${command.slice(0, 9000)}`));
  assert.ok(subject.description.includes("\n[… 40000 chars]"));
  // Resources, input and patterns say it too.
  assert.equal(subject.description.split("\n[… 50000 chars]").length, 3);
  assert.ok(view.options.some(({ id }) => id === "always"));

  // One that fits is shown whole; for another machine the description is bounded too.
  const cases = [
    ["per_2", "y".repeat(32000), undefined],
    ["per_3", "z".repeat(50000), `box:/${"d".repeat(5000)}`],
    ["per_4", "echo a\0b", undefined],
  ];
  const views = {};
  for (const [id, text, workdir] of cases) {
    f.server.sessions.get(OWN).messages.length = 0;
    f.call({ command: text, workdir });
    f.ask(permission(id, { metadata: { files: "m".repeat(50000) } }));
    views[id] = (await f.published(id)).view.subject;
  }
  assert.equal(views.per_2.command.length, 32000);
  assert.equal(views.per_3.command, undefined);
  assert.ok(views.per_3.description.includes("\n[… 50000 chars]"));
  assert.match(views.per_3.description, /z{9000}/);
  assert.equal(views.per_4.command, undefined);
  assert.match(views.per_4.description, /echo a␀b/);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-cut-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const approvals = new RequestApprovals({
    directory,
    scope: async () => ({ id: "project-1" }),
  });
  const session = { id: "s-1", cwd: "/fake/project" };
  const asked = (subject) => ({ ...view, source: "opencode", subject });
  const short = asked({ tool: "shell", command: "make x" });
  await approvals.prepare(short, session);
  await approvals.remember(short, "project", session);
  assert.equal((await approvals.prepare(short, session)).decision, "allow-project");
  const cut = { ...asked(subject), options: [...view.options] };
  assert.equal(await approvals.prepare(cut, session), null);
  assert.equal(cut.options.length, view.options.length, "nor can it be remembered");
});

test("a lookup that hangs holds nothing back and ends without the command", async (t) => {
  const f = await follow(t);
  f.call({ command: "cd sub; echo hi > a.txt" });
  f.server.stalled.add(`/api/session/${OWN}/message/${MESSAGE}`);
  const asked = Date.now();
  f.ask(permission("per_1"));
  f.ask(form("frm_1", [PICK]));
  await f.published("frm_1");
  assert.ok(!f.requests.has("per_1"));
  assert.ok(Date.now() - asked < 1500);
  const { view } = await f.published("per_1");
  assert.ok(Date.now() - asked < 4000);
  assert.equal(view.subject.command, undefined);
  assert.match(view.subject.description, /^echo hi > a\.txt\n/);
});

test("a request that ends or is left during its lookup is not published", async (t) => {
  const f = await follow(t);
  f.server.stalled.add(`/api/session/${OWN}/message/${MESSAGE}`);
  for (const id of ["per_1", "per_2"]) f.ask(permission(id));
  f.server.emit("permission.replied", {
    sessionID: OWN,
    requestID: "per_1",
    reply: "once",
  });
  await f.published("per_2");
  assert.deepEqual(f.channel.log, [["publish", "per_2"]]);
  f.ask(permission("per_3"));
  f.ask(form("frm_1", [PICK]));
  await f.published("frm_1");
  f.stop();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(f.requests.size, 0);
});

test("in Auto mode a permission is published only once it stays open", async (t) => {
  const set = t.mock.method(globalThis, "setTimeout");
  const clear = t.mock.method(globalThis, "clearTimeout");
  const f = await follow(t, { unattended: true });
  const held = () => set.mock.calls.filter(({ arguments: [, ms] }) => ms === 500);
  const fire = ({ arguments: [run], result }) => (realClear(result), run());
  const other = { type: "tool", messageID: MESSAGE, id: "call_2" };
  f.ask(permission("per_answered"));
  f.ask(permission("per_failed", { source: other }));
  f.ask(permission("per_open", { source: undefined }));
  f.ask(permission("per_last", { source: undefined }));
  f.server.emit("permission.replied", {
    sessionID: OWN,
    requestID: "per_answered",
    reply: "once",
  });
  f.server.emit("session.tool.failed", {
    sessionID: OWN,
    assistantMessageID: MESSAGE,
    id: "call_2",
    error: { type: "tool.execution", message: "interrupted" },
  });
  // A question has nobody else to answer it.
  f.ask(form("frm_1", [PICK]));
  await f.published("frm_1");
  assert.deepEqual([...f.requests.keys()], ["frm_1"]);
  const timers = held();
  assert.equal(timers.length, 4);
  const cleared = (timer) =>
    clear.mock.calls.some(({ arguments: [id] }) => id === timer.result);
  assert.deepEqual(timers.map(cleared), [true, true, false, false]);
  fire(timers[2]);
  await f.published("per_open");
  await f.answer("per_open", { choice: "once" });
  assert.deepEqual(f.replies()[0], [
    `${OWN}/permission/per_open/reply`,
    { decision: "once" },
  ]);
  f.stop();
  assert.ok(timers.every((timer) => timer === timers[2] || cleared(timer)));
  assert.ok(!f.channel.log.some(([, key]) => key === "per_last"));
});

test("without Auto mode a permission is not held", async (t) => {
  const set = t.mock.method(globalThis, "setTimeout");
  const f = await follow(t);
  f.ask(permission("per_1"));
  await f.published("per_1");
  assert.ok(!set.mock.calls.some(({ arguments: [, ms] }) => ms === 500));
});

test("the chat's decision is the reply; a note goes along with a denial", async (t) => {
  const f = await follow(t);
  for (const id of ["per_1", "per_2", "per_3", "per_4"]) {
    f.ask(permission(id));
    await f.published(id);
  }
  await f.answer("per_1", { choice: "once" });
  await f.answer("per_2", { choice: "always" });
  await f.answer("per_3", { choice: "reject" });
  await f.requests.get("per_4").deliver({ choice: "reject", message: "Not here" });
  assert.deepEqual(f.replies(), [
    [`${OWN}/permission/per_1/reply`, { decision: "once" }],
    [`${OWN}/permission/per_2/reply`, { decision: "always" }],
    [`${OWN}/permission/per_3/reply`, { decision: "reject" }],
    [`${OWN}/permission/per_4/reply`, { decision: "reject", message: "Not here" }],
  ]);
  // The server's own report of an answer is not a second end of the request.
  f.ask(permission("per_5"));
  await f.published("per_5");
  assert.ok(!f.channel.log.some(([kind]) => kind === "resolve"));
});

test("a question form is one request with a question per field", async (t) => {
  const f = await follow(t);
  f.ask(form("frm_1", [PICK, MANY]));
  const { view } = await f.published("frm_1");
  assert.equal(view.kind, "question");
  assert.deepEqual(
    view.questions.map(({ options, ...question }) => [
      question,
      options.map(({ id, description }) => [id, description]),
    ]),
    [
      [
        {
          id: "q0",
          prompt: "Pick one",
          header: "Pick",
          multiple: false,
          allowOther: true,
        },
        [
          ["A", "a"],
          ["B", "b"],
        ],
      ],
      [
        { id: "q1", prompt: "Many", header: "", multiple: true, allowOther: true },
        [
          ["A", "a"],
          ["B", "b"],
        ],
      ],
    ],
  );
  await f.answer("frm_1", { answers: { q0: ["own words"], q1: ["B", "A"] } });
  assert.deepEqual(f.replies(), [
    [`${OWN}/form/frm_1/reply`, { answer: { q0: "own words", q1: ["B", "A"] } }],
  ]);
});

test("an option is answered with its value", async (t) => {
  const f = await follow(t);
  const options = [{ value: "a-1", label: "First" }];
  f.ask(form("frm_1", [{ ...PICK, key: "native", options, custom: false }]));
  const { view } = await f.published("frm_1");
  assert.equal(view.questions[0].allowOther, false);
  await f.answer("frm_1", { answers: { q0: ["First"] } });
  assert.deepEqual(f.replies()[0][1], { answer: { native: "a-1" } });
});

test("a form that is no question, or that the chat cannot fill, stays in the terminal", async (t) => {
  const f = await follow(t);
  f.ask(form("frm_1", [PICK], { metadata: { kind: "login" } }));
  f.ask(form("frm_2", [PICK], { metadata: undefined }));
  f.ask(form("frm_3", [PICK, { key: "n", type: "number" }]));
  f.ask(form("frm_4", [PICK]));
  await f.published("frm_4");
  assert.deepEqual([...f.requests.keys()], ["frm_4"]);
});

test("a request answered in the terminal UI ends; a late answer posts nothing", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_1"));
  f.ask(form("frm_1", [PICK]));
  f.ask(form("frm_2", [PICK]));
  const asked = [];
  for (const id of ["per_1", "frm_1", "frm_2"]) asked.push(await f.published(id));
  f.server.emit("permission.replied", {
    sessionID: OWN,
    requestID: "per_1",
    reply: "once",
  });
  f.server.emit("form.replied", { id: "frm_1", sessionID: OWN, answer: { q0: "A" } });
  f.server.emit("form.cancelled", { id: "frm_2", sessionID: OWN });
  await until(() => !f.requests.size, "the end of all three");
  await assert.rejects(asked[0].deliver({ choice: "once" }), { stale: true });
  await assert.rejects(asked[1].deliver({ answers: { q0: ["A"] } }), { stale: true });
  assert.deepEqual(f.replies(), []);
});

test("a call that fails while it asks takes its request with it", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_1"));
  f.ask(permission("per_2", { source: { type: "tool", messageID: MESSAGE, id: "c2" } }));
  await f.published("per_2");
  // An interrupt sends no `permission.replied`.
  f.server.emit("session.tool.failed", {
    sessionID: OWN,
    assistantMessageID: MESSAGE,
    id: CALL,
    error: { type: "tool.execution", message: "interrupted" },
  });
  await until(() => !f.requests.has("per_1"), "the interrupted request");
  assert.ok(f.requests.has("per_2"));
});

test("a request the server no longer has is gone", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_1"));
  const { deliver } = await f.published("per_1");
  f.server.sessions.get(OWN).permissions.length = 0;
  await assert.rejects(f.answer("per_1", { choice: "once" }), { stale: true });
  assert.equal(f.requests.size, 0);
  assert.equal(f.replies().length, 1);
  await assert.rejects(deliver({ choice: "once" }), { stale: true });
  assert.equal(f.replies().length, 1);
});

test("an answer that got lost leaves the request until the server ends it", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_1"));
  await f.published("per_1");
  // Any failure but "gone" may have reached the server.
  f.server.failing.add(`/api/session/${OWN}/permission/per_1/reply`);
  await assert.rejects(f.answer("per_1", { choice: "once" }), (error) => !error.stale);
  assert.ok(f.requests.has("per_1"));
  f.server.emit("permission.replied", {
    sessionID: OWN,
    requestID: "per_1",
    reply: "once",
  });
  await until(() => !f.requests.size, "the end");
});

test("after a reconnect the requests match the server's lists", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_gone"));
  f.ask(permission("per_kept"));
  f.ask(form("frm_gone", [PICK]));
  await f.published("frm_gone");
  const own = f.server.sessions.get(OWN);
  own.permissions.shift();
  own.forms.length = 0;
  f.server.dropEvents();
  own.permissions.push(permission("per_new"));
  own.forms.push(form("frm_new", [PICK]));
  // Two lists, read separately: either may arrive first.
  await f.published("per_new");
  await f.published("frm_new");
  assert.deepEqual([...f.requests.keys()].sort(), ["frm_new", "per_kept", "per_new"]);
  // Its event may still follow the list that already named it.
  f.server.emit("permission.asked", own.permissions[1]);
  f.ask(permission("per_last"));
  await f.published("per_last");
  assert.equal(f.channel.log.filter(([, key]) => key === "per_new").length, 1);
});

test("an event that follows the answer does not ask again", async (t) => {
  const f = await follow(t);
  const asked = permission("per_1");
  f.ask(asked);
  await f.published("per_1");
  await f.answer("per_1", { choice: "once" });
  f.requests.delete("per_1");
  f.server.emit("permission.asked", asked);
  f.ask(permission("per_2"));
  await f.published("per_2");
  assert.ok(!f.requests.has("per_1"));
});

test("the ended requests that are remembered are bounded", async (t) => {
  const f = await follow(t);
  const replied = (requestID) =>
    f.server.emit("permission.replied", { sessionID: OWN, requestID, reply: "once" });
  replied("per_first");
  for (let i = 0; i < 300; i++) replied(`per_later${i}`);
  f.ask(permission("per_later299"));
  f.ask(permission("per_first"));
  await f.published("per_first");
  assert.ok(!f.requests.has("per_later299"));
});

test("a subagent's request reaches the chat; a foreign session's does not", async (t) => {
  const f = await follow(t, {
    prepare(server) {
      const child = server.sessions.get(CHILD);
      child.running = true;
      child.permissions.push(permission("per_child", { sessionID: CHILD }));
      server.sessions.get(OTHER).running = true;
      server.sessions
        .get(OTHER)
        .permissions.push(permission("per_other", { sessionID: OTHER }));
    },
  });
  await f.published("per_child");
  f.ask(permission("per_other2", { sessionID: OTHER }));
  f.ask(form("frm_child", [PICK], { sessionID: CHILD }));
  await f.published("frm_child");
  assert.deepEqual([...f.requests.keys()].sort(), ["frm_child", "per_child"]);
  await f.answer("per_child", { choice: "once" });
  assert.equal(f.replies()[0][0], `${CHILD}/permission/per_child/reply`);
});

test("the requests follow a switch in the terminal UI, there and back", async (t) => {
  const f = await follow(t, { onSession: () => true });
  f.ask(permission("per_own"));
  await f.published("per_own");
  f.server.sessions
    .get(OTHER)
    .permissions.push(permission("per_other", { sessionID: OTHER }));
  f.server.emit("session.viewed", { sessionID: OTHER, idle: 1 });
  await f.published("per_other");
  assert.deepEqual([...f.requests.keys()], ["per_other"]);
  f.server.emit("session.viewed", { sessionID: OWN, idle: 1 });
  await until(
    () => f.requests.size === 1 && !f.requests.has("per_other"),
    "the way back",
  );
  // A key AgentPier has seen would come back without its notice.
  const [[key]] = f.requests;
  assert.notEqual(key, "per_own");
  await f.answer(key, { choice: "once" });
  assert.equal(f.replies()[0][0], `${OWN}/permission/per_own/reply`);
});

test("a list that cannot be read after a switch is read again", async (t) => {
  const f = await follow(t, { onSession: () => true });
  f.server.sessions
    .get(OTHER)
    .permissions.push(permission("per_other", { sessionID: OTHER }));
  const route = `/api/session/${OTHER}/permission`;
  f.server.failing.add(route);
  f.server.emit("session.viewed", { sessionID: OTHER, idle: 1 });
  const reads = () => f.server.requests.filter(({ path }) => path === route).length;
  await until(() => reads() > 1, "a second reading");
  assert.equal(f.requests.size, 0);
  f.server.failing.clear();
  await f.published("per_other");
  // One stream again, and it still reports.
  await until(() => f.server.openStreams() === 1, "the stream");
  f.ask(permission("per_next", { sessionID: OTHER }));
  await f.published("per_next");
});

test("a request whose session cannot be looked up is found by the next reading", async (t) => {
  const f = await follow(t);
  const child = f.server.sessions.get(CHILD);
  f.server.failing.add(`/api/session/${CHILD}`);
  child.running = true;
  f.ask(permission("per_child", { sessionID: CHILD }));
  const asked = () =>
    f.server.requests.filter(({ path }) => path === `/api/session/${CHILD}`).length;
  await until(() => asked() > 1, "another attempt");
  f.server.failing.clear();
  await f.published("per_child");
});

test("a stopped follower takes its requests back", async (t) => {
  const f = await follow(t);
  f.ask(permission("per_1"));
  const { deliver } = await f.published("per_1");
  f.stop();
  assert.equal(f.requests.size, 0);
  await assert.rejects(deliver({ choice: "once" }), { stale: true });
  assert.deepEqual(f.replies(), []);
});
