import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccountPlanLimits } from "../../server/features/accounts/plan-limits.js";
import { AccountAuthStatus } from "../../server/features/accounts/auth-status.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { accountLimitsTopic } from "../../server/features/accounts/plan-limits-topic.js";
import { LiveHub } from "../../server/features/live/live-hub.js";
import { capture } from "../../server/features/operations/snapshot.js";
import { applicationFixture } from "../helpers/application.js";
import { manualTimers } from "../helpers/manual-timers.js";
import { openLive } from "../helpers/live-socket.js";
import { planLimitsCli, PRIVATE } from "../helpers/plan-limits-cli.js";
import { signedInUser } from "../helpers/users.js";

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse("2026-12-31T12:00:00Z");
const RESET = Date.parse("2027-01-01T16:00:00Z");
const SUBSCRIPTION =
  "You are currently using your subscription to power your Claude Code usage";
const usage = (percent) =>
  `Current week (all models): ${percent}% used · resets Jan 1, 2027 at 4pm (UTC)`;
const week = (usedPercent) => ({
  id: "week",
  kind: "week",
  model: null,
  windowMinutes: 10080,
  usedPercent,
  resetsAt: RESET,
});

/** Timers that never fire by themselves; `fire()` runs the only pending one. */
function heldTimers() {
  const pending = new Map();
  return {
    timers: {
      setTimeout(callback, ms) {
        const handle = { unref() {} };
        pending.set(handle, { callback, ms });
        return handle;
      },
      clearTimeout: (handle) => pending.delete(handle),
    },
    delays: () => [...pending.values()].map(({ ms }) => ms),
    fire() {
      assert.equal(pending.size, 1);
      const [[handle, { callback }]] = pending;
      pending.delete(handle);
      callback();
    },
  };
}

