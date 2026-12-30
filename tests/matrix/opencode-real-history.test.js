// test-runner-timeout-ms: 300000
// A real OpenCode 2 session as the chat reads it: over its server, and from
// the database once that is gone. Skipped without AGENTPIER_TEST_OPENCODE; the
// migration also needs an OpenCode 1.19.6 in AGENTPIER_TEST_OPENCODE1.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
import {
  COLUMNS,
  databaseFile,
  readStored,
} from "../../server/features/chat/opencode-history-store.js";
import { hasColumns } from "../../server/features/chat/readonly-sqlite.js";
import { ReplyStreams } from "../../server/features/chat/reply-streams.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { oneShot } from "../../server/features/clis/opencode/definition.js";
import { followOpenCode } from "../../server/features/requests/opencode-events.js";
import {
  nextReplies,
  transcriptRows,
  visibleReplies,
} from "../../web/features/chat/reply-stream.js";
import {
  MODEL,
  OTHER_MODEL,
  STREAM_PARTS,
  realOpenCode,
} from "../helpers/opencode-real.js";

const NATIVE = "ses_history000000000000000000";

test("a real session reads the same over its server and once that is gone", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const { client } = server;
  const cwd = fs.realpathSync(opencode.work);
  const isolatedData = path.join(path.dirname(cwd), "agentpier");
  fs.mkdirSync(isolatedData, { mode: 0o700 });
  let state = server;
  // The disposable data is OpenCode 2's own, so there is nothing to copy first.
  const history = new ProviderHistory({
    accounts: { dataDir: isolatedData, prepareData: async () => {} },
    home: cwd,
    serverState: () => state,
  });
  history.environment = () => opencode.env;
  history.executable = () => opencode.bin;
  t.after(() => history.close());
  const session = { id: "local", tool: "opencode", accountId: "one", cwd };

  const at = `/api/session/${NATIVE}`;
  // Before the session exists, in both sources: the chat waits, a reload goes on.
  for (state of [server, null]) {
    await assert.rejects(history.readPage(session, NATIVE), { status: 404 });
    assert.deepEqual(await history.readReloadContext(session, NATIVE), {});
  }
  state = server;
  await client.post("/api/session", { id: NATIVE });
  const active = async () => Object.keys((await client.get("/api/session/active")).data);
  const until = async (check, what) => {
    for (const end = Date.now() + 60_000; Date.now() < end;) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  const ended = async (message) => {
    const { data } = await client.get(`${at}/message?limit=200&order=asc`);
    const from = data.findIndex(({ id }) => id === message);
    return from >= 0 && data.slice(from).some(({ type }) => type === "idle");
  };
  const ask = async (text) => {
    const { data } = await client.post(`${at}/prompt`, { text });
    await until(() => ended(data.id), `the turn of "${text}"`);
  };
  const read = async () => {
    const pages = [];
    for (let page, next = null; !page || next; next = page.next) {
      page = await history.readPage(session, NATIVE, next);
      pages.unshift(page);
    }
    return { newest: pages.at(-1), rows: pages.flatMap((page) => page.messages) };
  };

  await ask('TOOL:write {"path":"a.txt","content":"one\\n"}');
  await ask('TOOL:edit {"path":"a.txt","oldString":"one","newString":"two"}');
  await ask('TOOL:shell {"command":"echo shown"}');
  await client.post(`${at}/model`, { model: OTHER_MODEL });
  for (let i = 0; i < 25; i++) await ask(`hello ${i}`);
  await ask('TOOL:subagent {"agent":"general","description":"Look","prompt":"hi"}');
  await until(async () => !(await active()).length, "the subagent");

  const live = await read();
  assert.deepEqual(
    live.rows.filter((row) => row.text.startsWith("hello")).map((row) => row.text),
    Array.from({ length: 25 }, (_, i) => `hello ${i}`),
  );
  const tool = (name) => live.rows.find((row) => row.toolName === name);
  assert.equal(tool("write").fileChanges[0].operation, "create");
  assert.deepEqual(
    [tool("edit").fileChanges[0].added, tool("edit").fileChanges[0].removed],
    [1, 1],
  );
  assert.ok(tool("shell").text.includes("shown"));
  const seen = live.newest.observability;
  assert.equal(seen.context.modelId, `${OTHER_MODEL.providerID}/${OTHER_MODEL.id}`);
  assert.notEqual(OTHER_MODEL.id, MODEL.id);
  assert.ok(seen.totals.totalTokens > 0);
  const [agent] = seen.subagents;
  assert.deepEqual([agent.task, agent.status], ["Look", "completed"]);
  assert.ok(seen.subagentUsage.agents[agent.id].totalTokens > 0);
  const { readSubagent } = cliDriver("opencode").history;
  const child = await readSubagent(history, session, NATIVE, agent.id);
  assert.ok(child.messages.some((row) => row.role === "assistant"));

  // An undo in OpenCode: staged, taken back, staged and committed.
  const undone = live.rows.find((row) => row.text === "hello 20").id;
  const cursor = live.newest.next;
  const kept = live.rows.slice(
    0,
    live.rows.findIndex((row) => row.id === undone),
  );
  await client.post(`${at}/revert/stage`, { messageID: undone });
  await assert.rejects(history.readPage(session, NATIVE, cursor), { status: 409 });
  assert.deepEqual((await read()).rows, kept);
  await client.del(`${at}/revert`);
  assert.deepEqual((await read()).rows, live.rows);
  await client.post(`${at}/revert/stage`, { messageID: undone });
  await client.post(`${at}/revert/commit`, {});
  const committed = (await read()).rows;
  assert.deepEqual(committed, kept);

  await server.stop();
  // The server is gone, whether AgentPier knows that already or not.
  for (state of [server, null]) assert.deepEqual((await read()).rows, committed);
  const stopped = await readSubagent(history, session, NATIVE, agent.id);
  assert.deepEqual(stopped.messages, child.messages);
  assert.ok((await history.list(session)).some((entry) => entry.id === NATIVE));
  assert.ok(!fs.existsSync(path.join(cwd, "service.json")));
});

