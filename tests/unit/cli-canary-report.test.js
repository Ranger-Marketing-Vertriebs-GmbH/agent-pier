import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main, plan, report } from "../../scripts/cli-canary/report.mjs";
import { readResult, readResults } from "../../scripts/cli-canary/results.mjs";
import { STAGES, isResult } from "../../scripts/cli-canary/result-schema.mjs";
import { CLIS, target } from "../../scripts/cli-canary/targets.mjs";
import { terminalTexts } from "../canary/terminal-texts.js";

const repository = "acme/agentpier";
const runUrl = `https://github.com/${repository}/actions/runs/77`;
const bot = { login: "github-actions[bot]" };
const person = { login: "someone" };
const marker = "<!-- agentpier:cli-canary:codex -->";
const { minVersion } = target("codex");

const file = "tests/integration/codex-activity-native.test.js";
const title = "installed Codex reports working and idle through the request bridge";
const text = terminalTexts.codex[0].text;
const failure = (over = {}) => ({ file, test: title, minVersion: "passed", ...over });

const raw = (system, over = {}) => ({
  schema: 1,
  cli: "codex",
  version: "0.181.0",
  system,
  minVersion,
  status: "passed",
  stage: "tests",
  failures: [],
  missingTexts: [],
  flaky: [],
  unchecked: [],
  ...over,
});
const failed = (system, over = {}) =>
  raw(system, { status: "failed", failures: [failure()], ...over });
const read = (value) => readResult(JSON.stringify(value));
const both = (linux = {}, macos = {}) => [
  read(raw("linux", linux)),
  read(raw("macos", macos)),
];
const broken = { status: "failed", failures: [failure()] };
const couldNotRun = { status: "error", stage: "install" };

function fakeGitHub({ issues = [], labels = [] } = {}) {
  const requests = [];
  const comments = [];
  let number = issues.length;
  const api = async (method, url, body) => {
    requests.push({ method, url, body });
    const route = url.split("?")[0].replace(`/repos/${repository}`, "");
    const query = new URLSearchParams(url.split("?")[1]);
    const missing = () =>
      Object.assign(new Error(`${method} ${url}: HTTP 404`), { status: 404 });
    if (method === "GET" && route === "/issues") {
      const found = issues.filter(
        (issue) =>
          issue.state === "open" &&
          (!query.has("creator") || issue.user.login === query.get("creator")),
      );
      const page = Number(query.get("page") || 1);
      return structuredClone(found.slice((page - 1) * 100, page * 100));
    }
    if (method === "GET" && route.startsWith("/labels/")) {
      if (!labels.includes(route.slice(8))) throw missing();
      return { name: route.slice(8) };
    }
    if (method === "POST" && route === "/labels") {
      labels.push(body.name);
      return body;
    }
    if (method === "POST" && route === "/issues") {
      const issue = { ...body, number: ++number, state: "open", user: bot };
      issues.push(issue);
      return structuredClone(issue);
    }
    const [, id, rest] = /^\/issues\/(\d+)(\/comments)?$/.exec(route) || [];
    const issue = issues.find((one) => one.number === Number(id));
    if (!issue) throw missing();
    if (method === "POST" && rest) {
      comments.push({ number: issue.number, body: body.body });
      return body;
    }
    if (method === "PATCH") return structuredClone(Object.assign(issue, body));
    throw new Error(`Unexpected ${method} ${url}`);
  };
  const writes = () => requests.filter((request) => request.method !== "GET");
  return { api, issues, labels, comments, requests, writes };
}

const expected = (version = "0.181.0") => [{ cli: "codex", version }];
const daily = (github, results, version) =>
  report({
    api: github.api,
    repository,
    runUrl,
    results,
    expected: expected(version),
  });

test("a result of the check is read", () => {
  const result = read(failed("linux", { missingTexts: [text], flaky: [file] }));
  assert.equal(result.status, "failed");
  assert.deepEqual(result.failures, [
    { file, test: title, unknown: false, minVersion: "passed" },
  ]);
  assert.deepEqual(result.missingTexts, [text]);
  assert.deepEqual(result.flaky, [file]);
  assert.equal(result.dropped, 0);
});

