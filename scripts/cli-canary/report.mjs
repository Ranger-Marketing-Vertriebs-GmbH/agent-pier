// Keeps one GitHub issue per coding CLI whose newest release does not work with
// AgentPier, from the result files of check.mjs (docs/testing.md):
//   node scripts/cli-canary/report.mjs <folder with results>
// The result files come from jobs that ran third-party code, and the repository is
// public: an issue holds nothing of them but names found in our own lists and version
// numbers. CANARY_EXPECTED holds the output of the `versions` job ([{ cli, version }]);
// only results for these versions count. With CANARY_CLI or CANARY_VERSION set (a run
// by hand) or on a pull request, the run writes its summary and touches no issue.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { githubApi, readState } from "../ci-advisory-report.mjs";
import { terminalTexts } from "../../tests/canary/terminal-texts.js";
import { CLIS, SYSTEMS, target } from "./targets.mjs";

export const label = "cli-canary";
const marker = (cli) => `<!-- agentpier:cli-canary:${cli} -->`;
const author = "github-actions[bot]";
const checkout = fileURLToPath(new URL("../..", import.meta.url));
const resultBytes = 256 * 1024;
// Far above what the check can find; more is not its file.
const limits = { failures: 200, missingTexts: 100, flaky: 100 };
const shown = 30;
const systemNames = { linux: "Linux", macos: "macOS" };
const release = /^\d+\.\d+\.\d+$/;
const isRelease = (value) =>
  typeof value === "string" && value.length <= 32 && release.test(value);
const runAddress = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/;

const hasKeys = (value, keys) =>
  Boolean(value) &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();
const list = (value, limit, item) =>
  Array.isArray(value) && value.length <= limit && value.every(item);
const string = (value) => typeof value === "string";

const resultKeys = [
  ...["schema", "cli", "version", "system", "minVersion", "status", "stage"],
  ...Object.keys(limits),
];
const isFailure = (value) =>
  hasKeys(value, ["file", "test", "minVersion"]) &&
  string(value.file) &&
  (value.test === null || string(value.test)) &&
  ["passed", "failed", "unknown"].includes(value.minVersion);

function isResult(value) {
  if (!hasKeys(value, resultKeys) || value.schema !== 1) return false;
  const { cli, version, system, status, stage, failures, missingTexts, flaky } = value;
  if (!CLIS.includes(cli) || !SYSTEMS.includes(system) || !isRelease(version))
    return false;
  if (value.minVersion !== target(cli).minVersion) return false;
  if (!["passed", "failed", "error"].includes(status)) return false;
  if (!["install", "prerequisites", "tests"].includes(stage)) return false;
  if (!list(failures, limits.failures, isFailure)) return false;
  if (!list(missingTexts, limits.missingTexts, string)) return false;
  if (!list(flaky, limits.flaky, string)) return false;
  // check.mjs names findings exactly when the status is `failed`.
  return Boolean(failures.length || missingTexts.length) === (status === "failed");
}