test("a reply being written shows further than the history read meanwhile", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const { client } = server;
  const cwd = fs.realpathSync(opencode.work);
  const history = new ProviderHistory({ home: cwd, serverState: () => server });
  history.environment = () => opencode.env;
  t.after(() => history.close());
  const session = { id: "local", tool: "opencode", accountId: "one", cwd };
  await client.post("/api/session", { id: NATIVE });

  // The way of the text into the browser: event, native channel, chat stream.
  const streams = new ReplyStreams();
  let runs = new Map();
  let ended = false;
  streams.subscribe("local", (frame) => {
    runs = nextReplies(runs, frame);
    ended ||= frame.type === "stream-end";
  });
  const ignore = () => {};
  const opened = Promise.withResolvers();
  const channel = {
    activity: () => opened.resolve(),
    tasks: ignore,
    prompt: ignore,
    preparing: ignore,
    streamText: (id, text, labels) =>
      streams.streamText("local", id, { text, ...labels }),
    streamEnd: (id) => streams.endStream("local", id),
  };
  const stop = followOpenCode({
    client,
    channel,
    sessionId: NATIVE,
    directory: cwd,
  });
  t.after(() => {
    stop();
    streams.close();
  });
  await opened.promise;
  const until = async (check, what) => {
    for (const end = Date.now() + 60_000; !check();)
      if (Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
      else assert.fail(`timed out waiting for ${what}`);
  };
  const streamed = () => [...runs.values()].at(-1)?.text ?? "";
  const shown = (messages) => {
    const live = visibleReplies(runs, { messages });
    return [...transcriptRows(messages, live), ...live]
      .slice(1)
      .map(({ text }) => text.trim());
  };

  await client.post(`/api/session/${NATIVE}/prompt`, { text: "STREAM" });
  await until(() => streamed().includes("part2 "), "the first parts");
  const { messages } = await history.readPage(session, NATIVE);
  const [, partial] = messages;
  const whole = STREAM_PARTS.join("");
  assert.equal(partial.id, [...runs.keys()].at(-1), "the row has the run's id");
  assert.ok(whole.startsWith(partial.text) && partial.text.length < whole.length);
  for (const part of ["part5 ", "part9 "]) {
    await until(() => streamed().includes(part), part);
    assert.equal(ended, false);
    assert.deepEqual(shown(messages), [streamed().trim()], "one text, and it grows");
  }
  await until(() => ended, "the end of the text");
  assert.deepEqual(shown(messages), [whole.trim()]);
  const finished = (await history.readPage(session, NATIVE)).messages;
  assert.deepEqual(visibleReplies(runs, { messages: finished }), []);
  assert.deepEqual(shown(finished), [whole.trim()]);
});

