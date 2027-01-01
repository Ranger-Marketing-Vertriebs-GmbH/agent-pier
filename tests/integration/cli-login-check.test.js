// test-runner-timeout-ms: 300000
// The login check with a stand-in Claude Code from a local npm registry, through a real
// temporary AgentPier: what each kind of run gives, what a CLI gets to see of the
// person's environment, and that nothing but the login is left behind.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { runLoginCheck } from "../../scripts/cli-canary/login-check.mjs";
import { openFolder, places } from "../../scripts/cli-canary/login-folder.mjs";
import { CHECKS } from "../../scripts/cli-canary/login-verdict.mjs";
import { tmuxSocketPath } from "../../server/features/sessions/tmux-naming.js";
import { markedProcesses } from "../../scripts/test-process-sweep.mjs";
import { npmRegistryFixture } from "../helpers/npm-registry-fixture.js";

const BASIC = ["limits", "models", "answer", "reload"];
const quick = { probe: async () => true, pollMs: 100, againMs: 0, quietMs: 500 };
const npmPackage = "agentpier-login-stand-in";
const version = "99.0.1";
const commit = "a".repeat(40);
const checkout = path.resolve(import.meta.dirname, "../..");
const secret = JSON.stringify({ claudeAiOauth: { accessToken: "stored-token" } });
// What a person's shell may hold that signs a CLI in or names its folders.
const owner = {
  ANTHROPIC_API_KEY: "owner-key",
  ANTHROPIC_AUTH_TOKEN: "owner-key",
  CLAUDE_CODE_OAUTH_TOKEN: "owner-key",
  OPENAI_API_KEY: "owner-key",
  CLAUDE_CONFIG_DIR: "/owner/.claude",
  CODEX_HOME: "/owner/.codex",
  AGENTPIER_DATA_DIR: "/owner/agentpier",
  SSH_AUTH_SOCK: "/owner/agent.sock",
  HOME: "/owner",
};

