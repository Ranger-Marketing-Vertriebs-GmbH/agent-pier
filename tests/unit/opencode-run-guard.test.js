// Every run of a CLI on an account's data goes through AccountStore.runEnvironment or
// prepareData, which copy OpenCode 1 data before OpenCode 2 touches it. A new caller of
// `accounts.environment()` must say here why it runs no OpenCode binary.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const server = new URL("../../server/", import.meta.url).pathname;

const reviewed = {
  "application/session-account-transfer.js": 2, // folders only; OpenCode: no transfer
  "features/chat/chat-source-watch.js": 1, // watches files
  "features/chat/provider-history.js": 1, // `opencode()` calls prepareData
  "features/chat/slash-command-service.js": 1, // reads files
  "features/cli-profiles/configuration.js": 1, // reads paths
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
  for (const file of fs.readdirSync(server, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    const source = fs.readFileSync(path.join(server, file), "utf8");
    const count = source.match(/\baccounts\??\.environment\(/g)?.length;
    if (count) found[file.split(path.sep).join("/")] = count;
  }
  assert.deepEqual(found, reviewed);
});
