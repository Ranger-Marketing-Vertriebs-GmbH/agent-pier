import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chatTaskRoutes } from "../../server/http/routes/chat-tasks.js";
import { openCodeHistory, user } from "../helpers/opencode-history-fixture.js";
import { TaskReads } from "../../server/features/chat/task-reads.js";
import { problem } from "../../server/lib/storage.js";
import { codexTurnStore } from "../helpers/codex-turn-store.js";

const NATIVE = "11111111-2222-3333-4444-555555555555";
const AGENT = "ad8fe347eb34a68b1";
const SHELL = "biedr05v9";
const SECRET = "SECRET-CONTENT";
const fixtureFile = fs.readFileSync(
  new URL("../fixtures/observability/claude-subagent-file.jsonl", import.meta.url),
  "utf8",
);

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** An Express app with the task routes over stub chat, history and sessions. */
async function app(
  t,
  { tool = "claude", subagents = [], shells = [], history = {}, known = ["s1"] } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-reads-"));
  const temp = path.join(root, "tmp");
  const sessionsRoot = path.join(root, "native-sessions");
  const project = path.join(root, "projects", "slug");
  fs.mkdirSync(temp, { recursive: true });
  const outputs = new Map();
  const opened = [];
  const session = { id: "s1", tool, cwd: "/work", status: "running" };
  const chat = {
    read: async (id) => {
      if (!known.includes(id)) throw problem("Missing", 404);
      return {
        availability: "ready",
        providerSessionId: NATIVE,
        observability: { subagents, shells },
      };
    },
    shellOutputFile: (id, shell) => {
      opened.push(["shellOutputFile", id, shell]);
      return known.includes(id) ? (outputs.get(shell) ?? null) : null;
    },
  };
  const sessions = {
    get: async (id) => {
      if (id !== "s1") throw problem("Missing", 404);
      return session;
    },
  };
  const reads = new TaskReads({
    sessions,
    chat,
    uid: 4242,
    tempRoots: [temp],
    sessionsRoot,
    history: {
      claudeFile: async () => {
        opened.push(["claudeFile"]);
        return path.join(project, `${NATIVE}.jsonl`);
      },
      ...history,
    },
  });
  const server = express();
  server.use("/api", chatTaskRoutes({ taskReads: reads }));
  server.use((error, _req, res, _next) =>
    res.status(error.status || 500).json({ error: error.message }),
  );
  const listener = await new Promise((resolve) => {
    const started = server.listen(0, "127.0.0.1", () => resolve(started));
  });
  t.after(() => {
    listener.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${listener.address().port}`;
  const get = async (suffix) => {
    const response = await fetch(`${base}/api/sessions/${suffix}`);
    return { status: response.status, body: await response.json() };
  };
  /** The same with the path as it stands: `fetch` resolves `..` before it asks. */
  const getRaw = async (suffix) => {
    const { port } = listener.address();
    const request = http.get({
      host: "127.0.0.1",
      port,
      path: `/api/sessions/${suffix}`,
    });
    const [response] = await once(request, "response");
    const text = (await response.toArray()).join("");
    return { status: response.statusCode, body: JSON.parse(text) };
  };
  return { get, getRaw, reads, root, temp, sessionsRoot, project, outputs, opened };
}

const subagent = (id, status = "completed") => ({ id, name: "x", task: "t", status });
const shell = (id) => ({ id, command: "sleep 1", status: "running" });
const transcript = (id) => `s1/tasks/${id}/transcript`;
const output = (id) => `s1/tasks/${id}/output`;

test("a Claude subagent transcript is served for a listed id and skips request records", async (t) => {
  const f = await app(t, { subagents: [subagent(AGENT)] });
  write(path.join(f.project, NATIVE, "subagents", `agent-${AGENT}.jsonl`), fixtureFile);
  const ok = await f.get(transcript(AGENT));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.partial, false);
  assert.equal(ok.body.truncated, false);
  assert.ok(ok.body.messages.length > 0);
  assert.equal(
    ok.body.messages.some((m) => String(m.id).startsWith("api-request")),
    false,
  );
  assert.equal(JSON.stringify(ok.body).includes("api-request"), false);
});

test("ids the observability does not list never open a file", async (t) => {
  const f = await app(t, { subagents: [subagent(AGENT)] });
  write(path.join(f.project, NATIVE, "subagents", `agent-${AGENT}.jsonl`), fixtureFile);
  write(
    path.join(f.project, NATIVE, "subagents", "agent-otheragent01.jsonl"),
    fixtureFile,
  );
  for (const id of ["..%2F..%2Fetc%2Fpasswd", "agent-x%00", "otheragent01"]) {
    const res = await f.get(transcript(id));
    assert.equal(res.status, 404);
    assert.equal((await f.get(output(id))).status, 404);
  }
  assert.deepEqual(f.opened, []); // no file was looked up for an unlisted id
  assert.equal((await f.get("missing/tasks/x/transcript")).status, 404);
  assert.equal((await f.get("missing/tasks/x/output")).status, 404);
});

test("a symlinked transcript or subagent folder is refused", async (t) => {
  const f = await app(t, { subagents: [subagent(AGENT)] });
  const outside = path.join(f.root, "outside.jsonl");
  write(outside, fixtureFile);
  const folder = path.join(f.project, NATIVE, "subagents");
  fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(outside, path.join(folder, `agent-${AGENT}.jsonl`));
  assert.equal((await f.get(transcript(AGENT))).status, 409);
});

test("a long subagent transcript returns the newest 50 messages", async (t) => {
  const f = await app(t, { subagents: [subagent(AGENT)] });
  const lines = [];
  for (let i = 0; i < 60; i++)
    lines.push(
      JSON.stringify({
        type: "user",
        isSidechain: true,
        agentId: AGENT,
        uuid: `u${i}`,
        timestamp: "2026-11-16T20:16:19.277Z",
        message: { role: "user", content: `message ${i}` },
      }),
    );
  write(
    path.join(f.project, NATIVE, "subagents", `agent-${AGENT}.jsonl`),
    lines.join("\n") + "\n",
  );
  const { body } = await f.get(transcript(AGENT));
  assert.equal(body.messages.length, 50);
  assert.equal(body.truncated, true);
  assert.equal(body.messages.at(-1).text, "message 59");
});

test("a listed subagent without a file answers 409", async (t) => {
  const f = await app(t, { subagents: [subagent(AGENT)] });
  assert.equal((await f.get(transcript(AGENT))).status, 409);
});

function shellFile(f, { uid = 4242, session = NATIVE, id = SHELL, text = SECRET } = {}) {
  const file = path.join(
    f.temp,
    `claude-${uid}`,
    "slug",
    session,
    "tasks",
    `${id}.output`,
  );
  write(file, text);
  return file;
}

test("a shell output tail is served, and a missing file is gone", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  assert.deepEqual((await f.get(output(SHELL))).body, {
    text: "",
    truncated: false,
    gone: true,
  });
  f.outputs.set(SHELL, shellFile(f));
  assert.deepEqual((await f.get(output(SHELL))).body, {
    text: SECRET,
    truncated: false,
    gone: false,
  });
  f.outputs.set(SHELL, path.join(f.temp, "claude-4242", "slug", NATIVE, "tasks", "gone"));
  assert.equal((await f.get(output(SHELL))).body.gone, true);
});

test("a 300 KiB output returns its last 262,144 bytes", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  f.outputs.set(SHELL, shellFile(f, { text: "a".repeat(300 * 1024) }));
  const { body } = await f.get(output(SHELL));
  assert.equal(Buffer.byteLength(body.text), 262144);
  assert.equal(body.truncated, true);
  assert.equal(body.gone, false);
});

test("output paths outside the session's own task folder are gone without being read", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "task-reads-other-"));
  t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
  const otherRoot = path.join(
    elsewhere,
    `claude-4242`,
    "slug",
    NATIVE,
    "tasks",
    `${SHELL}.output`,
  );
  write(otherRoot, SECRET);
  const real = shellFile(f);
  const candidates = {
    "another root": otherRoot,
    "another uid": shellFile(f, { uid: 7 }),
    "another session id": shellFile(f, {
      session: "99999999-aaaa-bbbb-cccc-dddddddddddd",
    }),
    "a dot-dot segment": `${path.join(f.temp, "claude-4242", "slug", "x")}/../${NATIVE}/tasks/${SHELL}.output`,
    "a relative path": path.relative(process.cwd(), real),
    "another task name": shellFile(f, { id: "other" }),
  };
  for (const [name, file] of Object.entries(candidates)) {
    f.outputs.set(SHELL, file);
    const { body } = await f.get(output(SHELL));
    assert.deepEqual(body, { text: "", truncated: false, gone: true }, name);
  }
});

test("a symlinked output file or folder is gone", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  const target = path.join(f.root, "target.txt");
  write(target, SECRET);
  const file = path.join(
    f.temp,
    "claude-4242",
    "slug",
    NATIVE,
    "tasks",
    `${SHELL}.output`,
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(target, file);
  f.outputs.set(SHELL, file);
  assert.equal((await f.get(output(SHELL))).body.gone, true);
  // A linked session folder redirects the whole path.
  const real = path.join(f.root, "real-session");
  write(path.join(real, "tasks", `${SHELL}.output`), SECRET);
  fs.rmSync(path.join(f.temp, "claude-4242", "slug", NATIVE), {
    recursive: true,
    force: true,
  });
  fs.symlinkSync(real, path.join(f.temp, "claude-4242", "slug", NATIVE));
  assert.equal((await f.get(output(SHELL))).body.gone, true);
});

test("an output with a second name, and one that is no file, are gone at once", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  // A hard link shows another file of the same user under the task's name.
  const target = path.join(f.root, "target.txt");
  write(target, SECRET);
  const file = shellFile(f);
  f.outputs.set(SHELL, file);
  fs.rmSync(file);
  fs.linkSync(target, file);
  assert.equal((await f.get(output(SHELL))).body.gone, true);
  // Opening a pipe nobody writes to would wait for ever.
  fs.rmSync(file);
  execFileSync("mkfifo", [file]);
  const held = setTimeout(() => fs.closeSync(fs.openSync(file, "r+")), 3000);
  const before = Date.now();
  assert.equal((await f.get(output(SHELL))).body.gone, true);
  clearTimeout(held);
  assert.ok(Date.now() - before < 2500, "the read waited for a writer");
});

test("a hard link that is gone again once the file is open is not read", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  const target = path.join(f.root, "target.txt");
  write(target, SECRET);
  const file = shellFile(f);
  f.outputs.set(SHELL, file);
  fs.rmSync(file);
  fs.linkSync(target, file);
  // The opened file then has one name again: its real one.
  const open = fs.promises.open;
  t.after(() => (fs.promises.open = open));
  for (const afterwards of [() => {}, () => fs.writeFileSync(file, "own")]) {
    fs.promises.open = async (...args) => {
      fs.promises.open = open;
      const handle = await open(...args);
      fs.rmSync(file);
      afterwards();
      return handle;
    };
    assert.equal((await f.get(output(SHELL))).body.gone, true);
    fs.rmSync(file, { force: true });
    fs.linkSync(target, file);
  }
});

test("a folder swapped for a link after it was looked at is not followed", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  const tail = path.join("claude-4242", "slug", NATIVE, "tasks", `${SHELL}.output`);
  const other = path.join(f.root, "other");
  write(path.join(other, tail), SECRET);
  for (const folder of [f.temp, path.join(f.sessionsRoot, "s1", "t-a1b2c3")]) {
    const file = path.join(folder, tail);
    write(file, "own");
    f.outputs.set(SHELL, file);
    assert.equal((await f.get(output(SHELL))).body.text, "own");
    // The swap a session can make at the worst moment: right before the open.
    const swapped = path.dirname(path.dirname(file));
    const open = fs.promises.open;
    fs.promises.open = async (...args) => {
      fs.promises.open = open;
      fs.renameSync(swapped, `${swapped}-away`);
      fs.symlinkSync(path.join(other, path.relative(folder, swapped)), swapped);
      return open(...args);
    };
    try {
      assert.equal((await f.get(output(SHELL))).body.gone, true, folder);
      assert.equal(fs.lstatSync(swapped).isSymbolicLink(), true, "the swap happened");
    } finally {
      fs.promises.open = open;
    }
  }
});

// Threads of a legacy store: `thread/read` carries the turns, the turn list answers 409.
function codexThreads(threads) {
  return {
    codexRequest: async (_session, run) =>
      run({
        request: async (method, params) => {
          const thread = threads[params.threadId];
          if (!thread) throw problem("Unknown thread", 404);
          if (method === "thread/turns/list") throw problem("Legacy", 409);
          return { thread: method === "thread/read" ? thread : undefined };
        },
      }),
  };
}

const codexChild = (parent, extra = {}) => ({
  id: "child1",
  cwd: "/work",
  parentThreadId: parent,
  turns: [
    {
      id: "turn1",
      items: [{ type: "userMessage", id: "i1", content: [{ type: "text", text: "go" }] }],
    },
  ],
  ...extra,
});

test("a Codex child is read when its parent chain reaches the session thread", async (t) => {
  const threads = {
    child1: codexChild("mid1"),
    mid1: { id: "mid1", cwd: "/work", parentThreadId: NATIVE },
  };
  const f = await app(t, {
    tool: "codex",
    subagents: [subagent("child1", "running")],
    history: codexThreads(threads),
  });
  const { status, body } = await f.get(transcript("child1"));
  assert.equal(status, 200);
  assert.equal(body.partial, true);
  assert.equal(body.messages[0].text, "go");
});

test("a Codex child whose parent chain misses the session thread answers 404", async (t) => {
  const threads = {
    child1: codexChild("mid1"),
    mid1: { id: "mid1", cwd: "/work", parentThreadId: "other-root" },
    "other-root": { id: "other-root", cwd: "/work" },
  };
  const f = await app(t, {
    tool: "codex",
    subagents: [subagent("child1")],
    history: codexThreads(threads),
  });
  assert.equal((await f.get(transcript("child1"))).status, 404);
});

test("an OpenCode child session needs the session as its parent", async (t) => {
  const opencode = await openCodeHistory(t);
  opencode.add({ id: "ses_own", parentID: NATIVE }, [user("one", "child says hi")]);
  opencode.add({ id: "ses_foreign", parentID: "ses_somebody_else" }, [user("two")]);
  const f = await app(t, {
    tool: "opencode",
    subagents: [subagent("ses_own"), subagent("ses_foreign")],
    history: {
      environment: () => ({}),
      serverState: () => opencode.server,
      opencode: () => assert.fail("must not start the CLI"),
    },
  });
  const ok = await f.get(transcript("ses_own"));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.messages[0].text, "child says hi");
  assert.equal(ok.body.partial, false);
  assert.equal((await f.get(transcript("ses_foreign"))).status, 404);
});

test("a sandboxed session's shell output is read from its own temporary folder only", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  const tail = path.join("claude-4242", "slug", NATIVE, "tasks", `${SHELL}.output`);
  const read = async (...folder) => {
    const file = path.join(f.sessionsRoot, ...folder, tail);
    if (!fs.existsSync(file)) write(file, SECRET);
    f.outputs.set(SHELL, file);
    return (await f.get(output(SHELL))).body;
  };
  assert.deepEqual(await read("s1", "t-a1b2c3"), {
    text: SECRET,
    truncated: false,
    gone: false,
  });
  // Another session's, a folder AgentPier did not make, and one behind a link.
  for (const folder of [["s2", "t-a1b2c3"], ["s1", "other"], ["s1"]])
    assert.equal((await read(...folder)).gone, true, folder.join("/"));
  fs.symlinkSync(
    path.join(f.sessionsRoot, "s2", "t-a1b2c3"),
    path.join(f.sessionsRoot, "s1", "t-linked"),
  );
  assert.equal((await read("s1", "t-linked")).gone, true);
  // The session's folder itself replaced by a link to another's.
  fs.renameSync(path.join(f.sessionsRoot, "s1"), path.join(f.root, "away"));
  fs.symlinkSync(path.join(f.sessionsRoot, "s2"), path.join(f.sessionsRoot, "s1"));
  assert.equal((await read("s1", "t-a1b2c3")).gone, true);
});

test("a session id never leads out of the sessions' folder", async (t) => {
  const tail = path.join("claude-4242", "slug", NATIVE, "tasks", `${SHELL}.output`);
  const ids = ["..", ".", "", "../x", "s1/../../x", "/x", "unknown", "s1\0"];
  const plant = (f) => {
    // Where each id would lead when it were joined to the folder's path.
    for (const folder of ["", "x", "native-sessions", "native-sessions/s1"])
      write(path.join(f.root, folder, "t-a1b2c3", tail), SECRET);
  };
  const f = await app(t, { shells: [shell(SHELL)] });
  plant(f);
  for (const id of ids.filter(Boolean)) {
    const { status, body } = await f.getRaw(
      `${encodeURIComponent(id).replaceAll(".", "%2e")}/tasks/${SHELL}/output`,
    );
    assert.equal(status, 404, id);
    assert.equal(JSON.stringify(body).includes(SECRET), false, id);
  }
  assert.deepEqual(f.opened, []);
  // Also when something before it took the id for a session's.
  const lax = await app(t, { shells: [shell(SHELL)], known: ids });
  plant(lax);
  for (const id of ids) {
    assert.deepEqual(await lax.reads.ownRoots(id), [], JSON.stringify(id));
    for (const folder of ["", "x", "native-sessions"]) {
      lax.outputs.set(SHELL, path.join(lax.root, folder, "t-a1b2c3", tail));
      assert.equal((await lax.reads.output(id, SHELL)).gone, true, JSON.stringify(id));
    }
  }
  // A link in place of the session's folder is none of its folders.
  fs.symlinkSync(path.join(lax.root, "x"), path.join(lax.sessionsRoot, "unknown"));
  assert.deepEqual(await lax.reads.ownRoots("unknown"), []);
  assert.equal((await lax.reads.ownRoots("s1")).length, 2);
});

test("a temp root that is a link serves paths reported under either spelling", async (t) => {
  const f = await app(t, { shells: [shell(SHELL)] });
  // The system temp folder may itself sit behind a link (/var on macOS).
  const real = path.join(fs.realpathSync(f.root), "real-tmp");
  const link = path.join(f.root, "link-tmp");
  const tail = path.join("claude-4242", "slug", NATIVE, "tasks", `${SHELL}.output`);
  write(path.join(real, tail), SECRET);
  fs.symlinkSync(real, link);
  const reads = new TaskReads({
    sessions: { get: async () => ({ id: "s1" }) },
    chat: {
      read: async () => ({
        providerSessionId: NATIVE,
        observability: { shells: [shell(SHELL)] },
      }),
      shellOutputFile: () => f.outputs.get(SHELL),
    },
    uid: 4242,
    tempRoots: [link],
    history: {},
  });
  for (const reported of [path.join(real, tail), path.join(link, tail)]) {
    f.outputs.set(SHELL, reported);
    assert.deepEqual(await reads.output("s1", SHELL), {
      text: SECRET,
      truncated: false,
      gone: false,
    });
  }
});

test("a Codex child with paginated turns is read turn by turn", async (t) => {
  const calls = [];
  const item = codexChild(NATIVE).turns[0].items[0];
  // Newest first, as the app-server lists them.
  const store = codexTurnStore([
    { id: "t2", items: [] },
    { id: "t1", items: [item] },
  ]);
  const history = {
    codexRequest: async (_session, run) =>
      run({
        request: async (method, params) => {
          calls.push(method);
          assert.notEqual(
            params.includeTurns,
            true,
            "a paginated store never needs includeTurns",
          );
          return (
            (await store(method, params)) ?? {
              thread: codexChild(NATIVE, { turns: undefined }),
            }
          );
        },
      }),
  };
  const f = await app(t, { tool: "codex", subagents: [subagent("child1")], history });
  const { status, body } = await f.get(transcript("child1"));
  assert.equal(status, 200);
  assert.equal(body.messages[0].text, "go");
  // One turn list (two turns, 100 per page), then the items of each turn.
  assert.equal(calls.filter((m) => m === "thread/turns/list").length, 1);
  assert.equal(calls.filter((m) => m === "thread/items/list").length, 2);
});

test("a Codex child in a legacy store is read through thread/read with includeTurns", async (t) => {
  const calls = [];
  const history = {
    codexRequest: async (_session, run) =>
      run({
        request: async (method, params) => {
          calls.push({ method, includeTurns: params.includeTurns });
          // A legacy store has no turn list; its thread carries the turns.
          if (method === "thread/turns/list") throw problem("Legacy", 409);
          return { thread: codexChild(NATIVE) };
        },
      }),
  };
  const f = await app(t, { tool: "codex", subagents: [subagent("child1")], history });
  const { status, body } = await f.get(transcript("child1"));
  assert.equal(status, 200);
  assert.equal(body.messages[0].text, "go");
  assert.ok(
    calls.some((call) => call.method === "thread/read" && call.includeTurns === true),
  );
});
