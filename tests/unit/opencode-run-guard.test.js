// OpenCode 2 migrates OpenCode 1 data on first use, so every run on an account's data
// copies it first: AccountStore.command/runEnvironment/prepareData, or the driver's
// `prepareData`. This test cannot prove that of new code; it makes each new way to an
// account's environment, and each new module that starts processes and names a coding
// CLI, say here how it reaches that guard or why it needs none.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { cliDefinition, codingCliIds } from "../../server/features/clis/catalog.js";
import { createCliVersionProbe } from "../../server/features/tools/cli-version.js";
import { ToolInstaller } from "../../server/features/tools/tool-installer.js";
import { useUnpackFolder } from "../../server/lib/unpack-folder.js";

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
  "features/chat/provider-history.js": 1, // `openCodeRead()` calls prepareData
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

// `guard`: the text by which the module reaches the data guard. `unpack`: the text by
// which what it starts gets the protected folder for unpacked libraries
// (docs/sandbox.md); without it the module starts no Bun binary (the note says what).
// Outside a sandbox a library planted in the shared temporary folder would run.
const account = "accounts.runEnvironment(";
const session = "env"; // the environment of the session it runs in, as accounts.command()
const host = "hostUnpackEnvironment()";
const installer = "...env,"; // the environment tool-installer.js hands in
const runners = {
  "features/accounts/auth-status.js": { guard: account, unpack: account },
  "features/chat/provider-history.js": {
    guard: "accounts.prepareData(",
    unpack: "this.accounts.environment(",
  },
  // Started by provider-history.js, with the environment that passed its guard.
  "features/clis/opencode/read-server.js": { unpack: "{ env, cwd }" },
  "features/plugins/plugin-process.js": {
    guard: "accounts.prepareData(",
    unpack: "...ctx.env",
  },
  "features/tools/tool-update.js": { guard: "dataGuards[tool]", unpack: installer },
  // These run what a launch from accounts.command() names, inside its session.
  "features/agentbus/agentbus-process.js": {}, // ps and the request interpreter
  "features/pipelines/native-profile.js": { unpack: host },
  "features/requests/codex-launch.js": { unpack: session },
  "features/requests/opencode-launch.js": { unpack: session },
  "features/requests/opencode-owned-backend.js": { unpack: "env: process.env" },
  // Run no OpenCode binary on an account's data.
  "features/accounts/managed-logins.js": {}, // the keychain tool
  "features/agentbus/agentbus-broker.js": {}, // asks a session's running server
  "features/assistants/runtimes/hermes/hermes-install.js": {}, // Python
  "features/device-bridges/client/adb-tools.js": {}, // adb
  "features/mcp-servers/cli-oauth-status.js": {
    unpack: "accounts.environment(",
  }, // Codex only
  "features/mcp-servers/codex-mcp-logins.js": {
    unpack: "accounts.environment(",
  }, // Codex only
  "features/operations/doctor.js": { unpack: "unpackEnvironment(this.dataDir)" }, // `--version`
  "features/sessions/native-session-process.js": {}, // Codex only, reads
  "features/sessions/session-activity.js": {}, // process list
  "features/tools/cli-version.js": { unpack: host }, // `--version` migrates nothing
  "features/tools/native-installer.js": { unpack: installer }, // installers, `--version`
  "features/tools/rea-checks.js": {}, // REA
  "features/tools/tool-installer.js": { unpack: host }, // installers, `--version`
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
  for (const [file, { guard, unpack }] of Object.entries(runners))
    for (const text of [guard, unpack].filter(Boolean))
      assert.ok(sources.get(file).includes(text), `${file}: ${text}`);
});

// Behaviour, with a fake binary that notes what it got. Doctor: unpack-folder.test.js.
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "runners-")));
  t.after(() => {
    useUnpackFolder(null);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const data = path.join(root, "data");
  const seen = path.join(root, "seen");
  const script = `#!/bin/sh\necho "$BUN_TMPDIR" >>'${seen}'\necho 2.7.0\n`;
  return { root, data, seen, script, unpack: path.join(data, "bun-unpack") };
}
const lines = (file) => fs.readFileSync(file, "utf8").trim().split("\n");

test("the account of every Bun CLI names the unpack folder", async (t) => {
  const { root, data, unpack } = fixture(t);
  const accounts = new AccountStore({ dataDir: data, home: root });
  for (const tool of codingCliIds()) {
    const { id } = accounts.create({ name: tool, tool, kind: "local" });
    assert.equal(
      accounts.environment(id).BUN_TMPDIR,
      cliDefinition(tool).bunBinary ? unpack : process.env.BUN_TMPDIR,
      tool,
    );
  }
});

test("a version probe starts the binary with the unpack folder", async (t) => {
  const { root, data, seen, script, unpack } = fixture(t);
  fs.writeFileSync(path.join(root, "cli"), script, { mode: 0o755 });
  useUnpackFolder(data);
  await createCliVersionProbe().read(path.join(root, "cli"));
  assert.deepEqual(lines(seen), [unpack]);
});

test("an installation and its check run with the unpack folder", async (t) => {
  const { root, data, seen, script, unpack } = fixture(t);
  const binary = '"$HOME/.opencode/bin/opencode"';
  const install = [
    "#!/bin/sh",
    `echo "$BUN_TMPDIR" >>'${seen}'`,
    'mkdir -p "$HOME/.opencode/bin"',
    `cat >${binary} <<'END'`,
    script.trimEnd(),
    "END",
    `chmod +x ${binary}`,
  ].join("\n");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.mkdirSync(data);
  const tools = new ToolInstaller({
    dataDir: data,
    home,
    detect: () => [],
    nativeFetch: async () => new Response(install),
  });
  t.after(() => tools.close());
  tools.start("opencode");
  await tools.active.done;
  assert.equal(
    tools.records.opencode.status,
    "succeeded",
    tools.records.opencode.message,
  );
  assert.deepEqual(lines(seen), [unpack, unpack]);
});
