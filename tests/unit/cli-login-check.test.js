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
import { MAX_MESSAGES } from "../../scripts/cli-canary/login-chat.mjs";
import { reachable, runChecks } from "../../scripts/cli-canary/login-steps.mjs";
import {
  limitProblems,
  sameModel,
  showsChoice,
} from "../../scripts/cli-canary/login-usage.mjs";
import { agentPier } from "../helpers/login-check-agentpier.mjs";
import {
  CHECKS,
  REASONS,
  describe,
  exitCode,
  namesLimitWarning,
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
  const plain = { version: undefined, ifNew: false, only: null, folder: undefined };
  assert.deepEqual(readArguments(["--login", "claude"]), {
    ...plain,
    mode: "login",
    cli: "claude",
  });
  assert.deepEqual(
    readArguments(["--cli", "codex", "--version", "0.180.0", "--if-new"]),
    { ...plain, mode: "check", cli: "codex", version: "0.180.0", ifNew: true },
  );
  const { only } = readArguments(["--cli", "claude", "--only", "answer,image"]);
  assert.deepEqual(only, ["answer", "image"]);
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
    ["--cli", "claude", "--only", "answer,unknown"],
    ["--cli", "claude", "--only", ""],
    ["--cli", "claude", "--only", "limit-notice"],
    ["--login", "claude", "--only", "answer"],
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
  for (const [text, warns] of [
    ["You've used 91% of your weekly limit · resets Jan 8", true],
    ["Approaching usage limit", true],
    ["⚠ Heads up, you have less than 10% of your 5h limit left.", true],
    ["12% used · 88% context left", false],
  ])
    assert.equal(namesLimitWarning(text), warns, text);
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

  // A model that did something else: neither a finding nor a pass.
  const ignored = { ...all, image: "not-followed" };
  assert.equal(code(ignored), 3);
  assert.equal(code(ignored, "plan-limit"), 2);
  assert.equal(code({ ...ignored, answer: "failed" }), 1);
  const part = resultOf({ ...base, checks: { answer: "passed" }, only: ["answer"] });
  assert.equal(part.partial, true);
  assert.equal(part.checks.find(({ check }) => check === "image").status, "not-selected");
  assert.match(describe(part, "Claude Code"), /chosen part of the login check passed/);
  assert.doesNotMatch(describe(part, "Claude Code"), /picture/);

  const flaky = resultOf({ ...base, checks: { ...all, models: "flaky" } });
  assert.match(describe(flaky, "Claude Code"), /model list: passed after a failure/);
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

const shared = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "login-judge-")));
test.after(() => fs.rmSync(shared, { recursive: true, force: true }));
/** The checks against a stand-in AgentPier; `acts` changes what its model does. */
async function judge(cli, change, { acts, ...options } = {}) {
  const project = fs.mkdtempSync(path.join(shared, "run-"));
  fs.mkdirSync(path.join(project, "project"));
  const server = agentPier(cli, { change, acts, project: path.join(project, "project") });
  const checks = {};
  const logged = [];
  const reason = await runChecks({
    cli,
    request: server.request,
    live: server.live,
    rawLimits: server.rawLimits,
    project: path.join(project, "project"),
    checks,
    deadline: Date.now() + 20_000,
    log: (text) => logged.push(text),
    probe: async () => true,
    // Long enough for a busy computer, as the stand-in runs real commands.
    answerMs: 500,
    quietMs: 20,
    pollMs: 1,
    againMs: 0,
    limits: {
      command: 0,
      settle: 0,
      ...Object.fromEntries(
        "limits start picker reload subagent compact pipeline warning"
          .split(" ")
          .map((name) => [name, 500]),
      ),
    },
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

test("a healthy release passes every check and ends its session", async () => {
  for (const cli of ["claude", "codex"]) {
    const run = await judge(cli);
    assert.equal(run.reason, null, run.logged);
    const expected = Object.keys(CHECKS).filter((name) => name !== "limit-notice");
    assert.deepEqual(
      run.checks,
      Object.fromEntries(expected.map((name) => [name, "passed"])),
      run.logged,
    );
    assert.equal(run.sessions(), 1);
    assert.equal(run.count("POST stop"), 1);
    assert.ok(run.count("POST input") < MAX_MESSAGES / 2);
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
  assert.equal(twice.checks.switch, "failed");
  assert.equal(twice.checks.answer, "passed");
  assert.equal(twice.checks.pipeline, "passed");
  assert.equal(twice.reason, null);

  const noStart = await judge("claude", { "POST sessions": broken("cannot start") });
  assert.deepEqual(noStart.checks, {
    "sign-in": "passed",
    limits: "passed",
    session: "failed",
  });
});

test("the messages of a run are bounded whatever fails", async () => {
  const silent = await judge("codex", {}, { acts: { tell: () => {} } });
  assert.equal(silent.checks.answer, "failed");
  // Nothing more can be seen in a chat without answers.
  assert.equal(silent.checks.reload, undefined);
  assert.equal(silent.checks.queue, undefined);
  assert.ok(silent.count("POST input") <= 4);

  const worst = await judge(
    "claude",
    {},
    {
      acts: Object.fromEntries(
        "recall run create write also question image subagent list echo"
          .split(" ")
          .map((name) => [name, ({}, times, { say }) => say("no")]),
      ),
    },
  );
  assert.ok(worst.count("POST input") <= MAX_MESSAGES);
  for (const check of ["approval", "queue", "question", "image", "subagent", "compact"])
    assert.notEqual(worst.checks[check], "passed", check);
});

/** The state of `check` alone, for a model or an AgentPier that differs. */
async function verdict(cli, check, { change = {}, acts = {} }) {
  const run = await judge(cli, change, { acts, only: [check] });
  assert.equal(run.reason, null, run.logged);
  return run.checks[check];
}

test("a model that does not do what it is asked is no finding and no pass", async () => {
  const refuses = (normal, times, { say }) => say("I would rather not.");
  for (const [cli, check, act] of [
    ["claude", "approval", "run"],
    ["codex", "approval", "run"],
    ["claude", "approval", "create"],
    ["claude", "question", "question"],
    ["codex", "question", "question"],
    ["claude", "subagent", "subagent"],
    ["claude", "live", "write"],
  ]) {
    const name = `${cli} ${check}`;
    const state = (acts) => verdict(cli, check, { acts: { [act]: acts } });
    assert.equal(await state(refuses), "not-followed", name);
    // Once is not enough to judge anything.
    const second = (normal, times, chat) =>
      times === 1 ? refuses(normal, times, chat) : normal();
    assert.equal(await state(second), "passed", name);
  }
  // Codex ran the command without asking: the model chose not to.
  const unasked = (normal, times, { tool, say, found, project }) => {
    execFileSync("/bin/sh", ["-c", found[0]], { cwd: project });
    tool("Command", found[0]);
    say("done");
  };
  assert.equal(
    await verdict("codex", "approval", { acts: { run: unasked } }),
    "not-followed",
  );
  // Claude Code never runs it without asking.
  assert.equal(await verdict("claude", "approval", { acts: { run: unasked } }), "failed");
  // One of each: the third try decides.
  const mixed = (normal, times, chat) => {
    if (times === 1) return refuses(normal, times, chat);
    return times === 2 ? chat.tool("AskUserQuestion", "{}") && chat.say("?") : normal();
  };
  assert.equal(
    await verdict("claude", "question", { acts: { question: mixed } }),
    "flaky",
  );
});

test("a question of Codex must be a card that its answer settles", async () => {
  const chatWith = (edit) => ({
    change: {
      "GET chat": (answer) => {
        const value = answer();
        return { ...value, messages: value.messages.map(edit) };
      },
    },
  });
  // Today's text alone, without the structure the card is made of.
  const plain = chatWith(({ questions: _questions, ...row }) => row);
  assert.equal(await verdict("codex", "question", plain), "failed");
  // The answer comes back, but nothing in the chat says what it answered.
  const unsettled = chatWith((row) =>
    row.text?.startsWith("<send_user_message") ? { ...row, role: "note" } : row,
  );
  assert.equal(await verdict("codex", "question", unsettled), "failed");
  const healthy = await judge("codex", {}, { only: ["question"] });
  assert.equal(healthy.checks.question, "passed");
});

test("what the chat loses or doubles is a finding", async () => {
  const without = (drop) => (answer) => {
    const value = answer();
    return { ...value, messages: value.messages.filter((row) => !drop(row)) };
  };
  const numbers = (alter) => (answer) => {
    const value = answer();
    alter(value.observability);
    return value;
  };
  for (const [check, options] of [
    ["switch", { change: { "POST models/select": () => ({ picker: null }) } }],
    [
      "approval",
      { change: { "GET chat": without(({ toolName }) => toolName === "Bash") } },
    ],
    [
      "approval",
      {
        change: {
          "GET chat": (answer) => ({
            ...answer(),
            messages: answer().messages.map(({ fileChanges: _, ...row }) => row),
          }),
        },
      },
    ],
    [
      // The denied command runs all the same.
      "approval",
      {
        acts: {
          run: (normal, times, { found, project }) => {
            if (times % 2 === 0)
              execFileSync("/bin/sh", ["-c", found[0]], { cwd: project });
            normal();
          },
        },
      },
    ],
    [
      "queue",
      {
        acts: {
          also: (normal, times, { row, found }) => {
            row({ role: "user", text: `also the word ${found[0]}.` });
            normal();
          },
        },
      },
    ],
    [
      "queue",
      {
        change: {
          "GET chat": without(
            ({ role, text }) => role === "user" && text.includes("One more thing"),
          ),
        },
      },
    ],
    ["queue", { change: { "GET input": () => ({ status: "uncertain" }) } }],
    [
      "live",
      {
        acts: {
          write: (normal, times, { chat, say, found }) =>
            chat.steps.push(() => say(found[0])),
        },
      },
    ],
    [
      "question",
      {
        acts: {
          question: (normal, times, { tool, say }) => {
            tool("AskUserQuestion", "{}");
            say("?");
          },
        },
      },
    ],
    ["image", { acts: { image: (normal, times, { say }) => say("I see no picture.") } }],
    ["subagent", { change: { "GET chat": numbers((value) => (value.subagents = [])) } }],
    [
      "subagent",
      {
        change: {
          "GET chat": numbers((value) =>
            value.subagents.forEach((agent) => (agent.status = "running")),
          ),
        },
      },
    ],
    ["usage", { change: { "GET chat": numbers((value) => (value.totals = null)) } }],
    [
      "usage",
      { change: { "GET chat": numbers((value) => (value.context.usedTokens = 700)) } },
    ],
    [
      "usage",
      { change: { "GET chat": numbers((value) => (value.context.modelId = "x")) } },
    ],
    [
      "compact",
      {
        acts: {
          compact: (normal, times, { chat }) => {
            normal();
            chat.word = null;
          },
        },
      },
    ],
    ["compact", { acts: { compact: () => {} } }],
    [
      "pipeline",
      {
        change: {
          "GET run": (answer) => ({ run: { ...answer().run, usage: null } }),
        },
      },
    ],
    [
      "pipeline",
      {
        change: {
          "GET run": (answer) => ({ run: { ...answer().run, status: "failed" } }),
        },
      },
    ],
  ]) {
    const cli = "claude";
    assert.equal(await verdict(cli, check, options), "failed", JSON.stringify(check));
  }
  assert.equal(
    await verdict("codex", "pipeline", {
      change: { "GET diff": () => ({ diff: "+else" }) },
    }),
    "not-followed",
  );
  // A stripe overlooked is the model's mistake; a wrong order may be the picture's.
  for (const [edit, state] of [
    [(seen) => seen.slice(0, -1), "not-followed"],
    [(seen) => seen.slice(0, 2), "failed"],
    [(seen) => seen.reverse(), "failed"],
  ]) {
    const acts = { image: (normal) => normal(edit) };
    assert.equal(await verdict("codex", "image", { acts }), state);
  }
});

test("an interrupted answer must keep its text, its note and the message behind it", async () => {
  const chatWith = (alter) => ({
    change: {
      "GET chat": (answer) => {
        const value = answer();
        return { ...value, messages: alter(value.messages) };
      },
    },
  });
  const drop = (match) => chatWith((rows) => rows.filter((row) => !match(row)));
  const double = (match) =>
    chatWith((rows) =>
      rows.flatMap((row) => (match(row) ? [row, { ...row, id: `${row.id}-2` }] : [row])),
    );
  const unfinished = ({ role, text }) =>
    role === "assistant" &&
    text.startsWith("one\n") &&
    !/(?:last|cut|late)\d+$/.test(text);
  const note = ({ notice }) => notice === "stopped";
  const behind = ({ role, text }) => role === "user" && /behind\d/.test(text);
  for (const cli of ["claude", "codex"]) {
    const state = (options) => verdict(cli, "stop", options);
    for (const [name, broken] of [
      ["text lost", drop(unfinished)],
      ["text twice", double(unfinished)],
      ["no note", drop(note)],
      ["two notes", double(note)],
      ["nobody's note", chatWith((rows) => rows.map(({ by: _, ...row }) => row))],
      ["message lost", drop(behind)],
      ["message twice", double(behind)],
      ["not stopped", { change: { "POST answer/stop": () => ({ stopped: false }) } }],
      ["no Stop", chatWith((rows) => rows)],
    ]) {
      if (name === "no Stop")
        broken.change["GET chat"] = (answer) => ({ ...answer(), answer: null });
      assert.equal(await state(broken), "failed", `${cli}: ${name}`);
    }
    // The model was done before anyone could stop it.
    const quick = { write: (normal, times, { say, found }) => say(found[0]) };
    assert.equal(await state({ acts: quick }), "not-followed", cli);
  }
  // Codex cuts its text short for a message; nobody stopped it.
  assert.equal(await verdict("codex", "queue", drop(unfinished)), "failed");
  assert.equal(await verdict("codex", "queue", double(unfinished)), "failed");
  const stopped = chatWith((rows) =>
    rows.flatMap((row) =>
      unfinished(row)
        ? [row, { id: "n", role: "note", notice: "stopped", text: "" }]
        : [row],
    ),
  );
  assert.equal(await verdict("codex", "queue", stopped), "failed");
});

test("a broken check leaves the next one a fresh session", async () => {
  const run = await judge(
    "claude",
    {},
    {
      acts: {
        question: (normal, times, { tool, say }) =>
          tool("AskUserQuestion", "") && say("?"),
      },
      only: ["switch", "question", "image", "compact"],
    },
  );
  assert.deepEqual(run.checks, {
    "sign-in": "passed",
    session: "passed",
    switch: "passed",
    question: "failed",
    image: "passed",
    compact: "passed",
  });
  assert.equal(run.sessions(), 3);
});

test("the plan limits must be those the CLI itself names", () => {
  const now = Date.UTC(2027, 0, 1);
  const hour = 3_600_000;
  const week = (fields) => ({
    ...{ id: "week", kind: "week", model: null, windowMinutes: 10_080 },
    ...{ usedPercent: 5, resetsAt: now + 24 * hour },
    ...fields,
  });
  const session = week({
    ...{ id: "session", kind: "session", windowMinutes: 300 },
    resetsAt: now + 2 * hour,
  });
  const fable = week({ id: "week:fable", model: "Fable" });
  const lines = [
    "You are currently using your subscription",
    "",
    "Current session: 5% used · resets 2am (UTC)",
    "Current week (all models): 5% used · resets Jan 2 at 12am (UTC)",
    "Current week (Fable): 5% used · resets Jan 2 at 12am (UTC)",
  ];
  const claude = (shown, text = lines.join("\n")) =>
    limitProblems("claude", shown, text, now);
  assert.deepEqual(claude([session, week(), fable]), []);
  // Plans differ: one window alone is complete when the CLI names no other.
  assert.deepEqual(claude([week()], lines[3]), []);
  const missing = "a window of the CLI that AgentPier does not show";
  assert.deepEqual(claude([session, week()]), [missing]);
  const added = `${lines.join("\n")}\nCurrent month (all models): 7% used`;
  assert.deepEqual(claude([session, week(), fable], added), [missing]);
  const unread = claude([session, week({ resetsAt: null }), fable]);
  assert.deepEqual(unread, ["a reset time AgentPier does not read"]);
  for (const [fields, problem] of [
    [{ usedPercent: 50 }, "another percentage than the CLI's"],
    [{ usedPercent: 140 }, "a percentage out of range"],
    [{ resetsAt: now - hour }, "a reset in the past"],
    [{ resetsAt: now + 200 * hour }, "a reset beyond its window"],
    [{ windowMinutes: null }, "a window without a length"],
  ])
    assert.ok(claude([session, week(fields), fable]).includes(problem), problem);
  assert.ok(claude([fable], lines[4]).includes("no window of the plan"));

  const window = (minutes, hours) => ({
    usedPercent: 5,
    windowDurationMins: minutes,
    resetsAt: (now + hours * hour) / 1000,
  });
  const bucket = { limitId: "codex", primary: window(10_080, 24), secondary: null };
  const codex = (shown, limits = bucket) =>
    limitProblems("codex", shown, { rateLimitsByLimitId: { codex: limits } }, now);
  const shown = week({ id: "codex:10080" });
  assert.deepEqual(codex([shown]), []);
  assert.deepEqual(codex([shown], { ...bucket, tertiary: window(43_200, 24) }), [
    missing,
  ]);
  assert.deepEqual(codex([shown], { ...bucket, primary: null }), [
    "no window in the CLI's answer",
    "a window the CLI does not name",
  ]);
});

test("a model id is matched with the name the chat shows", () => {
  for (const [label, id, same] of [
    ["Haiku 5.5", "claude-haiku-5-5", true],
    ["Haiku 5.5", "claude-haiku-5-5-20261001", true],
    ["Sonnet 5.6 (1M context)", "claude-sonnet-5-6", true],
    ["GPT-6 Luna low", "gpt-6-luna", true],
    ["Opus 5", "claude-opus-5-5", false],
    ["Haiku 5.5", "claude-sonnet-5-5", false],
    [null, "gpt-6-luna", false],
  ])
    assert.equal(sameModel(label, id), same, `${label} ${id}`);
  const sol = { model: "GPT-6.2 Sol", effort: "Medium" };
  assert.equal(showsChoice("GPT-6.2 Sol medium", sol), true);
  assert.equal(showsChoice("GPT-6.2 Sol low", sol), false);
  assert.equal(showsChoice(null, sol), false);
});

test("a limit met in a run tells whether AgentPier recognized it", async () => {
  const text = "You've hit your session limit · resets 4pm";
  const limited = (fields, limit) => ({
    "GET chat": () => ({
      messages: [{ id: "x", role: "assistant", status: "failed", text, ...fields }],
    }),
    "GET reload": () => ({
      state: "completed",
      activity: { state: "idle", ...(limit && { limit }) },
    }),
  });
  const notice = { notice: "usage-limit" };
  for (const [change, state] of [
    [limited(notice, { detail: text }), "passed"],
    // No reset time beside the message, no mark on the session, or neither.
    [limited(notice, { detail: null }), "failed"],
    [limited(notice), "failed"],
    [limited({}), "failed"],
  ]) {
    const run = await judge("claude", change);
    assert.equal(run.reason, "plan-limit");
    assert.equal(run.checks["limit-notice"], state);
    assert.equal(run.checks.answer, undefined);
  }

  const screen = {
    "GET screen": () => ({ text: "You've used 91% of your weekly limit" }),
  };
  const only = { only: ["answer"] };
  const missed = await judge("claude", screen, only);
  assert.deepEqual(missed.checks["limit-notice"], "failed");
  assert.equal(missed.checks.answer, "passed");
  const seen = await judge("claude", { ...screen, warnings: ["91%"] }, only);
  assert.equal(seen.checks["limit-notice"], "passed");

  for (const [usageResumeAt, state] of [
    [Date.now(), "passed"],
    [null, "failed"],
  ]) {
    const nodes = [{ id: "work", failReason: "usage-limit-exceeded" }];
    const run = await judge(
      "claude",
      { "GET run": () => ({ run: { status: "awaiting-human", nodes, usageResumeAt } }) },
      { only: ["pipeline"] },
    );
    assert.equal(run.reason, "plan-limit");
    assert.equal(run.checks["limit-notice"], state);
  }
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
        "GET reload": () => ({ activity: { state: "idle", limit: { detail: null } } }),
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
  // The question about the folder names no dialog.
  const trust = { requests: [{ ...question().requests[0], options: [{ id: "trust" }] }] };
  const known = await judge(
    "claude",
    {
      "GET requests": (answer, times) =>
        [trust, question("autoModeDefault")][times - 1] ?? answer(),
      "POST answer": (answer, times, body) => given.push(body),
    },
    { only: ["models"] },
  );
  assert.deepEqual(given, [
    { choice: "trust", expectedRevision: 3 },
    { choice: "decline", expectedRevision: 3 },
  ]);
  assert.equal(known.checks.session, "passed");
  const unknown = await judge("claude", { "GET requests": () => question("new") });
  assert.equal(unknown.checks.session, "failed");
});