/** The service over a real account store and sign-in probe, with fake CLIs. */
async function fixture(t) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "plan-limits-")),
  );
  const dataDir = path.join(root, "data");
  const home = path.join(root, "home");
  await fs.mkdir(home);
  const accounts = new AccountStore({ dataDir, home });
  const cli = await planLimitsCli(root, dataDir);
  const clock = { now: NOON };
  const held = heldTimers();
  const services = [];
  const service = ({ probeTimeout, ...options } = {}) => {
    const authStatus = new AccountAuthStatus({
      accounts,
      tools: cli.tools,
      home,
      timeout: probeTimeout,
    });
    const limits = new AccountPlanLimits({
      accounts,
      authStatus,
      tools: cli.tools,
      dataDir,
      now: () => clock.now,
      timers: held.timers,
      ...options,
    });
    services.push(limits);
    return Object.assign(limits, { authStatus });
  };
  t.after(async () => {
    await Promise.all(services.map((limits) => limits.close()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const history = path.join(dataDir, "plan-limits", "history.json");
  return {
    dataDir,
    accounts,
    cli,
    clock,
    held,
    service,
    history,
    readHistory: async () => JSON.parse(await fs.readFile(history, "utf8")),
    account: (name, tool = "claude", extra = {}) =>
      accounts.create({ name, tool, ...extra }),
  };
}
/**
 * An application whose only Claude Code and Codex are the fakes: first on PATH before
 * it starts, because session launches keep the tool detection of the start.
 */
async function application(t, options) {
  const before = process.env.PATH;
  t.after(() => (process.env.PATH = before));
  let cli;
  const f = await applicationFixture(t, {
    ...options,
    prepareDataDir: async (dataDir) => {
      cli = await planLimitsCli(path.dirname(dataDir), dataDir);
      process.env.PATH = [path.dirname(cli.tools()[0].path), before].join(path.delimiter);
    },
  });
  const detected = f.application.tools();
  for (const { id, path: fake } of cli.tools())
    assert.equal(detected.find((tool) => tool.id === id).path, fake);
  return { f, cli };
}
const row = (limits, id) => limits.view().accounts.find((entry) => entry.id === id);
const limitRuns = async (cli) =>
  (await cli.runs()).filter((run) => run.event === "start");

test("only signed-in native Claude and Codex accounts are asked", async (t) => {
  const f = await fixture(t);
  const claude = f.account("Work");
  const codex = f.account("Code", "codex");
  const out = f.account("Out");
  f.account("Key", "claude", { apiKey: "fixture-key" });
  f.account("Open", "opencode");
  const provider = f.account("Provider");
  f.accounts.accounts.find(({ id }) => id === provider.id).provider = { id: "any" };
  const internal = f.account("Internal");
  f.accounts.accounts.find(({ id }) => id === internal.id).internal = { kind: "other" };
  await f.cli.plan(claude.id, { usage: usage(40) });
  await f.cli.plan(codex.id, {
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: RESET / 1000 },
  });
  await f.cli.plan(out.id, { signedIn: false });
  await f.cli.plan("local-codex", {
    primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: RESET / 1000 },
  });
  const limits = f.service();
  assert.deepEqual(
    limits.view().accounts.map(({ id, state }) => [id, state]),
    ["local-codex", "local-claude", claude.id, codex.id, out.id].map((id) => [
      id,
      "pending",
    ]),
  );
  await limits.refresh();
  const view = limits.view();
  assert.equal(view.refreshing, false);
  assert.deepEqual(row(limits, claude.id), {
    id: claude.id,
    name: "Work",
    tool: "claude",
    state: "ok",
    checkedAt: NOON,
    limits: [{ ...week(40), forecast: { state: "unknown" } }],
  });
  assert.deepEqual(
    row(limits, codex.id).limits.map((limit) => [limit.id, limit.usedPercent]),
    [["codex:300", 12]],
  );
  assert.deepEqual(row(limits, out.id), {
    id: out.id,
    name: "Out",
    tool: "claude",
    state: "signedOut",
    checkedAt: null,
    limits: [],
  });
  // The local Claude Code is not signed in: the accounts page hides it too.
  assert.deepEqual(
    view.accounts.map(({ id }) => id),
    ["local-codex", claude.id, codex.id, out.id],
  );
  assert.equal(row(limits, "local-codex").nameKey, "accounts.localAccountName");
  assert.deepEqual(
    (await limitRuns(f.cli)).map(({ id }) => id).sort(),
    [claude.id, codex.id, "local-codex"].sort(),
  );
});

test("a CLI that is not installed is left out", async (t) => {
  const f = await fixture(t);
  const claude = f.account("Work");
  const codex = f.account("Code", "codex");
  await f.cli.plan(claude.id, { usage: usage(40) });
  const limits = f.service();
  const { tools } = limits;
  limits.tools = () => tools().filter(({ id }) => id === "claude");
  await limits.refresh();
  assert.equal(row(limits, codex.id), undefined);
  assert.equal(row(limits, claude.id).state, "ok");
});

test("at most two reads run at once, and a refresh during a round joins it", async (t) => {
  const f = await fixture(t);
  const ids = Array.from({ length: 5 }, (_, index) => f.account(`Work ${index}`).id);
  for (const id of ids) await f.cli.plan(id, { usage: usage(10), delay: 150 });
  const limits = f.service();
  const pushed = [];
  const stop = limits.onChange(() => pushed.push(limits.view().refreshing));
  const round = limits.refresh();
  assert.equal(limits.view().refreshing, true);
  await f.cli.started(ids[0]);
  await Promise.all([round, limits.refresh()]);
  let running = 0,
    most = 0;
  for (const { event } of await f.cli.runs()) {
    running += event === "start" ? 1 : -1;
    most = Math.max(most, running);
  }
  assert.equal(most, 2);
  assert.equal((await limitRuns(f.cli)).length, ids.length);
  // Start, each of the seven accounts (the two local ones too), end.
  assert.deepEqual(pushed, [...Array(8).fill(true), false]);
  stop();
  await limits.refresh();
  assert.equal(pushed.length, 9);
});

test("a failed read and an answer without limits keep the last ones", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  const never = f.account("Never").id;
  await f.cli.plan(id, { usage: usage(40) });
  await f.cli.plan(never, { fail: true });
  const limits = f.service();
  await limits.refresh();
  assert.deepEqual(row(limits, never), {
    id: never,
    name: "Never",
    tool: "claude",
    state: "stale",
    checkedAt: null,
    limits: [],
  });
  f.clock.now += 15 * MINUTE;
  await f.cli.plan(id, { fail: true });
  await limits.refresh();
  const stale = row(limits, id);
  assert.equal(stale.state, "stale");
  assert.equal(stale.checkedAt, NOON);
  assert.equal(stale.limits[0].usedPercent, 40);
  // An unknown sign-in state is a failed read too.
  limits.authStatus.login = async () => ({ state: "unknown", plan: false });
  await limits.refresh();
  assert.equal(row(limits, id).state, "stale");
  delete limits.authStatus.login;
  // An answer in other words, then the one Claude Code gives offline.
  for (const [answer, expected] of [
    ["Something new", "unreadable"],
    [SUBSCRIPTION, "stale"],
  ]) {
    await f.cli.plan(id, { usage: answer });
    await limits.refresh();
    const kept = row(limits, id);
    assert.deepEqual([kept.state, kept.checkedAt], [expected, NOON]);
    assert.equal(kept.limits[0].usedPercent, 40);
  }
  f.clock.now = RESET;
  assert.deepEqual(row(limits, id).limits, []);
});

