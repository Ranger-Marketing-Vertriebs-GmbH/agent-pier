import test from "node:test";
import assert from "node:assert/strict";
import { serverMessages } from "../../server/lib/i18n/de.js";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { normalizeOpenCode } from "../../server/features/chat/opencode-rows.js";
import { transcriptRows, visibleReplies } from "../../web/features/chat/reply-stream.js";
import {
  NATIVE,
  openCodeHistory,
  recordedMessages,
  recordedSession,
  reply,
  user,
} from "../helpers/opencode-history-fixture.js";

/** The rows as `[role, what, status]`: a tool's name, any other row's text. */
const brief = (rows) =>
  rows.map((row) => [
    row.role,
    row.toolName ?? row.text.replace(/^(TOOL:\w+)[^]*/, "$1"),
    ...(row.status ? [row.status] : []),
  ]);

test("a recorded session gives its rows one by one", () => {
  const { messages, tasks } = normalizeOpenCode({ messages: recordedMessages() });
  assert.deepEqual(brief(messages), [
    ["user", "hello"],
    ["assistant", "SPIKE-OK"],
    ["user", "TOOL:shell"],
    ["tool", "shell", "completed"],
    ["assistant", "TOOL-DONE"],
    ["user", "TOOL:write"],
    ["tool", "write", "completed"],
    ["assistant", "TOOL-DONE"],
    ["user", "TOOL:edit"],
    ["tool", "edit", "completed"],
    ["assistant", "TOOL-DONE"],
    ["user", "TOOL:read"],
    ["tool", "read", "completed"],
    ["assistant", "SPIKE-OK"],
    // Declined by the owner: the tool failed and OpenCode stopped the turn.
    ["user", "TOOL:shell"],
    ["tool", "shell", "failed"],
    ["note", ""],
    ["user", "TOOL:question"],
    ["tool", "question", "completed"],
    ["assistant", "TOOL-DONE"],
    // The result of a subagent arrives as a note for the model: no row.
    ["user", "TOOL:subagent"],
    ["tool", "subagent", "completed"],
    ["assistant", "TOOL-DONE"],
    ["assistant", "SPIKE-OK"],
    ["user", "TOOL:subagent"],
    ["tool", "subagent", "completed"],
    ["assistant", "TOOL-DONE"],
    ["assistant", "SPIKE-OK"],
    ["user", "SLOW interrupted"],
    ["note", ""],
    ["user", "read the attachment\n\n[note.txt]"],
    ["assistant", "SPIKE-OK"],
    ["user", "TOOL:patch"],
    ["tool", "patch", "completed"],
    ["assistant", "TOOL-DONE"],
    ["user", "reason about it"],
    ["assistant", "Reasoned answer"],
    ["user", "! echo typed"],
    ["tool", "Command", "completed"],
    ["user", "refused"],
    ["assistant", "Incorrect API key provided.", "failed"],
  ]);
  assert.equal(new Set(messages.map(({ id }) => id)).size, messages.length);
  assert.deepEqual(tasks, []);
  const tool = (name) => messages.find((row) => row.toolName === name);
  assert.ok(tool("shell").text.endsWith("\n\nspike\n"));
  assert.deepEqual(
    [...tool("write").fileChanges, ...tool("edit").fileChanges].map((change) => [
      change.path,
      change.operation,
      change.added,
      change.removed,
    ]),
    [
      ["a.txt", "create", 2, 0],
      ["a.txt", "update", 1, 1],
    ],
  );
  assert.deepEqual(
    tool("patch").fileChanges.map(({ path, operation }) => [path, operation]),
    [
      ["p.txt", "create"],
      ["note.txt", "update"],
    ],
  );
  const image = tool("read");
  assert.equal(image.toolImages[0].mime, "image/png");
  assert.equal(image.toolImagePath, "dot.png");
  assert.ok(!image.text.includes(image.toolImages[0].data));
});