// A title may be printed when the listed file holds it, every part of `a > b` for
// itself, and it cannot leave a code span.
const printable = /^[^`\p{Cc}\p{Cf}\u2028\u2029]{1,200}$/u;
const knownTitle = (title, source) =>
  title.split(" > ").every((part) => printable.test(part) && source.includes(part));

/**
 * The content of one result file, or null when it is not what check.mjs writes. Names
 * that are not in our lists are dropped and counted; a failure of a listed file keeps
 * its file and is marked `unknown` when its title is not in it.
 */
export function readResult(text, { root = checkout } = {}) {
  if (Buffer.byteLength(text) > resultBytes) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isResult(value)) return null;
  const files = new Set(target(value.cli).files.map(({ file }) => file));
  const texts = new Set(terminalTexts[value.cli].map(({ text: one }) => one));
  const sources = new Map();
  const source = (file) => {
    if (!sources.has(file))
      sources.set(file, fs.readFileSync(path.join(root, file), "utf8"));
    return sources.get(file);
  };
  let dropped = 0;
  const keep = (names, known) =>
    names.filter((name) => known.has(name) || (dropped++, false));
  const failures = value.failures.flatMap(({ file, test, minVersion }) => {
    if (!files.has(file)) {
      dropped++;
      return [];
    }
    const unknown = test !== null && !knownTitle(test, source(file));
    if (unknown) dropped++;
    return [{ file, test: unknown ? null : test, unknown, minVersion }];
  });
  const missingTexts = keep(value.missingTexts, texts);
  const flaky = keep(value.flaky, files);
  return { ...value, failures, missingTexts, flaky, dropped };
}

const unique = (entries, key) => [
  ...new Map(entries.map((entry) => [key(entry), entry])).values(),
];
const failureKey = ({ file, test, unknown }) => JSON.stringify([file, test, unknown]);

/**
 * Per system what its results say, or null when it was not checked. Of several results
 * for one system the findings count: none of them can take another one's away.
 */
function bySystem(cli, version, results) {
  return Object.fromEntries(
    SYSTEMS.map((system) => {
      const own = results.filter(
        (result) =>
          result?.cli === cli &&
          result.version === version &&
          result.system === system &&
          result.status !== "error",
      );
      if (!own.length) return [system, null];
      return [
        system,
        {
          failed: own.some((result) => result.status === "failed"),
          failures: unique(
            own.flatMap((result) => result.failures),
            (failure) => failureKey(failure) + failure.minVersion,
          ),
          missingTexts: [...new Set(own.flatMap((result) => result.missingTexts))],
        },
      ];
    }),
  );
}

// The set of findings of a system, as short hashes: the state is compared, never shown.
const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);
function findingsOf(found) {
  if (!found.failed) return [];
  const keys = [
    ...found.failures.map(failureKey),
    ...found.missingTexts.map((text) => JSON.stringify(["text", text])),
  ];
  return [...new Set((keys.length ? keys : ["unnamed"]).map(hash))].sort();
}

const encode = (state) => Buffer.from(JSON.stringify(state)).toString("base64");

/** The state of our own issue; people with write access can edit it. */
function trustedState(body) {
  const { version, findings } = readState(body);
  if (!isRelease(version)) return null;
  const of = (system) => {
    const keys = findings?.[system];
    return Array.isArray(keys) && keys.length <= 400
      ? keys.filter((key) => /^[0-9a-f]{16}$/.test(key)).sort()
      : [];
  };
  return {
    version,
    findings: Object.fromEntries(SYSTEMS.map((system) => [system, of(system)])),
  };
}

const comparison = (state, minVersion, version) => {
  if (state === "failed")
    return `Also fails with ${minVersion}: probably AgentPier or the runner, not this release.`;
  if (state === "passed") return `Passes with ${minVersion}.`;
  return version === minVersion
    ? `${minVersion} is \`minVersion\` itself.`
    : `Not compared with ${minVersion}.`;
};

function renderSystem(found, { minVersion, version }) {
  if (!found) return "Not checked: this run has no result for this system.";
  if (!found.failed) return "Passed.";
  const lines = [];
  if (found.failures.length) {
    lines.push("Failed tests:", "");
    for (const { file, test, unknown, minVersion: before } of found.failures.slice(
      0,
      shown,
    )) {
      const name = unknown
        ? "a test this checkout does not know"
        : test === null
          ? "the file failed with no failed test to name"
          : `\`${test}\``;
      lines.push(`- \`${file}\`: ${name}`);
      lines.push(`  - ${comparison(before, minVersion, version)}`);
    }
    if (found.failures.length > shown)
      lines.push(`- and ${found.failures.length - shown} more`);
  }
  if (found.missingTexts.length) {
    if (lines.length) lines.push("");
    lines.push("Texts AgentPier waits for that are missing from the binary:", "");
    for (const text of found.missingTexts.slice(0, shown)) lines.push(`- \`${text}\``);
    if (found.missingTexts.length > shown)
      lines.push(`- and ${found.missingTexts.length - shown} more`);
  }
  if (!lines.length) lines.push("Failed, naming nothing this checkout knows.");
  return lines.join("\n");
}

const sections = (systems, about) =>
  SYSTEMS.map(
    (system) => `### ${systemNames[system]}\n\n${renderSystem(systems[system], about)}\n`,
  ).join("\n");

