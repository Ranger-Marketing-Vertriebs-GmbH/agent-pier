import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { applicationFixture } from "../helpers/application.js";
import { profileLocation } from "../../server/features/cli-profiles/configuration.js";
import { skillMetadata } from "../../server/features/extensions/skill-packages.js";

const name = "agentpier-composer";
const bundled = fs.readFileSync(
  new URL(`../../server/features/cli-profiles/skills/${name}/SKILL.md`, import.meta.url),
);

for (const tool of ["codex", "claude", "opencode"]) {
  test(`${tool} receives the bundled skill in native and managed sessions, preserving edits and deletions`, async (t) => {
    const f = await applicationFixture(t);
    const { accounts, sharedProfiles } = f.application;
    const local = accounts.get(`local-${tool}`);
    const root = profileLocation(accounts, local.id).root;
    const file = path.join(root, "skills", name, "SKILL.md");
    assert.equal(fs.existsSync(file), false);
    sharedProfiles.prepare(local, {});
    assert.deepEqual(fs.readFileSync(file), bundled);
    assert.equal(skillMetadata(bundled).name, name);
    const frontmatter = parse(fs.readFileSync(file, "utf8").split("---")[1]);
    assert.equal(frontmatter["disable-model-invocation"], true);
    const policyFile = path.join(path.dirname(file), "agents", "openai.yaml");
    assert.equal(
      parse(fs.readFileSync(policyFile, "utf8")).policy.allow_implicit_invocation,
      false,
    );
    const account = accounts.create({ name: "Managed", tool });
    sharedProfiles.prepare(account, {});
    const managedFile = path.join(
      profileLocation(accounts, account.id).root,
      "skills",
      name,
      "SKILL.md",
    );
    assert.equal(fs.realpathSync(managedFile), fs.realpathSync(file));
    const writer = fs.readFileSync(
      new URL(
        `../../server/features/cli-profiles/skills/${name}/scripts/order-progress.mjs`,
        import.meta.url,
      ),
    );
    assert.deepEqual(
      fs.readFileSync(path.join(path.dirname(managedFile), "scripts/order-progress.mjs")),
      writer,
    );
    fs.writeFileSync(file, "User customization");
    await f.restart();
    f.application.sharedProfiles.prepare(f.application.accounts.get(account.id), {});
    assert.equal(fs.readFileSync(managedFile, "utf8"), "User customization");
    fs.rmSync(path.dirname(file), { recursive: true });
    await f.restart();
    f.application.sharedProfiles.prepare(f.application.accounts.get(local.id), {});
    f.application.sharedProfiles.prepare(f.application.accounts.get(account.id), {});
    assert.equal(fs.existsSync(file), false);
  });

  test(`${tool} preserves a pre-existing native package without adding bundled files`, async (t) => {
    const f = await applicationFixture(t);
    const { accounts, sharedProfiles } = f.application;
    const local = accounts.get(`local-${tool}`);
    const directory = path.join(profileLocation(accounts, local.id).root, "skills", name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "custom.txt"), "Existing package");
    sharedProfiles.prepare(local, {});
    assert.deepEqual(fs.readdirSync(directory), ["custom.txt"]);
  });

  test(`${tool} imports an existing managed composer before seeding defaults`, async (t) => {
    const f = await applicationFixture(t);
    const { accounts, sharedProfiles } = f.application;
    const account = accounts.create({ name: "Existing", tool });
    const relative = path.join("skills", name, "SKILL.md");
    const file = path.join(profileLocation(accounts, account.id).root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "Existing managed composer");
    sharedProfiles.prepare(account, {});
    assert.equal(fs.readFileSync(file, "utf8"), "Existing managed composer");
    assert.equal(
      fs.readFileSync(
        path.join(profileLocation(accounts, `local-${tool}`).root, relative),
        "utf8",
      ),
      "Existing managed composer",
    );
  });
}

