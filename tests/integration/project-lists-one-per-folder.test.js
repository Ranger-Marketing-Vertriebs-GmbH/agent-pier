import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { applicationFixture } from "../helpers/application.js";
import { auditRows, projectHost } from "../helpers/project-rebind.js";
import { projectScope } from "../../server/features/memory/project-scope.js";

/**
 * A row as an earlier release registered the folder: [kind, folder or Git directory,
 * device, inode] under another device number (macOS renumbers volumes at boot).
 */
function earlierRow(memory, cwd, kind, shift, createdAt) {
  const place = kind === "git" ? path.join(cwd, ".git") : cwd;
  const stat = fs.statSync(place, { bigint: true });
  const parts = [kind, place, String(stat.dev + shift), String(stat.ino)];
  const id = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  memory.db
    .prepare("INSERT INTO projects VALUES (?,?,?,?,?,?)")
    .run(id, path.basename(cwd), cwd, kind, JSON.stringify(parts), createdAt);
  return id;
}

/**
 * The owner's state: electronic-lab registered as a plain folder under two device
 * numbers, then as a Git project under two device numbers, so four rows share one
 * name and one path.
 */
async function fourRows(f) {
  const { memory } = f.application;
  const cwd = path.join(f.project, "electronic-lab");
  fs.mkdirSync(cwd);
  const plain = [
    earlierRow(memory, cwd, "directory", 2n, "2026-10-01T10:00:00Z"),
    earlierRow(memory, cwd, "directory", 4n, "2026-10-02T10:00:00Z"),
  ];
  execFileSync("git", ["init", "-q", cwd]);
  const git = earlierRow(memory, cwd, "git", 2n, "2026-10-03T10:00:00Z");
  // The Git identity under today's device number, registered by a release that did
  // not look up the folder's row yet: the newest row, so the folder's current one.
  const today = earlierRow(memory, cwd, "git", 0n, "2026-10-04T10:00:00Z");
  assert.equal((await projectScope(cwd)).id, today);
  const rows = memory.projects().projects.filter((row) => row.cwd === cwd);
  assert.equal(rows.length, 4);
  return { cwd, ids: [...plain, git, today], current: today };
}

/**
 * SSH access an earlier release created for an older row: made for the current row,
 * then handed to `projectId` in the catalog (a new one is refused for an older row).
 */
async function olderHost(f, currentId, projectId) {
  const { catalog } = f.application.sshManagement;
  const { key, host } = await projectHost(f, currentId);
  const owned = (row) =>
    row.id === key.id || row.id === host.id ? { ...row, projectId } : row;
  await catalog.transaction(async () => {
    const now = catalog.read();
    catalog.replacePart("keys", now.keys.map(owned));
    catalog.replacePart("hosts", now.hosts.map(owned));
  });
  assert.equal(f.application.sshManagement.ownsProject(projectId), true);
}

const read = async (f, url) => {
  const response = await f.request(url);
  assert.equal(response.status, 200, url);
  return response.json();
};
const folderRows = (projects, cwd, key = "cwd") =>
  projects.filter((project) => project[key] === cwd);

test("every project list names a folder with four rows once", async (t) => {
  const f = await applicationFixture(t);
  const { cwd, ids, current } = await fourRows(f);

  for (const url of ["/api/memory/projects", "/api/memory/projects?duplicates=1"]) {
    const listed = folderRows((await read(f, url)).projects, cwd);
    assert.deepEqual(
      listed.map((row) => row.id),
      [current],
      url,
    );
    assert.equal(listed[0].olderDuplicates.length, 3);
  }
  // The Secrets and SSH project pickers.
  assert.deepEqual(
    folderRows((await read(f, "/api/ssh-projects")).projects, cwd).map((row) => row.id),
    [current],
  );
  assert.deepEqual(
    folderRows((await read(f, "/api/autopilot/projects")).projects, cwd).map(
      (row) => row.id,
    ),
    [current],
  );
  const consent = (await read(f, "/api/mcp-access")).resources?.projects;
  // The MCP consent page names projects without their folder.
  assert.deepEqual(
    consent.filter((row) => ids.includes(row.id)).map((row) => row.id),
    [current],
  );
  // The agents' Access tab (agents are off in this fixture; see
  // assistant-workspace-catalog-duplicates.test.js).
  const catalog = await f.request("/api/assistant-workspace-catalog");
  if (catalog.status === 200)
    assert.deepEqual(
      folderRows((await catalog.json()).projects, cwd, "path").map((row) => row.id),
      [current],
    );
});

test("an older row that owns SSH access or a secret stays listed as the older one", async (t) => {
  const f = await applicationFixture(t);
  const services = f.application;
  const { cwd, ids, current } = await fourRows(f);
  await olderHost(f, current, ids[0]);
  await projectHost(f, current);
  services.secrets.create({ name: "LAB_TOKEN", value: "x", projectId: ids[1] });

  const listed = folderRows((await read(f, "/api/ssh-projects")).projects, cwd);
  assert.deepEqual(listed.map((row) => row.id).sort(), [current, ids[0], ids[1]].sort());
  for (const row of listed)
    assert.equal(row.duplicateOf, row.id === current ? undefined : current);
  // The projects hub still lists the folder once.
  assert.deepEqual(
    folderRows((await read(f, "/api/memory/projects")).projects, cwd).map(
      (row) => row.id,
    ),
    [current],
  );
});

