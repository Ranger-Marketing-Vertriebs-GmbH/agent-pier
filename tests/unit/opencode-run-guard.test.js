// OpenCode 2 migrates OpenCode 1 data on first use, so every run on an account's data
// copies it first: AccountStore.command/runEnvironment/prepareData, or the driver's
// `prepareData`. This test cannot prove that of new code; it makes each new way to an
// account's environment, and each new module that starts processes and names a coding
// CLI, say here how it reaches that guard or why it needs none.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const server = new URL("../../server/", import.meta.url).pathname;

const sources = new Map(
  fs
    .readdirSync(server, { recursive: true })
    .filter((file) => /\.m?js$/.test(file))
    .map((file) => [
      file.split(path.sep).join("/"),
      fs.readFileSync(path.join(server, file), "utf8"),
    ]),
);

const environments = {
  "application/session-account-transfer.js": 2, // folders only; OpenCode: no transfer
  "application/session-reload-lifecycle.js": 1, // passes it to prepareData (check)
  "features/chat/chat-source-watch.js": 1, // watches files
  "features/chat/provider-history.js": 1, // `opencode()` calls prepareData
  "features/chat/slash-command-service.js": 1, // reads files
  "features/cli-profiles/configuration.js": 1, // reads paths
  "features/clis/opencode/account-copies.js": 1, // names the data folder, runs nothing
  "features/craft/rebuild-children.js": 1, // Claude accounts only
  "features/extensions/extension-store.js": 1, // reads and writes config files
  "features/mcp-servers/cli-oauth-status.js": 1, // Codex only
  "features/mcp-servers/codex-mcp-logins.js": 1, // Codex only
  "features/plugins/plugin-store.js": 1, // runs through plugin-process.js: prepareData
  "features/providers/connection-profile.js": 1, // creates the folders
  "features/sessions/native-session-process.js": 1, // Codex only, reads
  "features/sessions/native-session-runtime.js": 1, // finds the binary, runs nothing
};

test("no new caller takes an account's environment past the data guard", () => {
  const found = {};
  for (const [file, source] of sources) {
    const count = source.match(/\baccounts\??\.environment\(/g)?.length;
    if (count) found[file] = count;
  }
  assert.deepEqual(found, environments);
});

// `guard`: the text by which the module reaches it.
const runners = {
  "features/accounts/auth-status.js": { guard: "accounts.runEnvironment(" },
  "features/chat/provider-history.js": { guard: "accounts.prepareData(" },
  "features/plugins/plugin-process.js": { guard: "accounts.prepareData(" },
  "features/tools/tool-update.js": { guard: "dataGuards[tool]" },
  // These run what a launch from accounts.command() names, inside its session.
  "features/agentbus/agentbus-process.js": {},
  "features/pipelines/native-profile.js": {},
  "features/requests/codex-launch.js": {},
  "features/requests/opencode-launch.js": {},
  "features/requests/opencode-owned-backend.js": {},
  // Run no OpenCode binary on an account's data.
  "features/accounts/managed-logins.js": {}, // Claude and Codex logins
  "features/agentbus/agentbus-broker.js": {}, // asks a session's running server
  "features/assistants/runtimes/hermes/hermes-install.js": {}, // Python
  "features/device-bridges/client/adb-tools.js": {}, // adb
  "features/mcp-servers/cli-oauth-status.js": {}, // Codex only
  "features/mcp-servers/codex-mcp-logins.js": {}, // Codex only
  "features/operations/doctor.js": {}, // system tools
  "features/sessions/native-session-process.js": {}, // Codex only
  "features/sessions/session-activity.js": {}, // process list
  "features/tools/cli-version.js": {}, // `--version` migrates nothing
  "features/tools/native-installer.js": {}, // installers, `--version`
  "features/tools/rea-checks.js": {}, // REA
  "features/tools/tool-installer.js": {}, // installers, `--version`
  "http/browser-websocket.js": {}, // no CLI
  "lib/process-identity.js": {}, // ps
};

const startsProcesses = /node:child_process/;
const namesCli =
  /opencode|tool\.path|executable\(|cliDriver|ctx\.command|plan\.binary|launch\.command|CODING_CLI|isCodingCli/i;
// A runner handed in by the caller, called with the CLI's path.
const runsBinary =
  /\b(executeFile|execute|runner|run)\((command|tool\.path|plan\.binary|ctx\.command|binary)\b/;

test("every module that could run OpenCode is reviewed for the data guard", () => {
  const found = [...sources]
    .filter(([, source]) =>
      startsProcesses.test(source) ? namesCli.test(source) : runsBinary.test(source),
    )
    .map(([file]) => file)
    .sort();
  assert.deepEqual(found, Object.keys(runners).sort());
  for (const [file, { guard }] of Object.entries(runners))
    if (guard) assert.ok(sources.get(file).includes(guard), `${file}: ${guard}`);
});
