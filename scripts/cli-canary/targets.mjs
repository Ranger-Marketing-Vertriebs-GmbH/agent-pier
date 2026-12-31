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
const hooks = { AGENTPIER_CLI_HOOK_CONTRACT: "1" };
const codexBin = { AGENTPIER_TEST_CODEX_BIN: "$CLI" };
const openCodeBin = { AGENTPIER_TEST_OPENCODE: "$CLI" };

const everyCli = [
  integration("cli-mcp-contract", mcp),
  integration("model-vault-e2e", { AGENTPIER_CLI_MODEL_DOOR_CONTRACT: "1" }),
  matrix("adapter-cli-smoke"),
];

const files = {
  claude: [
    everyCli[0],
    integration("claude-activity-hooks-contract", hooks),
    integration("claude-plan-approval-contract", hooks),
    everyCli[1],
    everyCli[2],
    matrix("claude-real-reads"),
    matrix("nono-cli-needs"),
  ],
  codex: [
    everyCli[0],
    integration("codex-mcp-login-contract", mcp),
    everyCli[1],
    everyCli[2],
    matrix("codex-endpoint-catalog-cli"),
    integration("codex-activity-native", codexBin),
    integration("codex-remote-reload-native", codexBin),
    integration("codex-account-transfer-native", codexBin),
    matrix("nono-cli-needs"),
  ],
  opencode: [
    ...everyCli,
    ...["contract", "history", "launch", "pipeline", "reads"].map((name) =>
      matrix(`opencode-real-${name}`, openCodeBin),
    ),
    matrix("nono-opencode-needs", openCodeBin),
  ],
};

const skip = (file, test, reason, systems = SYSTEMS) => ({ file, test, systems, reason });
const modelDoor = "tests/integration/model-vault-e2e.test.js";
const nonoNeeds = "tests/matrix/nono-cli-needs.test.js";

// Permanent exceptions only. "<another CLI> is not installed" is not listed here: the
// check accepts it by itself, since it installs one CLI at a time.
const doorUnderNono = skip(
  modelDoor,
  "the same under nono with a network-blocking profile",
  "nono's --open-port under a blocking profile is verified on macOS only",
  ["linux"],
);
const nonoSkips = [
  doorUnderNono,
  skip(
    nonoNeeds,
    "a sandboxed Codex can read the CA bundle its launch names",
    "covers the CA bundle of the macOS trust store, which Linux does not use",
    ["linux"],
  ),
  skip(
    nonoNeeds,
    "the installed standalone Codex's package folder is readable in a sandbox",
    "the canary installs from npm, which makes no standalone Codex package folder",
  ),
];

const allowedSkips = {
  claude: nonoSkips,
  codex: nonoSkips,
  opencode: [
    doorUnderNono,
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

/** The check list of one CLI, a copy the caller may change. */
export function target(cli) {
  const { name, npmPackage, minVersion } = cliDefinition(cli);
  return {
    cli,
    name,
    npmPackage,
    minVersion,
    ...structuredClone({ files: files[cli], allowedSkips: allowedSkips[cli] }),
  };
}

const release = /^\d+\.\d+\.\d+$/;
const checked = (version, source) => {
  if (typeof version !== "string" || !release.test(version))
    throw new Error(`Not a release version from ${source}: ${JSON.stringify(version)}`);
  return version;
};

/**
 * `[{ cli, version }]` to check: npm's `latest` tag of each CLI, or of `cli` alone,
 * or the given `version` of `cli` without asking npm.
 */
export async function resolveVersions({ fetch = globalThis.fetch, cli, version } = {}) {
  if (version && !cli) throw new Error("A version needs the CLI it belongs to.");
  return Promise.all(
    (cli ? [cli] : CLIS).map(async (id) => {
      const { npmPackage } = cliDefinition(id);
      if (version) return { cli: id, version: checked(version, "the input") };
      const url = `https://registry.npmjs.org/-/package/${npmPackage}/dist-tags`;
      const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!response.ok)
        throw new Error(`npm answered ${response.status} for ${npmPackage}.`);
      return { cli: id, version: checked((await response.json()).latest, npmPackage) };
    }),
  );
}