test("a text row has the id of its live run, whatever else the reply holds", () => {
  const { messages } = normalizeOpenCode({
    messages: [
      user("ask"),
      reply("answer", [
        { type: "reasoning", text: "private" },
        { type: "text", text: "First" },
        { type: "tool", id: "call_1", name: "shell", state: { status: "running" } },
        { type: "text", text: "Second" },
      ]),
    ],
  });
  assert.deepEqual(
    messages.map(({ id }) => id),
    ["msg_ask", "msg_answer:0", "msg_answer:tool:call_1", "msg_answer:1"],
  );
  const run = (runId, text) => [runId, { runId, text }];
  const shown = (text) => {
    const runs = new Map([run("msg_answer:1", text), run("msg_next:0", "New")]);
    const live = visibleReplies(runs, { messages });
    const rows = transcriptRows(messages.slice(1), live);
    return [rows.map(({ id }) => id), live.map(({ runId }) => runId)];
  };
  const [first, tool, second] = messages.slice(1).map(({ id }) => id);
  assert.deepEqual(shown("Second"), [[first, tool, second], ["msg_next:0"]]);
  // Read while the reply was written: the live run has more of it.
  assert.deepEqual(shown("Second and mo"), [
    [first, tool],
    [second, "msg_next:0"],
  ]);
});

test("a running session is read from its server, without a CLI call", async (t) => {
  const f = await openCodeHistory(t);
  const { info, children } = recordedSession();
  const at = { location: { directory: f.cwd } };
  f.add({ ...info, ...at }, recordedMessages());
  for (const child of children) f.add({ ...child, ...at });
  const pages = await f.pages();
  assert.deepEqual(
    pages.flat(),
    normalizeOpenCode({ messages: recordedMessages() }).messages,
  );
  assert.deepEqual(f.calls(), []);
  const first = await f.history.readPage(f.session, NATIVE);
  assert.equal(first.observability.context.modelId, "mix/mix-model");
  assert.ok(first.sources.every((file) => /\/opencode\.db(-wal)?$/.test(file)));
});

test("paging returns every row once, newest page first, also while the chat grows", async (t) => {
  const f = await openCodeHistory(t);
  const messages = Array.from({ length: 333 }, (_, i) =>
    i % 3 === 1
      ? reply(`m${i}`)
      : i % 3
        ? { id: `msg_m${i}`, time: { created: i }, type: "idle", outcome: "succeeded" }
        : user(`m${i}`),
  );
  const session = f.add({}, messages);
  const expected = normalizeOpenCode({ messages }).messages;
  const first = await f.history.readPage(f.session, NATIVE);
  session.messages.push(user("later"));
  const pages = await f.pages(first);
  assert.ok(pages.length > 4);
  assert.deepEqual(pages.flat(), expected);
  assert.ok(pages.every((page) => page.length <= 50));
  // Older pages carry no state of the session as a whole.
  const older = await f.history.readPage(f.session, NATIVE, first.next);
  assert.deepEqual([older.tasks, older.observability], [[], {}]);
  assert.equal(older.sources, undefined);
  for (const { search } of f.server.requests)
    assert.ok(Number(new URLSearchParams(search).get("limit") ?? 1) <= 513);
});

test("one message with many parts is paged without losing a row", async (t) => {
  const f = await openCodeHistory(t);
  const parts = Array.from({ length: 121 }, (_, i) => ({ type: "text", text: `${i}` }));
  f.add({}, [user("ask"), reply("big", parts)]);
  const pages = await f.pages();
  assert.deepEqual(
    pages.flat().map(({ text }) => text),
    ["ask", ...parts.map(({ text }) => text)],
  );
});

