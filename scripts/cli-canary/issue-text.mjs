// The Markdown of an issue and of the run's summary. Everything printed is our own:
// fixed words, names from our lists and checked version numbers.
import { terminalTexts } from "../../tests/canary/terminal-texts.js";
import { encodeState } from "./issue-state.mjs";
import { wasChecked } from "./result-schema.mjs";
import { SYSTEMS, target } from "./targets.mjs";

export const systemNames = { linux: "Linux", macos: "macOS" };
export const marker = (cli) => `<!-- agentpier:cli-canary:${cli} -->`;

const runAddress = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/;
/** `runUrl` when it is the address of a run, else null. */
export const thisRun = (runUrl) => (runAddress.test(runUrl ?? "") ? runUrl : null);

const comparison = (state, minVersion, version) => {
  if (state === "failed")
    return `Also fails with ${minVersion}: probably AgentPier or the runner, not this release.`;
  if (state === "passed") return `Passes with ${minVersion}.`;
  return version === minVersion
    ? `${minVersion} is \`minVersion\` itself.`
    : `Not compared with ${minVersion}.`;
};

function renderRecord(record, cli, system) {
  const { start, rows, more, texts, unchecked, minVersion, version } = record;
  const lines = [];
  if (start) {
    const { name } = target(cli);
    lines.push(`${name} ${version} does not start on ${systemNames[system]}.`);
    if (version !== minVersion)
      lines.push(`\`minVersion\` ${minVersion} starts on the same runner.`);
  }
  if (rows.length || more) {
    lines.push("Failed tests:", "");
    for (const [file, test, unknown, seen] of rows) {
      const name = unknown
        ? `${unknown} ${unknown === 1 ? "test" : "tests"} this checkout does not know`
        : test === null
          ? "the file failed with no failed test to name"
          : `\`${test}\``;
      lines.push(`- \`${file}\`: ${name}`);
      for (const [state, times] of seen) {
        const of = seen.length > 1 ? `${times} of them: ` : "";
        lines.push(`  - ${of}${comparison(state, minVersion, version)}`);
      }
    }
    if (more) lines.push(`- and ${more} more`);
  }
  if (texts.length) {
    if (lines.length) lines.push("");
    lines.push("Texts AgentPier waits for that are missing from the binary:", "");
    for (const text of texts) {
      const { parser } = terminalTexts[cli].find((one) => one.text === text);
      lines.push(`- \`${text}\` (needed by \`${parser}\`)`);
    }
  }
  if (!lines.length) lines.push("Failed, naming nothing this checkout knows.");
  if (unchecked) {
    const listed = target(cli).files.length;
    lines.push(
      "",
      `${unchecked} of ${listed} test files ${unchecked === 1 ? "was" : "were"} not reached ` +
        "in the time of the check; what they would find is not known.",
    );
  }
  return lines.join("\n");
}

/**
 * One section per system. `systems` holds this run's result of each, `records` what
 * each system found, now or, when it was not checked, last.
 */
export function sections(systems, records, { cli, repository }) {
  const { name } = target(cli);
  const render = (system) => {
    const result = systems[system];
    const record = records[system];
    if (wasChecked(result)) return record ? renderRecord(record, cli, system) : "Passed.";
    const why = result
      ? `the check could not run (stage \`${result.stage}\`)`
      : "this run has no result for this system";
    if (!record) return `Not checked: ${why}.`;
    const run =
      repository && record.run
        ? ` ([run](https://github.com/${repository}/actions/runs/${record.run}))`
        : "";
    return (
      `Not checked in this run: ${why}. Last known findings, from ${name} ` +
      `${record.version}${run}:\n\n${renderRecord(record, cli, system)}`
    );
  };
  return SYSTEMS.map(
    (system) => `### ${systemNames[system]}\n\n${render(system)}\n`,
  ).join("\n");
}

export function renderBody({ cli, version, systems, state, repository, runUrl }) {
  const { name, minVersion } = target(cli);
  const found = SYSTEMS.some((system) => systems[system]?.status === "failed");
  const run = thisRun(runUrl);
  const docs = repository
    ? `[docs/cli-updates.md](https://github.com/${repository}/blob/main/docs/cli-updates.md)`
    : "`docs/cli-updates.md`";
  const still = [];
  if (!found) {
    still.push("", "This run found nothing that fails.");
    if (state.version !== version)
      still.push(`The last finding was with ${name} ${state.version}.`);
    still.push("The issue stays open until both systems pass in one run.");
  }
  return [
    marker(cli),
    `<!-- state:${encodeState(state)} -->`,
    `The CLI canary checked **${name} ${version}**. AgentPier's \`minVersion\` is ${minVersion}.`,
    ...still,
    "",
    sections(systems, state.systems, { cli, repository }),
    "### What to do",
    "",
    `Follow ${docs}.${run ? ` [The run](${run}) has the full output.` : ""}`,
    "",
    "The canary updates this text every day and closes the issue once both systems pass.",
    "",
  ].join("\n");
}