test("a login without a plan is neither asked nor shown and drops its readings", async (t) => {
  const f = await fixture(t);
  const claude = f.account("Work").id;
  const codex = f.account("Code", "codex").id;
  const plans = {
    [claude]: { usage: usage(40) },
    [codex]: {
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: RESET / 1000 },
    },
  };
  const logins = { [claude]: "api_key", [codex]: "an API key - fixture-secret" };
  const limits = f.service();
  const round = async (change) => {
    for (const id of [claude, codex])
      await f.cli.plan(id, { ...plans[id], ...change(id) });
    limits.authStatus.forget();
    await limits.refresh();
  };
  await round(() => ({}));
  assert.equal(Object.keys((await f.readHistory()).accounts).length, 2);
  await round((id) => ({ login: logins[id] }));
  const shown = () => limits.view().accounts.filter(({ id }) => plans[id]);
  assert.deepEqual(shown(), []);
  assert.deepEqual((await f.readHistory()).accounts, {});
  assert.equal((await limitRuns(f.cli)).length, 2);
  // The sign-in state says no more than before.
  for (const id of [claude, codex]) {
    const status = await limits.authStatus.get(id);
    assert.deepEqual(Object.keys(status).sort(), ["checkedAt", "state"]);
    assert.equal(status.state, "authenticated");
  }
  // A failed sign-in check does not bring the accounts back, a plan login does.
  const { login } = limits.authStatus;
  limits.authStatus.login = async () => ({ state: "unknown", plan: false });
  await limits.refresh();
  assert.deepEqual(shown(), []);
  limits.authStatus.login = login;
  await round(() => ({}));
  assert.deepEqual(
    shown().map(({ state }) => state),
    ["ok", "ok"],
  );
});

test("an account whose question took a model turn is asked again only with another CLI", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  const other = f.account("Other").id;
  await f.cli.plan(id, { usage: usage(40) });
  await f.cli.plan(other, { usage: usage(10) });
  let version = "2.1.340";
  const versions = { read: async () => version };
  const limits = f.service({ versions });
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  await limits.refresh();
  await f.cli.plan(id, { usage: usage(50), turns: 1 });
  const asked = async () =>
    (await limitRuns(f.cli)).filter((run) => run.id === id).length;
  for (const round of [1, 2, 3]) {
    // Neither a manual refresh nor a new sign-in asks again.
    if (round === 3) limits.forget(id);
    await limits.refresh();
    assert.equal(await asked(), 2);
    assert.equal(row(limits, id).state, "stale");
    assert.equal(row(limits, id).limits[0]?.usedPercent, round === 3 ? undefined : 40);
  }
  // Unknown is not another version.
  version = null;
  await limits.refresh();
  assert.equal(await asked(), 2);
  assert.equal(row(limits, other).state, "ok");
  assert.equal(logged.length, 1);
  assert.match(logged[0], /plan limits/);
  for (const secret of [...PRIVATE, id, "Work"]) assert.ok(!logged[0].includes(secret));
  await f.cli.plan(id, { usage: usage(60) });
  version = "2.1.358";
  await limits.refresh();
  assert.equal(row(limits, id).limits[0].usedPercent, 60);
  // Another path counts as well, and so does a restart.
  await f.cli.plan(id, { usage: usage(60), turns: 1 });
  await limits.refresh();
  assert.equal(await asked(), 4);
  const moved = path.join(path.dirname(f.cli.tools()[0].path), "moved", "claude");
  await fs.mkdir(path.dirname(moved));
  await fs.symlink(f.cli.tools()[0].path, moved);
  const { tools } = limits;
  limits.tools = () =>
    tools().map((tool) => (tool.id === "claude" ? { ...tool, path: moved } : tool));
  await limits.refresh();
  assert.equal(await asked(), 5);
  await f.service({ versions }).refresh();
  assert.equal(await asked(), 6);
});

test("a window past its reset leaves the view", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, {
    usage: `${usage(40)}\nCurrent session: 7% used`,
  });
  const limits = f.service();
  await limits.refresh();
  const shown = () => row(limits, id).limits.map((limit) => limit.id);
  assert.deepEqual(shown(), ["week", "session"]);
  // A session limit without a reset time is gone once its five hours have passed.
  f.clock.now = NOON + 5 * HOUR;
  assert.deepEqual(shown(), ["week"]);
  f.clock.now = RESET;
  assert.deepEqual(shown(), []);
});