test("a result that is not of the check's shape is refused", () => {
  const good = raw("linux");
  const refused = [
    "",
    "not json",
    "null",
    "[]",
    '"text"',
    ...[
      { schema: 2 },
      { cli: "vim" },
      { cli: ["codex"] },
      { version: "1.2.3-beta.1" },
      { version: "1.2.3\n" },
      { version: `1.2.${"9".repeat(100)}` },
      { version: 123 },
      { system: "windows" },
      { minVersion: "0.0.1" },
      { status: "ok" },
      { stage: "@everyone" },
      { failures: {} },
      { failures: [null] },
      { failures: [failure({ test: 1 })] },
      { failures: [failure({ file: 1 })] },
      { failures: [failure({ minVersion: "@team" })] },
      { failures: [{ ...failure(), more: 1 }] },
      { missingTexts: [1] },
      { missingTexts: "Select model" },
      { flaky: [null] },
      { unchecked: [null] },
      { unchecked: undefined },
      { unchecked: [file] },
      { status: "error", unchecked: [file] },
      { extra: true },
      // What the check never writes.
      { status: "passed", failures: [failure()] },
      { status: "passed", missingTexts: ["nobody's text"] },
      { status: "error", missingTexts: [text] },
      { status: "failed" },
      { stage: "install" },
      { stage: "prerequisites" },
      { stage: "start" },
      { status: "failed", stage: "install", failures: [failure()] },
      { status: "failed", stage: "start", failures: [failure()] },
      { status: "failed", failures: Array.from({ length: 500 }, () => failure()) },
    ].map((over) => JSON.stringify({ ...good, ...over })),
    JSON.stringify({ ...good, flaky: undefined }),
    `{"__proto__": {}, ${JSON.stringify(good).slice(1)}`,
    JSON.stringify(good) + " ".repeat(256 * 1024),
  ];
  for (const one of refused) assert.equal(readResult(one), null, one.slice(0, 200));
});

test("unknown names are dropped and counted", () => {
  const result = read(
    failed("linux", {
      failures: [
        failure({ file: "tests/unit/@everyone.test.js" }),
        failure({ test: "@everyone look at [this](https://evil.example)" }),
        failure({ test: `${title} > @nobody` }),
        failure({ test: "`@x`" }),
        failure({ test: "" }),
        failure({ test: null }),
      ],
      missingTexts: ["@everyone", text],
      flaky: ["/etc/passwd"],
    }),
  );
  assert.deepEqual(
    result.failures.map(({ test: name, unknown }) => [name, unknown]),
    [
      [null, true],
      [null, true],
      [null, true],
      [null, true],
      [null, false],
    ],
  );
  assert.deepEqual(result.missingTexts, [text]);
  assert.deepEqual(result.flaky, []);
  assert.equal(result.dropped, 7);
});

const door = "tests/integration/model-vault-e2e.test.js";
const smoke = "tests/matrix/adapter-cli-smoke.test.js";
const reload = "tests/integration/codex-remote-reload-native.test.js";
const openCodeNono = "tests/matrix/nono-opencode-needs.test.js";
const titleOf = (cli, name, test_) =>
  read(
    failed("linux", {
      cli,
      minVersion: target(cli).minVersion,
      failures: [failure({ file: name, test: test_ })],
    }),
  ).failures[0].test;

// Titles the check reported in real runs: most are built from templates.
test("a template title is known with values from the file or the CLI ids", () => {
  for (const [cli, name, one] of [
    [
      "codex",
      smoke,
      "Codex round-trips a exec_command call through the adapter from messages",
    ],
    [
      "codex",
      smoke,
      "Codex round-trips a exec_command call through the adapter from chatCompletions",
    ],
    [
      "codex",
      reload,
      "installed Codex reloads default through the request bridge with history and permissions intact",
    ],
    [
      "codex",
      reload,
      "installed Codex reloads yolo through the request bridge with history and permissions intact",
    ],
    [
      "codex",
      "tests/matrix/nono-cli-needs.test.js",
      "Codex's app server starts in a sandbox with a managed account's linked folders",
    ],
    [
      "opencode",
      openCodeNono,
      "a headless OpenCode 2 run works under a profile without the temporary folder",
    ],
    [
      "opencode",
      openCodeNono,
      "a sandboxed OpenCode 2 session under a profile with it, where a link was planted",
    ],
    ["opencode", door, "opencode openrouter answers through the door"],
    ["opencode", door, "opencode endpoint-own-header answers through the door"],
    ["opencode", door, "opencode adapter-route answers through the door"],
  ])
    assert.equal(titleOf(cli, name, one), one);
});

test("only the titles of test calls are known", () => {
  for (const one of [
    "installed Codex",
    "node:test",
    "codex @everyone answers through the door",
    "vim adapter-route answers through the door",
    `codex ${"x".repeat(300)} answers through the door`,
  ])
    assert.equal(titleOf("codex", door, one), null, one);
  const both_ =
    "a down vault gives the readable 502 > a down vault gives the readable 502";
  assert.equal(titleOf("codex", door, both_), both_);
});

test("tests with unknown titles are counted per file and told apart", () => {
  const unnamed = (...names) =>
    both({ status: "failed", failures: names.map((n) => failure({ test: n })) });
  const issue = openIssue(unnamed("secret one", "secret two"));
  assert.ok(issue.body.includes(`\`${file}\`: 2 tests this checkout does not know`));
  assert.doesNotMatch(issue.body, /secret/);
  const state = Buffer.from(/<!-- state:(\S+) -->/.exec(issue.body)[1], "base64");
  assert.doesNotMatch(String(state), /secret/);
  const same = plan({
    cli: "codex",
    results: unnamed("secret two", "secret one"),
    issue,
  });
  assert.equal(same.comment, null);
  const other = plan({
    cli: "codex",
    results: unnamed("secret one", "secret six"),
    issue,
  });
  assert.match(other.comment, /findings changed/);
});