const thisRun = (runUrl) => (runAddress.test(runUrl ?? "") ? runUrl : null);

function renderBody({ cli, version, systems, state, repository, runUrl }) {
  const { name, minVersion } = target(cli);
  const found = SYSTEMS.some((system) => systems[system]?.failed);
  const run = thisRun(runUrl);
  const docs = repository
    ? `[docs/cli-updates.md](https://github.com/${repository}/blob/main/docs/cli-updates.md)`
    : "`docs/cli-updates.md`";
  return [
    marker(cli),
    `<!-- state:${encode(state)} -->`,
    `The CLI canary checked **${name} ${version}**. AgentPier's \`minVersion\` is ${minVersion}.`,
    ...(found || state.version === version
      ? []
      : ["", `The last finding was with ${name} ${state.version}.`]),
    "",
    sections(systems, { minVersion, version }),
    "### What to do",
    "",
    `Follow ${docs}.${run ? ` [The run](${run}) has the full output.` : ""}`,
    "",
    "The canary updates this text every day and closes the issue once both systems pass.",
    "",
  ].join("\n");
}

/**
 * What to do with the issue of one CLI. `version` is the one that was to be checked;
 * results for another version do not count. `issue` is the open issue or null.
 */
export function plan({
  cli,
  results,
  issue,
  version = results.find((result) => result?.cli === cli)?.version,
  repository,
  runUrl,
}) {
  const nothing = { action: "none", title: null, body: null, comment: null };
  if (!version) return nothing;
  const own = issue?.user?.login === author ? issue : null;
  const { name } = target(cli);
  const systems = bySystem(cli, version, results);
  const checked = SYSTEMS.filter((system) => systems[system]);
  const found = checked.some((system) => systems[system].failed);
  const previous = own ? trustedState(own.body) : null;
  const run = thisRun(runUrl);
  const link = run ? ` ([run](${run}))` : "";

  if (!found) {
    if (!own) return nothing;
    if (checked.length === SYSTEMS.length)
      return {
        ...nothing,
        action: "close",
        comment: `${name} ${version} passes on Linux and macOS${link}. Closing.`,
      };
    // Not shown to be fixed, and nothing new is broken: title and state stay.
    const state = previous ?? { version, findings: {} };
    const body = renderBody({ cli, version, systems, state, repository, runUrl });
    return { action: "update", title: own.title, body, comment: null };
  }

  // What a system that was not checked had found still stands for the same version.
  const same = previous?.version === version;
  const findings = Object.fromEntries(
    SYSTEMS.map((system) => [
      system,
      systems[system]
        ? findingsOf(systems[system])
        : same
          ? previous.findings[system]
          : [],
    ]),
  );
  const state = { version, findings };
  const action = {
    action: own ? "update" : "open",
    title: `CLI canary: ${name} ${version} does not work with AgentPier`,
    body: renderBody({ cli, version, systems, state, repository, runUrl }),
    comment: null,
  };
  if (own && !same)
    action.comment = `Now checked with ${name} ${version}, which does not work either${link}.`;
  else if (own && JSON.stringify(previous.findings) !== JSON.stringify(findings))
    action.comment = `The findings changed with ${name} ${version}${link}.`;
  return action;
}

/**
 * Our open issues by CLI, the oldest of each. Found by author and marker alone, so a
 * person who relabels one does not make the canary open a second.
 */
async function ownIssues(api, repository) {
  const found = new Map();
  for (let page = 1; page <= 20; page++) {
    const batch = await api(
      "GET",
      `/repos/${repository}/issues?state=open&creator=${encodeURIComponent(author)}` +
        `&sort=created&direction=asc&per_page=100&page=${page}`,
    );
    for (const issue of batch) {
      if (issue.pull_request || issue.user?.login !== author) continue;
      const cli = CLIS.find((one) => issue.body?.includes(marker(one)));
      if (cli && !found.has(cli)) found.set(cli, issue);
    }
    if (batch.length < 100) break;
  }
  return found;
}