test("a stopped session is read from the database, without starting a program", async (t) => {
  const f = await openCodeHistory(t);
  const { info, children } = recordedSession();
  const at = { location: { directory: f.cwd } };
  f.add({ ...info, ...at }, recordedMessages());
  for (const child of children) f.add({ ...child, ...at });
  const running = await f.history.readPage(f.session, NATIVE);
  f.store();
  const before = fs.statSync(f.database);
  const stopped = await f.history.readPage(f.session, NATIVE);
  // The same page as from the server; only nobody writes what it would watch.
  assert.deepEqual(stopped, { ...running, sources: [] });
  assert.deepEqual((await f.pages(stopped)).flat().length, 41);
  assert.deepEqual(f.calls(), []);
  assert.equal(fs.statSync(f.database).mtimeMs, before.mtimeMs);
  assert.deepEqual(fs.readdirSync(path.dirname(f.database)), ["opencode.db"]);
  await f.history.close();
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 503 });
});

test("a database another process still writes is read as it is now", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.store();
  const writer = new DatabaseSync(f.database);
  writer.exec(`PRAGMA journal_mode=WAL; UPDATE session_v2 SET title='x'; BEGIN IMMEDIATE;
    INSERT INTO session_message VALUES
      ('msg_new','${NATIVE}','user',9,1,1,'{"time":{"created":1},"text":"new"}')`);
  const texts = async () =>
    (await f.history.readPage(f.session, NATIVE)).messages.map(({ text }) => text);
  assert.deepEqual(await texts(), ["ask"]);
  writer.exec("COMMIT");
  assert.deepEqual(await texts(), ["ask", "new"]);
  // As an OpenCode that was killed leaves it: one of the two files beside it is gone.
  const files = () => ["", "-wal"].map((name) => fs.readFileSync(f.database + name));
  const [main, wal] = files();
  writer.close();
  fs.writeFileSync(f.database, main);
  fs.writeFileSync(`${f.database}-wal`, wal);
  fs.rmSync(`${f.database}-shm`, { force: true });
  assert.deepEqual(await texts(), ["ask", "new"]);
  // What only the WAL holds stays there for OpenCode to recover.
  assert.ok(wal.length && !main.includes('"text":"new"'));
  assert.deepEqual(files(), [main, wal]);
  for (const name of ["-wal", "-shm"]) fs.rmSync(f.database + name, { force: true });
  fs.writeFileSync(`${f.database}-shm`, "");
  assert.deepEqual(await texts(), ["ask"]);
});

test("a table without a column only shown still gives the history", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask"), reply("answer")]);
  f.add({ id: "ses_child", parentID: NATIVE }, []);
  f.store();
  const whole = await f.history.readPage(f.session, NATIVE);
  const shown = ["title", "agent", "cost", "revert", "time_created", "time_updated"];
  const usage = ["input", "output", "reasoning", "cache_read", "cache_write"];
  shown.push(...usage.map((name) => `tokens_${name}`));
  shown.push("idle_outcome", "time_busy", "time_idle", "time_archived");
  for (const column of shown) {
    f.alter(`ALTER TABLE session_v2 DROP COLUMN ${column}`);
    const page = await f.history.readPage(f.session, NATIVE);
    assert.deepEqual(page.messages, whole.messages, column);
    assert.deepEqual(page.observability.context, whole.observability.context);
    const listed = await f.history.list(f.session);
    assert.deepEqual(
      listed.map(({ id }) => id),
      [NATIVE],
      column,
    );
  }
  assert.deepEqual(f.calls(), []);
});

test("data an OpenCode 2 before 2.7.0 wrote is read as it is", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [
    user("ask"),
    reply("answer"),
    reply("tool", [
      { type: "tool", id: "call_1", name: "shell", state: { status: "completed" } },
    ]),
  ]);
  f.store();
  const { messages } = await f.history.readPage(f.session, NATIVE);
  f.storeBefore();
  const before = await f.history.readPage(f.session, NATIVE);
  assert.deepEqual(before.messages, messages);
  assert.equal(before.messages.length, 3);
  assert.deepEqual(f.calls(), []);
});