test("the readings of a window give its forecast, also after a restart", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  let limits = f.service();
  for (const percent of [60, 70, 80]) {
    await f.cli.plan(id, { usage: usage(percent) });
    await limits.refresh();
    f.clock.now += 5 * HOUR;
  }
  const at = NOON + 20 * HOUR;
  assert.deepEqual(row(limits, id).limits[0].forecast, { state: "runsOut", at });
  await limits.close();
  limits = f.service();
  // Not asked since the restart: the last good read, named with its time.
  const before = row(limits, id);
  assert.equal(before.state, "pending");
  assert.equal(before.checkedAt, NOON + 10 * HOUR);
  assert.deepEqual(before.limits[0].forecast, { state: "runsOut", at });
  await f.cli.plan(id, { fail: true });
  await limits.refresh();
  assert.equal(row(limits, id).state, "stale");
  assert.equal(row(limits, id).limits[0].usedPercent, 80);
});

test("the history keeps eight days and 800 readings per limit", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { usage: usage(40) });
  const reading = (at) => ({ at, usedPercent: 1, resetsAt: RESET });
  const write = async (readings) =>
    fs.writeFile(
      f.history,
      JSON.stringify({
        version: 1,
        accounts: { [id]: { checkedAt: NOON - HOUR, limits: [week(1)], readings } },
      }),
    );
  await fs.mkdir(path.dirname(f.history), { recursive: true });
  await write({
    week: [reading(NOON - 192 * HOUR - 1), reading(NOON - 192 * HOUR)],
    gone: [reading(NOON - 193 * HOUR)],
  });
  await f.service().refresh();
  const { readings } = (await f.readHistory()).accounts[id];
  assert.deepEqual(Object.keys(readings), ["week"]);
  assert.deepEqual(
    readings.week.map(({ at }) => at),
    [NOON - 192 * HOUR, NOON],
  );
  await write({
    week: Array.from({ length: 900 }, (_, index) => reading(NOON - 900 + index)),
  });
  await f.service().refresh();
  const kept = (await f.readHistory()).accounts[id].readings.week;
  assert.equal(kept.length, 800);
  assert.equal(kept.at(-1).at, NOON);
  assert.equal((await fs.stat(f.history)).mode & 0o777, 0o600);
});

test("the history forgets after eight days without a good read", async (t) => {
  const f = await fixture(t);
  const failing = f.account("Failing").id;
  const uninstalled = f.account("Code", "codex").id;
  await f.cli.plan(failing, { usage: usage(40) });
  await f.cli.plan(uninstalled, {
    primary: { usedPercent: 12, windowDurationMins: null, resetsAt: null },
  });
  const limits = f.service();
  await limits.refresh();
  assert.equal(Object.keys((await f.readHistory()).accounts).length, 2);
  await f.cli.plan(failing, { fail: true });
  limits.tools = () => f.cli.tools().filter(({ id }) => id === "claude");
  f.clock.now = NOON + 192 * HOUR;
  await limits.refresh();
  assert.equal(Object.keys((await f.readHistory()).accounts).length, 2);
  // A start after the eight days reads nothing old either.
  const old = await fs.readFile(f.history, "utf8");
  f.clock.now += 1;
  await limits.refresh();
  assert.deepEqual((await f.readHistory()).accounts, {});
  assert.equal(row(limits, failing).state, "stale");
  assert.equal(row(limits, failing).checkedAt, null);
  await fs.writeFile(f.history, old);
  const later = f.service();
  assert.deepEqual(row(later, uninstalled), {
    id: uninstalled,
    name: "Code",
    tool: "codex",
    state: "pending",
    checkedAt: null,
    limits: [],
  });
});

test("the CLI runs in an empty private folder with the account's environment", async (t) => {
  const f = await fixture(t);
  const claude = f.account("Work");
  const codex = f.account("Code", "codex");
  await f.cli.plan(claude.id, { usage: usage(40) });
  await f.cli.plan(codex.id, { primary: null });
  const limits = f.service();
  await limits.refresh();
  // What a CLI left behind is gone in the next round.
  const { cwd } = await f.cli.started(claude.id);
  await fs.writeFile(path.join(cwd, "leftover"), "x");
  await limits.refresh();
  const runs = await limitRuns(f.cli);
  assert.equal(runs.length, 4);
  for (const run of runs) {
    assert.ok(run.cwd.startsWith(f.dataDir + path.sep));
    assert.deepEqual(run.files, []);
  }
  assert.equal((await fs.stat(cwd)).mode & 0o777, 0o700);
  // The fake derives the id from the profile folder in its environment.
  assert.deepEqual(new Set(runs.map(({ id }) => id)), new Set([claude.id, codex.id]));
  assert.ok(
    runs
      .find(({ id }) => id === codex.id)
      .args.includes('cli_auth_credentials_store="file"'),
  );
});

