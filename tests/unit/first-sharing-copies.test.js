// SharedCliProfiles.cleanCopies (server/features/cli-profiles/first-sharing-copies.js,
// AGENTPIER-542): MCP header values that just moved into the key vault leave the
// `.before-sharing` copies of every managed account where they stand as a whole quoted
// string value; nothing else in a copy changes.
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

test("a copy loses exactly the moved string values and keeps every other byte", (t) => {
  const f = fixture(t);
  const beta = `Bearer ${movedBeta}`;
  // JSON with a non-UTF-8 byte; the user's own longer string, a key equal to a value,
  // a path containing it and an escaped quote around it all stay.
  const kept =
    `"mine":{"env":{"NOTE":"${tiny} ünïcode ${movedAlpha}x",` +
    `"QUOTED":"say \\"${movedAlpha}\\" here"}},` +
    `"${movedAlpha}":{"command":"own-tool"}},` +
    `"projects":{"/Users/x/Projects/${movedAlpha}":{"allowed":["/srv/${movedAlpha}"]},` +
    `"/Users/x/${movedAlpha}":{"trust":true}},"blob":"`;
  const json = Buffer.concat([
    Buffer.from(
      `{"mcpServers":{"docs":{"headers":{"X-Alpha": "${movedAlpha}" ,\n"X-Beta":"${beta}"}},` +
        kept,
    ),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(`"}\n`),
  ]);
  f.write(f.claudeCopy, json, 0o640);
  const toml =
    `[mcp_servers.docs.http_headers]\n"X-Alpha" = "${movedAlpha}"\n"X-Beta"='${beta}' # set\n` +
    `[mcp_servers.wiki]\nhttp_headers = { "X-Alpha" = "${movedAlpha}", "${movedAlpha}" = "x" }\n` +
    `[mcp_servers.mine]\nnote = "a ${movedAlpha}"\nliteral = 'k="${movedAlpha}",x'\n` +
    `["${movedAlpha}"]\nargs = ["${movedAlpha}x"]\n`;
  f.write(f.codexCopy, toml);
  const settings = f.write(f.settingsCopy, `{"theme":"dark","note":"${tiny}"}\n`);
  const untouched = fs.statSync(settings);
  const log = collector();
  f.profiles.cleanCopies([movedAlpha, beta, tiny], { log });
  const expected = Buffer.concat([
    Buffer.from(
      `{"mcpServers":{"docs":{"headers":{"X-Alpha": "${MOVED}" ,\n"X-Beta":"${MOVED}"}},` +
        kept,
    ),
    Buffer.from([0xff, 0xfe]),
    Buffer.from(`"}\n`),
  ]);
  assert.deepEqual(fs.readFileSync(f.claudeCopy), expected);
  assert.equal(fs.statSync(f.claudeCopy).mode & 0o777, 0o640);
  assert.equal(
    fs.readFileSync(f.codexCopy, "utf8"),
    `[mcp_servers.docs.http_headers]\n"X-Alpha" = "${MOVED}"\n"X-Beta"='${MOVED}' # set\n` +
      `[mcp_servers.wiki]\nhttp_headers = { "X-Alpha" = "${MOVED}", "${movedAlpha}" = "x" }\n` +
      `[mcp_servers.mine]\nnote = "a ${movedAlpha}"\nliteral = 'k="${movedAlpha}",x'\n` +
      `["${movedAlpha}"]\nargs = ["${movedAlpha}x"]\n`,
  );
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

test("a value only inside longer strings, keys or paths leaves the copy unwritten", (t) => {
  const f = fixture(t);
  const text =
    `{"projects":{"/Users/x/Projects/${movedAlpha}":{},"${movedAlpha}":{}},` +
    `"note":"${movedAlpha}-staging"}`;
  f.write(f.claudeCopy, text);
  const before = fs.statSync(f.claudeCopy);
  f.profiles.cleanCopies([movedAlpha], { log: collector() });
  assert.equal(fs.statSync(f.claudeCopy).mtimeMs, before.mtimeMs);
  assert.equal(fs.readFileSync(f.claudeCopy, "utf8"), text);
});

test("only values shorter than 8 characters change nothing", (t) => {
  const f = fixture(t);
  f.write(f.claudeCopy, `{"note":"${tiny}"}`);
  const before = fs.statSync(f.claudeCopy);
  f.profiles.cleanCopies([tiny, "", null], { log: collector() });
  assert.equal(fs.statSync(f.claudeCopy).mtimeMs, before.mtimeMs);
  assert.equal(fs.readFileSync(f.claudeCopy, "utf8"), `{"note":"${tiny}"}`);
});

test("a hard-linked copy is skipped with a code and keeps its bytes", (t) => {
  const f = fixture(t);
  const text = `{"headers":{"X-Alpha":"${movedAlpha}"}}`;
  f.write(f.claudeCopy, text);
  const twin = path.join(path.dirname(f.claudeCopy), "twin.json");
  fs.linkSync(f.claudeCopy, twin);
  const log = collector();
  f.profiles.cleanCopies([movedAlpha], { log });
  assert.equal(fs.readFileSync(f.claudeCopy, "utf8"), text);
  assert.equal(fs.readFileSync(twin, "utf8"), text);
  assert.deepEqual(log.lines, [
    "A first-sharing copy could not be cleaned (HARD_LINKED).",
  ]);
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
