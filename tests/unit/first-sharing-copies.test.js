// SharedCliProfiles.cleanCopies (server/features/cli-profiles/first-sharing-copies.js,
// AGENTPIER-542): MCP header values that just moved into the key vault leave the
// `.before-sharing` copies of every managed account; nothing else in a copy changes.
// On a temporary HOME and data folder with the real account store.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { SharedCliProfiles } from "../../server/features/cli-profiles/shared-profiles.js";
import { collector } from "../helpers/token-store-seed.js";

const movedAlpha = "plain-words-for-alpha";
const movedBeta = "plain-words-for-beta";
const tiny = "brevity";
const MOVED = "moved-to-key-vault";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ap-fsc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  const accounts = new AccountStore({ dataDir: path.join(root, "data"), home });
  const profiles = new SharedCliProfiles({ accounts });
  const claude = accounts.create({ name: "Claude", tool: "claude" });
  const codex = accounts.create({ name: "Codex", tool: "codex" });
  const claudeRoot = accounts.environment(claude.id).CLAUDE_CONFIG_DIR;
  const codexRoot = accounts.environment(codex.id).CODEX_HOME;
  const write = (file, bytes, mode = 0o600) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { mode });
    fs.chmodSync(file, mode);
    // An old mtime, so a rewrite shows.
    fs.utimesSync(file, new Date(2020, 0, 1), new Date(2020, 0, 1));
    return file;
  };
  return {
    home,
    profiles,
    write,
    claudeCopy: path.join(claudeRoot, ".claude.json.before-sharing"),
    settingsCopy: path.join(claudeRoot, "settings.json.before-sharing"),
    codexCopy: path.join(codexRoot, "config.toml.before-sharing"),
  };
}

test("a copy loses exactly the moved values and keeps every other byte", (t) => {
  const f = fixture(t);
  // JSON with a non-UTF-8 byte, the user's own entry and a short value that matches.
  const json = Buffer.concat([
    Buffer.from(
      `{"mcpServers":{"docs":{"headers":{"X-Alpha":"${movedAlpha}","X-Beta":"Bearer ${movedBeta}"}},` +
        `"mine":{"env":{"NOTE":"${tiny} ünïcode ${movedAlpha}x"}}},"blob":"`,
    ),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(`"}\n`),
  ]);
  f.write(f.claudeCopy, json, 0o640);
  const toml =
    `[mcp_servers.docs.http_headers]\n"X-Alpha" = "${movedAlpha}"\n` +
    `[mcp_servers.mine]\ncommand = "own-tool"\n`;
  f.write(f.codexCopy, toml);
  const settings = f.write(f.settingsCopy, `{"theme":"dark","note":"${tiny}"}\n`);
  const untouched = fs.statSync(settings);
  const log = collector();
  f.profiles.cleanCopies([movedAlpha, movedBeta, tiny], { log });
  const expected = Buffer.from(
    json.toString("latin1").split(movedAlpha).join(MOVED).split(movedBeta).join(MOVED),
    "latin1",
  );
  assert.deepEqual(fs.readFileSync(f.claudeCopy), expected);
  assert.ok(fs.readFileSync(f.claudeCopy).includes(`${tiny} ünïcode ${MOVED}x`));
  assert.equal(fs.statSync(f.claudeCopy).mode & 0o777, 0o640);
  assert.equal(fs.readFileSync(f.codexCopy, "utf8"), toml.split(movedAlpha).join(MOVED));
  // A copy without a moved value is not written; the short value stays everywhere.
  const after = fs.statSync(settings);
  assert.equal(after.mtimeMs, untouched.mtimeMs);
  assert.equal(after.ino, untouched.ino);
  assert.equal(fs.readFileSync(settings, "utf8"), `{"theme":"dark","note":"${tiny}"}\n`);
  assert.deepEqual(log.lines, []);
  // No temporary file is left beside the copies.
  assert.deepEqual(
    fs.readdirSync(path.dirname(f.claudeCopy)).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("only values shorter than 8 characters change nothing", (t) => {
  const f = fixture(t);
  f.write(f.claudeCopy, `{"note":"${tiny}"}`);
  const before = fs.statSync(f.claudeCopy);
  f.profiles.cleanCopies([tiny, "", null], { log: collector() });
  assert.equal(fs.statSync(f.claudeCopy).mtimeMs, before.mtimeMs);
  assert.equal(fs.readFileSync(f.claudeCopy, "utf8"), `{"note":"${tiny}"}`);
});

test("a linked or unreadable copy is skipped with a code, never the value", (t) => {
  const f = fixture(t);
  // A link in place of a copy points at a file outside the profile.
  const outside = f.write(path.join(f.home, "elsewhere.json"), `{"a":"${movedAlpha}"}`);
  fs.mkdirSync(path.dirname(f.claudeCopy), { recursive: true });
  fs.symlinkSync(outside, f.claudeCopy);
  // A folder where a copy would be.
  fs.mkdirSync(f.codexCopy, { recursive: true });
  const log = collector();
  f.profiles.cleanCopies([movedAlpha], { log });
  assert.equal(fs.readFileSync(outside, "utf8"), `{"a":"${movedAlpha}"}`);
  assert.equal(log.lines.length, 2);
  for (const line of log.lines) {
    assert.match(line, /\([A-Z0-9_]+\)\.$/);
    assert.ok(!line.includes(movedAlpha), line);
    assert.ok(!line.includes(f.home), line);
  }
});
