// The parts of the login check that need no CLI: arguments, its folder, what it may say
// and how it judges what AgentPier answers.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkoutCommit,
  readArguments,
  runLoginCheck,
  signInArgs,
} from "../../scripts/cli-canary/login-check.mjs";
import {
  alreadyPassed,
  hasLogin,
  lock,
  openFolder,
  places,
  prepareAccount,
  prune,
  rememberPassed,
} from "../../scripts/cli-canary/login-folder.mjs";
import {
  MAX_MESSAGES,
  reachable,
  runChecks,
} from "../../scripts/cli-canary/login-steps.mjs";
import {
  CHECKS,
  REASONS,
  describe,
  exitCode,
  reasonIn,
  resultOf,
  usedUp,
} from "../../scripts/cli-canary/login-verdict.mjs";

const checkout = path.resolve(import.meta.dirname, "../..");
const mode = (file) => fs.statSync(file).mode & 0o777;
function temporary(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "login-unit-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("the arguments name one CLI and one thing to do", () => {
  const plain = { version: undefined, ifNew: false, folder: undefined };
  assert.deepEqual(readArguments(["--login", "claude"]), {
    ...plain,
    mode: "login",
    cli: "claude",
  });
  assert.deepEqual(
    readArguments(["--cli", "codex", "--version", "0.180.0", "--if-new"]),
    { mode: "check", cli: "codex", version: "0.180.0", ifNew: true, folder: undefined },
  );
  assert.equal(readArguments(["--cli", "claude", "--folder", "/x"]).folder, "/x");
  for (const wrong of [
    [],
    ["--cli"],
    ["--cli", "opencode"],
    ["--login", "gh"],
    ["--login", "claude", "--cli", "claude"],
    ["--login", "claude", "--if-new"],
    ["--cli", "claude", "--version", "latest"],
    ["--cli", "claude", "--version", "1.2.3; true"],
    ["--cli", "claude", "--folder", ""],
    ["--cli", "claude", "more"],
    ["--token", "x"],
  ])
    assert.throws(() => readArguments(wrong), /Usage: login-check/, wrong.join(" "));
});

test("Codex signs in with a code, which needs no browser on this computer", () => {
  assert.deepEqual(signInArgs("codex"), ["login", "--device-auth"]);
  assert.deepEqual(signInArgs("claude"), ["auth", "login", "--claudeai"]);
});

