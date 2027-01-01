// Quick open (AGENTPIER-224): fuzzy matching, recent results, group order, the owner's
// sessions, projects, chats, runs, pipelines and inbox, and the restricted user's index
// that holds only the user's own agents and pages.
import test from "node:test";
import { requestPageAction, takePageAction } from "../../web/app/page-action.js";
import assert from "node:assert/strict";
import { routePath } from "../../web/app/routes.js";
import { ownerSearchIndex } from "../../web/app/owner-search-index.js";
import { chooseModEntry, isModEntry } from "../../web/lib/mods/mod-search-entries.js";
import { createRegistry } from "../../web/lib/mods/registry.js";
import { buildSearchIndex } from "../../web/app/search-entries.js";
import { fuzzyGaps, searchEntries, termsOf } from "../../web/app/search-index.js";
import {
  readRecent,
  recentKey,
  recentLimit,
  rememberRecent,
} from "../../web/features/quick-open/recent-items.js";
import { workspaceEntries } from "../../web/features/quick-open/workspace-entries.js";
import { buildUserSearchIndex } from "../../web/features/users/user-search-entries.js";
import { userRoutePath } from "../../web/features/users/user-routes.js";
import { getLanguage, setLanguage } from "../../web/lib/i18n/index.js";

const memoryStorage = () => {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    values,
  };
};

const page = (id, label, extra = {}) => ({
  id,
  group: "pages",
  label: { de: label, en: label },
  path: { de: label, en: label },
  target: {},
  terms: termsOf(label),
  ...extra,
});
const flat = (groups) =>
  groups.flatMap((group) => group.items.map((item) => ({ ...item, group: group.group })));

const sources = {
  workspace: {
    sessions: [
      {
        id: "s1",
        name: "Refactor billing",
        tool: "claude",
        accountId: "work",
        cwd: "/home/me/code/billing-api",
        status: "running",
      },
      {
        id: "s2",
        name: "Pipeline step",
        tool: "codex",
        cwd: "/home/me/code/web",
        status: "stopped",
        pipeline: { headless: true },
      },
    ],
    accounts: [{ id: "work", name: "Firmenkonto" }],
    tools: [{ id: "claude", name: "Claude Code" }],
  },
  agents: [
    { id: "scout", name: "Scout" },
    { id: "old", name: "Altlast", archivedAt: "2026-01-01T00:00:00Z" },
    { id: "mia", name: "Mias Agent", userAccess: { mode: "shared", users: [] } },
  ],
  conversations: [
    { id: "c1", assistantId: "scout", main: true, title: "" },
    { id: "c2", assistantId: "scout", title: "Reiseplanung" },
    { id: "c3", assistantId: "scout", title: "Archiviert", archivedAt: "2026-02-01" },
    { id: "c4", assistantId: "old", title: "Alter Chat" },
    { id: "c5", assistantId: "mia", title: "Mias privater Chat", userId: "u-mia" },
    { id: "c6", assistantId: "mia", title: "Mein Chat mit Mia" },
  ],
  projects: [
    { id: "p1", name: "billing-api", cwd: "/home/me/code/billing-api" },
    { id: "p0", name: "billing-api", cwd: "/old/billing", duplicateOf: "p1" },
  ],
  repositories: [
    { id: "r1", name: "billing-api", path: "/home/me/code/billing-api" },
    { id: "r2", name: "landing-page", path: "/home/me/code/landing" },
  ],
  runs: [
    {
      id: "run-1",
      task: "# Fix the flaky login test\nDetails",
      status: "failed",
      pipelineName: "Review",
    },
  ],
  pipelines: [{ id: "review", name: "Review" }],
  inbox: [
    {
      type: "approval",
      id: "a1",
      kind: "shell",
      title: "rm -rf build",
      source: { name: "Scout" },
    },
  ],
};
const owner = workspaceEntries(sources, { agentsEnabled: true });
const find = (query, entries = owner) => flat(searchEntries(entries, query));
const pathOf = (item) => (item.target.route ? routePath(item.target.route) : null);

test("quick open includes older active pipeline runs and lists each run once", () => {
  const activeRuns = [
    { ...sources.runs[0], status: "awaiting-human" },
    { id: "older", status: "running", task: "Rebuild index" },
  ];
  const entries = workspaceEntries({ ...sources, activeRuns });
  const matching = find("flaky login", entries).map((item) => item.meta.en);
  assert.deepEqual(matching, ["Decision required"]);
  assert.equal(pathOf(find("Rebuild index", entries)[0]), "/pipelines/runs/older");
});

test("a running coding session offers its agent access; others do not", () => {
  const sessions = [
    ...sources.workspace.sessions,
    { id: "s3", name: "Old work", tool: "claude", cwd: "/x", status: "stopped" },
    { id: "s4", name: "Terminal", tool: "shell", cwd: "/x", status: "running" },
    { id: "s5", name: "Sign in", tool: "claude", status: "running", purpose: "login" },
    {
      id: "s6",
      name: "Step",
      tool: "codex",
      status: "running",
      pipeline: { runId: "r" },
    },
  ];
  const entries = workspaceEntries(
    { ...sources, workspace: { ...sources.workspace, sessions } },
    { agentsEnabled: true },
  );
  const access = entries.filter((item) => item.id.endsWith(":agent-access"));
  assert.deepEqual(
    access.map((item) => item.id),
    ["session:s1:agent-access"],
  );
  assert.equal(access[0].group, "actions");
  assert.deepEqual(access[0].target, {
    session: "s1",
    pending: "session-agent-access:s1",
  });
  assert.equal(access[0].label.en, "Refactor billing · Agent access");
  assert.ok(find("billing agent access", entries).some((i) => i.id === access[0].id));
  // Without agents there is nothing to grant.
  const off = workspaceEntries(sources, { agentsEnabled: false });
  assert.ok(!off.some((item) => item.id.endsWith(":agent-access")));
});

