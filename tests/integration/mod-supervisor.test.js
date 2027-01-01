import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import test from "node:test";
import { ModSupervisor } from "../../server/features/mods/mod-supervisor.js";
import { ModStore, MAX_LOG_BYTES } from "../../server/features/mods/mod-store.js";

const FIXTURES = new URL("../fixtures/mods/", import.meta.url).pathname;
const FAST = { initialMs: 10, maxMs: 40 };

function setup(t, options = {}) {
  const logs = [];
  const requests = [];
  const supervisor = new ModSupervisor({
    onRequest: async (modId, method, params) => {
      requests.push({ modId, method, params });
      return { ok: true };
    },
    log: (modId, line, source) => logs.push({ modId, line, source }),
    backoff: FAST,
    stableMs: 200,
    ...options,
  });
  t.after(() => supervisor.stopAll());
  return { supervisor, logs, requests };
}

const fixture = (name) => ({
  cwd: path.join(FIXTURES, name),
  entry: "server.js",
  storageDir: os.tmpdir(),
});

function tempMod(t, source) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-mod-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, "server.js"), source);
  return { cwd, entry: "server.js", storageDir: cwd };
}

function waitFor(supervisor, modId, predicate, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const check = () => predicate(supervisor.status(modId));
    if (check()) return resolve(supervisor.status(modId));
    const timer = setTimeout(() => {
      supervisor.off("status", onStatus);
      reject(new Error(`timeout, last: ${JSON.stringify(supervisor.status(modId))}`));
    }, timeoutMs);
    function onStatus(id) {
      if (id !== modId || !check()) return;
      clearTimeout(timer);
      supervisor.off("status", onStatus);
      resolve(supervisor.status(modId));
    }
    supervisor.on("status", onStatus);
  });
}

const running = (status) => status.state === "running";
const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
const until = async (check, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const PROTOCOL = `
import readline from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
`;

test("the echo mod reaches running and answers a call", async (t) => {
  const { supervisor } = setup(t);
  supervisor.start("echo", fixture("echo"));
  assert.equal(supervisor.status("echo").state, "starting");
  const status = await waitFor(supervisor, "echo", running);
  assert.equal(typeof status.pid, "number");
  assert.deepEqual(await supervisor.call("echo", "tool.call", { a: 1 }), {
    echo: { a: 1 },
  });
});

test("call rejects with MOD_NOT_RUNNING when there is no process", async (t) => {
  const { supervisor } = setup(t);
  await assert.rejects(supervisor.call("nobody", "tool.call", {}), {
    code: "MOD_NOT_RUNNING",
    status: 503,
  });
  assert.deepEqual(
    { ...supervisor.status("nobody"), since: 0 },
    { state: "stopped", pid: null, failures: 0, since: 0 },
  );
  await supervisor.stop("nobody");
});

test("a crashing mod backs off, fails after five failures and does not hurt a sibling", async (t) => {
  const { supervisor, logs } = setup(t);
  const states = [];
  supervisor.on("status", (id, status) => id === "crash" && states.push(status.state));
  supervisor.start("echo", fixture("echo"));
  supervisor.start("crash", fixture("crash"));
  const status = await waitFor(supervisor, "crash", (s) => s.state === "failed");
  assert.equal(status.failures, 5);
  assert.ok(states.includes("backoff"));
  assert.equal(states.filter((state) => state === "starting").length, 5);
  assert.equal((await waitFor(supervisor, "echo", running)).state, "running");
  assert.deepEqual(await supervisor.call("echo", "tool.call", 7), { echo: 7 });
  // Each crash is logged with its exit code and what follows.
  const notes = logs
    .filter((entry) => entry.modId === "crash" && entry.source === "agentpier")
    .map((e) => e.line);
  assert.ok(
    notes.includes("The process exited with code 1; restart 1 of 4 in 10 ms."),
    notes.join("\n"),
  );
  assert.ok(
    notes.includes(
      "The process exited with code 1; failed 5 times in a row, it stays stopped until the owner enables it again.",
    ),
    notes.join("\n"),
  );
  // Failed stays down until start is called again.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(supervisor.status("crash").state, "failed");
  supervisor.start("crash", fixture("crash"));
  assert.equal(supervisor.status("crash").state, "starting");
  assert.equal(supervisor.status("crash").failures, 0);
});

test("a noisy mod stays running and its lines are logged", async (t) => {
  const { supervisor, logs } = setup(t);
  supervisor.start("noisy", fixture("noisy"));
  await waitFor(supervisor, "noisy", running);
  assert.deepEqual(await supervisor.call("noisy", "tool.call", "x"), { echo: "x" });
  await until(() => logs.length >= 2);
  assert.ok(
    logs.some(
      (entry) => entry.line === "plain text from the mod" && entry.source === "mod",
    ),
  );
  assert.ok(logs.every((entry) => entry.modId === "noisy" && entry.line.length <= 4000));
});

test("a flooding mod is rate limited and does not block the event loop", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-mod-flood-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new ModStore({ dataDir });
  const { supervisor } = setup(t, {
    log: (modId, line, source) => store.appendLog(modId, line, source),
    flushLog: (modId) => store.flushLog(modId),
  });
  const mod = tempMod(
    t,
    `${PROTOCOL}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "mod.hello") send({ id: m.id, result: { apiVersion: 1 } });
});
const flood = () => {
  for (let i = 0; i < 200; i++) {
    process.stdout.write("garbage line " + i + " " + "y".repeat(400) + "\\n");
    process.stderr.write("error line " + i + " " + "z".repeat(400) + "\\n");
  }
  setImmediate(flood);
};
flood();`,
  );
  // The CPU time this thread spends between two ticks: what blocks the loop, and not
  // the time a busy computer gives to other processes.
  const spent = () => {
    const { user, system } = process.threadCpuUsage();
    return (user + system) / 1000;
  };
  let maxGap = 0;
  let last = spent();
  const ticker = setInterval(() => {
    const at = spent();
    maxGap = Math.max(maxGap, at - last);
    last = at;
  }, 10);
  t.after(() => clearInterval(ticker));
  supervisor.start("flood", mod);
  await waitFor(supervisor, "flood", running);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  clearInterval(ticker);
  await supervisor.stop("flood");
  const lines = store.readLog("flood", { tail: 100000 });
  const file = path.join(dataDir, "mods", "logs", "flood.log");
  assert.ok(fs.statSync(file).size <= MAX_LOG_BYTES);
  // About 200 lines per second, plus the burst and the dropped notices.
  assert.ok(lines.length <= 1200, `${lines.length} lines`);
  assert.ok(
    lines.some(
      (line) => line.source === "agentpier" && /^\d+ lines dropped$/.test(line.text),
    ),
    "a dropped notice",
  );
  assert.ok(maxGap < 250, `event loop blocked for ${maxGap} ms`);
});

