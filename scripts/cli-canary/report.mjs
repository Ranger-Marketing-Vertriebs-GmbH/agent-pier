// Keeps one GitHub issue per coding CLI whose newest release does not work with
// AgentPier, from the result files of check.mjs (docs/testing.md):
//   node scripts/cli-canary/report.mjs <folder with results>
// The result files come from jobs that ran third-party code, and the repository is
// public: an issue holds nothing of them but names found in our own lists and version
// numbers. CANARY_EXPECTED holds the output of the `versions` job ([{ cli, version }],
// version null for a CLI npm named none for); only results for these versions count. With CANARY_CLI or CANARY_VERSION set (a run
// by hand) or on a pull request, the run writes its summary and touches no issue.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { githubApi } from "../ci-advisory-report.mjs";
import { SHOWN, clip, recordOf, trustedState } from "./issue-state.mjs";
import { marker, renderBody, sections, systemNames, thisRun } from "./issue-text.mjs";
import { isNewer, isRelease, wasChecked } from "./result-schema.mjs";
import { readResults } from "./results.mjs";
import { CLIS, SYSTEMS, target } from "./targets.mjs";

export const label = "cli-canary";
const author = "github-actions[bot]";
// GitHub refuses a body above 65,536 characters; stay below.
const BODY_BUDGET = 60_000;

/**
 * This run's result of each system, or null: none, one for another version, or more
 * than one, of which none can be believed.
 */
function bySystem(cli, version, results) {
  return Object.fromEntries(
    SYSTEMS.map((system) => {
      const own = results.filter(
        (result) =>
          result?.cli === cli && result.version === version && result.system === system,
      );
      return [system, own.length === 1 ? own[0] : null];
    }),
  );
}

/** A system's record now; for one that was not checked, the last one. */
const recordsOf = (systems, previous, run) =>
  Object.fromEntries(
    SYSTEMS.map((system) => [
      system,
      wasChecked(systems[system])
        ? recordOf(systems[system], run, previous?.systems[system])
        : (previous?.systems[system] ?? null),
    ]),
  );

const keysOf = (all) => JSON.stringify(SYSTEMS.map((system) => all[system]?.keys ?? []));

/** The body with as many tests named as fit. */
function fitted({ last, records, ...about }, budget) {
  let body;
  for (const limit of [SHOWN, 10, 3, 0]) {
    const systems = Object.fromEntries(
      SYSTEMS.map((system) => [system, clip(records[system], limit)]),
    );
    body = renderBody({ ...about, state: { version: last, systems } });
    if (body.length <= budget) break;
  }
  return body;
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
  bodyBudget = BODY_BUDGET,
}) {
  const nothing = { action: "none", title: null, body: null, comment: null };
  if (!version) return nothing;
  const own = issue?.user?.login === author ? issue : null;
  const { name } = target(cli);
  const systems = bySystem(cli, version, results);
  const checked = SYSTEMS.filter((system) => wasChecked(systems[system]));
  const found = checked.some((system) => systems[system].status === "failed");
  // Nothing was learned: whatever the issue says stays.
  if (!checked.length) return nothing;
  const previous = own ? trustedState(own.body, cli) : null;
  // An older run started again, for example: it says nothing about the newer release.
  if (previous && isNewer(previous.version, version))
    return { ...nothing, action: "outdated" };
  if (!found && !own) return nothing;
  const run = thisRun(runUrl);
  const link = run ? ` ([run](${run}))` : "";
  if (!found && checked.length === SYSTEMS.length)
    return {
      ...nothing,
      action: "close",
      comment: `${name} ${version} passes on Linux and macOS${link}. Closing.`,
    };

  const records = recordsOf(systems, previous, run?.split("/").at(-1) ?? "");
  // The version of the title: the last one that was found not to work.
  const last = found ? version : (previous?.version ?? version);
  const action = {
    action: own ? "update" : "open",
    title: found
      ? `CLI canary: ${name} ${version} does not work with AgentPier`
      : own.title,
    body: fitted(
      {
        last,
        records,
        cli,
        version,
        systems,
        repository,
        runUrl,
      },
      bodyBudget,
    ),
    comment: null,
  };
  // Without a state that can be read there is nothing to compare: write it anew.
  if (!previous) return action;
  if (found && previous.version !== version)
    action.comment = `Now checked with ${name} ${version}, which does not work either${link}.`;
  else if (!previous.damaged && keysOf(previous.systems) !== keysOf(records))
    action.comment = `The findings changed with ${name} ${version}${link}.`;
  return action;
}

/**
 * Our open issues by CLI, oldest first. Found by author and marker alone, so a person
 * who relabels one does not make the canary open a second.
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
      if (cli) found.set(cli, [...(found.get(cli) ?? []), issue]);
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
  outdated: "the open issue is about a newer release, it is left untouched",
  open: "issue opened",
  update: "issue updated",
  close: "issue closed",
};

/** At most one issue per CLI stays open: the oldest, and none after a pass. */
async function closeExtra(api, repository, kept, extra, action) {
  for (const issue of extra) {
    if (action.action === "close") {
      await apply(api, repository, issue, action);
      continue;
    }
    const url = `/repos/${repository}/issues/${issue.number}`;
    await api("POST", `${url}/comments`, {
      body: `#${kept.number} covers this CLI. Closing this second issue.`,
    });
    await api("PATCH", url, { state: "closed", state_reason: "not_planned" });
  }
}