test("a coding session offers REA and Craft Anything; terminals, sign-ins and steps do not", () => {
  const sessions = [
    ...sources.workspace.sessions,
    { id: "s3", name: "Old work", tool: "claude", cwd: "/x", status: "stopped" },
    { id: "s4", name: "Terminal", tool: "shell", cwd: "/x", status: "running" },
    { id: "s5", name: "Sign in", tool: "claude", status: "running", purpose: "login" },
  ];
  const entries = workspaceEntries(
    { ...sources, workspace: { ...sources.workspace, sessions } },
    { agentsEnabled: false },
  );
  const tools = entries.filter((item) => item.id.endsWith(":tools"));
  // A stopped session reloads too, and with it gets its grant.
  assert.deepEqual(
    tools.map((item) => item.id),
    ["session:s1:tools", "session:s3:tools"],
  );
  assert.deepEqual(tools[0].target, { session: "s1", pending: "session-tools:s1" });
  assert.equal(tools[0].label.en, "Refactor billing · REA and Craft Anything");
  assert.ok(find("billing craft anything", entries).some((i) => i.id === tools[0].id));
  assert.ok(find("billing REA", entries).some((i) => i.id === tools[0].id));
  setLanguage("de");
  try {
    assert.equal(tools[0].label.de, "Refactor billing · REA und Craft Anything");
  } finally {
    setLanguage("en");
  }
});

test("a running coding session offers its Android devices while the host has devices", () => {
  const sessions = [
    ...sources.workspace.sessions,
    { id: "s3", name: "Old work", tool: "claude", cwd: "/x", status: "stopped" },
    { id: "s4", name: "Terminal", tool: "shell", cwd: "/x", status: "running" },
    { id: "s5", name: "Sign in", tool: "claude", status: "running", purpose: "login" },
    {
      id: "s6",
      name: "Step",
      tool: "codex",
      status: "running",
      pipeline: { runId: "r" },
    },
    { id: "s7", name: "Imported", tool: "claude", status: "running", imported: true },
  ];
  const workspace = { ...sources, workspace: { ...sources.workspace, sessions } };
  const entries = workspaceEntries(workspace, { devicesAvailable: true });
  const devices = entries.filter((item) => item.id.endsWith(":devices"));
  assert.deepEqual(
    devices.map((item) => item.id),
    ["session:s1:devices"],
  );
  assert.equal(devices[0].group, "actions");
  assert.equal(devices[0].icon, "phone");
  assert.deepEqual(devices[0].target, { session: "s1", pending: "session-devices:s1" });
  assert.equal(devices[0].label.en, "Refactor billing · Android devices");
  assert.equal(devices[0].label.de, "Refactor billing · Android-Geräte");
  for (const query of ["billing android devices", "billing emulator", "billing Handy"])
    assert.ok(
      find(query, entries).some((item) => item.id === devices[0].id),
      query,
    );
  // Without devices on this host there is nothing to assign.
  for (const options of [{}, { devicesAvailable: false }, { agentsEnabled: true }])
    assert.ok(
      !workspaceEntries(workspace, options).some((item) => item.id.endsWith(":devices")),
    );
});

test("a session's Android devices request waits for that session alone", () => {
  requestPageAction("session-devices:b", 1000);
  assert.equal(takePageAction("session-devices:a", 1001), false);
  assert.equal(takePageAction("session-devices:b", 5000), true);
  assert.equal(takePageAction("session-devices:b", 5001), false);
});

test("a token matches fuzzily from a word start with few skipped letters", () => {
  assert.equal(fuzzyGaps("session", "sesion"), 1);
  assert.equal(fuzzyGaps("new session", "nsess"), 3);
  assert.equal(fuzzyGaps("sessions history", "ssh"), null, "too spread out");
  assert.equal(fuzzyGaps("session", "es"), null, "short tokens never match fuzzily");
  assert.equal(fuzzyGaps("sea session", "sess"), 0, "the tightest word start wins");
  assert.equal(fuzzyGaps("projects", "xyz"), null);
});

test("fuzzy matches rank after exact, prefix, word and inner matches", () => {
  const entries = [
    page("fuzzy", "Settings for sessions"),
    page("exact", "Sesion"),
    page("inner", "Obsesion"),
  ];
  assert.deepEqual(
    find("sesion", entries).map((item) => item.id),
    ["exact", "inner", "fuzzy"],
  );
  assert.deepEqual(find("zzqqxx", entries), []);
});