async function ensureLabel(api, repository) {
  try {
    await api("GET", `/repos/${repository}/labels/${label}`);
  } catch (error) {
    if (error.status !== 404) throw error;
    await api("POST", `/repos/${repository}/labels`, {
      name: label,
      color: "d93f0b",
      description: "A coding CLI release does not work with AgentPier",
    });
  }
}

async function apply(api, repository, issue, { action, title, body, comment }) {
  const issues = `/repos/${repository}/issues`;
  if (action === "open") {
    await ensureLabel(api, repository);
    await api("POST", issues, { title, body, labels: [label] });
    return;
  }
  // The comment first: a run that fails in between says it again, never not at all.
  if (comment) await api("POST", `${issues}/${issue.number}/comments`, { body: comment });
  const change =
    action === "close" ? { state: "closed", state_reason: "completed" } : { title, body };
  await api("PATCH", `${issues}/${issue.number}`, change);
}

const done = {
  none: "no issue to change",
  open: "issue opened",
  update: "issue updated",
  close: "issue closed",
};

/**
 * Opens, updates and closes the issues for the versions in `expected`; resolves the
 * summary of the run. With `summaryOnly` no request is made.
 */
export async function report({
  api,
  repository,
  runUrl,
  results,
  expected,
  rejected = 0,
  summaryOnly = false,
}) {
  const valid = (one) => CLIS.includes(one?.cli) && isRelease(one.version);
  if (!Array.isArray(expected) || !expected.every(valid))
    throw new Error("The expected versions are not a list of { cli, version }.");
  if (!runAddress.test(runUrl ?? "")) throw new Error("Not the address of a run.");
  const open = summaryOnly ? new Map() : await ownIssues(api, repository);
  const lines = ["## CLI canary", ""];
  for (const { cli, version } of expected) {
    const issue = open.get(cli) ?? null;
    const action = plan({ cli, results, issue, version, repository, runUrl });
    if (!summaryOnly && action.action !== "none")
      await apply(api, repository, issue, action);
    const { name, minVersion } = target(cli);
    const systems = bySystem(cli, version, results);
    lines.push(
      `## ${name} ${version}`,
      "",
      summaryOnly
        ? "Summary only: no issue is touched."
        : `Result: ${done[action.action]}.`,
      "",
      sections(systems, { minVersion, version }),
    );
  }
  const dropped = results.reduce((sum, result) => sum + result.dropped, 0);
  lines.push(
    `${rejected} result file(s) refused, ${dropped} unknown name(s) dropped.`,
    "",
  );
  return lines.join("\n");
}

/**
 * The results in the `*.json` files below `folder`. Links are not followed: the files
 * are unpacked from artifacts.
 */
export function readResults(folder, options) {
  const results = [];
  let rejected = 0;
  const walk = (at, depth) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory() && depth < 3) walk(file, depth + 1);
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const result =
        fs.statSync(file).size <= resultBytes
          ? readResult(fs.readFileSync(file, "utf8"), options)
          : null;
      if (result) results.push(result);
      else rejected++;
    }
  };
  // No artifact at all: every check job failed before it wrote one.
  if (fs.existsSync(folder)) walk(folder, 0);
  return { results, rejected };
}

export async function main(
  args = process.argv.slice(2),
  { env = process.env, api, print = console.log } = {},
) {
  const [folder] = parseArgs({ args, allowPositionals: true }).positionals;
  if (!folder) throw new Error("Usage: report.mjs <folder with results>");
  let expected;
  try {
    expected = JSON.parse(env.CANARY_EXPECTED);
  } catch {
    throw new Error("CANARY_EXPECTED does not hold the expected versions.");
  }
  const repository = env.GITHUB_REPOSITORY;
  const summary = await report({
    api: api ?? githubApi({ token: env.GITHUB_TOKEN, baseUrl: env.GITHUB_API_URL }),
    repository,
    runUrl: `${env.GITHUB_SERVER_URL}/${repository}/actions/runs/${env.GITHUB_RUN_ID}`,
    ...readResults(folder),
    expected,
    summaryOnly: Boolean(
      env.CANARY_CLI || env.CANARY_VERSION || env.GITHUB_EVENT_NAME === "pull_request",
    ),
  });
  print(summary);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