test("values no OpenCode writes are bounded", async (t) => {
  const f = await openCodeHistory(t);
  f.add({ title: "x".repeat(1 << 20) }, [user("ask")]);
  f.store();
  const numbers = (count) =>
    `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<${count})`;
  f.alter(`${numbers(1100)}
    INSERT INTO session_v2 (id,project_id,directory,title,time_created,time_updated)
    SELECT 'ses_'||i,'global','${f.cwd}',i,1,1 FROM n`);
  assert.equal((await f.history.readPage(f.session, NATIVE)).messages.length, 1);
  const listed = await f.history.list(f.session);
  assert.equal(listed.length, 1000);
  assert.ok(listed.every(({ title }) => title.length < 100));
  f.alter(`UPDATE session_v2 SET revert=json_object('messageID','msg_ask','diff',
    printf('%.*c', 17000000, 'x')) WHERE id='${NATIVE}'`);
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 409 });
  // Many small parts are as heavy as one large one.
  f.store();
  f.alter(`${numbers(300000)}
    INSERT INTO session_part SELECT 'msg_ask','x',i,'text',NULL,1,1,'{}' FROM n`);
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 413 });
});

test("a history that cannot be read says so", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.store();
  const unavailable = {
    status: 409,
    message: serverMessages.chat.openCodeHistoryUnavailable,
  };
  const refused = async (sql) => {
    const intact = fs.readFileSync(f.database);
    const db = new DatabaseSync(f.database);
    db.exec(sql);
    db.close();
    await assert.rejects(f.history.readPage(f.session, NATIVE), unavailable, sql);
    fs.writeFileSync(f.database, intact);
  };
  await refused("UPDATE session_message SET data='{'");
  await refused("ALTER TABLE session_message RENAME COLUMN seq TO place");
  // Without its parts a reply would show as empty.
  await refused("ALTER TABLE session_part RENAME TO session_part_v2");
  // A session writes this file: a view could compute without end.
  await refused(`ALTER TABLE session_message RENAME TO kept;
    CREATE VIEW session_message AS SELECT * FROM kept`);
  fs.writeFileSync(f.database, "no database at all");
  await assert.rejects(f.history.readPage(f.session, NATIVE), unavailable);
  const elsewhere = path.join(f.root, "elsewhere.db");
  fs.renameSync(f.database, elsewhere);
  fs.symlinkSync(elsewhere, f.database);
  await assert.rejects(f.history.readPage(f.session, NATIVE), unavailable);
  assert.deepEqual(f.calls(), []);
});

test("data of OpenCode 1 is brought up to date once, by the CLI", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.storeUnmigrated();
  const prepared = [];
  f.history.accounts.prepareData = async (id) => prepared.push(id);
  for (let i = 0; i < 2; i++) {
    const { messages } = await f.history.readPage(f.session, NATIVE);
    assert.deepEqual(
      messages.map(({ text }) => text),
      ["ask"],
    );
  }
  const [{ args, config }, ...more] = f.calls();
  assert.deepEqual(more, []);
  assert.deepEqual(args, ["--standalone", "session", "list", "--format", "json"]);
  // Nothing a session may write is loaded (readEnvironment).
  assert.match(config, /opencode-no-config$/);
  // After the copy of the old data.
  assert.deepEqual(prepared, [f.session.accountId]);
});

test("a database locked for its copy waits for that copy", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.storeUnmigrated();
  const db = new DatabaseSync(f.database);
  db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
  f.history.accounts.prepareData = async () => db.close();
  assert.equal((await f.history.readPage(f.session, NATIVE)).messages.length, 1);
});

test("a database of OpenCode 2 that is locked starts no server", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.store();
  const lock = () => {
    const db = new DatabaseSync(f.database);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
    return db;
  };
  const prepared = [];
  const { accounts } = f.history;
  const prepareData = accounts.prepareData.bind(accounts);
  accounts.prepareData = (id, ...rest) => {
    prepared.push(id);
    return prepareData(id, ...rest);
  };
  // As when the last connection closes: it passes.
  const moment = lock();
  const reading = f.history.readPage(f.session, NATIVE);
  setTimeout(() => moment.close(), 150);
  assert.equal((await reading).messages.length, 1);
  assert.deepEqual(prepared, []);
  const kept = lock();
  await assert.rejects(f.history.readPage(f.session, NATIVE), {
    status: 409,
    message: serverMessages.chat.openCodeHistoryUnavailable,
  });
  kept.close();
  // Only a copy under way was waited for.
  assert.deepEqual(prepared, [f.session.accountId]);
  // Which OpenCode this is was asked, nothing more.
  assert.deepEqual(
    f.calls().map(({ args }) => args),
    [["--version"]],
  );
});