test("recent results come first on a blank query and win ties", () => {
  const entries = [
    page("a", "Alpha", { suggested: true }),
    page("b", "Beta", { suggested: true }),
    page("c", "Gamma"),
  ];
  const blank = searchEntries(entries, "", undefined, { recent: ["c", "gone", "b"] });
  assert.deepEqual(
    blank.map((group) => [group.group, group.items.map((item) => item.id)]),
    [
      ["recent", ["c", "b"]],
      ["pages", ["a"]],
    ],
    "a recent id without an entry is left out; recent entries are not repeated",
  );
  const ties = [page("x", "Report one"), page("y", "Report two")];
  assert.deepEqual(
    find("report", ties).map((item) => item.id),
    ["x", "y"],
  );
  assert.deepEqual(
    flat(searchEntries(ties, "report", undefined, { recent: ["y"] })).map((i) => i.id),
    ["y", "x"],
  );
});

test("groups follow their best match", () => {
  const billing = searchEntries(owner, "billing").map((group) => group.group);
  assert.deepEqual(billing.slice(0, 2), ["projects", "sessions"]);
  const refactor = searchEntries(owner, "refactor").map((group) => group.group);
  assert.equal(refactor[0], "sessions");
  const actions = searchEntries(owner, "Lauf starten").map((group) => group.group);
  assert.equal(actions[0], "actions");
});

test("recent ids are stored per person, newest first, without duplicates", () => {
  const storage = memoryStorage();
  assert.deepEqual(readRecent("owner", storage), []);
  rememberRecent("owner", "session:s1", storage);
  rememberRecent("owner", "page:inbox", storage);
  rememberRecent("owner", "session:s1", storage);
  assert.deepEqual(readRecent("owner", storage), ["session:s1", "page:inbox"]);
  assert.deepEqual(readRecent("user:mia", storage), [], "people never share them");
  for (let n = 0; n < 20; n += 1) rememberRecent("owner", `id-${n}`, storage);
  assert.equal(readRecent("owner", storage).length, recentLimit);
  storage.setItem(recentKey("broken"), "{not json");
  assert.deepEqual(readRecent("broken", storage), []);
  storage.setItem(recentKey("odd"), JSON.stringify(["ok", 5, null, "x".repeat(500)]));
  assert.deepEqual(readRecent("odd", storage), ["ok"]);
  assert.deepEqual(rememberRecent("owner", "z", null), ["z"], "no storage still works");
});

test("sessions are found by name, project, CLI and account and open themselves", () => {
  for (const query of [
    "Refactor",
    "billing api",
    "Claude Code",
    "Firmenkonto",
    "refactr",
    "billing claude",
  ]) {
    const hit = find(query).find((item) => item.group === "sessions");
    assert.ok(hit, query);
    assert.deepEqual(hit.target, { session: "s1" });
  }
  assert.equal(find("Pipeline step").filter((i) => i.group === "sessions").length, 0);
  const hit = find("Refactor")[0];
  assert.equal(hit.path.en, "Sessions › billing-api");
  assert.equal(hit.meta.en, "Claude Code · Firmenkonto");
});

test("a project's Tickets tab is found by project name", () => {
  const hit = find("billing tickets").find((item) => item.id === "project-tickets:p1");
  assert.equal(pathOf(hit), "/projects/p1?tab=tickets");
  assert.equal(hit.path.en, "Projects › billing-api");
  assert.equal(
    pathOf(find("landing issues").find((item) => item.id === "project-tickets:r2")),
    "/projects/r2?tab=tickets",
  );
  assert.equal(
    find("billing tickets").filter((i) => i.id === "project-tickets:p0").length,
    0,
  );
});

test("projects are listed once per folder and open on the projects page", () => {
  const projects = find("billing").filter(
    (item) => item.group === "projects" && item.id.startsWith("project:"),
  );
  assert.deepEqual(
    projects.map((item) => pathOf(item)),
    ["/projects/p1"],
  );
  assert.equal(pathOf(find("landing")[0]), "/projects/r2");
  assert.equal(find("/old/billing").filter((i) => i.group === "projects").length, 0);
});

test("chats: only the owner's open chats on agents the owner uses", () => {
  const chats = owner.filter((item) => item.group === "chats");
  assert.deepEqual(
    chats.map((item) => item.id),
    ["chat:c1", "chat:c2", "chat:c6"],
  );
  assert.equal(pathOf(find("Reiseplanung")[0]), "/agents/scout/chats/c2");
  assert.equal(pathOf(find("Scout Reiseplanung")[0]), "/agents/scout/chats/c2");
  assert.equal(find("Reiseplanung")[0].path.de, "Agenten › Scout");
  const off = workspaceEntries(sources, { agentsEnabled: false });
  assert.equal(off.filter((item) => item.group === "chats").length, 0);
});

test("runs, pipelines and inbox items open their own page", () => {
  const run = find("flaky login")[0];
  assert.equal(run.group, "runs");
  assert.equal(run.label.en, "Fix the flaky login test");
  assert.equal(pathOf(run), "/pipelines/runs/run-1");
  assert.equal(run.meta.en, "Failed");
  const pipeline = find("Review").find((item) => item.id === "pipeline:review");
  assert.equal(pathOf(pipeline), "/pipelines/definitions/review");
  const inbox = find("rm -rf")[0];
  assert.equal(inbox.group, "inbox");
  assert.equal(pathOf(inbox), "/inbox/approval/a1");
});

