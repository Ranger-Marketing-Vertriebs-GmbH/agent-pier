// What the CLI canary checks: per coding CLI the existing test files that run against
// the installed binary, the switches that turn them on, and the only tests that may
// be skipped (docs/testing.md). The issue report uses the same lists as the names it
// may print.
import { cliDefinition } from "../../server/features/clis/catalog.js";

export const CLIS = ["claude", "codex", "opencode"];
export const SYSTEMS = ["linux", "macos"];

const integration = (name, env = {}) => ({
  file: `tests/integration/${name}.test.js`,
  env,
});
const matrix = (name, env = {}) => ({ file: `tests/matrix/${name}.test.js`, env });

// "$CLI" stands for the path of the checked executable.
const mcp = { AGENTPIER_CLI_MCP_CONTRACT: "1" };
const probe = { AGENTPIER_CLI_MCP_LOGIN_PROBE: "1" };
const hooks = { AGENTPIER_CLI_HOOK_CONTRACT: "1" };
const codexBin = { AGENTPIER_TEST_CODEX_BIN: "$CLI" };
const openCodeBin = { AGENTPIER_TEST_OPENCODE: "$CLI" };

const everyCli = [
  integration("cli-mcp-contract", mcp),
  integration("cli-mcp-login-probe", probe),
  integration("model-vault-e2e", { AGENTPIER_CLI_MODEL_DOOR_CONTRACT: "1" }),
  matrix("adapter-cli-smoke"),
];

const files = {
  claude: [
    ...everyCli,
    integration("claude-activity-hooks-contract", hooks),
    integration("claude-plan-approval-contract", hooks),
    integration("answer-stop-claude", hooks),
    matrix("claude-real-reads"),
    matrix("nono-cli-needs"),
  ],
  codex: [
    ...everyCli,
    integration("codex-mcp-login-contract", mcp),
    matrix("codex-endpoint-catalog-cli"),
    integration("provider-history"),
    integration("codex-activity-native", codexBin),
    integration("codex-remote-reload-native", codexBin),
    integration("codex-account-transfer-native", codexBin),
    integration("codex-question-native", codexBin),
    integration("answer-stop-codex", codexBin),
    matrix("nono-cli-needs"),
  ],
  opencode: [
    ...everyCli,
    ...["answer-stop", "contract", "history", "launch", "pipeline", "reads"].map((name) =>
      matrix(`opencode-real-${name}`, openCodeBin),
    ),
    matrix("nono-opencode-needs", openCodeBin),
  ],
};

const skip = (file, test, reason, systems = SYSTEMS) => ({ file, test, systems, reason });
const modelDoor = "tests/integration/model-vault-e2e.test.js";
const nonoNeeds = "tests/matrix/nono-cli-needs.test.js";

// Each with the reason it holds, and nothing a CLI release could change. That another CLI
// is missing is not listed here: the check installs one CLI at a time and accepts the
// skip reasons that say so (verdict.mjs has their forms).
const codexSkips = [
  skip(
    nonoNeeds,
    "a sandboxed Codex can read the CA bundle its launch names",
    "covers the CA bundle of the macOS trust store, which Linux does not use",
    ["linux"],
  ),
];

const allowedSkips = {
  claude: [],
  codex: codexSkips,
  opencode: [
    skip(
      modelDoor,
      "opencode adapter-route answers through the door",
      "OpenCode has no adapter route: it calls an endpoint on its own SDK route",
    ),
    skip(
      "tests/matrix/opencode-real-history.test.js",
      "a session OpenCode 1 made keeps its history and its context",
      "the migration from OpenCode 1 needs an OpenCode 1 binary beside the checked one",
    ),
  ],
};

// What a runner must allow beyond tmux and nono, as a command that ends with 0 there.
// Without it the tests fail for the runner's sake, so the check stops before them.
const everyRunner = [
  {
    system: "linux",
    command: [
      "/bin/sh",
      "-c",
      "nono setup --check-only | grep 'TCP network rule support verified'",
    ],
    reason:
      "the sandbox tests open single ports, which needs Landlock's network rules (Linux 6.7)",
  },
];
const prerequisites = {
  claude: everyRunner,
  opencode: everyRunner,
  codex: [
    ...everyRunner,
    {
      system: "linux",
      command: ["/usr/bin/unshare", "--user", "--map-root-user", "/bin/true"],
      reason: "Codex runs commands in bubblewrap, which needs user namespaces",
    },
  ],
};

/**
 * Node's `--test-skip-pattern` for the check of `cli`: the tests whose titles name other
 * CLIs and not this one. Several listed files cover all three, and what fails there would
 * be reported under the wrong name. A test that names none runs in every check.
 * A test left out takes its subtests with it, and one left out leaves no trace in the
 * log: the titles are watched by tests/unit/cli-canary-targets.test.js.
 */
export const otherClisOnly = (cli) =>
  `/^(?!.*${cli}).*(${CLIS.filter((other) => other !== cli).join("|")})/i`;

/** The check list of one CLI, a copy the caller may change. */
export function target(cli) {
  const { name, npmPackage, minVersion } = cliDefinition(cli);
  return {
    cli,
    name,
    npmPackage,
    minVersion,
    ...structuredClone({
      files: files[cli],
      allowedSkips: allowedSkips[cli],
      prerequisites: prerequisites[cli],
    }),
  };
}

const release = /^\d+\.\d+\.\d+$/;
const checked = (version, source) => {
  if (typeof version !== "string" || !release.test(version))
    throw new Error(`Not a release version from ${source}: ${JSON.stringify(version)}`);
  return version;
};

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Before the second and the third try.
const pauses = [5000, 20_000];

/**
 * `[{ cli, version }]` to check: npm's `latest` tag of each CLI, or of `cli` alone,
 * or the given `version` of `cli` without asking npm. The version is null when npm
 * named no release in three tries; `log` gets the reasons.
 */
export async function resolveVersions({
  fetch = globalThis.fetch,
  cli,
  version,
  wait = pause,
  log = () => {},
} = {}) {
  if (version && !cli) throw new Error("A version needs the CLI it belongs to.");
  const latest = async (npmPackage) => {
    const url = `https://registry.npmjs.org/-/package/${npmPackage}/dist-tags`;
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok)
      throw new Error(`npm answered ${response.status} for ${npmPackage}.`);
    return checked((await response.json()).latest, npmPackage);
  };
  return Promise.all(
    (cli ? [cli] : CLIS).map(async (id) => {
      const { npmPackage } = cliDefinition(id);
      if (version) return { cli: id, version: checked(version, "the input") };
      for (let tries = 0; ; tries++)
        try {
          return { cli: id, version: await latest(npmPackage) };
        } catch (error) {
          log(`${id}, try ${tries + 1}: ${error.message}`);
          if (tries === pauses.length) return { cli: id, version: null };
          await wait(pauses[tries]);
        }
    }),
  );
}