test("a session OpenCode 1 made keeps its history and its context", async (t) => {
  if (!process.env.AGENTPIER_TEST_OPENCODE1)
    return t.skip("AGENTPIER_TEST_OPENCODE1 names no OpenCode 1 binary");
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const cwd = fs.realpathSync(opencode.work);
  // OpenCode 1 quotes a prompt given as an argument, so it comes on stdin.
  const old = (prompt, ...args) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        path.resolve(process.env.AGENTPIER_TEST_OPENCODE1),
        ["run", "--format", "json", ...args],
        { env: opencode.env1, cwd, timeout: 90_000 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
      child.stdin.end(prompt);
    });
  const { sessionID } = JSON.parse((await old("first old prompt")).split("\n")[0]);
  await old("second old prompt", "--session", sessionID);

  const server = await opencode.serve();
  const at = `/api/session/${sessionID}`;
  // As the launch does: an existing session is returned.
  assert.equal((await server.client.post("/api/session", { id: sessionID })).status, 200);
  const before = opencode.provider.requests.length;
  await server.client.post(`${at}/prompt`, { text: "new prompt" });
  let asked;
  for (const end = Date.now() + 60_000; !asked && Date.now() < end;) {
    asked = opencode.provider.requests
      .slice(before)
      .find((request) => request.tools.length && request.text.includes("new prompt"));
    if (!asked) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(asked, "the model was asked");
  const turns = asked.messages
    .filter(({ role }) => role !== "system")
    .map(({ role, text }) => [role, text.trim()]);
  t.diagnostic(JSON.stringify(turns));
  assert.deepEqual(turns, [
    ["user", "first old prompt"],
    ["assistant", "SPIKE-OK"],
    ["user", "second old prompt"],
    ["assistant", "SPIKE-OK"],
    ["user", "new prompt"],
  ]);

  const history = new ProviderHistory({ home: cwd, serverState: () => server });
  history.environment = () => opencode.env;
  t.after(() => history.close());
  const session = { id: "local", tool: "opencode", accountId: "one", cwd };
  const { messages } = await history.readPage(session, sessionID);
  assert.deepEqual(
    messages.slice(0, 4).map(({ role, text }) => [role, text]),
    turns.slice(0, 4),
  );
});

test("a stopped conversation of any size is read page by page", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const cwd = fs.realpathSync(opencode.work);
  const root = path.dirname(cwd);
  const one = (...args) =>
    new Promise((resolve, reject) =>
      execFile(
        opencode.bin,
        ["--standalone", ...args],
        { cwd, env: opencode.env, maxBuffer: 1 << 28 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      ),
    );
  const server = await opencode.serve();
  await server.client.post("/api/session", { id: NATIVE });
  await server.stop();
  // OpenCode's own import is the cheap way to a conversation above the old 64 MB.
  const { info } = JSON.parse(await one("session", "export", NATIVE));
  const id = "ses_large00000000000000000000";
  const filler = "filler ".repeat(8000);
  const messages = Array.from({ length: 1500 }, (_, i) => ({
    id: `msg_${String(i).padStart(26, "0")}`,
    time: { created: info.time.created + i },
    type: "user",
    text: `message ${i} ${filler}`,
  }));
  const file = path.join(root, "large.json");
  fs.writeFileSync(file, JSON.stringify({ info: { ...info, id }, messages }));
  assert.ok(fs.statSync(file).size > 64 * 1024 * 1024);
  await one("session", "import", file);

  const dataDir = path.join(root, "agentpier");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const history = new ProviderHistory({
    accounts: { dataDir, prepareData: async () => {} },
    home: cwd,
  });
  history.environment = () => opencode.env;
  history.executable = () => assert.fail("no program is started");
  t.after(() => history.close());
  const session = { id: "local", tool: "opencode", accountId: "one", cwd };
  // Also once the session's folder, a worktree say, is gone.
  fs.rmSync(cwd, { recursive: true });
  const seen = [];
  let state = null;
  do {
    const page = await history.readPage(session, id, state);
    assert.ok(page.messages.length <= 50);
    seen.unshift(...page.messages.map(({ text }) => Number(text.split(" ")[1])));
    state = page.next;
  } while (state && seen.length < 300);
  assert.equal(seen.length, 300);
  assert.deepEqual(
    seen,
    Array.from({ length: 300 }, (_, i) => 1200 + i),
  );
});