test("bringing data up to date ends with the service", async (t) => {
  const f = await openCodeHistory(t);
  f.storeUnmigrated();
  f.history.accounts.prepareData = async () => {};
  f.stallCli();
  const reading = f.history.readPage(f.session, NATIVE);
  const refused = assert.rejects(reading, { status: 503 });
  while (!f.calls().length) await new Promise((resolve) => setTimeout(resolve, 20));
  await f.history.close();
  await refused;
  assert.throws(() => process.kill(f.calls()[0].pid, 0), { code: "ESRCH" });
  await assert.rejects(f.history.list(f.session), { status: 503 });
  assert.equal(f.calls().length, 1);
});

test("data of OpenCode 1 the CLI cannot bring up to date is unavailable", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.storeUnmigrated();
  f.history.accounts.prepareData = async () => {};
  f.breakCli();
  const unavailable = {
    status: 409,
    message: serverMessages.chat.openCodeHistoryUnavailable,
  };
  await assert.rejects(f.history.readPage(f.session, NATIVE), unavailable);
  f.history.executable = () => "/no/such/opencode";
  await assert.rejects(f.history.readPage(f.session, NATIVE), unavailable);
  assert.equal(f.history.openCodeJobs.size, 0);
  // Its refusal is the answer.
  f.history.accounts.prepareData = async () => {
    throw Object.assign(Error("in use"), { inUse: true });
  };
  await assert.rejects(f.history.readPage(f.session, NATIVE), { inUse: true });
});

test("a server that is gone, fails or answers nonsense gives way to the database", async (t) => {
  const f = await openCodeHistory(t);
  const session = f.add({}, [user("ask"), reply("answer")]);
  f.store({ running: true });
  const read = async () =>
    (await f.history.readPage(f.session, NATIVE)).messages.map(({ text }) => text);
  const { url, password } = f.server;
  const at = `/api/session/${NATIVE}`;
  for (const path of [at, `${at}/message`]) {
    f.server.failing.add(path);
    assert.deepEqual(await read(), ["ask", "answer"], path);
    f.server.failing.delete(path);
  }
  f.serve({ url, password: "b".repeat(64) });
  assert.deepEqual(await read(), ["ask", "answer"], "another password");
  f.serve({ url: "http://127.0.0.1:9", password });
  assert.deepEqual(await read(), ["ask", "answer"], "nothing listens");
  f.serve({ url, password });
  session.info.time = null;
  assert.deepEqual(await read(), ["ask", "answer"], "no session");
  assert.deepEqual(f.calls(), []);
});

test("a server that lists no subagents still gives the page", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.server.failing.add("/api/session/active");
  const page = await f.history.readPage(f.session, NATIVE);
  assert.equal(page.messages.length, 1);
  assert.equal(page.observability.subagentUsage, null);
  assert.deepEqual(f.calls(), []);
});

test("a page of the server continues once the session stopped", async (t) => {
  const f = await openCodeHistory(t);
  const messages = Array.from({ length: 130 }, (_, i) => user(`m${i}`));
  f.add({}, messages);
  const first = await f.history.readPage(f.session, NATIVE);
  f.store();
  const pages = await f.pages(first);
  assert.deepEqual(
    pages.flat().map(({ id }) => id),
    messages.map(({ id }) => id),
  );
});