test("no listed text can leave its code span", () => {
  for (const { text: one } of Object.values(terminalTexts).flat())
    assert.doesNotMatch(one, /[`\r\n]/);
});

test("a finding opens an issue with what both systems found", () => {
  const results = both(
    { status: "failed", failures: [failure()], missingTexts: [text] },
    {
      status: "failed",
      failures: [
        failure({ minVersion: "failed" }),
        failure({ test: null, minVersion: "unknown" }),
        failure({ test: "no such test" }),
      ],
    },
  );
  const action = plan({ cli: "codex", results, issue: null, repository, runUrl });
  assert.equal(action.action, "open");
  assert.equal(action.title, "CLI canary: Codex 0.181.0 does not work with AgentPier");
  assert.equal(action.comment, null);
  const [head, linux, macos] = action.body.split(/^### (?:Linux|macOS)$/m);
  assert.ok(head.startsWith(`${marker}\n<!-- state:`));
  assert.match(head, /Codex 0\.181\.0/);
  assert.ok(head.includes(`\`minVersion\` is ${minVersion}`));
  assert.ok(linux.includes(`\`${file}\`: \`${title}\``));
  assert.ok(linux.includes(`Passes with ${minVersion}`));
  assert.ok(linux.includes(`\`${text}\``));
  assert.ok(
    macos.includes(
      `Also fails with ${minVersion}: probably AgentPier or the runner, not this release`,
    ),
  );
  assert.ok(macos.includes("no failed test to name"));
  assert.ok(macos.includes("1 test this checkout does not know"));
  assert.ok(!action.body.includes("no such test"));
  assert.ok(action.body.includes(runUrl));
  assert.ok(
    action.body.includes(
      `https://github.com/${repository}/blob/main/docs/cli-updates.md`,
    ),
  );
});

test("a missing text alone is a finding", () => {
  const results = both({ status: "failed", missingTexts: [text] });
  assert.equal(plan({ cli: "codex", results, issue: null }).action, "open");
});

test("a finding on one system is reported while the other was not checked", () => {
  for (const results of [
    [read(failed("linux"))],
    both(broken, couldNotRun),
    [read(failed("linux")), null],
  ]) {
    const action = plan({ cli: "codex", results, issue: null });
    assert.equal(action.action, "open");
    assert.match(action.body.split("### macOS")[1], /Not checked/);
    assert.ok(action.body.includes(title));
  }
});

test("passes, errors and missing results open nothing", () => {
  for (const results of [both(), both(couldNotRun, couldNotRun), []])
    assert.equal(plan({ cli: "codex", results, issue: null }).action, "none");
});

test("results of another CLI or version are not used", () => {
  const results = [read(failed("linux", { version: "9.9.9" }))];
  const action = plan({ cli: "codex", results, issue: null, version: "0.181.0" });
  assert.equal(action.action, "none");
  const other = plan({ cli: "claude", results: [read(failed("linux"))], issue: null });
  assert.equal(other.action, "none");
});

test("the schema is one for the check and the report", () => {
  assert.deepEqual(STAGES, ["install", "start", "prerequisites", "tests"]);
  assert.ok(isResult(raw("linux")));
  assert.ok(isResult(raw("linux", { status: "failed", stage: "start" })));
  assert.ok(isResult(raw("linux", { status: "error", stage: "start" })));
  assert.ok(!isResult(raw("linux", { stage: "start" })));
});

test("a release that does not start is a finding", () => {
  const stuck = { status: "failed", stage: "start" };
  const action = plan({ cli: "codex", results: both({}, stuck), issue: null });
  assert.equal(action.action, "open");
  const macos = action.body.split("### macOS")[1];
  assert.match(macos, /Codex 0\.181\.0 does not start on macOS/);
  assert.doesNotMatch(macos, /naming nothing/);
  const issue = { ...openIssue(both(broken)), body: action.body };
  const kept = plan({ cli: "codex", results: [read(raw("linux"))], issue });
  assert.match(kept.body, /does not start on macOS/);
  const changed = plan({ cli: "codex", results: both({}, broken), issue });
  assert.match(changed.comment, /findings changed/);
});

test("of several results for one system none counts", () => {
  const results = [...both(broken), read(raw("linux"))];
  assert.equal(plan({ cli: "codex", results, issue: null }).action, "none");
  const open = plan({ cli: "codex", results, issue: openIssue(both(broken)) });
  assert.equal(open.action, "update");
  assert.match(open.body.split("### macOS")[0], /Not checked/);
});

test("a body that would be too long names fewer tests", () => {
  const names = ["claude", "codex", "opencode"].flatMap((cli) =>
    ["openrouter", "zai", "adapter-route", "endpoint-own-header"].map(
      (kind) => `${cli} ${kind} answers through the door`,
    ),
  );
  const failures = names.map((one) => failure({ file: door, test: one }));
  const results = both({ status: "failed", failures });
  const full = plan({ cli: "codex", results, issue: null });
  assert.doesNotMatch(full.body, /more$/m);
  const budget = full.body.length - 100;
  const cut = plan({ cli: "codex", results, issue: null, bodyBudget: budget });
  assert.ok(cut.body.length <= budget);
  assert.match(cut.body, /- and \d+ more/);
  const again = plan({
    cli: "codex",
    results,
    issue: { ...openIssue(results), body: cut.body },
  });
  assert.equal(again.comment, null);
});