test("stop during a call rejects it with MOD_STOPPED and ends the process", async (t) => {
  const { supervisor } = setup(t);
  supervisor.start("slow", fixture("slow"));
  const { pid } = await waitFor(supervisor, "slow", running);
  const pending = supervisor.call("slow", "tool.call", {}, 30000);
  const rejected = assert.rejects(pending, { code: "MOD_STOPPED" });
  await supervisor.stop("slow");
  await rejected;
  assert.ok(gone(pid));
  assert.equal(supervisor.status("slow").state, "stopped");
  assert.equal(supervisor.status("slow").pid, null);
  await supervisor.stop("slow");
  await supervisor.stop("unknown");
});

test("the child env holds only the documented keys", async (t) => {
  const { supervisor } = setup(t, {
    env: {
      PATH: "/bin",
      HOME: "/h",
      LANG: "C",
      TZ: "UTC",
      SECRET: "no",
      NODE_OPTIONS: "",
    },
  });
  const spec = tempMod(
    t,
    `${PROTOCOL}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "mod.hello") send({ id: m.id, result: { apiVersion: 1 } });
  else send({ id: m.id, result: { env: process.env, cwd: process.cwd() } });
});`,
  );
  supervisor.start("envmod", { ...spec, storageDir: "/data/envmod" });
  await waitFor(supervisor, "envmod", running);
  const { env: seen, cwd } = await supervisor.call("envmod", "tool.call", {});
  // macOS adds this variable itself when it starts a process.
  const env = { ...seen };
  delete env.__CF_USER_TEXT_ENCODING;
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/h",
    LANG: "C",
    TZ: "UTC",
    AGENTPIER_MOD_ID: "envmod",
    AGENTPIER_MOD_STORAGE: "/data/envmod",
    AGENTPIER_MOD_API: "1",
  });
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(spec.cwd));
});

test("start on a running mod restarts it on the new spec", async (t) => {
  const { supervisor } = setup(t);
  supervisor.start("echo", fixture("echo"));
  const first = await waitFor(supervisor, "echo", running);
  supervisor.start("echo", fixture("noisy"));
  assert.equal(supervisor.status("echo").state, "starting");
  const second = await waitFor(supervisor, "echo", running);
  assert.notEqual(second.pid, first.pid);
  assert.ok(gone(first.pid));
  assert.deepEqual(await supervisor.call("echo", "tool.call", 1), { echo: 1 });
});

test("a restart whose launch throws counts as a failed start, not an unhandled rejection", async (t) => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  let broken = false;
  const { supervisor, logs } = setup(t, {
    spawn: (...args) => {
      if (!broken) return spawn(...args);
      // A child without pipes: wiring it up throws inside launch.
      return Object.assign(new (class extends EventTarget {})(), { pid: undefined });
    },
    maxFailures: 1,
  });
  supervisor.start("echo", fixture("echo"));
  await waitFor(supervisor, "echo", running);
  broken = true;
  supervisor.start("echo", fixture("echo"));
  await waitFor(supervisor, "echo", (status) => status.state === "failed");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
  assert.ok(logs.some((e) => /could not start/.test(e.line) && e.source === "agentpier"));
});