test("a session moved to another project does not continue a page", async (t) => {
  const f = await openCodeHistory(t);
  const session = f.add(
    {},
    Array.from({ length: 80 }, (_, i) => user(`m${i}`)),
  );
  const { next } = await f.history.readPage(f.session, NATIVE);
  session.info.location = { directory: f.root };
  f.store();
  await assert.rejects(f.history.readPage(f.session, NATIVE, next), { status: 409 });
});

test("a server that never answers gives way to the database after the time limit", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [user("ask")]);
  f.store({ running: true });
  const limits = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms) => {
    limits.push(ms);
    return timeout(ms / 100);
  });
  const at = `/api/session/${NATIVE}`;
  for (const path of [at, `${at}/message`]) {
    f.server.stalled.add(path);
    const { messages } = await f.history.readPage(f.session, NATIVE);
    assert.deepEqual(
      messages.map(({ text }) => text),
      ["ask"],
      path,
    );
    f.server.stalled.delete(path);
  }
  assert.deepEqual(f.calls(), []);
  // The whole read has one limit, below that of a single call.
  assert.equal(Math.min(...limits), 8000);
});

test("cursors end with the project, the account or an undone message", async (t) => {
  const f = await openCodeHistory(t);
  const session = f.add(
    {},
    Array.from({ length: 80 }, (_, i) => user(`m${i}`)),
  );
  const { next } = await f.history.readPage(f.session, NATIVE);
  const conflict = { status: 409 };
  await assert.rejects(
    f.history.readPage({ ...f.session, cwd: f.root }, NATIVE, next),
    conflict,
  );
  const other = f.history.accounts.create({ name: "two", tool: "opencode" });
  await assert.rejects(
    f.history.readPage({ ...f.session, accountId: other.id }, NATIVE, next),
    conflict,
  );
  // As after a committed undo: the message the cursor names is gone.
  session.messages.splice(10);
  await assert.rejects(f.history.readPage(f.session, NATIVE, next), conflict);
  const foreign = { opencode: { ...next.opencode, cursor: "garbage" } };
  await assert.rejects(f.history.readPage(f.session, NATIVE, foreign), conflict);
});

test("a session OpenCode does not have waits, in both sources", async (t) => {
  const f = await openCodeHistory(t);
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 404 });
  f.serve(null);
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 404 });
});

test("another project's session is refused, in both sources", async (t) => {
  const f = await openCodeHistory(t);
  f.add({ location: { directory: f.root } }, [user("private")]);
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 409 });
  f.store();
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 409 });
});

test("a queued prompt has no row until OpenCode delivers it", async (t) => {
  const f = await openCodeHistory(t);
  const session = f.add({}, [user("first")]);
  session.inbox.push({ id: "msg_queued", type: "user", payload: { text: "queued" } });
  const texts = async () =>
    (await f.history.readPage(f.session, NATIVE)).messages.map(({ text }) => text);
  assert.deepEqual(await texts(), ["first"]);
  session.messages.push(user("queued"));
  assert.deepEqual(await texts(), ["first", "queued"]);
});

test("a page too large to answer at once is read in smaller steps, one message is not", async (t) => {
  const f = await openCodeHistory(t);
  const large = (name) => user(name, name, { files: [{ data: "x".repeat(1024 ** 2) }] });
  const session = f.add(
    {},
    Array.from({ length: 24 }, (_, i) => large(`m${i}`)),
  );
  assert.equal((await f.pages()).flat().length, 24);
  session.messages.push(
    user("huge", "huge", { files: [{ data: "x".repeat(17 * 1024 ** 2) }] }),
  );
  await assert.rejects(f.history.readPage(f.session, NATIVE), { status: 413 });
});

test("only a message with a text id can end a page", async (t) => {
  const f = await openCodeHistory(t);
  const messages = Array.from({ length: 80 }, (_, i) => user(`m${i}`));
  // The oldest of the newest page.
  messages[30].id = ["msg_m30"];
  f.add({}, messages);
  const { next } = await f.history.readPage(f.session, NATIVE);
  assert.equal(next.opencode.id, "msg_m31");
});

