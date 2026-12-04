import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cliMcpFixture } from "../helpers/cli-mcp.js";
import {
  craftSkill,
  craftSkillVersion,
  syncCraftSkills,
} from "../../server/features/tools/craft-skills.js";
import { craftManifest } from "../../server/features/tools/craft-manifest.js";
import { PackageSkills } from "../../server/features/mcp-packages/package-skills.js";

const shipped = path.join(
  import.meta.dirname,
  "../../server/features/tools/craft-skill/craft-anything/SKILL.md",
);

function fixture(t) {
  const f = cliMcpFixture(t);
  const server = f.servers.create({
    name: "craft-anything",
    transport: "stdio",
    command: "/fake/bin/craft-anything-cli",
    args: [],
  });
  const sync = (options = {}) =>
    syncCraftSkills({ serverId: server.id, extensions: f.extensions, ...options });
  const copy = (cli) => path.join(f.home, `.${cli}`, "skills", craftSkill);
  const owned = () =>
    f.extensions.installed().filter((item) => item.package?.serverId === server.id);
  const claude = () => owned().find((item) => item.accountId === "local-claude");
  return { ...f, server, sync, copy, owned, claude };
}

test("copies the skill into every coding CLI's profile", async (t) => {
  const f = fixture(t);
  await f.sync();
  for (const cli of ["claude", "codex"])
    assert.equal(
      fs.readFileSync(path.join(f.copy(cli), "SKILL.md"), "utf8"),
      fs.readFileSync(shipped, "utf8"),
      cli,
    );
  const profiles = f.extensions.skillProfiles().map((profile) => profile.id);
  assert.deepEqual(
    f
      .owned()
      .map((item) => item.accountId)
      .sort(),
    profiles.sort(),
  );
  for (const item of f.owned()) {
    assert.equal(item.name, craftSkill);
    assert.equal(item.package.registry, "agentpier");
    assert.equal(item.package.version, craftSkillVersion);
  }
  assert.ok(craftSkillVersion.startsWith(`${craftManifest.version}+skill.`));
  await f.sync();
  assert.equal(f.owned().length, profiles.length);
});

test("leaves the owner's own craft-anything folder", async (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.copy("claude"), { recursive: true });
  fs.writeFileSync(path.join(f.copy("claude"), "SKILL.md"), "mine");
  await f.sync();
  assert.equal(fs.readFileSync(path.join(f.copy("claude"), "SKILL.md"), "utf8"), "mine");
  assert.equal(f.claude(), undefined);
});

test("a null server removes the owned copies", async (t) => {
  const f = fixture(t);
  await f.sync();
  assert.equal(fs.existsSync(f.copy("claude")), true);
  await syncCraftSkills({ serverId: null, extensions: f.extensions });
  assert.equal(fs.existsSync(f.copy("claude")), false);
  assert.equal(fs.existsSync(f.copy("codex")), false);
  assert.deepEqual(f.owned(), []);
});

test("a newer pinned version replaces the owned copy", async (t) => {
  const f = fixture(t);
  await f.sync({ version: "0.4.0" });
  assert.equal(f.claude().package.version, "0.4.0");
  const before = f.claude().id;
  await f.sync({ version: "0.5.0" });
  assert.equal(f.claude().id, before);
  assert.equal(f.claude().package.version, "0.5.0");
});

test("a newer skill revision of the same Craft version replaces the owned copy", async (t) => {
  const f = fixture(t);
  const older = fs.mkdtempSync(path.join(f.home, "older-skill-"));
  fs.mkdirSync(path.join(older, craftSkill));
  fs.writeFileSync(
    path.join(older, craftSkill, "SKILL.md"),
    "---\nname: craft-anything\ndescription: An older revision.\n---\n\nOlder.\n",
  );
  await f.sync({ directory: older, version: `${craftManifest.version}+skill.1` });
  assert.match(fs.readFileSync(path.join(f.copy("claude"), "SKILL.md"), "utf8"), /Older/);
  await f.sync();
  assert.equal(f.claude().package.version, craftSkillVersion);
  assert.equal(
    fs.readFileSync(path.join(f.copy("claude"), "SKILL.md"), "utf8"),
    fs.readFileSync(shipped, "utf8"),
  );
});

test("package pruning keeps AgentPier's own copy", async (t) => {
  const f = fixture(t);
  await f.sync();
  new PackageSkills({}, f.extensions).prune(new Set());
  assert.ok(f.claude());
  assert.equal(fs.existsSync(f.copy("claude")), true);
});

test("the shipped SKILL.md asks the owner for the grant when the tools are missing", () => {
  const text = fs.readFileSync(shipped, "utf8");
  assert.match(text, /only to sessions the owner granted Craft\s+Anything/);
});

test("the shipped SKILL.md never instructs running setup", () => {
  const text = fs.readFileSync(shipped, "utf8");
  assert.match(text, /^---\nname: craft-anything\n/);
  assert.doesNotMatch(text, /run `craft-anything-cli setup/);
  assert.doesNotMatch(text, /setup --yes|--dry-run/);
  assert.match(text, /restricted_mode/);
  assert.match(text, /MIT OR Apache-2\.0/);
});

test("the shipped SKILL.md says clean room lists no tools that open a target", () => {
  const text = fs.readFileSync(shipped, "utf8");
  assert.match(
    text,
    /core_target_open.{0,80}not listed|not listed.{0,120}core_target_open/s,
  );
  assert.match(text, /Deep mode for sessions/);
  assert.match(text, /list_toolsets/);
});