test("the folder is private and never one that belongs to something else", (t) => {
  const home = temporary(t);
  const folder = openFolder(path.join(home, "check"), { home, checkout });
  assert.equal(mode(folder), 0o700);
  assert.equal(openFolder(folder, { home, checkout }), folder);
  fs.mkdirSync(path.join(home, ".claude"));
  fs.symlinkSync(path.join(home, ".claude"), path.join(home, "link"));
  for (const taken of [
    home,
    path.dirname(home),
    path.join(home, ".claude"),
    path.join(home, ".codex/check"),
    path.join(home, "link"),
    path.join(home, "Library/Application Support/AgentPier"),
    path.join(home, ".local/share/agentpier"),
    checkout,
    path.join(checkout, "login"),
  ])
    assert.throws(
      () => openFolder(taken, { home, checkout }),
      /belongs to something else/,
      taken,
    );
  const other = path.join(home, "other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "notes.txt"), "mine");
  assert.throws(() => openFolder(other, { home, checkout }), /is not empty/);
  assert.deepEqual(fs.readdirSync(other), ["notes.txt"]);
});

test("only the login survives in an account's folder", (t) => {
  const home = temporary(t);
  const folder = openFolder(path.join(home, "check"), { home, checkout });
  for (const cli of ["claude", "codex"]) {
    const place = places(folder, cli);
    assert.equal(hasLogin(place), false);
    prepareAccount(cli, place, { project: "/work" });
    assert.equal(hasLogin(place), false);
    fs.writeFileSync(place.login, '{"token":"kept"}', { mode: 0o600 });
    fs.mkdirSync(path.join(place.config, "projects/x"), { recursive: true });
    fs.writeFileSync(path.join(place.config, "projects/x/chat.jsonl"), "private");
    fs.writeFileSync(path.join(place.data, "workspace.db"), "private");
    prune(cli, place);
    assert.equal(hasLogin(place), true);
    assert.equal(fs.readFileSync(place.login, "utf8"), '{"token":"kept"}');
    assert.deepEqual(
      fs.readdirSync(place.config).sort(),
      cli === "claude" ? [".claude.json", ".credentials.json"] : ["auth.json"],
    );
    assert.deepEqual(fs.readdirSync(place.data), ["profiles"]);
    for (const at of [place.root, place.data, place.profile, place.config])
      assert.equal(mode(at), 0o700, at);
  }
  // Codex must keep its login in the folder, never in the keychain.
  const codex = places(folder, "codex");
  prepareAccount("codex", codex, { project: "/work" });
  const config = fs.readFileSync(path.join(codex.config, "config.toml"), "utf8");
  assert.match(config, /^cli_auth_credentials_store = "file"$/m);
  assert.match(config, /^mcp_oauth_credentials_store = "file"$/m);
});

test("one run per CLI holds the lock, and one that was killed gives it up", (t) => {
  const file = path.join(temporary(t), "claude.lock");
  const first = lock(file, { work: "/tmp/apl-first1" });
  assert.equal(first.previous, null);
  assert.equal(mode(file), 0o600);
  assert.equal(lock(file, {}), null);
  first.release();
  const gone = Number(execFileSync(process.execPath, ["-p", "process.pid"]));
  fs.writeFileSync(file, JSON.stringify({ pid: gone, work: "/tmp/apl-killed" }));
  assert.equal(lock(file, {}).previous.work, "/tmp/apl-killed");
  fs.writeFileSync(file, "{cut");
  assert.deepEqual(lock(file, {}).previous, {});
});

test("a passed version counts for the same commit alone", async (t) => {
  const home = temporary(t);
  const folder = openFolder(path.join(home, "check"), { home, checkout });
  const place = places(folder, "claude");
  rememberPassed(place, "claude", "1.2.3", "abc");
  rememberPassed(place, "codex", "4.5.6", "abc");
  assert.equal(alreadyPassed(place, "claude", "1.2.3", "abc"), true);
  assert.equal(alreadyPassed(place, "claude", "1.2.4", "abc"), false);
  assert.equal(alreadyPassed(place, "claude", "1.2.3", "def"), false);
  // Changes in the checkout: nobody knows what passed.
  assert.equal(alreadyPassed(place, "claude", "1.2.3", null), false);

  const said = [];
  const run = (options) =>
    runLoginCheck({
      mode: "check",
      cli: "claude",
      folder,
      ifNew: true,
      commit: "abc",
      env: {},
      say: (text) => said.push(text),
      latest: async () => "1.2.3",
      ...options,
    });
  assert.equal(await run(), 0);
  assert.match(said.at(-1), /1\.2\.3 already passed/);
  // Anything else goes on to the check, which has no login here.
  for (const changed of [
    { commit: "def" },
    { commit: null },
    { latest: async () => "1.2.4" },
    { ifNew: false },
  ])
    assert.equal(await run(changed), 2);
});

test("the commit of a checkout with changes is unknown", (t) => {
  const root = temporary(t);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    );
  assert.equal(checkoutCommit(root), null);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  assert.equal(checkoutCommit(root), git("rev-parse", "HEAD").trim());
  fs.writeFileSync(path.join(root, "new.js"), "");
  assert.equal(checkoutCommit(root), null);
});

test("what a CLI says is sorted into login, limit, network and provider", () => {
  for (const [text, reason] of [
    ["Please run /login · API Error: 401", "login-expired"],
    ["OAuth token has expired. Please obtain a new token", "login-expired"],
    [
      "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.",
      "login-expired",
    ],
    ["Failed to refresh token: 404 Not Found", "login-expired"],
    ["You've hit your session limit · resets 4pm", "plan-limit"],
    ["You’ve reached your weekly limit", "plan-limit"],
    ["Unable to connect to API (ENOTFOUND)", "no-network"],
    ["error sending request for url (https://x)", "no-network"],
    ["API Error: 529 Overloaded", "provider"],
    ["API Error: 500 Internal server error", "provider"],
    ["Failed to refresh token: 503 Service Unavailable", "provider"],
    ["\x1b[31mPlease run\n  /login\x1b[0m", "login-expired"],
    ["API Error: 400 messages: unexpected role", null],
    ["Unknown model", null],
    ["", null],
    [undefined, null],
  ])
    assert.equal(reasonIn(text), reason, text);
  assert.equal(usedUp([{ model: null, usedPercent: 100 }]), true);
  assert.equal(usedUp([{ model: "Fable", usedPercent: 100 }]), false);
  assert.equal(usedUp([{ model: null, usedPercent: 99 }]), false);
});

test("the result names checks and versions, a finding outweighs a later obstacle", () => {
  const base = { cli: "claude", version: "1.2.3", commit: "abc", system: "macos-arm64" };
  const all = Object.fromEntries(Object.keys(CHECKS).map((name) => [name, "passed"]));
  const code = (checks, reason) => exitCode(resultOf({ ...base, checks, reason }));
  assert.equal(code(all), 0);
  assert.equal(code({ ...all, answer: "flaky" }), 0);
  assert.equal(code({ ...all, answer: "failed" }), 1);
  assert.equal(code({ models: "failed" }, "plan-limit"), 1);
  for (const reason of Object.keys(REASONS)) assert.equal(code({}, reason), 2);

  const flaky = resultOf({ ...base, checks: { ...all, models: "flaky" } });
  assert.match(describe(flaky, "Claude Code"), /model list: passed the second time/);
  const signedOut = resultOf({ ...base, checks: {}, reason: "login-expired" });
  assert.match(describe(signedOut, "Claude Code"), /login-check\.mjs --login claude/);
  // A field nobody planned for never gets out.
  const odd = resultOf({ ...base, checks: { ...all, email: "a@b.c" }, email: "a@b.c" });
  assert.doesNotMatch(JSON.stringify(odd), /@/);
});