test("an open issue says when nothing fails any more", () => {
  const issue = openIssue(both(broken));
  const kept = plan({ cli: "codex", results: both({}, couldNotRun), issue });
  assert.match(kept.body, /found nothing that fails/);
  assert.match(kept.body, /both systems pass in one run/);
  const open = plan({ cli: "codex", results: both(broken), issue });
  assert.doesNotMatch(open.body, /found nothing that fails/);
});

test("a check that could not run names its stage", () => {
  const action = plan({ cli: "codex", results: both(broken, couldNotRun), issue: null });
  assert.match(
    action.body.split("### macOS")[1],
    /the check could not run \(stage `install`\)/,
  );
});

test("a missing text names the parser that needs it", () => {
  const results = both({ status: "failed", missingTexts: [text] });
  const { body } = plan({ cli: "codex", results, issue: null });
  assert.ok(
    body.includes(`\`${text}\` (needed by \`${terminalTexts.codex[0].parser}\`)`),
  );
});

test("a damaged state is written anew without a comment", () => {
  const issue = openIssue(both(broken));
  const state = JSON.parse(
    Buffer.from(/<!-- state:(\S+) -->/.exec(issue.body)[1], "base64"),
  );
  state.systems.linux.keys = "damaged";
  const body = (value) =>
    `${marker}\n<!-- state:${Buffer.from(value).toString("base64")} -->`;
  for (const damaged of [`${marker}\nno state`, body("{"), body(JSON.stringify(state))]) {
    const action = plan({
      cli: "codex",
      results: both(broken),
      issue: { ...issue, body: damaged },
    });
    assert.equal(action.action, "update");
    assert.equal(action.comment, null, damaged);
  }
});

test("a long list of findings is cut off, in the body and its state", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "../..", door), "utf8");
  const words = [...new Set(source.match(/(?<=")[a-zA-Z-]{3,}(?=")/g))];
  const failures = ["claude", "codex", "opencode"]
    .flatMap((cli) => words.map((word) => `${cli} ${word} answers through the door`))
    .slice(0, 100)
    .map((one) => failure({ file: door, test: one }));
  assert.ok(failures.length > 60);
  const results = both({ status: "failed", failures }, { status: "failed", failures });
  const action = plan({ cli: "codex", results, issue: null, repository, runUrl });
  assert.match(action.body, new RegExp(`- and ${failures.length - 30} more`));
  assert.ok(action.body.length < 60_000, String(action.body.length));
});

const openIssue = (results) => {
  const { title: heading, body } = plan({ cli: "codex", results, issue: null });
  return { number: 1, state: "open", user: bot, title: heading, body };
};

test("only a pass of both systems closes, and the comment names the version", () => {
  const issue = openIssue(both(broken));
  const closed = plan({ cli: "codex", results: both(), issue, runUrl });
  assert.equal(closed.action, "close");
  assert.match(closed.comment, /Codex 0\.181\.0/);
  assert.ok(closed.comment.includes(runUrl));
  for (const results of [[read(raw("linux"))], both({}, couldNotRun)]) {
    const kept = plan({ cli: "codex", results, issue, version: "0.181.0" });
    assert.equal(kept.action, "update");
    assert.match(kept.body, /Not checked/);
  }
});

test("an issue is left untouched when no system was checked", () => {
  const issue = openIssue(both(broken));
  for (const results of [both(couldNotRun, couldNotRun), []]) {
    const kept = plan({ cli: "codex", results, issue, version: "0.182.0" });
    assert.equal(kept.action, "none");
  }
});

test("the findings of a system that was not checked stay, marked as earlier", () => {
  const issue = {
    ...openIssue(both(broken)),
    body: plan({
      cli: "codex",
      results: both(broken, { status: "failed", missingTexts: [text] }),
      issue: null,
      repository,
      runUrl,
    }).body,
  };
  const later = runUrl.replace("77", "78");
  const at = (version, ...results) =>
    plan({ cli: "codex", results, issue, version, repository, runUrl: later });
  const next = at("0.182.0", read(failed("linux", { version: "0.182.0" })));
  const macos = next.body.split("### macOS")[1];
  assert.match(macos, /Not checked in this run/);
  assert.match(macos, /Codex 0\.181\.0/);
  assert.ok(macos.includes(runUrl));
  assert.ok(macos.includes(`\`${text}\``));
  assert.match(next.title, /0\.182\.0/);

  // Linux passes, macOS is still unknown: the title keeps the version that broke.
  const passed = at("0.182.0", read(raw("linux", { version: "0.182.0" })));
  assert.equal(passed.title, issue.title);
  assert.match(passed.comment, /findings changed/);
  assert.match(passed.body.split("### macOS")[1], /Codex 0\.181\.0/);
  const again = plan({
    cli: "codex",
    results: [read(raw("linux", { version: "0.182.0" }))],
    issue: { ...issue, body: passed.body },
    repository,
    runUrl: later,
  });
  assert.equal(again.comment, null);
  assert.ok(again.body.split("### macOS")[1].includes(runUrl));
});