test("New run and Open inbox are actions", () => {
  const action = (query) => find(query).find((item) => item.group === "actions");
  assert.equal(pathOf(action("Start run")), "/pipelines/runs/new");
  assert.equal(pathOf(action("Lauf starten")), "/pipelines/runs/new");
  assert.equal(pathOf(action("Open inbox")), "/inbox");
  assert.equal(pathOf(action("Eingang öffnen")), "/inbox");
});

test("order and ticket actions appear only in the owner's search", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  for (const [id, en, de] of [
    ["action:autopilot-new", "New order", "Neuer Auftrag"],
    ["action:start-tickets", "Start tickets", "Tickets starten"],
    ["action:add-label-rule", "Add label rule", "Label-Regel hinzufügen"],
    ["action:add-schedule", "Add schedule", "Zeitplan hinzufügen"],
  ]) {
    for (const label of [en, de]) assert.equal(find(label, owners)[0].id, id);
    assert.ok(!users.some((item) => item.id === id));
  }
});

test("Delete project is an owner action only, not in the user's search", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  const action = (query) => flat(searchEntries(owners, query))[0];
  assert.equal(action("Delete project").id, "action:delete-project");
  assert.equal(action("Remove project").id, "action:delete-project");
  assert.equal(action("Projekt löschen").id, "action:delete-project");
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.equal(
    users.some((item) => item.id === "action:delete-project"),
    false,
  );
});

test("Craft Anything is an owner page only, not in the user's search", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  assert.ok(
    flat(searchEntries(owners, "Craft Anything")).some(
      (item) => item.id === "page:craft-anything",
    ),
  );
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.equal(
    users.some((item) => item.id === "page:craft-anything"),
    false,
  );
});

test("the REA card is an owner entry only, not in the user's search", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  assert.ok(flat(searchEntries(owners, "REA")).some((item) => item.id === "page:rea"));
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.ok(!users.some((item) => item.id === "page:rea"));
});

test("Craft Anything page is owner only and found by its former names", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  assert.equal(flat(searchEntries(owners, "craft"))[0].id, "page:craft");
  assert.equal(flat(searchEntries(owners, "Nachbauten"))[0].id, "page:craft");
  assert.equal(flat(searchEntries(owners, "Rebuilds"))[0].id, "page:craft");
  assert.ok(
    flat(searchEntries(owners, "Craft Anything")).some(
      (item) => item.id === "page:craft",
    ),
  );
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.equal(
    users.some((item) => item.id === "page:craft"),
    false,
  );
});

test("a source not loaded yet adds nothing", () => {
  const entries = workspaceEntries({}, { agentsEnabled: true });
  assert.deepEqual([...new Set(entries.map((item) => item.group))], ["actions"]);
});

test("a restricted user's index holds only the user's agents and pages", () => {
  const index = buildUserSearchIndex({
    agents: [
      { id: "lumi", name: "Lumi", avatar: "🦊", conversationId: "main-1" },
      { id: "helper", name: "Helper", shared: true },
    ],
  });
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  const ownerIds = new Set([...owners, ...owner].map((item) => item.id));
  assert.equal(
    index.some((item) => ownerIds.has(item.id)),
    false,
  );
  const groups = new Set(index.map((item) => item.group));
  assert.deepEqual([...groups].sort(), ["actions", "agents", "chats", "pages"]);
  // Every target is a route of the user's app or opens one of their agents' chats.
  for (const item of index) {
    if (item.target.route)
      assert.notEqual(userRoutePath(item.target.route), undefined, item.id);
    else assert.ok(["lumi", "helper"].includes(item.target.openAgent), item.id);
  }
  const search = (query) => flat(searchEntries(index, query));
  assert.deepEqual(search("Lumi")[0].target, { openAgent: "lumi" });
  assert.equal(
    userRoutePath(search("Helper memory").find((i) => i.group === "agents").target.route),
    "/agents/helper/settings?page=memory",
  );
  assert.equal(userRoutePath(search("Konto")[0].target.route), "/account");
  for (const owners of [
    "Sessions",
    "Pipelines",
    "Zugänge",
    "SSH",
    "Projekte",
    "Eingang",
    // The SSH key vault and the own-agent switch are the owner's.
    "vault",
    "Tresor",
    "SSH_AUTH_SOCK",
  ])
    assert.deepEqual(search(owners), [], owners);
});

test("the user's labels follow the language", () => {
  const before = getLanguage();
  try {
    setLanguage("en");
    const index = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
    const chat = index.find((item) => item.group === "chats");
    assert.equal(chat.label.en, "Chat with Lumi");
    assert.equal(chat.label.de, "Chat mit Lumi");
  } finally {
    setLanguage(before);
  }
});

test("Show changes is an owner action only, not in the user's search", () => {
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.ok(!users.some((item) => item.id === "action:session-changes"));
  const owners = buildSearchIndex({ agentsEnabled: true, sessionOpen: true });
  assert.ok(owners.some((item) => item.id === "action:session-changes"));
});

test("Review changes is an owner action only, not in the user's search", () => {
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.ok(!users.some((item) => item.id === "action:run-changes"));
  const owners = buildSearchIndex({ agentsEnabled: true, runOpen: true });
  assert.ok(owners.some((item) => item.id === "action:run-changes"));
});