test("the view, the history and a backup hold nothing private", async (t) => {
  const f = await fixture(t);
  const claude = f.account("Work");
  const codex = f.account("Code", "codex");
  await f.cli.plan(claude.id, { usage: usage(40) });
  await f.cli.plan(codex.id, {
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: RESET / 1000 },
  });
  const limits = f.service();
  const logged = [];
  for (const method of ["log", "warn", "error"])
    t.mock.method(console, method, (...args) => logged.push(args.join(" ")));
  await limits.refresh();
  await f.cli.plan(claude.id, { fail: true });
  await limits.refresh();
  const text = [JSON.stringify(limits.view()), await fs.readFile(f.history, "utf8")];
  for (const secret of PRIVATE)
    for (const value of [...text, ...logged])
      assert.ok(!value.includes(secret), `${secret} in ${value}`);
  const { files, credentials } = capture({
    dataDir: f.dataDir,
    includeHistory: true,
    withCredentials: true,
  });
  const members = [...files, ...credentials].map((member) => member.path);
  assert.ok(members.includes("accounts.json"));
  assert.deepEqual(
    members.filter((name) => name.includes("plan-limits")),
    [],
  );
});

test("two profiles with the same answer both appear", async (t) => {
  const f = await fixture(t);
  const ids = [f.account("One").id, f.account("Two").id];
  for (const id of ids) await f.cli.plan(id, { usage: usage(33) });
  const limits = f.service();
  await limits.refresh();
  for (const id of ids) assert.equal(row(limits, id).limits[0].usedPercent, 33);
});

test("an account removed during its read leaves no row and no history", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { usage: usage(40) });
  const limits = f.service();
  await limits.refresh();
  assert.ok((await f.readHistory()).accounts[id]);
  for (const told of [true, false]) {
    const removed = f.account("Removed").id;
    await f.cli.plan(removed, { usage: usage(40), delay: 300 });
    const round = limits.refresh();
    await f.cli.started(removed);
    f.accounts.remove(removed);
    // Also when nobody told the service.
    if (told) limits.forget(removed);
    await round;
    assert.equal(row(limits, removed), undefined);
    assert.deepEqual(Object.keys((await f.readHistory()).accounts), [id]);
  }
  limits.forget(id);
  assert.equal(row(limits, id).state, "pending");
  assert.deepEqual((await f.readHistory()).accounts, {});
});

test("an account written during its read is read again in the same round", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { hang: true });
  const limits = f.service();
  limits.start();
  const round = limits.refresh();
  const first = await f.cli.started(id);
  await f.cli.plan(id, { usage: usage(20) });
  limits.reread(id);
  await round;
  assert.throws(() => process.kill(first.pid, 0), { code: "ESRCH" });
  assert.equal(row(limits, id).limits[0].usedPercent, 20);
  // Outside a round only that account is asked, and the sampling timer stays.
  const before = f.held.delays();
  limits.reread(id);
  assert.equal(limits.view().refreshing, true);
  await f.cli.started(id, 3);
  await limits.refresh();
  assert.equal(before.length, 1);
  assert.equal(f.held.delays().length, 1);
});

test("an account in exclusive use is not read, and is read afterwards", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { hang: true, storesLogin: true });
  const limits = f.service();
  const stored = path.join(f.accounts.profile(id), "claude", "refreshed-login");
  const round = limits.refresh();
  const { pid } = await f.cli.started(id);
  const refused = limits.exclusive(id, async () => {
    // The CLI is gone, with what it still had to store.
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await fs.access(stored);
    await f.cli.plan(id, { usage: usage(30) });
    await limits.refresh();
    assert.equal((await limitRuns(f.cli)).length, 1);
    throw new Error("refused");
  });
  await assert.rejects(refused, /refused/);
  await round;
  await limits.refresh();
  assert.equal(row(limits, id).limits[0].usedPercent, 30);
  // Nothing was missed: no read follows.
  const runs = (await limitRuns(f.cli)).length;
  assert.equal(await limits.exclusive(id, () => "done"), "done");
  assert.equal(limits.view().refreshing, false);
  assert.equal((await limitRuns(f.cli)).length, runs);
});

test("exclusive use waits only briefly for a sign-in probe that ignores SIGTERM", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { statusHangs: true });
  const limits = f.service({ probeTimeout: 2000 });
  const round = limits.refresh();
  const { pid } = await f.cli.started(id, 1, "status");
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  });
  const operation = limits.exclusive(id, () => {
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    return "done";
  });
  const late = new Promise((resolve) => setTimeout(resolve, 8000, "late").unref());
  assert.equal(await Promise.race([operation, late]), "done");
  await round;
});

