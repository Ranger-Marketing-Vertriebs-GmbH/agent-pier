import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  describeDuplicates,
  listedRows,
} from "../../server/features/memory/project-duplicates.js";
import { listedProjects, projectChoices } from "../../web/lib/project-list.js";
import { mergeProjects } from "../../web/features/projects/useProjectHub.js";

const row = (id, cwd, createdAt, extra = {}) => ({
  id,
  name: cwd.split("/").pop(),
  cwd,
  kind: "git",
  createdAt,
  entryCount: 0,
  ...extra,
});
// The owner's report: electronic-lab four times in the Secrets project picker.
const fourTimes = [
  row("dir-a", "/w/electronic-lab", "2026-10-01T10:00:00Z", { kind: "directory" }),
  row("dir-b", "/w/electronic-lab", "2026-10-02T10:00:00Z", { kind: "directory" }),
  row("git-a", "/w/electronic-lab", "2026-10-03T10:00:00Z"),
  row("git-b", "/w/electronic-lab", "2026-10-04T10:00:00Z"),
  row("eleven", "/w/elevenlabs", "2026-10-04T10:00:00Z"),
];
const described = describeDuplicates(
  fourTimes,
  new Map([["/w/electronic-lab", "git-b"]]),
);

test("a folder with four rows is listed once by the server and the browser", () => {
  const served = listedRows(described);
  assert.deepEqual(
    served.map((project) => project.id),
    ["git-b", "eleven"],
  );
  assert.deepEqual(
    listedProjects(described).map((project) => project.id),
    ["git-b", "eleven"],
  );
  assert.deepEqual(
    projectChoices(served).map((project) => project.name),
    ["electronic-lab", "elevenlabs"],
  );
});

test("an older row something still names stays, named as the older entry", () => {
  const served = listedRows(described, (id) => id === "dir-a");
  assert.deepEqual(
    served.map((project) => project.id),
    ["dir-a", "git-b", "eleven"],
  );
  // A picker that does not show what names it still lists the folder once.
  assert.deepEqual(
    listedProjects(served).map((project) => project.id),
    ["git-b", "eleven"],
  );
  const choices = projectChoices(served, ["dir-a"]);
  const names = choices.map((project) => project.name);
  assert.equal(new Set(names).size, names.length, "no name appears twice");
  assert.ok(names[0].startsWith("electronic-lab ("));
  assert.equal(names[1], "electronic-lab");
});

test("same-named projects in different folders are told apart by their folder", () => {
  const choices = projectChoices([
    row("a", "/w/a/app", "2026-01-01T00:00:00Z"),
    row("b", "/w/b/app", "2026-01-01T00:00:00Z"),
    row("a", "/w/a/app", "2026-01-01T00:00:00Z"),
  ]);
  assert.deepEqual(
    choices.map((project) => project.name),
    ["app · /w/a/app", "app · /w/b/app"],
  );
});

test("the projects hub lists a folder once even when a source names it twice", () => {
  const merged = mergeProjects({
    memoryProjects: [
      row("one", "/w/lab", "2026-01-01T00:00:00Z"),
      row("two", "/w/lab", "2026-01-02T00:00:00Z"),
    ],
    repositories: [],
    busProjects: [],
    deletions: [],
  });
  assert.deepEqual(
    merged.filter((project) => project.path === "/w/lab").map((project) => project.id),
    ["one"],
  );
});

test("the projects hub keeps an open older entry beside its folder's current row", () => {
  const merge = (openId) =>
    mergeProjects({
      memoryProjects: described,
      repositories: [{ id: "repo", name: "electronic-lab", path: "/w/electronic-lab" }],
      busProjects: [],
      deletions: [],
      openId,
    }).filter((project) => project.path === "/w/electronic-lab");
  assert.deepEqual(
    merge("").map((project) => project.id),
    ["git-b"],
  );
  const open = merge("dir-a").sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(
    open.map((project) => [project.id, project.repositoryId]),
    [
      ["dir-a", ""],
      ["git-b", "repo"],
    ],
  );
  assert.ok(open[0].name.startsWith("electronic-lab ("), "named as the older entry");
});

// Every project list or picker reads the project list through web/lib/project-list.js
// and narrows it with listedProjects or projectChoices, so a new picker cannot list
// a folder twice by reading the rows on its own (this bug came back several times).
const web = path.resolve("web");
const shared = path.join(web, "lib", "project-list.js");
// Files that hand the rows on to the file that narrows them.
const handsOn = new Map([
  ["features/pipelines/NewRunDialog.jsx", "features/pipelines/ProjectFields.jsx"],
  [
    "features/quick-open/useQuickOpenSources.js",
    "features/quick-open/workspace-entries.js",
  ],
]);
const listRead =
  /["'`]\/(?:memory\/projects|ssh-projects|autopilot\/projects|assistant-workspace-catalog)(?:\?[^"'`]*)?["'`](?!\s*,\s*["'](?:POST|PUT|PATCH|DELETE)["'])/;
function sources(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "i18n" ? [] : sources(file);
    return /\.(js|jsx)$/.test(entry.name) ? [file] : [];
  });
}

test("the guard catches a picker that reads the agents' catalog on its own", () => {
  const text = 'const c = await api("/assistant-workspace-catalog"); c.projects.map(f);';
  assert.ok(listRead.test(text));
  assert.ok(listRead.test('useResource("/autopilot/projects")'));
  assert.ok(listRead.test('api("/memory/projects?all=1")'));
  assert.equal(listRead.test('api("/memory/projects", "POST", body)'), false);
});

test("no project picker in the web app builds its own project list", () => {
  const offenders = [];
  for (const file of sources(web)) {
    if (file === shared) continue;
    const text = fs.readFileSync(file, "utf8");
    const relative = path.relative(web, file);
    if (listRead.test(text))
      offenders.push(`${relative}: reads a project list without web/lib/project-list.js`);
    // The workspace catalog also serves pages that list no project (hooks, members).
    const readsShared =
      /\b(?:listedProjectsPath|allProjectsPath|sshProjectsPath|autopilotProjectsPath)\b/.test(
        text,
      ) ||
      (/\bworkspaceCatalogPath\b/.test(text) && /\.projects\b/.test(text));
    const narrows = /\b(?:listedProjects|projectChoices)\(/.test(text);
    const narrower = handsOn.get(relative);
    const handed =
      handsOn.has(relative) &&
      /\blistedProjects\(/.test(fs.readFileSync(path.join(web, narrower), "utf8"));
    if (readsShared && !narrows && !handed)
      offenders.push(`${relative}: lists projects without listedProjects/projectChoices`);
  }
  assert.deepEqual(offenders, []);
});
