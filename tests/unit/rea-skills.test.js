import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cliMcpFixture } from "../helpers/cli-mcp.js";
import { PackageSkills } from "../../server/features/mcp-packages/package-skills.js";
import { bundledSkills } from "../../server/features/mcp-packages/package-skill-scan.js";
import {
  reaGrantNote,
  reaSkill,
  syncReaSkills,
  withGrantNote,
} from "../../server/features/tools/rea-skills.js";

const document = `---\nname: ${reaSkill}\ndescription: Reverse engineer anything.\n---\n# Steps\n`;
// The copy: the package's file as shipped, then AgentPier's grant note.
const copied = `${document}\n${reaGrantNote}\n`;

/**
 * Real account, extension and server stores (temporary HOME) with the real
 * PackageSkills; only the package's install folder is a plain folder here.
 */
function fixture(t) {
  const f = cliMcpFixture(t);
  const pkg = path.join(f.root, "pkg");
  fs.mkdirSync(path.join(pkg, "skills", reaSkill), { recursive: true });
  fs.writeFileSync(path.join(pkg, "skills", reaSkill, "SKILL.md"), document);
  const server = f.servers.create({
    name: "rea",
    transport: "stdio",
    command: "/fake/bin/rea",
    args: [],
  });
  const record = { registry: "npm", name: "rea-agents", version: "6.8.0" };
  const service = {
    dataDir: f.dataDir,
    servers: f.servers,
    records: { get: () => record },
    busy: false,
    requireIdle() {
      if (this.busy) throw Object.assign(new Error("busy"), { status: 409 });
    },
  };
  const packageSkills = new PackageSkills(service, f.extensions);
  packageSkills.bundled = () => bundledSkills(pkg);
  // As rea-wiring.js sets it up.
  packageSkills.amend = (id, pack) => (id === server.id ? withGrantNote(pack) : pack);
  const sync = () =>
    syncReaSkills({ serverId: server.id, packageSkills, extensions: f.extensions });
  const copy = (cli) => path.join(f.home, `.${cli}`, "skills", reaSkill);
  return { ...f, server, service, packageSkills, sync, copy };
}

test("copies the skill into every coding CLI's profile", async (t) => {
  const f = fixture(t);
  await f.sync();
  for (const cli of ["claude", "codex"])
    assert.equal(
      fs.readFileSync(path.join(f.copy(cli), "SKILL.md"), "utf8"),
      copied,
      cli,
    );
  const profiles = f.extensions.skillProfiles().map((profile) => profile.id);
  const owned = f.packageSkills.owned(f.server.id);
  assert.deepEqual(owned.map((item) => item.accountId).sort(), profiles.sort());
  assert.ok(owned.every((item) => item.name === reaSkill));
  // A second sync leaves the owned copies as they are.
  await f.sync();
  assert.equal(f.packageSkills.owned(f.server.id).length, profiles.length);
});

test("an owner's own skill folder of the same name is left alone", async (t) => {
  const f = fixture(t);
  fs.mkdirSync(f.copy("claude"), { recursive: true });
  fs.writeFileSync(path.join(f.copy("claude"), "SKILL.md"), "mine");
  const errors = mock.method(console, "error", () => {});
  t.after(() => errors.mock.restore());
  await f.sync();
  // The owner's folder is no failure: nothing is logged.
  assert.equal(errors.mock.callCount(), 0);
  assert.equal(fs.readFileSync(path.join(f.copy("claude"), "SKILL.md"), "utf8"), "mine");
  const owners = f.packageSkills.owned(f.server.id).map((item) => item.accountId);
  assert.ok(owners.includes("local-codex"));
  assert.ok(!owners.includes("local-claude"));
});

test("the copies no longer follow the row's CLI bindings", async (t) => {
  const f = fixture(t);
  f.servers.setClis(f.server.id, ["claude"]);
  await f.sync();
  f.servers.setClis(f.server.id, []);
  await f.sync();
  assert.equal(fs.existsSync(f.copy("claude")), true);
  assert.equal(fs.existsSync(f.copy("codex")), true);
});

test("a busy package is logged and copied at the next sync", async (t) => {
  const f = fixture(t);
  const errors = mock.method(console, "error", () => {});
  t.after(() => errors.mock.restore());
  f.service.busy = true;
  await f.sync();
  assert.equal(fs.existsSync(f.copy("claude")), false);
  assert.ok(errors.mock.callCount() >= 1);
  for (const call of errors.mock.calls)
    assert.match(call.arguments[0], /retried at the next sync/);
  f.service.busy = false;
  await f.sync();
  assert.equal(fs.existsSync(path.join(f.copy("claude"), "SKILL.md")), true);
});

test("the grant note is added to REA's copies only, and to copies made before it", async (t) => {
  const f = fixture(t);
  const other = { name: "other", files: [["SKILL.md", Buffer.from("x"), 0o644]] };
  assert.equal(withGrantNote(other), other);
  // A copy made by a version without the note.
  const amend = f.packageSkills.amend;
  f.packageSkills.amend = (_id, pack) => pack;
  await f.sync();
  assert.equal(fs.readFileSync(path.join(f.copy("codex"), "SKILL.md"), "utf8"), document);
  f.packageSkills.amend = amend;
  await f.sync();
  for (const cli of ["claude", "codex"])
    assert.equal(
      fs.readFileSync(path.join(f.copy(cli), "SKILL.md"), "utf8"),
      copied,
      cli,
    );
  // Still AgentPier's own copies, and the package's file is unchanged.
  assert.equal(
    f.packageSkills.owned(f.server.id).length,
    f.extensions.skillProfiles().length,
  );
  const shipped = path.join(f.root, "pkg", "skills", reaSkill, "SKILL.md");
  assert.equal(fs.readFileSync(shipped, "utf8"), document);
});