test("the database holds what the server and the session list say", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const cwd = fs.realpathSync(opencode.work);
  const until = async (check, what) => {
    for (const end = Date.now() + 60_000; !(await check());) {
      if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const server = await opencode.serve();
  const { client } = server;
  const at = `/api/session/${NATIVE}`;
  await client.post("/api/session", { id: NATIVE });
  fs.writeFileSync(path.join(cwd, "note.txt"), "note");
  const idle = async () =>
    !(NATIVE in (await client.get("/api/session/active")).data) &&
    (await client.get(`${at}/message?limit=1`)).data[0]?.type === "idle";
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const call = (name, input) => ({ text: `TOOL:${name} ${JSON.stringify(input)}` });
  for (const prompt of [
    { text: "one", files: [{ uri: image, name: "dot.png" }] },
    call("read", { path: path.join(cwd, "note.txt") }),
    call("shell", { command: "echo hi", description: "say" }),
    call("subagent", { description: "d", prompt: "child", agent: "general" }),
    { text: "last" },
  ]) {
    await client.post(`${at}/prompt`, prompt);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await until(idle, "the end of the turn");
  }
  const stored = (read) =>
    readStored(opencode.env, cwd, read).then(({ value }) =>
      JSON.parse(JSON.stringify(value)),
    );
  const same = async () => {
    const answers = {
      info: (await client.get(at)).data,
      all: (await client.get(`${at}/message?limit=200`)).data,
      children: (await client.get(`/api/session?parentID=${NATIVE}`)).data,
    };
    const found = await stored((reader) => ({
      info: reader.session(NATIVE),
      all: reader.messages(NATIVE, { limit: 200, maxBytes: 1e9 }).data,
      children: reader.children(NATIVE, 200),
    }));
    assert.deepEqual(found.all, answers.all);
    // The project's id is the one thing AgentPier does not read.
    const known = ({ projectID: _id, model: _model, ...info }) => info;
    assert.deepEqual(found.info, known(answers.info));
    assert.deepEqual(found.children, answers.children.map(known));
    return answers;
  };
  const { all, children } = await same();
  // One that is only shown would read as empty; docs/cli-updates.md names them.
  const db = new DatabaseSync(databaseFile(opencode.env, cwd), { readOnly: true });
  for (const [table, columns] of Object.entries(COLUMNS))
    assert.ok(hasColumns(db, table, columns), table);
  db.close();
  assert.ok(all.length > 12);
  assert.equal(children.length, 1);
  await client.post("/api/session", { title: "Other" });
  const archived = (await client.post("/api/session", { title: "Archived" })).data.id;
  for (const id of [archived, children[0].id]) {
    const patched = await fetch(`${server.url}/api/session/${id}`, {
      method: "PATCH",
      headers: {
        authorization: `Basic ${btoa(`opencode:${server.password}`)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ archived: true }),
    });
    assert.equal(patched.status, 204);
  }
  await same();
  // A page of one source continues in the other.
  const page = await client.get(`${at}/message?limit=5`);
  const own = await stored((reader) =>
    reader.messages(NATIVE, { limit: 5, maxBytes: 1e9 }),
  );
  assert.equal(own.cursor.next, page.cursor.next);
  const last = all.findLast(
    (message) => message.type === "user" && message.text !== "one",
  );
  await client.post(`${at}/revert/stage`, { messageID: last.id });
  assert.equal((await same()).info.revert.messageID, last.id);
  await server.stop();

  const listed = JSON.parse(
    await new Promise((resolve, reject) =>
      execFile(
        opencode.bin,
        oneShot.sessionList,
        { cwd, env: opencode.env },
        (error, out) => (error ? reject(error) : resolve(out)),
      ),
    ),
  );
  const list = await stored((reader) => reader.list(cwd));
  assert.deepEqual(
    list.map(({ id, title, time }) => [id, title, time.updated]),
    listed.map(({ id, title, updated }) => [id, title, updated]),
  );
  assert.equal(list.length, 3);
});