function notes({ results, expected, rejected, misplaced, repeated }) {
  const where = ({ cli, system }) => `${target(cli).name} on ${systemNames[system]}`;
  const lines = [];
  for (const one of repeated)
    lines.push(`Refused ${one.files} results for ${where(one)}: there may be only one.`);
  for (const one of misplaced)
    lines.push(
      `Dropped a result for ${where(one)}: it was delivered under another name.`,
    );
  for (const result of results) {
    const wanted = expected.find(({ cli }) => cli === result.cli)?.version;
    if (result.version !== wanted)
      lines.push(
        `Ignored a result for ${where(result)}: it is for ${result.version}, ` +
          `not ${wanted ?? "a CLI of this run"}.`,
      );
  }
  const dropped = results.reduce((sum, result) => sum + result.dropped, 0);
  lines.push(`${rejected} result file(s) refused, ${dropped} unknown name(s) dropped.`);
  return lines.flatMap((line) => [line, ""]);
}

/**
 * Opens, updates and closes the issues for the versions in `expected`; resolves the
 * summary of the run. With `summaryOnly` no request is made. A request that fails
 * stops only the CLI it was for; the error thrown at the end carries the `summary`.
 */
export async function report({
  api,
  repository,
  runUrl,
  results,
  expected,
  rejected = 0,
  misplaced = [],
  repeated = [],
  summaryOnly = false,
}) {
  const valid = (one) =>
    CLIS.includes(one?.cli) && (one.version === null || isRelease(one.version));
  if (!Array.isArray(expected) || !expected.every(valid))
    throw new Error("The expected versions are not a list of { cli, version }.");
  if (!thisRun(runUrl)) throw new Error("Not the address of a run.");
  const errors = [];
  let open = new Map();
  try {
    if (!summaryOnly) open = await ownIssues(api, repository);
  } catch (error) {
    // Without the list an issue could be opened twice.
    open = null;
    errors.push(error.message);
  }
  const lines = ["## CLI canary", ""];
  for (const { cli, version } of expected) {
    if (version === null) {
      lines.push(
        `## ${target(cli).name}`,
        "",
        "Not checked: npm did not name its newest release. No issue is touched.",
        "",
      );
      continue;
    }
    const [issue = null, ...extra] = open?.get(cli) ?? [];
    const systems = bySystem(cli, version, results);
    const checked = SYSTEMS.some((system) => wasChecked(systems[system]));
    let outcome = "Summary only: no issue is touched.";
    if (!open)
      outcome = "Result: the open issues could not be read, nothing was changed.";
    else if (!summaryOnly)
      try {
        const action = plan({ cli, results, issue, version, repository, runUrl });
        const changes = ["open", "update", "close"].includes(action.action);
        if (changes) await apply(api, repository, issue, action);
        outcome =
          issue && !checked
            ? "Result: no system was checked, the open issue is left untouched."
            : `Result: ${done[action.action]}.`;
        if (changes)
          await closeExtra(api, repository, issue, extra, action).catch((error) => {
            errors.push(`${cli}: ${error.message}`);
            outcome += " A second issue could not be closed; the job's log says why.";
          });
      } catch (error) {
        errors.push(`${cli}: ${error.message}`);
        outcome = "Result: the issue could not be changed; the job's log says why.";
      }
    lines.push(
      `## ${target(cli).name} ${version}`,
      "",
      outcome,
      "",
      sections(systems, recordsOf(systems, null, ""), { cli }),
    );
    for (const system of SYSTEMS)
      for (const file of systems[system]?.flaky ?? [])
        lines.push(
          `Passed only when run again on ${systemNames[system]}: \`${file}\``,
          "",
        );
  }
  lines.push(...notes({ results, expected, rejected, misplaced, repeated }));
  const summary = lines.join("\n");
  if (errors.length) throw Object.assign(new Error(errors.join("\n")), { summary });
  return summary;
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
  const write = (summary) => {
    print(summary);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  };
  try {
    write(
      await report({
        api: api ?? githubApi({ token: env.GITHUB_TOKEN, baseUrl: env.GITHUB_API_URL }),
        repository,
        runUrl: `${env.GITHUB_SERVER_URL}/${repository}/actions/runs/${env.GITHUB_RUN_ID}`,
        ...readResults(folder),
        expected,
        summaryOnly: Boolean(
          env.CANARY_CLI ||
          env.CANARY_VERSION ||
          env.GITHUB_EVENT_NAME === "pull_request",
        ),
      }),
    );
  } catch (error) {
    if (error.summary) write(error.summary);
    throw error;
  }
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