async function world(t, { signedIn = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "login-check-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const spy = path.join(root, "spy.jsonl");
  const mode = path.join(root, "mode");
  fs.writeFileSync(spy, "");
  fs.writeFileSync(mode, "");
  const program = fs
    .readFileSync(path.join(checkout, "tests/helpers/fake-claude-login.mjs"), "utf8")
    .replace("@SPY@", spy)
    .replace("@MODE@", mode)
    .replace("@VERSION@", version);
  const registry = await npmRegistryFixture(t, [
    {
      name: npmPackage,
      version,
      type: "module",
      bin: { claude: "claude.js" },
      files: { "claude.js": program },
    },
  ]);
  const folder = openFolder(path.join(root, "check"), { checkout });
  const place = places(folder, "claude");
  if (signedIn) {
    fs.mkdirSync(place.config, { recursive: true });
    fs.writeFileSync(place.login, secret, { mode: 0o600 });
    const account = { oauthAccount: { emailAddress: "owner@example.invalid" } };
    const history = { projects: { "/private/project": {} } };
    fs.writeFileSync(
      path.join(place.config, ".claude.json"),
      JSON.stringify({ ...account, ...history }),
    );
  }
  const said = [];
  return {
    root,
    place,
    said,
    setMode: (value) => fs.writeFileSync(mode, value),
    started: () =>
      fs.readFileSync(spy, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse),
    run: (options = {}) =>
      runLoginCheck({
        mode: "check",
        cli: "claude",
        version,
        folder,
        npmPackage,
        registry: registry.url,
        commit,
        env: { ...owner, PATH: process.env.PATH },
        say: (text) => said.push(text),
        ...options,
        // What the stand-in can do; the other checks are in cli-login-check.test.js.
        only: options.only === undefined ? BASIC : options.only,
        steps: { ...quick, ...options.steps },
      }),
    result: () => JSON.parse(fs.readFileSync(place.result, "utf8")),
    states: () =>
      Object.fromEntries(
        JSON.parse(fs.readFileSync(place.result, "utf8")).checks.map((entry) => [
          entry.check,
          entry.status,
        ]),
      ),
  };
}

/** Every file below `folder`, relative to it. */
const filesIn = (folder) =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .sort();

/** Nothing of the run is left but the login, its account record, the result and the log. */
function assertClean({ place, started }) {
  assert.deepEqual(filesIn(place.root), [
    "data/profiles/login-check-claude/claude/.claude.json",
    "data/profiles/login-check-claude/claude/.credentials.json",
  ]);
  const record = JSON.parse(
    fs.readFileSync(path.join(place.config, ".claude.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(record).sort(), [
    "hasCompletedOnboarding",
    "oauthAccount",
    "theme",
  ]);
  assert.equal(fs.existsSync(place.lock), false);
  const homes = new Set(started().map(({ env }) => env.HOME.split("/", 3).join("/")));
  for (const work of homes) {
    assert.match(work, /^\/tmp\/apl-/);
    assert.equal(fs.existsSync(work), false, work);
    assert.deepEqual(markedProcesses([work]), []);
  }
  assert.equal(fs.existsSync(path.dirname(tmuxSocketPath(place.data))), false);
  const hash = createHash("sha256").update(place.data).digest("hex").slice(0, 20);
  assert.deepEqual(
    fs.readdirSync("/tmp").filter((name) => name.endsWith(hash)),
    [],
  );
}

test("a signed-in release passes the chosen checks and leaves only the login", async (t) => {
  const check = await world(t);
  const code = await check.run();
  assert.equal(code, 0, fs.readFileSync(check.place.log, "utf8"));
  const result = check.result();
  assert.equal(result.status, "passed");
  assert.equal(result.version, version);
  const { "limit-notice": notice, ...states } = check.states();
  assert.equal(notice, "not-met");
  for (const [name, state] of Object.entries(states))
    assert.equal(
      state,
      ["sign-in", "session", ...BASIC].includes(name) ? "passed" : "not-selected",
      name,
    );
  assertClean(check);
  assert.equal(fs.readFileSync(check.place.login, "utf8"), secret);

  // Isolation: no process got anything of the person's environment.
  const runs = check.started();
  assert.ok(runs.length > 5);
  for (const { env, keychain } of runs) {
    assert.doesNotMatch(JSON.stringify(env), /owner-key|\/owner/);
    assert.equal(env.CLAUDE_CONFIG_DIR ?? check.place.config, check.place.config);
    assert.ok(env.PATH.split(":").some((entry) => entry.endsWith("/tools")));
    if (process.platform === "darwin") assert.equal(keychain, 44);
  }

  // Redaction: the log alone holds what the CLI said, and only its owner may read it.
  const seen = `${check.said.join("\n")}${fs.readFileSync(check.place.result, "utf8")}`;
  assert.doesNotMatch(seen, /@|harbor|token|code word|\/tmp\/apl-/);
  assert.match(seen, /may hold private data/);
  assert.match(fs.readFileSync(check.place.log, "utf8"), /Models: .*Haiku/);
  assert.equal(fs.statSync(check.place.log).mode & 0o777, 0o600);
  assert.equal(fs.statSync(check.place.result).mode & 0o777, 0o600);

  // A part of the checks says nothing about the whole release; all of them do.
  assert.equal(JSON.parse(fs.readFileSync(check.place.state)).passed.claude, undefined);
  const latest = { version: undefined, latest: async () => version };
  const all = async ({ checks, only }) => {
    assert.equal(only, null);
    for (const name of Object.keys(CHECKS)) checks[name] = "passed";
    return null;
  };
  assert.equal(await check.run({ only: null, runChecks: all }), 0);
  const before = check.started().length;
  assert.equal(await check.run({ ifNew: true, ...latest }), 0);
  assert.equal(check.started().length, before);
  assert.match(check.said.at(-1), /already passed/);
});

test("a release that loses the conversation is a finding", async (t) => {
  const check = await world(t);
  check.setMode("forgetful");
  assert.equal(await check.run({ steps: { answerMs: 3000 } }), 1);
  const states = check.states();
  assert.equal(states.answer, "passed");
  assert.equal(states.reload, "failed");
  assert.equal(check.result().reason, null);
  assertClean(check);
  assert.equal(JSON.parse(fs.readFileSync(check.place.state)).passed.claude, undefined);
});

test("a model list that is gone does not fail the checks after it", async (t) => {
  const check = await world(t);
  check.setMode("no-picker");
  assert.equal(await check.run(), 1);
  const states = check.states();
  assert.equal(states.models, "failed");
  assert.equal(states.answer, "passed");
  assert.equal(states.reload, "passed");
});

for (const [mode, reason] of [
  ["signed-out", "login-expired"],
  ["console", "no-plan"],
  ["used-up", "plan-limit"],
])
  test(`${reason} makes a run that could not check, without a message sent`, async (t) => {
    const check = await world(t);
    check.setMode(mode);
    assert.equal(await check.run(), 2);
    assert.equal(check.result().status, "error");
    assert.equal(check.result().reason, reason);
    assert.ok(!check.started().some(({ args }) => args.includes("--session-id")));
    assertClean(check);
  });

test("without a login nothing is installed, and a release npm lacks is no finding", async (t) => {
  const check = await world(t, { signedIn: false });
  assert.equal(await check.run(), 2);
  assert.equal(check.result().reason, "not-signed-in");
  assert.match(check.said.join("\n"), /--login claude/);
  assert.equal(check.started().length, 0);

  const other = await world(t);
  assert.equal(await other.run({ version: "99.9.9" }), 2);
  assert.equal(other.result().reason, "install");
  assert.equal(await other.run({ version: undefined, latest: async () => null }), 2);
  assert.equal(other.result().reason, "no-network");
  assert.equal(await other.run({ registry: "http://127.0.0.1:9" }), 2);
  assert.equal(other.result().reason, "no-network");
  assertClean(other);
});

test("a stopped run cleans up and keeps the login", async (t) => {
  const check = await world(t);
  check.setMode("silent");
  const stopped = new AbortController();
  const running = check.run({ signal: stopped.signal });
  while (!check.started().some(({ args }) => args.includes("--session-id")))
    await delay(100);
  await delay(1000);
  stopped.abort();
  assert.equal(await running, 2);
  assert.equal(check.result().reason, "stopped");
  assertClean(check);
  assert.equal(fs.readFileSync(check.place.login, "utf8"), secret);
});

test("one run at a time, and the next one cleans up after a killed one", async (t) => {
  const check = await world(t);
  fs.writeFileSync(check.place.lock, JSON.stringify({ pid: process.pid }));
  assert.equal(await check.run(), 2);
  assert.match(check.said.join("\n"), /Another login check/);
  assert.equal(fs.existsSync(check.place.lock), true);

  const gone = spawn(process.execPath, ["-e", ""]);
  await once(gone, "exit");
  const work = fs.mkdtempSync("/tmp/apl-");
  // Known by its working folder alone, as an `npm install` is on macOS.
  const left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    cwd: work,
    env: {},
    detached: true,
  });
  const ended = once(left, "exit");
  t.after(() => left.kill("SIGKILL"));
  await delay(300);
  // Another folder a damaged note may name is never touched.
  const foreign = path.join(check.root, "foreign");
  fs.mkdirSync(foreign);
  fs.writeFileSync(check.place.lock, JSON.stringify({ pid: gone.pid, work }));
  fs.writeFileSync(path.join(check.place.config, "history.jsonl"), "private");
  check.setMode("signed-out");
  assert.equal(await check.run(), 2);
  await ended;
  assert.equal(fs.existsSync(work), false);
  assertClean(check);

  fs.writeFileSync(check.place.lock, JSON.stringify({ pid: gone.pid, work: foreign }));
  assert.equal(await check.run(), 2);
  assert.equal(fs.existsSync(foreign), true);
});

test("the sign-in stores the login in the check's folder alone", async (t) => {
  const check = await world(t, { signedIn: false });
  assert.equal(await check.run({ mode: "login", stdio: "ignore" }), 0);
  assert.match(check.said.at(-1), /is signed in/);
  assert.doesNotMatch(check.said.join("\n"), /@/);
  assert.equal(fs.statSync(check.place.login).mode & 0o777, 0o600);
  const signIn = check.started().find(({ args }) => args[1] === "login");
  assert.deepEqual(signIn.args, ["auth", "login", "--claudeai"]);
  assert.equal(signIn.env.CLAUDE_CONFIG_DIR, check.place.config);
  assert.doesNotMatch(JSON.stringify(signIn.env), /owner-key|\/owner/);

  // A sign-in that was given up keeps the login there was.
  const before = fs.readFileSync(check.place.login, "utf8");
  check.setMode("cancelled");
  assert.equal(await check.run({ mode: "login", stdio: "ignore" }), 2);
  assert.match(check.said.join("\n"), /was not completed/);
  assert.equal(fs.readFileSync(check.place.login, "utf8"), before);
});