test("the provider counts as reachable behind a proxy and after any answer", async () => {
  const fails = async () => {
    throw new Error("getaddrinfo ENOTFOUND");
  };
  assert.equal(await reachable("claude", { env: {}, fetchImpl: fails }), false);
  assert.equal(
    await reachable("claude", { env: { HTTPS_PROXY: "x" }, fetchImpl: fails }),
    true,
  );
  assert.equal(
    await reachable("codex", { env: {}, fetchImpl: async () => ({ status: 403 }) }),
    true,
  );
});

test("no workflow runs the login check", () => {
  const folder = path.join(checkout, ".github");
  for (const file of fs.readdirSync(folder, { recursive: true, withFileTypes: true }))
    if (file.isFile()) {
      const text = fs.readFileSync(path.join(file.parentPath, file.name), "utf8");
      assert.doesNotMatch(text, /login-check/, file.name);
    }
});

/**
 * An AgentPier that answers as a healthy one. `change` maps "METHOD /route" (without the
 * session) to a function of the healthy answer and how often it was asked.
 */
function agentPier(cli, change = {}) {
  const asked = [];
  let chat = [];
  let word;
  let picker = null;
  const healthy = {
    "GET auth-status": () => ({ state: "authenticated" }),
    "POST limits/refresh": () => ({}),
    "GET limits": () => ({
      refreshing: false,
      accounts: [
        {
          id: `login-check-${cli}`,
          state: "ok",
          limits: [{ model: null, usedPercent: 5 }],
        },
      ],
    }),
    "POST sessions": () => ({ id: "s", accountId: "a", tool: cli }),
    "GET requests": () => ({ requests: [] }),
    "GET reload": () => ({ state: "completed", activity: { state: "idle" } }),
    "POST reload": () => ({}),
    "POST stop": () => ({}),
    "GET screen": () => ({ text: "" }),
    "GET models": () => ({ picker }),
    "POST models/open": () => ({
      picker: (picker = { token: "t", options: [{ id: "0", label: "GPT-6 Luna" }] }),
    }),
    "POST models/select": () => ({ picker: (picker = null) }),
    "POST models/cancel": () => ({ picker: (picker = null) }),
    "POST input": (body) => {
      word ??= body.text.match(/harbor\d+/)[0];
      chat = [...chat, { id: `a${chat.length}`, role: "assistant", text: word }];
      return { status: "handed-off" };
    },
    "GET chat": () => ({ messages: chat }),
  };
  const request = async (method, route, body) => {
    const name = `${method} ${route
      .replace(/^\/api\/(?:accounts\/login-check-\w+\/|accounts\/|sessions\/s\/|)/, "")
      .replace(/requests\/.*/, "answer")}`;
    asked.push(name);
    const answer = () => healthy[name](body);
    const times = asked.filter((entry) => entry === name).length;
    return change[name] ? change[name](answer, times, body) : answer();
  };
  return { request, asked, count: (name) => asked.filter((x) => x === name).length };
}
async function judge(cli, change, options = {}) {
  const server = agentPier(cli, change);
  const checks = {};
  const logged = [];
  const reason = await runChecks({
    cli,
    request: server.request,
    project: "/work",
    checks,
    deadline: Date.now() + 20_000,
    log: (text) => logged.push(text),
    probe: async () => true,
    answerMs: 30,
    pollMs: 1,
    againMs: 0,
    limits: { limits: 30, start: 30, picker: 30, reload: 30 },
    ...options,
  });
  return { reason, checks, logged: logged.join(""), ...server };
}
const broken = (message) => () => {
  throw new Error(message);
};
const answers = (message) => () => ({
  messages: [{ id: "x", role: "assistant", status: "failed", text: message }],
});

test("a healthy release passes with two messages and ends its session", async () => {
  for (const cli of ["claude", "codex"]) {
    const { reason, checks, count } = await judge(cli);
    assert.equal(reason, null);
    assert.deepEqual(new Set(Object.values(checks)), new Set(["passed"]));
    assert.deepEqual(Object.keys(checks), Object.keys(CHECKS));
    assert.equal(count("POST input"), 2);
    assert.equal(count("POST stop"), 1);
    assert.equal(count("POST models/select"), cli === "codex" ? 1 : 0);
  }
});