test("stop cancels a pending backoff and nothing restarts", async (t) => {
  const { supervisor } = setup(t, { backoff: { initialMs: 60000, maxMs: 60000 } });
  supervisor.start("crash", fixture("crash"));
  await waitFor(supervisor, "crash", (s) => s.state === "backoff");
  await supervisor.stop("crash");
  assert.equal(supervisor.status("crash").state, "stopped");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(supervisor.status("crash").state, "stopped");
});

test("a failed or mismatching mod.hello counts as a failure", async (t) => {
  const { supervisor, logs } = setup(t, { helloTimeoutMs: 300, maxFailures: 2 });
  const wrongVersion = tempMod(
    t,
    `${PROTOCOL}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  send({ id: m.id, result: { apiVersion: 2 } });
});`,
  );
  const silent = tempMod(t, `setInterval(() => {}, 1000);`);
  const errorReply = tempMod(
    t,
    `${PROTOCOL}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  send({ id: m.id, error: { code: -32000, message: "no" } });
});`,
  );
  supervisor.start("wrong", wrongVersion);
  supervisor.start("silent", silent);
  supervisor.start("error", errorReply);
  for (const id of ["wrong", "silent", "error"]) {
    const status = await waitFor(supervisor, id, (s) => s.state === "failed");
    assert.equal(status.failures, 2);
    assert.equal(status.pid, null);
  }
  assert.ok(logs.some((e) => /mod\.hello/.test(e.line) && e.source === "agentpier"));
});

test(
  "a mod's own children do not outlive it",
  { skip: process.platform === "win32" },
  async (t) => {
    const { supervisor } = setup(t);
    const spec = tempMod(
      t,
      `${PROTOCOL}
import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "mod.hello") send({ id: m.id, result: { apiVersion: 1 } });
  else send({ id: m.id, result: { child: child.pid } });
});`,
    );
    supervisor.start("parent", spec);
    await waitFor(supervisor, "parent", running);
    const { child } = await supervisor.call("parent", "tool.call", {});
    assert.equal(gone(child), false);
    await supervisor.stop("parent");
    await until(() => gone(child));
  },
);

test("host requests from a mod are capped at 16 concurrent with MOD_BUSY", async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { supervisor } = setup(t, { onRequest: () => gate.then(() => "done") });
  t.after(() => release());
  const spec = tempMod(
    t,
    `${PROTOCOL}
let callId = null;
const replies = [];
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "mod.hello") send({ id: m.id, result: { apiVersion: 1 } });
  else if (m.method === "tool.call") {
    callId = m.id;
    for (let i = 0; i < 20; i++) send({ id: "r" + i, method: "host.x", params: {} });
  } else if (!m.method) {
    replies.push(m);
    if (replies.length === 4) send({ id: callId, result: replies });
  }
});`,
  );
  supervisor.start("busy", spec);
  await waitFor(supervisor, "busy", running);
  const call = supervisor.call("busy", "tool.call", {});
  // 4 requests are over the cap; their errors come back while 16 wait for the gate.
  const results = await call;
  assert.equal(results.length, 4);
  for (const reply of results) {
    assert.equal(reply.error.data.code, "MOD_BUSY");
    assert.equal(reply.error.data.status, 429);
  }
  release();
});

test(
  "a mod and its children are gone when the server is killed",
  { skip: process.platform === "win32" },
  async (t) => {
    const mod = tempMod(
      t,
      `${PROTOCOL}
import { spawn } from "node:child_process";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
setInterval(() => {}, 1000); // stays alive after stdin closes; SIGHUP is ignored below
process.on("SIGHUP", () => {});
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "mod.hello") send({ id: m.id, result: { apiVersion: 1 } });
  else send({ id: m.id, result: { mod: process.pid, child: child.pid } });
});`,
    );
    const parentFile = path.join(mod.cwd, "parent.mjs");
    const supervisorUrl = pathToFileURL(
      path.join(import.meta.dirname, "../../server/features/mods/mod-supervisor.js"),
    ).href;
    fs.writeFileSync(
      parentFile,
      `import { ModSupervisor } from "${supervisorUrl}";
const supervisor = new ModSupervisor({ onRequest: async () => null, log: () => {} });
supervisor.on("status", async (id, status) => {
  if (status.state !== "running") return;
  const pids = await supervisor.call(id, "tool.call", {});
  console.log(JSON.stringify({ ...pids, launcher: status.pid }));
});
supervisor.start("orphan", ${JSON.stringify(mod)});
setInterval(() => {}, 1000);`,
    );
    const parent = spawn(process.execPath, [parentFile], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const pids = [];
    t.after(() => {
      parent.kill("SIGKILL");
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    });
    const reported = await new Promise((resolve, reject) => {
      let text = "";
      const timer = setTimeout(() => reject(new Error("no pids reported")), 10000);
      parent.stdout.on("data", (chunk) => {
        text += chunk;
        if (!text.includes("\n")) return;
        clearTimeout(timer);
        resolve(JSON.parse(text.split("\n")[0]));
      });
    });
    pids.push(reported.mod, reported.child, reported.launcher);
    assert.ok(pids.every((pid) => !gone(pid)));
    parent.kill("SIGKILL");
    await until(() => pids.every(gone), 8000);
  },
);