test("choosing an agent's pinboard entry navigates to the pinboard route", () => {
  const entries = buildSearchIndex({
    agents: [{ id: "ops", name: "Ops-Wache" }],
    agentsEnabled: true,
  });
  const hit = flat(searchEntries(entries, "Ops-Wache Pinnwand")).find(
    (item) => item.id === "agent:ops:pinboard",
  );
  assert.deepEqual(hit.target, {
    route: { view: "agents", assistantId: "ops", pinboard: true },
  });
  assert.equal(routePath(hit.target.route), "/agents/ops/pinboard");
});

test("choosing the memory pins alias navigates to the agent's memory page", () => {
  const entries = buildSearchIndex({
    agents: [{ id: "ops", name: "Ops-Wache", capabilities: { memory: true } }],
    agentsEnabled: true,
  });
  const hit = flat(searchEntries(entries, "Ops-Wache anheften")).find(
    (item) => item.id === "agent:ops:memory",
  );
  assert.ok(hit);
  assert.deepEqual(hit.target, {
    route: {
      view: "agents",
      assistantId: "ops",
      agentSettings: true,
      agentTab: "capabilities",
      agentPage: "memory",
    },
  });
  assert.equal(
    routePath(hit.target.route),
    "/agents/ops/settings?tab=capabilities&page=memory",
  );
  assert.equal(hit.alias.en, "Ops-Wache · Pin memory entries");
});

test("agent group creation is offered only with the agent feature enabled", () => {
  for (const agentsEnabled of [true, false]) {
    const index = buildSearchIndex({ agentsEnabled });
    assert.equal(
      index.some((entry) => entry.id === "action:new-agent-group"),
      agentsEnabled,
    );
  }
});

test("the service keys are found with agents off too; users do not see them", () => {
  // AGENTPIER-551: a fresh installation has agents off and looks for the keys by name.
  const off = buildSearchIndex({ agentsEnabled: false });
  for (const [query, item] of [
    ["Brave", "web-search"],
    ["Deepgram", "speech"],
  ]) {
    const hit = flat(searchEntries(off, query))[0];
    assert.equal(hit.group, "pages", query);
    assert.equal(
      routePath(hit.target.route),
      `/connections?section=services&item=${item}`,
      query,
    );
  }
  const user = buildUserSearchIndex({ agents: [] });
  assert.equal(flat(searchEntries(user, "Deepgram")).length, 0);
});

test("a session's agent access request waits for that session alone", () => {
  requestPageAction("session-agent-access:b", 1000);
  assert.equal(takePageAction("session-agent-access:a", 1001), false);
  // The other session's look leaves the request for the chosen one, mounted later.
  assert.equal(takePageAction("session-agent-access:b", 5000), true);
  assert.equal(takePageAction("session-agent-access:b", 5001), false);
});

test("the owner finds semantic memory search on Runtime; a user's search holds none", () => {
  const owners = buildSearchIndex({ agentsEnabled: true });
  for (const query of ["semantic memory", "Semantische Gedächtnissuche", "embeddings"]) {
    const hit = flat(searchEntries(owners, query))[0];
    assert.equal(hit.id, "page:runtime-memory-search", query);
    assert.equal(hit.group, "pages");
    assert.equal(
      routePath(hit.target.route),
      "/agents?tab=runtime&section=memory-search",
    );
  }
  // With agents off the owner's index has no Runtime group either.
  const off = buildSearchIndex({ agentsEnabled: false });
  assert.equal(
    off.some((entry) => entry.id === "page:runtime-memory-search"),
    false,
  );
  // It is the owner's installation-wide setting: users never see it.
  const users = buildUserSearchIndex({ agents: [{ id: "mine", name: "Mine" }] });
  assert.equal(
    flat(searchEntries(users, "Agents may create devices")).some((item) =>
      item.id.startsWith("page:devices"),
    ),
    false,
  );
  assert.equal(flat(searchEntries(users, "semantic memory")).length, 0);
});

test("the owner finds a runtime's install group; a user's search holds none", () => {
  const runtimes = [
    {
      id: "hermes",
      name: "Hermes Agent",
      ready: false,
      surfaces: [{ id: "install", slot: "hub.runtime", kind: "built", shows: "always" }],
    },
  ];
  const owners = buildSearchIndex({ agentsEnabled: true, runtimes });
  const hit = flat(searchEntries(owners, "hermes"))[0];
  assert.equal(hit.id, "page:runtime-hermes-install");
  assert.equal(hit.group, "pages");
  assert.equal(routePath(hit.target.route), "/agents?tab=runtime&section=runtimes");
  // Users never see Agents › Runtime: their index has no runtime surface.
  const users = buildUserSearchIndex({ agents: [{ id: "mine", name: "Mine" }] });
  assert.equal(
    users.some((entry) => entry.id.startsWith("page:runtime-")),
    false,
  );
  assert.equal(flat(searchEntries(users, "hermes")).length, 0);
});