test("an account with an open sign-in session is not read", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  const other = f.account("Other").id;
  for (const account of [id, other]) await f.cli.plan(account, { usage: usage(40) });
  let open = true;
  const limits = f.service({ signingIn: async (account) => open && account === id });
  await limits.refresh();
  assert.equal(row(limits, id).state, "pending");
  assert.equal(row(limits, other).state, "ok");
  open = false;
  await limits.refresh();
  assert.equal(row(limits, id).state, "ok");
});

test("a round survives a failing tool detection", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { usage: usage(40) });
  const limits = f.service();
  const { tools } = limits;
  const list = f.accounts.list;
  limits.start();
  const broken = () => {
    throw new Error("broken");
  };
  limits.tools = broken;
  await limits.refresh();
  assert.deepEqual(f.held.delays(), [15 * MINUTE]);
  limits.tools = tools;
  assert.equal(row(limits, id).state, "stale");
  assert.equal(limits.view().refreshing, false);
  f.accounts.list = broken;
  t.mock.method(console, "error", () => {});
  await limits.refresh();
  assert.deepEqual(f.held.delays(), [15 * MINUTE]);
  f.accounts.list = list;
  await limits.refresh();
  assert.equal(row(limits, id).state, "ok");
});

test("the next expiry follows the rule of the view", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { usage: `${usage(40)}\nCurrent session: 7% used` });
  const limits = f.service();
  assert.equal(limits.nextExpiryIn(), null);
  await limits.refresh();
  // The session limit has no reset time: it goes with its five hours.
  assert.equal(limits.nextExpiryIn(), 5 * HOUR);
  f.clock.now += 5 * HOUR;
  assert.equal(limits.nextExpiryIn(), RESET - f.clock.now);
  f.clock.now = RESET;
  assert.equal(limits.nextExpiryIn(), null);
});

test("a corrupt history starts empty and is replaced by the next round", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { usage: usage(40) });
  await fs.mkdir(path.dirname(f.history), { recursive: true });
  const broken = { [id]: { checkedAt: "x", limits: [null, {}], readings: { week: 5 } } };
  for (const content of [
    "{ not json",
    "null",
    JSON.stringify({ version: 2, accounts: {} }),
    JSON.stringify({ version: 1, accounts: [] }),
    JSON.stringify({ version: 1, accounts: { [id]: null } }),
    JSON.stringify({ version: 1, accounts: broken }),
  ]) {
    await fs.writeFile(f.history, content);
    const limits = f.service();
    assert.deepEqual(row(limits, id).limits, [], content);
    await limits.refresh();
    const stored = await f.readHistory();
    assert.equal(stored.version, 1);
    assert.equal(stored.accounts[id].readings.week.length, 1);
  }
});

test("the first round runs after a minute, the next 15 minutes after its end", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  await f.cli.plan(id, { usage: usage(40) });
  const limits = f.service();
  assert.deepEqual(f.held.delays(), []);
  limits.start();
  limits.start();
  assert.deepEqual(f.held.delays(), [MINUTE]);
  f.held.fire();
  assert.deepEqual(f.held.delays(), []);
  await limits.refresh();
  assert.deepEqual(f.held.delays(), [15 * MINUTE]);
  // The computer slept: the timer fires eight hours late.
  f.clock.now += 8 * HOUR;
  f.held.fire();
  await limits.refresh();
  assert.equal((await limitRuns(f.cli)).length, 2);
  assert.deepEqual(f.held.delays(), [15 * MINUTE]);
  // A manual refresh moves the next round, it adds none.
  await limits.refresh();
  assert.deepEqual(f.held.delays(), [15 * MINUTE]);
});

test("close ends a running CLI and starts no further round", async (t) => {
  const f = await fixture(t);
  const { id } = f.account("Work");
  const other = f.account("Other").id;
  const waiting = f.account("Waiting").id;
  for (const account of [id, other, waiting]) await f.cli.plan(account, { hang: true });
  const limits = f.service();
  limits.start();
  f.held.fire();
  const runs = [await f.cli.started(id), await f.cli.started(other)];
  await limits.close();
  for (const { pid } of runs)
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.deepEqual(f.held.delays(), []);
  await limits.refresh();
  limits.start();
  limits.reread(id);
  assert.deepEqual(f.held.delays(), []);
  assert.equal((await limitRuns(f.cli)).length, 2);
});