test("malformed messages are skipped and a redirect is not followed", async (t) => {
  const f = await openCodeHistory(t);
  f.add({}, [
    null,
    7,
    { id: "../x", type: "user", time: { created: 1 }, text: "bad id" },
    user("good"),
    { ...user("list"), id: ["msg_list"] },
    { ...reply("odd"), content: "text", tokens: "many" },
  ]);
  f.store({ running: true });
  const read = async () =>
    (await f.history.readPage(f.session, NATIVE)).messages.map(({ text }) => text);
  assert.deepEqual(await read(), ["good"]);
  assert.deepEqual(f.calls(), []);
  const seen = [];
  const target = http.createServer((req, res) => {
    seen.push(req.url);
    res.end("{}");
  });
  const redirecting = http.createServer((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/x` });
    res.end();
  });
  for (const server of [target, redirecting]) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
  }
  const url = `http://127.0.0.1:${redirecting.address().port}`;
  f.serve({ url, password: f.server.password });
  assert.deepEqual(await read(), ["good"]);
  assert.deepEqual(seen, []);
});

test("a subagent is read from both sources, and only as the session's own", async (t) => {
  const f = await openCodeHistory(t);
  f.add();
  f.add({ id: "ses_child", parentID: NATIVE }, [user("task"), reply("done")]);
  f.add({ id: "ses_foreign", parentID: "ses_other" }, [user("private")]);
  const { readSubagent } = await import("../../server/features/clis/opencode/history.js");
  const read = (id) => readSubagent(f.history, f.session, NATIVE, id);
  for (const source of ["its own server", "the database"]) {
    const { messages } = await read("ses_child");
    assert.deepEqual(
      messages.map(({ text }) => text),
      ["task", "done"],
      source,
    );
    for (const id of ["ses_foreign", "ses_missing"])
      await assert.rejects(read(id), { status: 404 }, `${source} ${id}`);
    f.store();
  }
  await assert.rejects(read("../../etc"));
});

test("subagents show the server's current state and their usage", async (t) => {
  const f = await openCodeHistory(t);
  const { info, children } = recordedSession();
  const at = { location: { directory: f.cwd } };
  f.add({ ...info, ...at }, recordedMessages());
  const [stopped, done] = children;
  f.add({ ...stopped, ...at });
  f.add({ ...done, ...at });
  const status = async () =>
    Object.fromEntries(
      (await f.history.readPage(f.session, NATIVE)).observability.subagents.map(
        (agent) => [agent.id, agent.status],
      ),
    );
  f.server.sessions.set("odd", {
    info: { ...done, ...at, id: ["ses_odd"] },
    running: true,
  });
  assert.deepEqual(await status(), { [stopped.id]: "stopped", [done.id]: "completed" });
  const { observability } = await f.history.readPage(f.session, NATIVE);
  assert.equal(Object.keys(observability.subagentUsage.agents).length, 2);
  // Continued: its last result is from before.
  f.server.sessions.get(done.id).running = true;
  assert.deepEqual(await status(), { [stopped.id]: "stopped", [done.id]: "running" });
  f.store();
  assert.deepEqual(await status(), { [stopped.id]: "stopped", [done.id]: "completed" });
});

test("the session list keeps to the project and starts no program", async (t) => {
  const f = await openCodeHistory(t);
  assert.deepEqual(await f.history.list(f.session), []);
  const time = (updated) => ({ created: 1, updated });
  f.add({ id: "ses_a", title: "A", time: time(1798563655139) });
  f.add({ id: "ses_b", title: undefined, time: time(1798563655140) });
  f.add({ id: "ses_c", location: { directory: "/elsewhere" } });
  f.add({ id: "ses_child", parentID: "ses_a" });
  f.store();
  assert.deepEqual(await f.history.list(f.session), [
    { id: "ses_b", title: "ses_b", updatedAt: new Date(1798563655140).toISOString() },
    { id: "ses_a", title: "A", updatedAt: new Date(1798563655139).toISOString() },
  ]);
  assert.deepEqual(f.calls(), []);
});