test("'Learns its own skills' is the owner's setting, not in the user's search", () => {
  const agents = [{ id: "lumi", name: "Lumi" }];
  const owners = buildSearchIndex({ agents, connections: null, agentsEnabled: true });
  for (const query of [
    "Learns its own skills",
    "Lernt eigene Skills",
    "Skill Workshop",
  ]) {
    const hit = flat(searchEntries(owners, query))[0];
    assert.equal(hit.id, "agent:lumi:capabilities", query);
    assert.equal(routePath(hit.target.route), "/agents/lumi/settings?tab=capabilities");
  }
  // A user never sees the switch on her agent's settings: her index has no entry.
  const users = buildUserSearchIndex({ agents });
  for (const query of ["Learns its own skills", "Lernt eigene Skills", "self-learning"])
    assert.equal(flat(searchEntries(users, query)).length, 0, query);
});

// ADR 0007, step 7a: Mixture of Agents of a Hermes agent is the owner's alone.
test("quick open finds a Hermes agent's Mixture of Agents; the user's index never", () => {
  const heron = {
    id: "her",
    name: "Heron",
    runtime: "hermes",
    runtimeInfo: { id: "hermes" },
  };
  const runtimes = [
    {
      id: "hermes",
      ready: true,
      surfaces: [
        {
          id: "mixture",
          slot: "agent.capabilities",
          kind: "built",
          shows: "whileEnabled",
        },
      ],
    },
  ];
  const owner = buildSearchIndex({ agents: [heron], agentsEnabled: true, runtimes });
  const hit = flat(searchEntries(owner, "heron beratermodelle")).find((item) =>
    item.id.endsWith("hermes-mixture"),
  );
  assert.equal(routePath(hit.target.route), "/agents/her/settings?tab=capabilities");
  const users = buildUserSearchIndex({ agents: [heron] });
  assert.equal(flat(searchEntries(users, "beratermodelle")).length, 0);
});

// ADR 0007, step 7b: an OpenClaw agent's wiki page opens below its Capabilities tab;
// the owner's alone.
test("quick open opens an OpenClaw agent's wiki page; the user's index never", () => {
  const built = (id, slot) => ({ id, slot, kind: "built", shows: "whileEnabled" });
  const owl = {
    id: "owl",
    name: "Owl",
    runtimeInfo: { id: "openclaw" },
    runtimePages: ["wiki"],
  };
  const runtimes = [
    {
      id: "openclaw",
      ready: true,
      surfaces: [built("memoryWiki", "agent.capabilities"), built("wiki", "agent.page")],
    },
  ];
  const owner = buildSearchIndex({ agents: [owl], agentsEnabled: true, runtimes });
  const hit = flat(searchEntries(owner, "owl wissens-wiki")).find((item) =>
    item.id.endsWith("openclaw-wiki"),
  );
  assert.equal(
    routePath(hit.target.route),
    "/agents/owl/settings?tab=capabilities&page=wiki",
  );
  const users = buildUserSearchIndex({ agents: [owl] });
  assert.equal(flat(searchEntries(users, "wissens-wiki")).length, 0);
});

test("a project's other tabs are found by project name (AGENTPIER-418)", () => {
  const hit = find("billing knowledge").find(
    (item) => item.id === "project-knowledge:p1",
  );
  assert.equal(pathOf(hit), "/projects/p1?tab=knowledge");
  assert.equal(hit.path.de, "Projekte › billing-api");
});

test("Android devices and New device are the owner's; a user's search holds neither", () => {
  const owners = buildSearchIndex({ agentsEnabled: false });
  const page = flat(searchEntries(owners, "android")).find(
    (item) => item.group === "pages",
  );
  assert.equal(page.id, "page:devices");
  assert.equal(routePath(page.target.route), "/devices");
  // The menu entry's own name finds it first, in both languages.
  for (const query of ["Devices", "Geräte"])
    assert.equal(
      flat(searchEntries(owners, query)).find((item) => item.group === "pages").id,
      "page:devices",
      query,
    );
  const action = flat(searchEntries(owners, "new device")).find(
    (item) => item.group === "actions",
  );
  assert.equal(action.id, "action:new-device");
  // The agents' access on the page opens the page, in both languages.
  for (const query of ["Agents may create devices", "Agenten dürfen Geräte anlegen"]) {
    const hit = flat(searchEntries(owners, query)).find((item) => item.group === "pages");
    assert.equal(hit.id, "page:devices-agents", query);
    assert.equal(routePath(hit.target.route), "/devices", query);
  }
  // Choosing it requests the page's dialog, which the page takes once it is ready.
  requestPageAction(action.target.pending, 1000);
  assert.equal(takePageAction("device-create", 1500), true);
  assert.equal(takePageAction("device-create", 1500), false);
  // An agent's devices rank among the agents, below the page, while the host has
  // devices; choosing it opens the agent's Access tab.
  const withAgent = buildSearchIndex({
    agents: [{ id: "ops", name: "Ops-Wache" }],
    agentsEnabled: true,
    devicesAvailable: true,
  });
  const agentHit = flat(searchEntries(withAgent, "ops android")).find(
    (item) => item.id === "agent:ops:group:devices",
  );
  assert.equal(agentHit.group, "agents");
  assert.equal(routePath(agentHit.target.route), "/agents/ops/settings?tab=access");
  assert.equal(
    flat(searchEntries(withAgent, "android")).find((item) => item.group === "pages").id,
    "page:devices",
  );
  // A device's live view is one entry per device, opening its view.
  const withDevice = buildSearchIndex({
    agentsEnabled: false,
    devicesAvailable: true,
    devices: [{ id: "d-0000000000a1", name: "Shop Pixel" }],
  });
  const viewHit = flat(searchEntries(withDevice, "shop pixel")).find(
    (item) => item.id === "device:d-0000000000a1:view",
  );
  assert.equal(viewHit.group, "pages");
  assert.equal(routePath(viewHit.target.route), "/devices/d-0000000000a1");
  // Devices are the owner's: users get 404 on the routes and no entry here.
  const users = buildUserSearchIndex({ agents: [{ id: "mine", name: "Mine" }] });
  for (const query of ["android", "new device", "Handy", "emulator", "Geräte"])
    assert.equal(flat(searchEntries(users, query)).length, 0, query);
});