test("switched off, nothing is ever asked", async (t) => {
  const { f, cli } = await application(t);
  const { id } = f.application.accounts.create({ name: "Work", tool: "claude" });
  await cli.plan(id, { usage: usage(40) });
  assert.equal(
    (await f.request("/api/accounts/limits/refresh", { method: "POST" })).status,
    202,
  );
  await f.application.planLimits.refresh();
  assert.deepEqual(await cli.runs(), []);
});

test("the topic pushes changes and a passed reset", async (t) => {
  const clock = manualTimers();
  const hub = new LiveHub({ timers: clock.timers });
  t.after(() => hub.close());
  let listener = null;
  let used = 1;
  const planLimits = {
    view: () => ({
      refreshing: false,
      accounts: [
        {
          id: "work",
          limits: clock.now() < 5000 ? [{ usedPercent: used, resetsAt: null }] : [],
        },
      ],
    }),
    nextExpiryIn: () => (clock.now() < 5000 ? 5000 - clock.now() : null),
    onChange(callback) {
      listener = callback;
      return () => (listener = null);
    },
  };
  hub.define(accountLimitsTopic({ planLimits }, { timers: clock.timers }));
  const frames = [];
  const subscribe = (principal, sink) =>
    hub.subscribe(principal, "accounts.limits", undefined, (frame) => sink.push(frame));
  const denied = [];
  subscribe({ role: "user" }, denied);
  assert.equal(denied[0].code, "unknown-topic");
  const stop = subscribe({ role: "owner" }, frames);
  await clock.advance(0);
  assert.equal(frames[0].data.accounts[0].limits[0].usedPercent, 1);
  used = 2;
  listener();
  await clock.advance(1000);
  assert.equal(frames.at(-1).data.accounts[0].limits[0].usedPercent, 2);
  // Nothing signals an expiry: the topic reads again when the next one passes.
  await clock.advance(5000);
  assert.deepEqual(frames.at(-1).data.accounts[0].limits, []);
  stop();
  assert.equal(listener, null);
  assert.equal(clock.pending(), 0);
});

test("the routes, the topic, account writes and finished sign-ins", async (t) => {
  const clock = { now: NOON };
  const held = heldTimers();
  const { f, cli } = await application(t, {
    planLimits: { now: () => clock.now, timers: held.timers },
  });
  assert.deepEqual(held.delays(), [MINUTE]);
  const live = openLive(f);
  t.after(() => live.ws.close());
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic: "accounts.limits" });
  await live.next((frame) => frame.topic === "accounts.limits");
  const pushed = (predicate) =>
    live.next(
      (frame) =>
        frame.topic === "accounts.limits" &&
        frame.data &&
        !frame.data.refreshing &&
        predicate(frame.data.accounts),
      10000,
    );
  // A new account is read at once.
  const created = await f.request("/api/accounts", {
    method: "POST",
    body: { name: "Work", tool: "claude" },
  });
  const { id } = await created.json();
  const mine = (accounts) => accounts.find((account) => account.id === id);
  await pushed((accounts) => mine(accounts)?.state === "signedOut");
  // Signed in through a login session that has ended.
  const login = { id: "login-1", accountId: id, purpose: "login", status: "running" };
  const sessions = (list) => {
    for (const listener of [...f.application.operationsEvents.sessionListeners])
      listener(list);
  };
  await cli.plan(id, { usage: usage(40) });
  sessions([login]);
  sessions([{ ...login, status: "exited" }]);
  await pushed((accounts) => mine(accounts)?.limits[0]?.usedPercent === 40);
  // The owner asks again.
  await cli.plan(id, { usage: usage(41) });
  const refresh = await f.request("/api/accounts/limits/refresh", { method: "POST" });
  assert.equal(refresh.status, 202);
  await pushed((accounts) => mine(accounts)?.limits[0]?.usedPercent === 41);
  const response = await f.request("/api/accounts/limits");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), f.application.planLimits.view());
  // A new name is pushed; the readings stay and no CLI runs.
  const other = f.application.accounts.create({ name: "Other", tool: "claude" }).id;
  await f.application.planLimits.refresh();
  const count = async () => (await limitRuns(cli)).length;
  const runs = await count();
  await cli.plan(id, { usage: usage(42) });
  const readings = async () => {
    const file = path.join(f.dataDir, "plan-limits", "history.json");
    return JSON.parse(await fs.readFile(file, "utf8")).accounts[id]?.readings.week.length;
  };
  const kept = await readings();
  assert.ok(kept >= 2);
  const patch = (body) =>
    f.request(`/api/accounts/${id}`, {
      method: "PATCH",
      body: { name: "Renamed", ...body },
    });
  assert.equal((await patch({})).status, 200);
  const renamed = await pushed((accounts) => mine(accounts)?.name === "Renamed");
  assert.equal(mine(renamed.data.accounts).limits[0].usedPercent, 41);
  assert.equal(await readings(), kept);
  assert.equal(await count(), runs);
  // A stored key ends the account's plan; without it the account starts anew.
  assert.equal((await patch({ apiKey: "fixture-key" })).status, 200);
  await pushed((accounts) => !mine(accounts));
  assert.equal(await readings(), undefined);
  assert.equal((await patch({ removeApiKey: true })).status, 200);
  await pushed((accounts) => mine(accounts)?.limits[0]?.usedPercent === 42);
  assert.equal(await readings(), 1);
  // Only the changed account was read, not the other one.
  await cli.plan(other, { usage: usage(1) });
  assert.equal(await count(), runs + 1);
  await f.request(`/api/accounts/${id}`, { method: "DELETE" });
  await pushed((accounts) => !mine(accounts));
  // Restricted users reach neither route nor topic; both answer like unknown ones.
  const { cookie } = await signedInUser(f);
  for (const [endpoint, method] of [
    ["/api/accounts/limits", "GET"],
    ["/api/accounts/limits/refresh", "POST"],
  ])
    assert.equal(
      (await f.request(endpoint, { method, headers: { cookie } })).status,
      404,
      endpoint,
    );
  const user = openLive(f, cookie);
  t.after(() => user.ws.close());
  await user.next((frame) => frame.type === "hello");
  user.send({ op: "sub", topic: "accounts.limits" });
  const refused = await user.next((frame) => frame.topic === "accounts.limits");
  assert.equal(refused.code, "unknown-topic");
});