test("a system that could not be checked changes no set of findings", () => {
  const issue = openIssue(both(broken, broken));
  const partly = plan({ cli: "codex", results: both(broken, couldNotRun), issue });
  assert.equal(partly.action, "update");
  assert.equal(partly.comment, null);
  const again = plan({
    cli: "codex",
    results: both(broken, broken),
    issue: { ...issue, body: partly.body },
  });
  assert.equal(again.comment, null);
});

test("files the check did not reach are counted, and change no set of findings", async () => {
  const other = "tests/integration/provider-history.test.js";
  const late = failure({ file: other, test: null });
  const all = { status: "failed", failures: [failure(), late] };
  const count = target("codex").files.length;
  const issue = openIssue(both(all));
  assert.doesNotMatch(issue.body, /not reached/);
  const next = (over) => {
    const action = plan({ cli: "codex", results: both(over), issue });
    assert.equal(action.action, "update");
    issue.body = action.body;
    return action;
  };
  // What fits into the time differs from day to day.
  const partly = next({ ...broken, unchecked: [other, "tests/unlisted.test.js"] });
  assert.equal(partly.comment, null);
  const said = `1 of ${count} test files was not reached in the time of the check`;
  assert.ok(partly.body.split("### macOS")[0].includes(said), partly.body);
  assert.equal(
    next({ ...all, unchecked: ["tests/matrix/nono-cli-needs.test.js"] }).comment,
    null,
  );
  assert.equal(next(all).comment, null);
  // A finding that is gone counts once everything was reached, a new one at once.
  assert.equal(next({ ...broken, unchecked: [other] }).comment, null);
  assert.match(next(broken).comment, /findings changed/);
  assert.match(
    next({ ...broken, missingTexts: [text], unchecked: [other] }).comment,
    /findings changed/,
  );
  const summary = await report({
    api: fakeGitHub().api,
    repository,
    runUrl,
    results: both({ ...broken, unchecked: [other] }),
    expected: expected(),
  });
  assert.ok(summary.includes(said));
});

test("a changed set of findings gets a comment", () => {
  const issue = openIssue(both(broken));
  const more = plan({ cli: "codex", results: both(broken, broken), issue });
  assert.equal(more.action, "update");
  assert.match(more.comment, /findings changed/);
  const swapped = plan({
    cli: "codex",
    results: both({ status: "failed", missingTexts: [text] }),
    issue,
  });
  assert.match(swapped.comment, /findings changed/);
});

test("state that someone edited is validated", () => {
  const issue = openIssue(both(broken, broken));
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
  const record = {
    version: "0.181.0",
    minVersion,
    run: "77",
    start: false,
    keys: ["0123456789abcdef"],
    rows: [[file, title, 0, [["passed", 1]]]],
    more: 0,
    texts: [],
  };
  const hostile = "@everyone";
  for (const state of [
    "%%%",
    encode(hostile),
    encode({ version: hostile, systems: {} }),
    encode({ version: "0.181.0", systems: null }),
    ...[
      { version: hostile },
      { minVersion: hostile },
      { run: hostile },
      { keys: [hostile] },
      { rows: [[hostile, null, 0, []]] },
      { rows: [[file, hostile, 0, [["passed", 1]]]] },
      { rows: [[file, null, hostile, []]] },
      { rows: [[file, null, 1, [[hostile, 1]]]] },
      { rows: [[file, null, 1, [["passed", hostile]]]] },
      { rows: hostile },
      { more: hostile },
      { texts: [hostile] },
      { start: hostile },
    ].map((over) =>
      encode({ version: "0.181.0", systems: { macos: { ...record, ...over } } }),
    ),
  ]) {
    const edited = { ...issue, body: `${marker}\n<!-- state:${state} -->` };
    for (const results of [both(broken), both(), [read(raw("linux"))]]) {
      const action = plan({ cli: "codex", results, issue: edited, repository, runUrl });
      assert.doesNotMatch(`${action.body}${action.comment}`, /@everyone/, state);
    }
  }
});

test("an issue someone else wrote is not ours", () => {
  const issue = { ...openIssue(both(broken)), user: person };
  assert.equal(plan({ cli: "codex", results: both(broken), issue }).action, "open");
  assert.equal(plan({ cli: "codex", results: both(), issue }).action, "none");
});