test("a host with only phones of paired computers still offers a session's devices", async () => {
  const { assignableDevices } =
    await import("../../web/features/devices/session-device-access.js");
  const phone = { id: "d-0000000000p1", name: "Pixel", kind: "phone" };
  const emulator = { id: "d-0000000000e1", name: "Emu", kind: "emulator" };
  const unavailable = { available: false, reason: "DEVICES_NOT_INSTALLED" };
  assert.deepEqual(
    assignableDevices({ availability: unavailable, devices: [emulator, phone] }),
    [phone],
  );
  assert.equal(
    assignableDevices({ availability: unavailable, devices: [emulator] }),
    null,
  );
  assert.deepEqual(
    assignableDevices({ availability: { available: true }, devices: [emulator, phone] }),
    [emulator, phone],
  );
  // So the session's "Android devices" action shows (SearchDialog: devicesAvailable).
  const workspace = {
    ...sources,
    workspace: {
      ...sources.workspace,
      sessions: [
        { id: "s1", name: "Phone work", tool: "claude", cwd: "/x", status: "running" },
      ],
    },
  };
  const devicesAvailable = Boolean(
    assignableDevices({ availability: unavailable, devices: [phone] }),
  );
  assert.ok(
    workspaceEntries(workspace, { devicesAvailable }).some(
      (item) => item.id === "session:s1:devices",
    ),
  );
});

test("Pair a computer, Add phone, the simulator and the iPhone actions wait for the devices page to take them", () => {
  const index = buildSearchIndex({ agentsEnabled: false });
  for (const [id, kind] of [
    ["action:pair-computer", "device-bridge-pair"],
    ["action:add-phone", "device-phone-add"],
    ["action:add-simulator", "device-simulator-add"],
    ["action:new-simulator", "device-simulator-create"],
    ["action:simulator-apps", "device-simulator-apps"],
    ["action:add-iphone", "device-iphone-add"],
    ["action:apple-team", "device-apple-team"],
    ["action:found-iphones", "device-found-iphones"],
  ]) {
    const action = index.find((entry) => entry.id === id);
    assert.equal(action.target.pending, kind);
    assert.equal(routePath(action.target.route), "/devices");
    requestPageAction(kind, 1000);
    assert.equal(takePageAction("device-create", 1001), false);
    assert.equal(takePageAction(kind, 2000), true);
  }
});

test("a running coding session offers its Browsers on every host", () => {
  const sessions = [
    ...sources.workspace.sessions,
    { id: "s3", name: "Old work", tool: "claude", cwd: "/x", status: "stopped" },
    { id: "s4", name: "Terminal", tool: "shell", cwd: "/x", status: "running" },
    { id: "s5", name: "Sign in", tool: "claude", status: "running", purpose: "login" },
    {
      id: "s6",
      name: "Step",
      tool: "codex",
      status: "running",
      pipeline: { runId: "r" },
    },
    { id: "s7", name: "Imported", tool: "claude", status: "running", imported: true },
  ];
  const workspace = { ...sources, workspace: { ...sources.workspace, sessions } };
  const entries = workspaceEntries(workspace);
  const browsers = entries.filter((item) => item.id.endsWith(":browsers"));
  assert.deepEqual(
    browsers.map((item) => item.id),
    ["session:s1:browsers"],
  );
  assert.equal(browsers[0].group, "actions");
  assert.equal(browsers[0].icon, "globe");
  assert.deepEqual(browsers[0].target, { session: "s1", pending: "session-browsers:s1" });
  assert.equal(browsers[0].label.en, "Refactor billing · Browsers");
  assert.equal(browsers[0].label.de, "Refactor billing · Browser");
  for (const query of ["billing browsers", "billing Browser", "billing assign browser"])
    assert.ok(
      find(query, entries).some((item) => item.id === browsers[0].id),
      query,
    );
});

test("a session's Browsers request waits for that session alone", () => {
  requestPageAction("session-browsers:b", 1000);
  assert.equal(takePageAction("session-browsers:a", 1001), false);
  assert.equal(takePageAction("session-browsers:b", 5000), true);
  assert.equal(takePageAction("session-browsers:b", 5001), false);
});

test("Plan limits open the owner's start page; a user's search has none", () => {
  const owners = buildSearchIndex({ agentsEnabled: false });
  for (const query of ["Plan limits", "Plan-Limits", "Kontingent", "Quota"]) {
    const hit = find(query, owners).find((item) => item.group === "pages");
    assert.equal(hit.id, "page:overview-plan-limits", query);
    assert.equal(routePath(hit.target.route), "/", query);
    assert.equal(hit.target.pending, "plan-limits", query);
  }
  const users = buildUserSearchIndex({ agents: [] });
  assert.equal(
    users.some((entry) => entry.id.includes("plan-limits")),
    false,
  );
});