test("bundled seeding rejects a linked skills root without writing outside the native profile", async (t) => {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  const account = accounts.get("local-claude");
  const root = profileLocation(accounts, account.id).root;
  const outside = path.join(f.root, "outside");
  fs.mkdirSync(outside);
  fs.mkdirSync(root, { recursive: true });
  fs.symlinkSync(outside, path.join(root, "skills"));
  assert.throws(() => sharedProfiles.prepare(account, {}), { status: 409 });
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("shell preparation does not install bundled skills", async (t) => {
  const f = await applicationFixture(t);
  const launch = {};
  assert.equal(f.application.sharedProfiles.prepare({ tool: "shell" }, launch), launch);
  assert.equal(fs.existsSync(path.join(f.dataDir, "bundled-skills.json")), false);
});

test("a failed policy copy leaves no partial skill and a subsequent launch retries", async (t) => {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  const local = accounts.get("local-codex");
  const root = profileLocation(accounts, local.id).root;
  const directory = path.join(root, "skills", name);
  const copy = fs.copyFileSync;
  const mocked = t.mock.method(fs, "copyFileSync", (source, ...args) => {
    if (String(source).endsWith("agents/openai.yaml"))
      throw new Error("Policy copy failed");
    return copy(source, ...args);
  });
  assert.throws(() => sharedProfiles.prepare(local, {}), /Policy copy failed/);
  assert.equal(fs.existsSync(directory), false);
  mocked.mock.restore();
  sharedProfiles.prepare(local, {});
  assert.deepEqual(fs.readFileSync(path.join(directory, "SKILL.md")), bundled);
  assert.equal(
    parse(fs.readFileSync(path.join(directory, "agents/openai.yaml"), "utf8")).policy
      .allow_implicit_invocation,
    false,
  );
});

test("an unchanged earlier order helper is replaced, an edited or removed one is kept", async (t) => {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  const local = accounts.get("local-claude");
  const helper = path.join(
    profileLocation(accounts, local.id).root,
    "skills",
    name,
    "scripts",
    "order-progress.mjs",
  );
  const shipped = fs.readFileSync(
    new URL(
      `../../server/features/cli-profiles/skills/${name}/scripts/order-progress.mjs`,
      import.meta.url,
    ),
    "utf8",
  );
  // The helper 2.21.0-rc.2 and rc.3 seeded, which can stall on macOS above 64 KiB.
  const earlier = fs.readFileSync(
    new URL("../fixtures/composer/order-progress-2.21.0-rc.3.mjs", import.meta.url),
    "utf8",
  );
  assert.notEqual(earlier, shipped);
  sharedProfiles.prepare(local, {});
  assert.equal(fs.readFileSync(helper, "utf8"), shipped);

  fs.writeFileSync(helper, earlier);
  sharedProfiles.prepare(local, {});
  assert.equal(fs.readFileSync(helper, "utf8"), shipped);
  assert.equal(fs.statSync(helper).mode & 0o777, 0o600);

  const edited = `${earlier}\n// mine\n`;
  fs.writeFileSync(helper, edited);
  sharedProfiles.prepare(local, {});
  assert.equal(fs.readFileSync(helper, "utf8"), edited);

  fs.rmSync(helper);
  sharedProfiles.prepare(local, {});
  assert.equal(fs.existsSync(helper), false);
});

test("the package of 2.21.0-rc.4 to rc.9 is upgraded together with its helper", async (t) => {
  const f = await applicationFixture(t);
  const { accounts, sharedProfiles } = f.application;
  const local = accounts.get("local-claude");
  const directory = path.join(profileLocation(accounts, local.id).root, "skills", name);
  const skill = path.join(directory, "SKILL.md");
  const helper = path.join(directory, "scripts", "order-progress.mjs");
  const fixture = (file) =>
    fs.readFileSync(new URL(`../fixtures/composer/${file}`, import.meta.url), "utf8");
  const shipped = fs.readFileSync(
    new URL(
      `../../server/features/cli-profiles/skills/${name}/scripts/order-progress.mjs`,
      import.meta.url,
    ),
    "utf8",
  );
  // A profile seeded by rc.4 to rc.6 and started under rc.7 to rc.9 kept that helper,
  // which held the brief back from the release that added `autopilot_attach`.
  const earlierSkill = fixture("SKILL-2.21.0-rc.9.md");
  const earlierHelper = fixture("order-progress-2.21.0-rc.6.mjs");
  assert.equal(earlierSkill.includes("autopilot_attach"), false);
  assert.notEqual(earlierHelper, shipped);
  sharedProfiles.prepare(local, {});

  fs.writeFileSync(skill, earlierSkill);
  fs.writeFileSync(helper, earlierHelper);
  sharedProfiles.prepare(local, {});
  assert.deepEqual(fs.readFileSync(skill), bundled);
  assert.equal(fs.readFileSync(helper, "utf8"), shipped);

  // An edited helper keeps the brief written for it.
  const edited = `${earlierHelper}\n// mine\n`;
  fs.writeFileSync(skill, earlierSkill);
  fs.writeFileSync(helper, edited);
  sharedProfiles.prepare(local, {});
  assert.equal(fs.readFileSync(skill, "utf8"), earlierSkill);
  assert.equal(fs.readFileSync(helper, "utf8"), edited);
});

test("the shipped Composer declares the managed-order protocol and its progress writer", () => {
  const skill = bundled.toString("utf8");
  for (const part of [
    "agentpier-order-contract-v2",
    "autopilot_attach",
    "scripts/order-progress.mjs",
    "manualPaused",
    "allowMerge",
    "implementationAuthorized",
    "draftBatches",
    "requestId",
  ])
    assert.ok(skill.includes(part), part);
});