test("one issue is opened, kept, commented, closed and opened anew", async () => {
  const github = fakeGitHub();
  const at = (version) => both({ ...broken, version }, { version });

  await daily(github, at("0.181.0"));
  assert.deepEqual(
    github.writes().map(({ method, url }) => [method, url]),
    [
      ["POST", `/repos/${repository}/labels`],
      ["POST", `/repos/${repository}/issues`],
    ],
  );
  assert.deepEqual(github.issues[0].labels, ["cli-canary"]);

  await daily(github, at("0.181.0"));
  assert.equal(github.issues.length, 1);
  assert.deepEqual(github.comments, []);

  await daily(github, at("0.182.0"), "0.182.0");
  assert.equal(github.issues.length, 1);
  assert.equal(github.comments.length, 1);
  assert.match(github.comments[0].body, /0\.182\.0/);
  assert.match(github.issues[0].title, /0\.182\.0/);

  await daily(github, both({ version: "0.183.0" }, { version: "0.183.0" }), "0.183.0");
  assert.equal(github.issues[0].state, "closed");
  assert.equal(github.comments.length, 2);
  assert.match(github.comments[1].body, /0\.183\.0/);

  await daily(github, at("0.184.0"), "0.184.0");
  assert.equal(github.issues.length, 2);
  assert.equal(github.issues[0].state, "closed");
  assert.equal(github.issues[1].state, "open");
  assert.equal(github.labels.length, 1);
});

test("only our own open issue is used, whatever carries the marker", async () => {
  const body = openIssue(both(broken)).body;
  const filler = Array.from({ length: 100 }, (_, index) => ({
    number: index + 1,
    state: "open",
    user: bot,
    title: "other",
    body: index === 0 ? null : "other",
  }));
  const github = fakeGitHub({
    labels: ["cli-canary"],
    issues: [
      ...filler,
      { number: 101, state: "open", user: person, title: "forged", body },
      { number: 102, state: "open", user: bot, title: "pull", body, pull_request: {} },
      { number: 103, state: "closed", user: bot, title: "old", body },
      // Relabelled by a person, and with words of theirs above the marker.
      { number: 104, state: "open", user: bot, labels: [], body: `Seen.\n${body}` },
    ],
  });
  await daily(github, both());
  assert.deepEqual(
    github.writes().map(({ method, url }) => [method, url]),
    [
      ["POST", `/repos/${repository}/issues/104/comments`],
      ["PATCH", `/repos/${repository}/issues/104`],
    ],
  );
});

test("a run by hand or without results touches no issue", async () => {
  const github = fakeGitHub();
  const summary = await report({
    api: github.api,
    repository,
    runUrl,
    results: both(broken),
    expected: expected(),
    summaryOnly: true,
  });
  assert.deepEqual(github.requests, []);
  assert.match(summary, /Codex 0\.181\.0/);
  assert.ok(summary.includes(title));

  const missing = await daily(github, []);
  assert.deepEqual(github.writes(), []);
  assert.match(missing, /not checked/i);

  const open = fakeGitHub({ issues: [openIssue(both(broken))] });
  const untouched = await daily(open, both(couldNotRun, couldNotRun));
  assert.deepEqual(open.writes(), []);
  assert.match(untouched, /left untouched/);
});

test("the summary counts what was refused and dropped", async () => {
  const github = fakeGitHub();
  const dropped = read(
    failed("linux", { failures: [failure({ test: "@everyone" })], flaky: ["@x"] }),
  );
  const summary = await report({
    api: github.api,
    repository,
    runUrl,
    results: [dropped],
    expected: expected(),
    rejected: 3,
  });
  assert.match(summary, /3 result file\(s\) refused/);
  assert.match(summary, /2 unknown name\(s\) dropped/);
  assert.doesNotMatch(`${summary}${JSON.stringify(github.writes())}`, /@everyone|@x/);
});

test("expected versions and the run address are checked", async () => {
  const github = fakeGitHub();
  const options = { api: github.api, repository, runUrl, results: both(broken) };
  for (const bad of [
    undefined,
    {},
    [{ cli: "vim", version: "1.0.0" }],
    [{ cli: "codex", version: "latest" }],
  ])
    await assert.rejects(report({ ...options, expected: bad }), /expected/i);
  await assert.rejects(
    report({ ...options, expected: expected(), runUrl: "https://evil.example/x" }),
    /run/i,
  );
  assert.deepEqual(github.requests, []);
});

function folder(t) {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), "canary-report-"));
  t.after(() => fs.rmSync(made, { recursive: true, force: true }));
  return made;
}

test("result files are read from the folders of the artifacts", (t) => {
  const root = folder(t);
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  };
  write("canary-codex-linux/result.json", JSON.stringify(failed("linux")));
  write("canary-codex-linux/result.json.log", "output");
  write("canary-codex-macos/result.json", "nonsense");
  write("huge.json", " ".repeat(300 * 1024));
  const outside = folder(t);
  fs.writeFileSync(path.join(outside, "linked.json"), JSON.stringify(raw("macos")));
  fs.symlinkSync(path.join(outside, "linked.json"), path.join(root, "linked.json"));
  fs.symlinkSync(outside, path.join(root, "linked"));
  const { results, rejected, misplaced } = readResults(root);
  assert.deepEqual(
    results.map(({ system, status }) => [system, status]),
    [["linux", "failed"]],
  );
  assert.equal(rejected, 2);
  assert.deepEqual(misplaced, []);
  assert.deepEqual(readResults(path.join(root, "absent")), {
    results: [],
    rejected: 0,
    misplaced: [],
    repeated: [],
  });
});