test("a check that fails once is flaky, one that fails twice a finding", async () => {
  const once = await judge("claude", {
    "POST models/open": (answer, times) => (times === 1 ? { picker: null } : answer()),
  });
  assert.equal(once.checks.models, "flaky");
  assert.equal(once.checks.reload, "passed");

  const twice = await judge("claude", { "POST models/open": () => ({ picker: null }) });
  assert.equal(twice.checks.models, "failed");
  assert.equal(twice.checks.answer, "passed");
  assert.equal(twice.reason, null);

  const noStart = await judge("claude", { "POST sessions": broken("cannot start") });
  assert.deepEqual(noStart.checks, {
    "sign-in": "passed",
    limits: "passed",
    session: "failed",
  });
});

test("the messages of a run are bounded whatever fails", async () => {
  const silent = await judge("codex", { "GET chat": () => ({ messages: [] }) });
  assert.equal(silent.checks.answer, "failed");
  assert.equal(silent.checks.reload, undefined);
  assert.equal(silent.count("POST input"), 2);

  // Each of the two messages needs its second try, and the last one fails for good.
  const worst = await judge("codex", {
    "POST input": (answer, times) => (times === 2 ? answer() : { status: "handed-off" }),
  });
  assert.equal(worst.checks.answer, "flaky");
  assert.equal(worst.checks.reload, "failed");
  assert.equal(worst.count("POST input"), MAX_MESSAGES);
});

test("what is not the release's fault ends the run without a finding", async () => {
  const account = (fields) => (answer) => {
    const value = answer();
    Object.assign(value.accounts[0], fields);
    return value;
  };
  for (const [name, change, reason] of [
    [
      "signed out",
      { "GET auth-status": () => ({ state: "unauthenticated" }) },
      "login-expired",
    ],
    [
      "limits signed out",
      { "GET limits": account({ state: "signedOut" }) },
      "login-expired",
    ],
    ["no plan", { "GET limits": () => ({ accounts: [] }) }, "no-plan"],
    [
      "used up",
      { "GET limits": account({ limits: [{ model: null, usedPercent: 100 }] }) },
      "plan-limit",
    ],
    [
      "login screen",
      {
        "GET requests": () => ({
          requests: [{ status: "pending", subject: { dialog: "login" } }],
        }),
      },
      "login-expired",
    ],
    ["refused turn", { "GET chat": answers("Please run /login") }, "login-expired"],
    [
      "limit in the turn",
      {
        "GET chat": () => ({
          messages: [{ id: "x", role: "assistant", notice: "usage-limit" }],
        }),
      },
      "plan-limit",
    ],
    ["overloaded", { "GET chat": answers("API Error: 529 Overloaded") }, "provider"],
    [
      "screen alone",
      {
        "GET chat": () => ({ messages: [] }),
        "GET screen": () => ({ text: "Unable to connect to API" }),
      },
      "no-network",
    ],
  ]) {
    const result = await judge("claude", change);
    assert.equal(result.reason, reason, name);
    assert.ok(!Object.values(result.checks).includes("failed"), name);
  }
  const offline = await judge(
    "claude",
    { "POST sessions": broken("fetch failed") },
    { probe: async () => false },
  );
  assert.equal(offline.reason, "no-network");
  assert.equal(offline.checks.session, undefined);
});

test("time and interruption end the run; a fault seen before stays a finding", async () => {
  const late = await judge("claude", {}, { deadline: Date.now() - 1 });
  assert.equal(late.reason, "time");
  assert.equal(late.count("POST input"), 0);

  const stopped = new AbortController();
  const ended = await judge(
    "claude",
    {
      "POST input": (answer) => {
        stopped.abort();
        return answer();
      },
    },
    { signal: stopped.signal },
  );
  assert.equal(ended.reason, "stopped");
  assert.equal(ended.checks.answer, undefined);
  assert.equal(ended.count("POST stop"), 1);

  // The fault took all the time there was: no second run, still a finding.
  const slow = await judge(
    "claude",
    { "GET chat": () => ({ messages: [] }) },
    { deadline: Date.now() + 400, answerMs: 50, againMs: 600 },
  );
  assert.equal(slow.checks.answer, "failed");
});

test("a start question is answered, an unknown one is a finding", async () => {
  const question = (dialog) => ({
    requests: [{ id: "q", revision: 3, status: "pending", subject: { dialog } }],
  });
  const given = [];
  const known = await judge("claude", {
    "GET requests": (answer, times) => (times === 1 ? question("trust") : answer()),
    "POST answer": (answer, times, body) => given.push(body),
  });
  assert.deepEqual(given, [{ choice: "trust", expectedRevision: 3 }]);
  assert.equal(known.checks.session, "passed");
  const unknown = await judge("claude", { "GET requests": () => question("new") });
  assert.equal(unknown.checks.session, "failed");
});