test("a deletion, a key change and a sign-in wait for the running read", async (t) => {
  const held = heldTimers();
  const { f, cli } = await application(t, {
    planLimits: { now: () => NOON, timers: held.timers },
  });
  const { accounts, planLimits } = f.application;
  const reading = async (name, tool) => {
    const { id } = accounts.create({ name, tool });
    await cli.plan(id, { hang: true, storesLogin: true });
    f.application.accountAuthStatus.forget(id);
    void planLimits.refresh();
    const { pid } = await cli.started(id);
    return { id, pid, stored: path.join(accounts.profile(id), tool, "refreshed-login") };
  };
  const ended = (pid) => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const deleted = await reading("Deleted", "claude");
  const profile = accounts.profile(deleted.id);
  assert.equal(
    (await f.request(`/api/accounts/${deleted.id}`, { method: "DELETE" })).status,
    204,
  );
  ended(deleted.pid);
  await assert.rejects(fs.access(profile), { code: "ENOENT" });
  // The CLI has stored its login before the key is written, not after.
  const changed = await reading("Changed", "codex");
  const update = accounts.update.bind(accounts);
  let before = null;
  accounts.update = (...args) => {
    ended(changed.pid);
    before = accounts.get(changed.id).hasSecret;
    return update(...args);
  };
  const key = await f.request(`/api/accounts/${changed.id}`, {
    method: "PATCH",
    body: { name: "Changed", apiKey: "fixture-key" },
  });
  assert.equal(key.status, 200);
  assert.equal(before, false);
  // A refused deletion leaves an account that is read as usual.
  const kept = await reading("Kept", "claude");
  await cli.plan(kept.id, { usage: usage(5) });
  const remove = accounts.remove;
  accounts.remove = () => {
    throw Object.assign(new Error("refused"), { status: 409 });
  };
  const refused = await f.request(`/api/accounts/${kept.id}`, { method: "DELETE" });
  accounts.remove = remove;
  assert.equal(refused.status, 409);
  await planLimits.refresh();
  assert.equal(row(planLimits, kept.id).limits[0].usedPercent, 5);
  // A sign-in session holds the account alone until it ends.
  const login = await reading("Login", "codex");
  await cli.plan(login.id, { signedIn: false });
  const session = await f.request(`/api/accounts/${login.id}/login`, { method: "POST" });
  assert.equal(session.status, 201);
  ended(login.pid);
  const runs = async () => (await limitRuns(cli)).filter(({ id }) => id === login.id);
  f.application.accountAuthStatus.login = async () => ({
    state: "authenticated",
    plan: true,
  });
  await planLimits.refresh();
  assert.equal((await runs()).length, 1);
  delete f.application.accountAuthStatus.login;
  f.application.accountAuthStatus.forget();
  // The operations poll sees the session open, then ended.
  await f.application.operationsEvents.poll();
  await cli.plan(login.id, {
    primary: { usedPercent: 9, windowDurationMins: 300, resetsAt: RESET / 1000 },
  });
  await cli.started(login.id, 2);
  await planLimits.refresh();
  assert.equal(row(planLimits, login.id).limits[0].usedPercent, 9);
});