test("Mods › Documentation opens /mods/docs from the owner's search only", () => {
  const owners = buildSearchIndex({ agentsEnabled: false });
  for (const query of ["Mod guide", "Mod-Anleitung"]) {
    const hit = find(query, owners).find((item) => item.group === "pages");
    assert.equal(hit.id, "page:mods-docs", query);
    assert.equal(routePath(hit.target.route), "/mods/docs", query);
  }
});

test("Mods are the owner's: the page opens /mods, a user's search has none", () => {
  const owners = buildSearchIndex({ agentsEnabled: false });
  for (const query of ["Mods", "AgentPier mods", "Erweiterungen für AgentPier"]) {
    const hit = find(query, owners).find((item) => item.group === "pages");
    assert.equal(hit.id, "page:mods", query);
    assert.equal(routePath(hit.target.route), "/mods", query);
  }
  const users = buildUserSearchIndex({ agents: [] });
  assert.equal(
    users.some((entry) => entry.id.includes("mods")),
    false,
  );
});

test("Write a mod is the owner's: it opens the launch dialog, a user's search has none", () => {
  const owners = buildSearchIndex({ agentsEnabled: false });
  for (const query of ["Write a mod", "Mod schreiben"]) {
    const hit = find(query, owners)[0];
    assert.equal(hit.id, "action:write-mod", query);
    assert.deepEqual(hit.target, { action: "write-mod" }, query);
  }
  const users = buildUserSearchIndex({ agents: [] });
  assert.equal(
    users.some((entry) => entry.id.includes("write-mod")),
    false,
  );
});

// Mods in the owner's index and what choosing their entries does.
const modPieces = (registry) => ({
  built: { agents: [], connections: null, agentsEnabled: true },
  workspace: { workspace: null, agents: [], conversations: [] },
  options: { agentsEnabled: true, devicesAvailable: false },
  modItems: registry.list("search"),
  modCommands: registry.list("command"),
});
const modEntry = (kind, id, label, extra = {}) => ({
  id: `mod:notes:${id}`,
  modName: "Notes",
  label,
  aliases: { de: [], en: [] },
  ...extra,
});

test("the owner's index holds registered mod entries, the user's never", () => {
  const registry = createRegistry();
  registry.add(
    "search",
    "notes",
    modEntry(
      "search",
      "board",
      { de: "Notizbrett", en: "Note board" },
      { path: "board" },
    ),
  );
  registry.add(
    "command",
    "notes",
    modEntry(
      "command",
      "sync",
      { de: "Notizen abgleichen", en: "Sync notes" },
      { run() {} },
    ),
  );
  const owners = ownerSearchIndex(modPieces(registry));
  assert.equal(find("Note board", owners)[0].id, "mod:notes:board");
  assert.equal(find("Notizen abgleichen", owners)[0].id, "mod:notes:sync");
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.ok(!users.some((item) => isModEntry(item)));
  registry.clear("notes");
  assert.ok(!ownerSearchIndex(modPieces(registry)).some(isModEntry));
});

test("choosing a mod command closes the dialog, runs it once, no navigation", () => {
  const registry = createRegistry();
  const calls = [];
  registry.add(
    "command",
    "notes",
    modEntry(
      "command",
      "sync",
      { de: "Abgleichen", en: "Sync" },
      { run: () => calls.push("run") },
    ),
  );
  const entry = ownerSearchIndex(modPieces(registry)).find(isModEntry);
  chooseModEntry(entry, {
    close: () => calls.push("close"),
    navigate: () => calls.push("navigate"),
  });
  assert.deepEqual(calls, ["close", "run"]);
});

test("choosing a mod page navigates to its mod-page route", () => {
  const registry = createRegistry();
  registry.add(
    "search",
    "notes",
    modEntry("search", "board", { de: "Brett", en: "Board" }, { path: "board" }),
  );
  const entry = ownerSearchIndex(modPieces(registry)).find(isModEntry);
  const routes = [];
  chooseModEntry(entry, { close() {}, navigate: (route) => routes.push(route) });
  assert.deepEqual(routes, [{ view: "mod-page", modId: "notes", page: "board" }]);
});

test("changes from sandboxed accounts are the owner's, found by quick open", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  for (const query of ["Änderungen aus Sandbox", "Changes from sandboxed accounts"])
    assert.equal(flat(searchEntries(owners, query))[0].id, "page:extensions-held", query);
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.equal(
    users.some((item) => item.id === "page:extensions-held"),
    false,
  );
});

test("the OpenCode 1 data copies are the owner's, found by quick open", () => {
  const owners = buildSearchIndex({ agents: [], connections: null, agentsEnabled: true });
  for (const query of ["OpenCode-1-Datenkopien", "OpenCode 1 data copies"]) {
    const [found] = flat(searchEntries(owners, query));
    assert.equal(found.id, "page:opencode-data-copies", query);
    assert.equal(pathOf(found), "/coding/clis?tab=accounts&item=local-opencode");
  }
  const users = buildUserSearchIndex({ agents: [{ id: "lumi", name: "Lumi" }] });
  assert.equal(
    users.some((item) => item.id === "page:opencode-data-copies"),
    false,
  );
});