function deliver(root, files) {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
}

test("a result counts only under the name of its CLI and system", async (t) => {
  const root = folder(t);
  const linux = JSON.stringify(failed("linux"));
  const wrong = [
    "canary-codex-macos/codex-linux.json",
    "canary-claude-linux/result.json",
    "canary-codex-macos/canary-codex-linux/result.json",
    "result.json",
    "not-canary-codex-linux-2/result.json",
  ];
  deliver(root, {
    ...Object.fromEntries(wrong.map((name) => [name, linux])),
    "canary-codex-linux/result.json": linux,
    "codex-macos.json": JSON.stringify(failed("macos")),
  });
  const { results, misplaced } = readResults(root);
  assert.equal(results.length, 2);
  assert.equal(misplaced.length, wrong.length);
  const summary = await report({
    api: fakeGitHub().api,
    repository,
    runUrl,
    results: [],
    expected: expected(),
    misplaced: misplaced.slice(0, 1),
  });
  assert.match(summary, /Dropped a result for Codex on Linux/);
});

test("several results for one system are all refused and counted", async (t) => {
  const root = folder(t);
  const many = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [
      `canary-codex-linux/${index}.json`,
      JSON.stringify(failed("linux")),
    ]),
  );
  deliver(root, { ...many, "codex-macos.json": JSON.stringify(failed("macos")) });
  const found = readResults(root);
  assert.deepEqual(
    found.results.map(({ system }) => system),
    ["macos"],
  );
  assert.deepEqual(found.repeated, [{ cli: "codex", system: "linux", files: 20 }]);
  const summary = await report({
    api: fakeGitHub().api,
    repository,
    runUrl,
    expected: expected(),
    ...found,
  });
  assert.match(summary, /Refused 20 results for Codex on Linux/);
  assert.match(summary.split("### Linux")[1], /Not checked/);
});

test("the entry reports from the environment of the job", async (t) => {
  const root = folder(t);
  fs.writeFileSync(path.join(root, "codex-linux.json"), JSON.stringify(failed("linux")));
  const summaryFile = path.join(root, "summary.md");
  const env = {
    GITHUB_REPOSITORY: repository,
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_RUN_ID: "77",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_STEP_SUMMARY: summaryFile,
    GITHUB_TOKEN: "stub",
    CANARY_EXPECTED: JSON.stringify(expected()),
  };
  const github = fakeGitHub();
  const run = (over) =>
    main([root], { env: { ...env, ...over }, api: github.api, print: () => {} });
  for (const over of [
    { CANARY_CLI: "codex" },
    { CANARY_VERSION: "0.181.0" },
    { GITHUB_EVENT_NAME: "pull_request" },
  ])
    await run(over);
  assert.deepEqual(github.requests, []);
  await run({ GITHUB_EVENT_NAME: "workflow_dispatch", CANARY_CLI: "" });
  assert.equal(github.issues.length, 1);
  assert.ok(github.issues[0].body.includes(runUrl));
  assert.match(fs.readFileSync(summaryFile, "utf8"), /Codex 0\.181\.0/);
  await assert.rejects(run({ CANARY_EXPECTED: "" }), /expected/i);
});

test("unnamed failures of one file keep both comparisons with minVersion", () => {
  const results = both({
    status: "failed",
    failures: [
      failure({ test: "not in the file", minVersion: "failed" }),
      failure({ test: "not there either", minVersion: "passed" }),
    ],
  });
  const { body } = plan({ cli: "codex", results, issue: null });
  assert.ok(body.includes(`Also fails with ${minVersion}`));
  assert.ok(body.includes(`Passes with ${minVersion}`));
});

const three = CLIS.map((cli) => ({ cli, version: "9.0.0" }));
const allBroken = CLIS.flatMap((cli) =>
  ["linux", "macos"].map((system) =>
    read(
      raw(system, {
        cli,
        version: "9.0.0",
        minVersion: target(cli).minVersion,
        status: "failed",
        stage: "start",
      }),
    ),
  ),
);
test("a CLI whose version npm did not tell is not checked, the others are", async () => {
  const issue = openIssue(both(broken));
  const github = fakeGitHub({ issues: [issue] });
  const summary = await report({
    api: github.api,
    repository,
    runUrl,
    results: allBroken,
    expected: [
      { cli: "claude", version: "9.0.0" },
      { cli: "codex", version: null },
    ],
  });
  assert.match(
    summary,
    /## Codex\n\nNot checked: npm did not name its newest release\. No issue is touched\./,
  );
  assert.equal(github.issues.length, 2);
  assert.match(github.issues[1].title, /Claude Code/);
  assert.equal(github.issues[0].body, issue.body);
});

