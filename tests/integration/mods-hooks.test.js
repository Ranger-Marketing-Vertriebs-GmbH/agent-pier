import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { approveShown, running, setup, until } from "../helpers/mods.js";
import { acceptedNoticeText } from "../../server/features/notifications/push-validation.js";
import { createModService } from "../../server/features/mods/mod-service.js";

const FIXTURES = new URL("../fixtures/mods/", import.meta.url).pathname;
const CLIENT = new URL(
  "../../server/features/mods/client/agentpier-mod.mjs",
  import.meta.url,
).pathname;
const POINT = "notification.beforeSend";
// What a notification filter accepts here: the same keys, a title of up to 200 characters.
const accept = (candidate, current) =>
  Object.keys(candidate).every((key) => key in current) &&
  typeof candidate.title === "string" &&
  candidate.title.length <= 200
    ? candidate
    : null;

const SESSIONS = {
  s1: { id: "s1", tool: "claude", status: "running" },
  s2: { id: "s2", tool: "codex", status: "running" },
  stage: { id: "stage", tool: "claude", pipeline: "p", status: "running" },
  shell: { id: "shell", tool: "shell", status: "running" },
  guest: { id: "guest", tool: "claude", userId: "u1", status: "running" },
};

// A service of the fixture application with fake sessions and projects.
async function boot(t, { hookOptions, env } = {}) {
  const { f, cwd } = await setup(t);
  const app = f.application;
  app.sessions.get = async (id) => (SESSIONS[id] ? { ...SESSIONS[id], cwd } : null);
  app.sessionMcp.grantFor = (id) => ({ projectIds: [id === "s2" ? "p2" : "p1"] });
  const mods = createModService(app, { dataDir: f.dataDir, hookOptions, env });
  t.after(() => mods.close());
  const logs = (id) =>
    mods
      .logs(id)
      .filter((line) => line.source === "agentpier")
      .map((line) => line.text);
  const install = async (fixture, { id = fixture, manifest = {}, run = true } = {}) => {
    const dir = path.join(cwd, id);
    await fs.cp(path.join(FIXTURES, fixture), dir, { recursive: true });
    await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
    const file = path.join(dir, "mod.json");
    const current = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify({ ...current, id, ...manifest }));
    await mods.submit({ sessionId: "s1", path: id });
    if (!run) return;
    await approveShown(mods, id);
    await mods.setEnabled(id, true);
    await running(mods, id);
  };
  const seen = async (id) => {
    const file = path.join(f.dataDir, "mods", "storage", id, "seen.jsonl");
    const text = await fs.readFile(file, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  return { f, cwd, mods, hooks: mods.hooks, logs, install, seen };
}

test("hooks: services.hooks is the service's hook service", async (t) => {
  const { f, hooks } = await boot(t);
  assert.ok(hooks);
  assert.equal(typeof f.application.mods.hooks.emit, "function");
});

test("hooks: an event reaches a running mod with the session, and emit returns at once", async (t) => {
  const { hooks, install, seen } = await boot(t);
  await install("hook-echo");
  assert.equal(
    hooks.emit("session.turnFinished", { a: 1 }, { sessionId: "s1" }),
    undefined,
  );
  const [event] = await until(async () => {
    const list = await seen("hook-echo");
    return list.length ? list : null;
  });
  assert.deepEqual(event, {
    kind: "event",
    payload: { a: 1 },
    session: { id: "s1", cli: "claude", projectId: "p1" },
    version: 1,
  });
  // An unknown point, a filter point used as an event and bad options never throw.
  hooks.emit("nope", {});
  hooks.emit(POINT, {});
  hooks.emit("session.turnFinished", {}, null);
});

test("hooks: a delivery without a session carries session null", async (t) => {
  const { hooks, install, seen } = await boot(t);
  await install("hook-echo");
  hooks.emit("session.turnFinished", { run: 1 });
  const [event] = await until(async () => {
    const list = await seen("hook-echo");
    return list.length ? list : null;
  });
  assert.equal(event.session, null);
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  assert.deepEqual(result, { value: { title: "t [hook-echo]" }, vetoedBy: null });
});

test("hooks: filters run in the owner's order; swapping the order swaps the result", async (t) => {
  const { mods, hooks, install } = await boot(t);
  await install("hook-echo", { id: "first" });
  await install("hook-echo", { id: "second" });
  mods.update("first", { order: 1 });
  mods.update("second", { order: 2 });
  assert.equal(
    (await hooks.filter(POINT, { title: "t" }, { accept })).value.title,
    "t [first] [second]",
  );
  mods.update("first", { order: 3 });
  assert.equal(
    (await hooks.filter(POINT, { title: "t" }, { accept })).value.title,
    "t [second] [first]",
  );
});

test("hooks: a veto ends the chain and names the mod", async (t) => {
  const { mods, hooks, install } = await boot(t);
  await install("hook-echo", { id: "mod-a" });
  await install("hook-veto", { id: "mod-b" });
  await install("hook-echo", { id: "mod-c" });
  mods.update("mod-a", { order: 1 });
  mods.update("mod-b", { order: 2 });
  mods.update("mod-c", { order: 3 });
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  assert.deepEqual(result, { value: { title: "t [mod-a]" }, vetoedBy: "mod-b" });
});

test("hooks: a hanging filter times out, later mods still run, the total is bounded", async (t) => {
  // Every mod has the same time for its answer, also the one that does answer: a real
  // process that answers over its socket. With 120 ms each (and 160 ms left of the
  // total) that answer came too late on a loaded host and the value stayed unchanged.
  const { mods, hooks, install, logs } = await boot(t, {
    hookOptions: { filterTimeoutMs: 1000, filterTotalMs: 6000 },
  });
  await install("hook-slow", { id: "slow1" });
  await install("hook-slow", { id: "slow2" });
  await install("hook-echo", { id: "after" });
  mods.update("slow1", { order: 1 });
  mods.update("slow2", { order: 2 });
  mods.update("after", { order: 3 });
  const started = Date.now();
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  const took = Date.now() - started;
  assert.deepEqual(result, { value: { title: "t [after]" }, vetoedBy: null });
  assert.ok(took >= 1950 && took < 6000, `took ${took} ms`);
  assert.match(
    logs("slow1").join("\n"),
    /hook notification\.beforeSend: no answer in time, paused for 60 s/,
  );
});

test("hooks: a mod that did not answer in time is paused for a minute and then asked again", async (t) => {
  let clock = 1_000_000;
  const { hooks, install, logs } = await boot(t, {
    hookOptions: { filterTimeoutMs: 150, filterTotalMs: 400, now: () => clock },
  });
  await install("hook-slow");
  const first = Date.now();
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.ok(Date.now() - first >= 120);
  const second = Date.now();
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  assert.ok(Date.now() - second < 100, "the paused mod is skipped without waiting");
  assert.deepEqual(result, { value: { title: "t" }, vetoedBy: null });
  // The mod still has the hook while it is paused.
  assert.equal(hooks.has(POINT), true);
  const pauses = () =>
    logs("hook-slow").filter((text) => text.includes("no answer in time"));
  assert.deepEqual(pauses(), [
    "hook notification.beforeSend: no answer in time, paused for 60 s",
  ]);
  clock += 61_000;
  const third = Date.now();
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.ok(Date.now() - third >= 120, "after the pause the mod is asked again");
  assert.equal(pauses().length, 2);
});

test("hooks: a veto is logged with what was suppressed, once a minute", async (t) => {
  let clock = 1_000_000;
  const { hooks, install, logs } = await boot(t, { hookOptions: { now: () => clock } });
  await install("hook-veto");
  const label = '"session-completed" notification';
  const lines = () => logs("hook-veto").filter((text) => text.includes("suppressed"));
  const options = { accept, label };
  assert.equal(
    (await hooks.filter(POINT, { title: "t" }, options)).vetoedBy,
    "hook-veto",
  );
  await hooks.filter(POINT, { title: "t" }, options);
  assert.deepEqual(lines(), [
    'hook notification.beforeSend: suppressed a "session-completed" notification',
  ]);
  clock += 61_000;
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.equal(lines().length, 2);
  assert.match(lines()[1], /suppressed a value \(1 more in the last minute/);
});

test("hooks: once the total budget is used the remaining mods are skipped and logged", async (t) => {
  let clock = 1_000_000;
  const { mods, hooks, install, logs, seen } = await boot(t, {
    hookOptions: { now: () => clock },
  });
  await install("hook-echo", { id: "one" });
  await install("hook-echo", { id: "two" });
  mods.update("one", { order: 1 });
  mods.update("two", { order: 2 });
  const result = await hooks.filter(
    POINT,
    { title: "t" },
    {
      accept: (candidate, current) => {
        clock += 3000;
        return accept(candidate, current);
      },
    },
  );
  assert.equal(result.value.title, "t [one]");
  assert.deepEqual(await seen("two"), []);
  assert.match(
    logs("two").join("\n"),
    /hook notification\.beforeSend: skipped, .*3000 ms/,
  );
});

test("hooks: an answer of the wrong shape leaves the value unchanged and is logged", async (t) => {
  const { f, hooks, install, logs } = await boot(t);
  await install("hook-bad");
  const mode = path.join(f.dataDir, "mods", "storage", "hook-bad", "mode");
  for (const kind of ["number", "null", "string", "long", "extra", "veto"]) {
    await fs.mkdir(path.dirname(mode), { recursive: true });
    await fs.writeFile(mode, kind);
    const result = await hooks.filter(POINT, { title: "t" }, { accept });
    assert.deepEqual(result, { value: { title: "t" }, vetoedBy: null }, kind);
  }
  assert.match(logs("hook-bad").join("\n"), /hook notification\.beforeSend:/);
});

test("hooks: a mod's failure is logged once a minute with a count of the rest", async (t) => {
  let clock = 1_000_000;
  const { hooks, install, logs } = await boot(t, { hookOptions: { now: () => clock } });
  await install("hook-bad");
  const lines = () =>
    logs("hook-bad").filter((text) => text.startsWith("hook notification.beforeSend:"));
  for (let i = 0; i < 3; i += 1) await hooks.filter(POINT, { title: "t" }, { accept });
  assert.equal(lines().length, 1);
  clock += 61_000;
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.equal(lines().length, 2);
  assert.match(lines()[1], /2 more in the last minute/);
});

test("hooks: a mod that throws, or answers a non-object, never disturbs the value", async (t) => {
  const { hooks, install } = await boot(t);
  await install("hook-echo");
  // The accept callback refuses everything: the value stays as it was.
  const refused = await hooks.filter(POINT, { title: "t" }, { accept: () => null });
  assert.deepEqual(refused, { value: { title: "t" }, vetoedBy: null });
  const thrown = await hooks.filter(
    POINT,
    { title: "t" },
    {
      accept: () => {
        throw new Error("boom");
      },
    },
  );
  assert.deepEqual(thrown, { value: { title: "t" }, vetoedBy: null });
});

test("hooks: a disabled, stopped, pending or unapproved mod receives nothing", async (t) => {
  const { mods, hooks, install, seen } = await boot(t);
  await install("hook-echo", { id: "off" });
  await install("hook-echo", { id: "never", run: false });
  assert.equal(hooks.has(POINT), true);
  await mods.setEnabled("off", false);
  assert.equal(hooks.has(POINT), false);
  hooks.emit("session.turnFinished", {}, { sessionId: "s1" });
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  assert.deepEqual(result, { value: { title: "t" }, vetoedBy: null });
  assert.deepEqual(await seen("off"), []);
  assert.deepEqual(await seen("never"), []);
  assert.equal(hooks.has("run.finished"), false);
});

test("hooks: a crashed mod is skipped without a delay", async (t) => {
  const { mods, hooks, install } = await boot(t);
  await install("hook-echo");
  await install("hook-echo", { id: "dead" });
  await mods.setEnabled("dead", false);
  const started = Date.now();
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  assert.equal(result.value.title, "t [hook-echo]");
  assert.ok(Date.now() - started < 500);
});

test("hooks: a hook written for another version is skipped, logged once and shown", async (t) => {
  const { mods, hooks, install, logs, seen } = await boot(t);
  await install("hook-echo", {
    manifest: {
      hooks: [
        { point: "session.turnFinished", version: 2 },
        { point: POINT, version: 1 },
      ],
    },
  });
  hooks.emit("session.turnFinished", {}, { sessionId: "s1" });
  hooks.emit("session.turnFinished", {}, { sessionId: "s1" });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(await seen("hook-echo"), []);
  const wanted = logs("hook-echo").filter((text) =>
    text.includes("written for version 2, this AgentPier offers version 1"),
  );
  assert.equal(wanted.length, 1);
  assert.deepEqual(hooks.skipped(), [
    { modId: "hook-echo", point: "session.turnFinished", wanted: 2, offered: 1 },
  ]);
  assert.deepEqual(mods.get("hook-echo").hookNotes, hooks.skipped());
  assert.equal(hooks.has("session.turnFinished"), false);
  assert.equal(hooks.has(POINT), true);
});

test("hooks: mods are offered a session's deliveries by the rule that offers its tools", async (t) => {
  const { mods, hooks, install, seen } = await boot(t);
  await install("hook-echo");
  const count = async () => (await seen("hook-echo")).length;
  const probe = async (sessionId, projectId) => {
    const before = await count();
    hooks.emit("session.turnFinished", {}, { sessionId, projectId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    return (await count()) - before;
  };
  assert.equal(await probe("s1"), 1);
  // Sessions mods may not see: a pipeline stage, a shell, a restricted user, unknown.
  for (const id of ["stage", "shell", "guest", "ghost"])
    assert.equal(await probe(id), 0, id);
  const filtered = await hooks.filter(
    POINT,
    { title: "t" },
    { sessionId: "stage", accept },
  );
  assert.equal(filtered.value.title, "t");
  // appliesTo.
  mods.update("hook-echo", { appliesTo: ["codex"] });
  assert.equal(await probe("s1"), 0);
  assert.equal(await probe("s2"), 1);
  mods.update("hook-echo", { appliesTo: "all" });
  // Selected projects, for a session and for a project without a session.
  mods.update("hook-echo", { projectIds: ["p2"] });
  assert.equal(await probe("s1"), 0);
  assert.equal(await probe("s2"), 1);
  assert.equal(await probe(undefined, "p1"), 0);
  assert.equal(await probe(undefined, "p2"), 1);
  // Neither a session nor a project: only the mods that apply to every project.
  assert.equal(await probe(undefined, undefined), 0);
  mods.update("hook-echo", { projectIds: "all" });
  assert.equal(await probe(undefined, undefined), 1);
});

test("hooks: at most 8 event deliveries are in flight per mod, the rest are dropped and counted", async (t) => {
  let clock = 1_000_000;
  const { hooks, install, logs } = await boot(t, {
    hookOptions: { eventTimeoutMs: 600, now: () => clock },
  });
  await install("hook-slow");
  for (let i = 0; i < 12; i += 1) hooks.emit("session.turnFinished", { i });
  await until(() =>
    logs("hook-slow").some((text) =>
      /hook session\.turnFinished: 1 delivery dropped/.test(text),
    ),
  );
  // The 8 deliveries in flight time out; the failure is logged, and the mod takes
  // deliveries again.
  clock += 61_000;
  await until(() => logs("hook-slow").some((text) => text.includes("MOD_TIMEOUT")));
  hooks.emit("session.turnFinished", {});
  clock += 61_000;
  await until(
    () => logs("hook-slow").filter((text) => text.includes("MOD_TIMEOUT")).length > 1,
  );
});

test("hooks: with mods globally off nothing is delivered", async (t) => {
  const { hooks } = await boot(t, { env: { AGENTPIER_MODS: "off" } });
  assert.equal(hooks.has(POINT), false);
  assert.deepEqual(hooks.skipped(), []);
  assert.deepEqual(await hooks.filter(POINT, { title: "t" }, { accept }), {
    value: { title: "t" },
    vetoedBy: null,
  });
  assert.equal(hooks.emit("session.turnFinished", {}), undefined);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("hooks: a session lookup that never answers is bounded by the filter's total budget", async (t) => {
  const { f, hooks, install } = await boot(t, {
    hookOptions: { filterTimeoutMs: 100, filterTotalMs: 300 },
  });
  await install("hook-echo");
  const errors = t.mock.method(console, "error", () => {});
  f.application.sessions.get = () => new Promise(() => {});
  const started = Date.now();
  const result = await hooks.filter(POINT, { title: "t" }, { sessionId: "s1", accept });
  const took = Date.now() - started;
  assert.deepEqual(result, { value: { title: "t" }, vetoedBy: null });
  assert.ok(took >= 250 && took < 700, `took ${took} ms`);
  assert.equal(errors.mock.callCount(), 1);
  await hooks.filter(POINT, { title: "t" }, { sessionId: "s1", accept });
  assert.equal(errors.mock.callCount(), 1, "the host line is rate limited");
});

test("hooks: a per-mod timeout is shortened to what is left of the total", async (t) => {
  const { mods, hooks, install } = await boot(t, {
    hookOptions: { filterTimeoutMs: 300, filterTotalMs: 400 },
  });
  await install("hook-slow", { id: "slow1" });
  await install("hook-slow", { id: "slow2" });
  mods.update("slow1", { order: 1 });
  mods.update("slow2", { order: 2 });
  const started = Date.now();
  const result = await hooks.filter(POINT, { title: "t" }, { accept });
  const took = Date.now() - started;
  assert.deepEqual(result, { value: { title: "t" }, vetoedBy: null });
  assert.ok(took >= 380 && took < 550, `took ${took} ms`);
});

test("hooks: a mod's pause ends when its revision changes", async (t) => {
  const { cwd, mods, hooks, install } = await boot(t, {
    hookOptions: { filterTimeoutMs: 150, filterTotalMs: 400, now: () => 1_000_000 },
  });
  await install("hook-slow");
  await hooks.filter(POINT, { title: "t" }, { accept });
  const started = Date.now();
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.ok(Date.now() - started < 100, "paused");
  const file = path.join(cwd, "hook-slow", "mod.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...manifest, version: "1.0.1" }));
  await mods.submit({ sessionId: "s1", path: "hook-slow" });
  await approveShown(mods, "hook-slow");
  await running(mods, "hook-slow");
  const again = Date.now();
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.ok(Date.now() - again >= 120, "the new revision is asked again");
});

test("hooks: a mod that has little time left is skipped, not paused", async (t) => {
  const { mods, hooks, install, logs } = await boot(t, {
    hookOptions: { filterTimeoutMs: 300, filterTotalMs: 400 },
  });
  await install("hook-slow", { id: "slow1" });
  await install("hook-slow", { id: "slow2" });
  mods.update("slow1", { order: 1 });
  mods.update("slow2", { order: 2 });
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.match(logs("slow1").join("\n"), /paused for 60 s/);
  assert.doesNotMatch(logs("slow2").join("\n"), /paused/);
  assert.match(logs("slow2").join("\n"), /hook notification\.beforeSend: .*used up/);
});

test("hooks: a stop by AgentPier is not logged as the mod's failure", async (t) => {
  const { mods, hooks, install, logs } = await boot(t, {
    hookOptions: { filterTimeoutMs: 2000, filterTotalMs: 3000 },
  });
  await install("hook-slow");
  const pending = hooks.filter(POINT, { title: "t" }, { accept });
  await sleep(150);
  await mods.setEnabled("hook-slow", false);
  const result = await pending;
  assert.deepEqual(result, { value: { title: "t" }, vetoedBy: null });
  assert.doesNotMatch(logs("hook-slow").join("\n"), /MOD_STOPPED|connection is closed/);
});

test("hooks: a hook added in development mode waits for approval, and a rollback removes it", async (t) => {
  const { cwd, mods, hooks, install, seen } = await boot(t);
  await install("hook-echo", { manifest: { hooks: [{ point: POINT, version: 1 }] } });
  mods.update("hook-echo", { developmentMode: true });
  const turn = async () => {
    const before = (await seen("hook-echo")).length;
    hooks.emit("session.turnFinished", {}, { sessionId: "s1" });
    await sleep(250);
    return (await seen("hook-echo")).length - before;
  };
  assert.equal(await turn(), 0, "no hook for turns yet");

  const file = path.join(cwd, "hook-echo", "mod.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(
    file,
    JSON.stringify({
      ...manifest,
      hooks: [
        { point: "session.turnFinished", version: 1 },
        { point: POINT, version: 1 },
      ],
    }),
  );
  const answer = await mods.submit({ sessionId: "s1", path: "hook-echo" });
  assert.equal(answer.outcome, "pending");
  assert.deepEqual(answer.widening, ["hook:session.turnFinished"]);
  assert.equal(await turn(), 0, "a pending hook receives nothing");

  await approveShown(mods, "hook-echo");
  await running(mods, "hook-echo");
  assert.equal(await turn(), 1, "once approved the hook is called");

  await mods.rollback("hook-echo");
  await running(mods, "hook-echo");
  assert.equal(await turn(), 0, "a rollback to a revision without it removes it");
});

test("hooks: events reach a mod in the order emit was called, with the payload as it was", async (t) => {
  const { f, hooks, install, seen } = await boot(t);
  await install("hook-echo");
  let calls = 0;
  const get = f.application.sessions.get;
  // The first lookup is the slowest.
  f.application.sessions.get = async (id) => {
    calls += 1;
    if (calls === 1) await sleep(150);
    return get(id);
  };
  const first = { n: 1 };
  hooks.emit("session.turnFinished", first, { sessionId: "s1" });
  hooks.emit("session.turnFinished", { n: 2 }, { sessionId: "s1" });
  first.n = 99; // changed after emit: the mod still gets 1
  const list = await until(async () => {
    const all = await seen("hook-echo");
    return all.length >= 2 ? all : null;
  });
  assert.deepEqual(
    list.map((event) => event.payload.n),
    [1, 2],
  );
});

test("hooks: a payload that cannot be copied is dropped and logged, never thrown", async (t) => {
  const { hooks, install, seen } = await boot(t);
  await install("hook-echo");
  const errors = t.mock.method(console, "error", () => {});
  assert.equal(
    hooks.emit("session.turnFinished", { f() {} }, { sessionId: "s1" }),
    undefined,
  );
  hooks.emit("session.turnFinished", { ok: 1 }, { sessionId: "s1" });
  const list = await until(async () => {
    const all = await seen("hook-echo");
    return all.length ? all : null;
  });
  assert.deepEqual(
    list.map((event) => event.payload),
    [{ ok: 1 }],
  );
  assert.equal(errors.mock.callCount(), 1);
});

test("hooks: a drop line has its own limit and counts the drops since the last drop line", async (t) => {
  let clock = 1_000_000;
  const { hooks, install, logs } = await boot(t, {
    hookOptions: { eventTimeoutMs: 800, now: () => clock },
  });
  await install("hook-slow");
  const drops = () =>
    logs("hook-slow").filter((text) => text.includes("dropped, too many"));
  for (let i = 0; i < 12; i += 1) hooks.emit("session.turnFinished", { i });
  await until(() => drops().length === 1);
  assert.match(drops()[0], /: 1 delivery dropped, too many in flight$/);
  clock += 61_000;
  hooks.emit("session.turnFinished", {});
  await until(() => drops().length === 2);
  // 3 dropped without a line, plus this one.
  assert.match(drops()[1], /: 4 deliveries dropped, too many in flight$/);
  // The failure line of the same point is not hidden by the drop lines.
  await until(() => logs("hook-slow").some((text) => text.includes("MOD_TIMEOUT")));
});

test("hooks: what is kept for a mod is forgotten once it is inactive", async (t) => {
  let clock = 1_000_000;
  const { mods, hooks, install, logs } = await boot(t, {
    hookOptions: { now: () => clock },
  });
  await install("hook-bad");
  const lines = () =>
    logs("hook-bad").filter((text) => text.startsWith("hook notification.beforeSend:"));
  await hooks.filter(POINT, { title: "t" }, { accept });
  await hooks.filter(POINT, { title: "t" }, { accept });
  assert.equal(lines().length, 1);
  await mods.setEnabled("hook-bad", false);
  await hooks.filter(POINT, { title: "t" }, { accept });
  await mods.setEnabled("hook-bad", true);
  await running(mods, "hook-bad");
  await hooks.filter(POINT, { title: "t" }, { accept });
  // The limit state was dropped while the mod was off: the line is not held back
  // and carries no count of the earlier suppressed one.
  assert.equal(lines().length, 2);
  assert.doesNotMatch(lines()[1], /more in the last minute/);
});

test("hooks: has() writes no log line; the version mismatch is recorded on delivery", async (t) => {
  const { hooks, install, logs } = await boot(t);
  await install("hook-echo", {
    manifest: { hooks: [{ point: "session.turnFinished", version: 2 }] },
  });
  const noted = () => logs("hook-echo").filter((text) => text.includes("written for"));
  assert.equal(hooks.has("session.turnFinished"), false);
  assert.equal(noted().length, 0);
  hooks.emit("session.turnFinished", {}, { sessionId: "s1" });
  await until(() => (noted().length ? true : null));
  assert.equal(noted().length, 1);
});

// The files of the guide's hooks example: fences tagged with a file name.
function guideHooksExample() {
  const guide = readFileSync(
    new URL("../../server/features/mods/guide/mod-guide.md", import.meta.url),
    "utf8",
  );
  const start = guide.indexOf("### Example: a turn counter");
  const end = guide.indexOf("\n## ", start);
  assert.ok(start > 0 && end > start);
  const files = new Map();
  for (const match of guide
    .slice(start, end)
    .matchAll(/^```(?:json|js) ([\w./-]+)\n([\s\S]*?)^```$/gm))
    files.set(match[1], match[2]);
  return files;
}

test("hooks: the guide's example runs as a real mod", async (t) => {
  const { cwd, mods, hooks } = await boot(t);
  const files = guideHooksExample();
  assert.deepEqual([...files.keys()], ["mod.json", "server.mjs"]);
  const dir = path.join(cwd, "turn-counter");
  await fs.mkdir(dir, { recursive: true });
  for (const [name, text] of files) await fs.writeFile(path.join(dir, name), text);
  await fs.copyFile(CLIENT, path.join(dir, "agentpier-mod.mjs"));
  await mods.submit({ sessionId: "s1", path: "turn-counter" });
  await approveShown(mods, "turn-counter");
  await mods.setEnabled("turn-counter", true);
  await running(mods, "turn-counter");

  const ask = (kind) =>
    hooks.filter(
      POINT,
      { kind, title: "", preview: "Done." },
      { sessionId: "s1", accept: acceptedNoticeText },
    );
  // Two turns finish together: both are counted.
  hooks.emit("session.turnFinished", { session: { id: "s1" } }, { sessionId: "s1" });
  hooks.emit("session.turnFinished", { session: { id: "s1" } }, { sessionId: "s1" });
  const counted = await until(async () => {
    const answer = await ask("session-completed");
    return answer.value.preview.startsWith("Turns finished today: 2.") && answer;
  });
  assert.equal(counted.value.preview, "Turns finished today: 2. Done.");
  assert.equal(counted.value.title, "");
  // Another kind is left alone.
  assert.deepEqual((await ask("pipeline-completed")).value, {
    kind: "pipeline-completed",
    title: "",
    preview: "Done.",
  });
});