test("the start merges older rows of the same folder and keeps what they hold", async (t) => {
  const f = await applicationFixture(t);
  const services = f.application;
  const { memory } = services;
  const { cwd, ids, current } = await fourRows(f);
  const [plainA, plainB, gitEarlier] = ids;
  memory.write(plainA, { title: "Wiring", content: "Kept from the plain folder" });
  memory.write(gitEarlier, { title: "Board", content: "Kept from an earlier boot" });
  const secret = services.secrets.create({
    name: "LAB_TOKEN",
    value: "x",
    projectId: plainB,
  });
  await olderHost(f, current, gitEarlier);

  const merged = await services.projectDuplicates.mergeSameFolder();
  assert.equal(merged, 3);
  assert.deepEqual(
    memory
      .projects()
      .projects.filter((row) => row.cwd === cwd)
      .map((row) => row.id),
    [current],
  );
  assert.equal(memory.list(current).total, 2);
  assert.equal(services.secrets.get(secret.id).projectId, current);
  assert.equal(services.sshManagement.ownsProject(current), true);
  assert.equal(services.sshManagement.ownsProject(gitEarlier), false);
  for (const id of [plainA, plainB, gitEarlier])
    assert.equal(memory.reboundTo(id), current);
  assert.ok(
    fs.readdirSync(memory.root).some((name) => name.includes("before-project-merge")),
    "the memory database is backed up first",
  );
  const audited = auditRows(f, "project.updated").filter(
    (row) => row.outcome === "success",
  );
  assert.equal(audited.length, 3);
  assert.ok(audited.every((row) => row.source === "system"));

  // Idempotent: a second start finds nothing to merge and changes nothing.
  assert.equal(await services.projectDuplicates.mergeSameFolder(), 0);
  assert.equal(auditRows(f, "project.updated").length, audited.length);
});

test("the start leaves older rows it cannot carry over completely", async (t) => {
  const f = await applicationFixture(t);
  const services = f.application;
  const { memory } = services;
  const { cwd, ids, current } = await fourRows(f);
  const [plainA, plainB, gitEarlier] = ids;
  // Both rows own SSH access: a merge would mix them.
  await olderHost(f, current, plainA);
  await projectHost(f, current);
  // An owner approval rule names the older row; a merge does not carry it.
  services.requests.approvals.rules.push({
    id: "rule-older-row",
    scope: "project",
    target: plainB,
  });
  // Pipeline run history stays with the row it ran in.
  const runs = services.pipelines.store;
  const hasProject = runs.hasProject.bind(runs);
  runs.hasProject = (id) => id === gitEarlier || hasProject(id);

  assert.equal(await services.projectDuplicates.mergeSameFolder(), 0);
  assert.deepEqual(
    memory
      .projects()
      .projects.filter((row) => row.cwd === cwd)
      .map((row) => row.id)
      .sort(),
    [current, plainA, plainB, gitEarlier].sort(),
  );
});

test("the start leaves an older row an agent holds", async (t) => {
  const f = await applicationFixture(t);
  const services = f.application;
  const { cwd, ids, current } = await fourRows(f);
  // The agents are off: their database, read directly, still grants the older row.
  assert.equal(services.assistantWorkflows ?? null, null);
  const directory = path.join(f.dataDir, "assistants");
  fs.mkdirSync(directory, { recursive: true });
  const agents = new DatabaseSync(path.join(directory, "assistants.sqlite"));
  agents.exec("CREATE TABLE assistant_access (assistant_id TEXT PRIMARY KEY, body TEXT)");
  agents
    .prepare("INSERT INTO assistant_access VALUES (?,?)")
    .run("agent-1", JSON.stringify({ projectIds: [ids[0]], projectFiles: {} }));
  agents.close();
  assert.equal(await services.projectDuplicates.mergeSameFolder(), 2);
  assert.deepEqual(
    services.memory
      .projects()
      .projects.filter((row) => row.cwd === cwd)
      .map((row) => row.id)
      .sort(),
    [current, ids[0]].sort(),
  );
});

test("a replaced folder's older row is not merged on its own", async (t) => {
  const f = await applicationFixture(t);
  const { memory } = f.application;
  const cwd = path.join(f.project, "replaced");
  fs.mkdirSync(cwd);
  const first = (
    await (
      await f.request("/api/memory/projects", { method: "POST", body: { cwd } })
    ).json()
  ).id;
  memory.write(first, { title: "Old", content: "From the first folder" });
  fs.renameSync(cwd, `${cwd}-old`);
  fs.mkdirSync(cwd);
  const second = (
    await (
      await f.request("/api/memory/projects", { method: "POST", body: { cwd } })
    ).json()
  ).id;
  assert.notEqual(first, second);
  assert.equal(await f.application.projectDuplicates.mergeSameFolder(), 0);
  assert.equal(memory.list(first).total, 1);
  assert.deepEqual(
    folderRows((await read(f, "/api/memory/projects")).projects, cwd).map(
      (row) => row.id,
    ),
    [second],
  );
});