test("a run for an older release than the issue names leaves it alone", async () => {
  const at = (version, over = broken) => both({ ...over, version }, { version });
  const github = fakeGitHub();
  await daily(github, at("0.182.0"), "0.182.0");
  const before = structuredClone(github.issues);
  const { length } = github.writes();
  for (const over of [{}, broken])
    for (const version of ["0.181.0", "0.99.99", "0.181.10"]) {
      const summary = await daily(github, at(version, over), version);
      assert.match(summary, /about a newer release, it is left untouched/);
    }
  assert.equal(github.writes().length, length);
  assert.deepEqual(github.issues, before);
  // Compared as numbers: 0.182.10 is newer than 0.182.9.
  await daily(github, at("0.182.9"), "0.182.9");
  await daily(github, at("0.182.10", {}), "0.182.10");
  assert.equal(github.issues[0].state, "closed");
});

const issueOf = (cli, number) => ({
  number,
  state: "open",
  user: bot,
  title: "old",
  body: `<!-- agentpier:cli-canary:${cli} -->`,
});

test("a failed request of one CLI stops none of the others", async () => {
  const github = fakeGitHub({ issues: [issueOf("claude", 1)] });
  const api = async (method, url, body) => {
    if (method === "PATCH") throw new Error("HTTP 502 <secret response>");
    return github.api(method, url, body);
  };
  const failure_ = await report({
    api,
    repository,
    runUrl,
    results: allBroken,
    expected: three,
  }).catch((error) => error);
  assert.ok(failure_ instanceof Error);
  assert.match(failure_.message, /502/);
  assert.equal(github.issues.length, 3);
  assert.match(failure_.summary, /## Claude Code 9\.0\.0\n\nResult: the issue could not/);
  assert.match(failure_.summary, /## OpenCode 9\.0\.0\n\nResult: issue opened/);
  assert.doesNotMatch(failure_.summary, /secret response/);
});

test("the summary is written also when GitHub cannot be asked", async (t) => {
  const root = folder(t);
  deliver(root, { "codex-linux.json": JSON.stringify(failed("linux")) });
  const printed = [];
  const env = {
    GITHUB_REPOSITORY: repository,
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_RUN_ID: "77",
    GITHUB_STEP_SUMMARY: path.join(root, "summary.md"),
    CANARY_EXPECTED: JSON.stringify(expected()),
  };
  const api = async () => {
    throw new Error("HTTP 500");
  };
  await assert.rejects(
    main([root], { env, api, print: (one) => printed.push(one) }),
    /500/,
  );
  assert.match(printed.join(), /could not be read/);
  assert.match(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8"), /Codex 0\.181\.0/);
});

test("a second open issue of a CLI is closed", async () => {
  const body = openIssue(both(broken)).body;
  const issues = [1, 2].map((number) => ({ ...issueOf("codex", number), body }));
  const idle = fakeGitHub({ issues: structuredClone(issues) });
  await daily(idle, []);
  assert.deepEqual(idle.writes(), []);
  const github = fakeGitHub({ issues });
  await daily(github, both(broken));
  assert.deepEqual(
    github.issues.map(({ state }) => state),
    ["open", "closed"],
  );
  assert.deepEqual(
    github.comments.map(({ number, body: one }) => [number, /#1\b/.test(one)]),
    [[2, true]],
  );
});

test("the summary names ignored versions and flaky files", async () => {
  const summary = await report({
    api: fakeGitHub().api,
    repository,
    runUrl,
    results: [
      read(raw("linux", { flaky: [file] })),
      read(raw("macos", { version: "0.9.0" })),
    ],
    expected: expected(),
  });
  assert.match(
    summary,
    /Ignored a result for Codex on macOS: it is for 0\.9\.0, not 0\.181\.0/,
  );
  assert.ok(summary.includes(`Passed only when run again on Linux: \`${file}\``));
});

test("a pass closes every open issue of the CLI with the same words", async () => {
  const body = openIssue(both(broken)).body;
  const issues = [1, 2].map((number) => ({ ...issueOf("codex", number), body }));
  const github = fakeGitHub({ issues });
  await daily(github, both());
  assert.deepEqual(
    github.issues.map(({ state, state_reason: why }) => [state, why]),
    [
      ["closed", "completed"],
      ["closed", "completed"],
    ],
  );
  assert.equal(github.comments.length, 2);
  for (const { body: one } of github.comments) assert.match(one, /passes on Linux/);
});

test("the summary tells a failed second issue from a failed first one", async () => {
  const body = openIssue(both(broken)).body;
  for (const [results, outcome] of [
    [both(broken), "issue updated"],
    [both(), "issue closed"],
  ]) {
    const issues = [1, 2].map((number) => ({ ...issueOf("codex", number), body }));
    const github = fakeGitHub({ issues });
    const api = async (method, url, sent) => {
      if (url.includes("/issues/2")) throw new Error("HTTP 502");
      return github.api(method, url, sent);
    };
    const error = await report({
      api,
      repository,
      runUrl,
      results,
      expected: expected(),
    }).catch((thrown) => thrown);
    assert.match(error.message, /502/);
    assert.ok(
      error.summary.includes(
        `Result: ${outcome}. A second issue could not be closed; the job's log says why.`,
      ),
    );
  }
});
