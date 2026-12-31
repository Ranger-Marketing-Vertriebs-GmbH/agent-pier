import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  main,
  plan,
  readResult,
  readResults,
  report,
} from "../../scripts/cli-canary/report.mjs";
import { target } from "../../scripts/cli-canary/targets.mjs";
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
      { extra: true },
      // What the check never writes.
      { status: "passed", failures: [failure()] },
      { status: "passed", missingTexts: ["nobody's text"] },
      { status: "error", missingTexts: [text] },
      { status: "failed" },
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

test("a title is known when every part of it is in the listed file", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "../..", file), "utf8");
  assert.ok(source.includes(title) && source.includes("installed Codex"));
  const [found] = read(
    failed("linux", { failures: [failure({ test: `installed Codex > ${title}` })] }),
  ).failures;
  assert.equal(found.test, `installed Codex > ${title}`);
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
  assert.ok(macos.includes("a test this checkout does not know"));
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

test("of two results for one system the failure counts", () => {
  const results = [...both(broken), read(raw("linux"))];
  assert.equal(plan({ cli: "codex", results, issue: null }).action, "open");
});

test("a long list of findings is cut off", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, "../..", file), "utf8");
  const words = [...new Set(source.match(/[a-zA-Z]{3,}/g))].slice(0, 60);
  assert.equal(words.length, 60);
  const failures = words.map((word) => failure({ test: word }));
  const action = plan({
    cli: "codex",
    results: both({ status: "failed", failures }),
    issue: null,
  });
  assert.match(action.body, /- and 30 more/);
  assert.ok(action.body.length < 60_000);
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
  for (const results of [
    [read(raw("linux"))],
    both({}, couldNotRun),
    both(couldNotRun, couldNotRun),
    [],
  ]) {
    const kept = plan({ cli: "codex", results, issue, version: "0.181.0" });
    assert.equal(kept.action, "update");
    assert.equal(kept.comment, null);
    assert.match(kept.body, /Not checked/);
  }
});

test("a newer version that one system could not check keeps title and state", () => {
  const issue = openIssue(both(broken));
  const passed = [read(raw("linux", { version: "0.182.0" }))];
  const kept = plan({ cli: "codex", results: passed, issue });
  assert.equal(kept.title, issue.title);
  assert.equal(kept.comment, null);
  assert.match(kept.body, /0\.182\.0/);
  const after = plan({
    cli: "codex",
    results: both(broken),
    issue: { ...issue, body: kept.body },
  });
  assert.equal(after.comment, null);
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
  const issue = openIssue(both(broken));
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64");
  for (const state of [
    "%%%",
    encode("@everyone"),
    encode({ version: "@everyone", findings: { linux: "x" } }),
    encode({ version: "0.181.0", findings: { linux: ["@everyone"], macos: 7 } }),
    encode({ version: "0.181.0", findings: null }),
  ]) {
    const edited = { ...issue, body: `${marker}\n<!-- state:${state} -->` };
    for (const results of [both(broken), both(), [read(raw("linux"))]]) {
      const action = plan({ cli: "codex", results, issue: edited });
      assert.doesNotMatch(`${action.body}${action.comment}`, /@everyone/);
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
  const { results, rejected } = readResults(root);
  assert.deepEqual(
    results.map(({ system, status }) => [system, status]),
    [["linux", "failed"]],
  );
  assert.equal(rejected, 2);
  assert.deepEqual(readResults(path.join(root, "absent")), {
    results: [],
    rejected: 0,
  });
});

test("the entry reports from the environment of the job", async (t) => {
  const root = folder(t);
  fs.writeFileSync(path.join(root, "linux.json"), JSON.stringify(failed("linux")));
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
