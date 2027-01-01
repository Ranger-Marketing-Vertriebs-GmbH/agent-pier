import { fulfillDormantAssistantRequest } from "../helpers/assistant-browser-fixture.js";
import { isModsRead, noMods } from "../helpers/mods-stub.js";
import { expect } from "@playwright/test";
import { baseURL } from "../helpers/browser.js";
import { listedRows } from "../../server/features/memory/project-duplicates.js";
import { runCountsAnswer } from "../helpers/run-counts.js";
import { isChangesRead, noChanges } from "../helpers/session-changes-fixture.js";
// A stage's `/diff` answer: git diff text, as the server sends it.
export const stageDiffText = [
  "diff --git a/src/app.js b/src/app.js",
  "index 1111111..2222222 100644",
  "--- a/src/app.js",
  "+++ b/src/app.js",
  "@@ -1,2 +1,2 @@",
  " keep",
  "-old line",
  "+new line",
  "",
].join("\n");
export async function pipelinesFixture(page) {
  const profile = {
    id: "profile-one",
    name: "Planer",
    description: "Projektplanung",
    enabled: true,
    phaseKey: "planning",
    revision: 1,
    config: {
      accountId: "local-codex",
      cliTool: "codex",
      models: { available: [""], default: "" },
      prompts: { role: "Inspect the project", kickoff: "Plan the task", params: [] },
      permissions: { mode: "never" },
      run: { autonomous: true },
    },
  };
  const pipeline = {
    id: "pipeline-one",
    name: "Entwicklungsablauf",
    description: "Plan and build",
    revision: 1,
    graph: {
      entry: "plan",
      nodes: [{ id: "plan", kind: "profile", profileId: profile.id }],
      edges: [],
    },
  };
  const state = {
    connections: [
      {
        id: "central-openrouter",
        name: "Zentraler Router",
        providerId: "openrouter",
        tools: ["codex", "claude"],
        hasSecret: true,
        launchable: true,
      },
      {
        id: "central-zai",
        name: "Z.ai nur Claude",
        providerId: "zai",
        tools: ["claude"],
        hasSecret: false,
        launchable: false,
      },
    ],
    profiles: [profile],
    pipelines: [pipeline],
    projects: [{ id: "project-one", name: "Projekt", cwd: "/fixture/project" }],
    runs: [],
    sessions: [],
    steps: [],
    risk: null,
    queue: { settings: { limit: 1, countParked: false }, items: [] },
    schedules: [],
    calls: [],
    fail: "",
    hold: null,
    release: null,
  };
  await page.route("**/api/**", async (route) => {
    if (await fulfillDormantAssistantRequest(route)) return;
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname.replace("/api", ""),
      method = req.method(),
      body = ["GET", "DELETE"].includes(method) ? null : req.postDataJSON();
    state.calls.push({ path, method, body });
    if (state.hold === path) await new Promise((resolve) => (state.release = resolve));
    if (state.fail === path)
      return route.fulfill({
        status: 409,
        json: { error: "Fixture conflict: reload required" },
      });
    let result;
    if (path === "/state")
      result = {
        tools: [
          { id: "codex", name: "Codex", installed: true },
          { id: "claude", name: "Claude Code", installed: true },
        ],
        accounts: [
          { id: "local-codex", name: "Codex lokal", tool: "codex", kind: "local" },
          { id: "local-claude", name: "Claude lokal", tool: "claude", kind: "local" },
        ],
        sessions: state.sessions,
        providerConnections: state.connections,
        home: "/fixture",
      };
    else if (path === "/ssh-accesses") result = { accesses: [] };
    else if (path === "/project-groups")
      result = { version: 0, groups: [], assignments: {} };
    else if (path === "/secrets") result = { secrets: [] };
    else if (path === "/sandbox-profiles") result = { available: false, profiles: [] };
    else if (path === "/provider-connections")
      result = { connections: state.connections };
    else if (path.startsWith("/providers/") && path.endsWith("/models"))
      result = {
        models: [
          {
            modelId: "fixture/model",
            label: "Fixture model",
            tools: ["codex", "claude"],
            contextTokens: 128000,
          },
        ],
        status: { source: "fixture", stale: false },
      };
    else if (path === "/memory/projects") {
      if (method === "POST") {
        const project = { id: "project-registered", name: "Registered", cwd: body.cwd };
        state.projects.push(project);
        result = project;
      } else
        // Like the server: each folder once, an older row only while it holds the
        // folder's only pipeline work (ProjectDuplicates#listed); `?all=1` every row.
        result = {
          projects:
            url.searchParams.get("all") === "1"
              ? state.projects
              : listedRows(state.projects),
        };
    } else if (path.startsWith("/pipeline-verification/")) {
      if (method === "PUT") state.steps = body.steps;
      result = { projectId: "project-one", steps: state.steps };
    } else if (path.startsWith("/pipeline-risk/")) {
      const defaults = {
        globs: ["package.json", "/.github/**"],
        newDependency: true,
        enabled: true,
      };
      if (method === "PUT") state.risk = body;
      result = {
        projectId: "project-one",
        ...(state.risk || defaults),
        custom: Boolean(state.risk),
        defaults,
      };
    } else if (path.startsWith("/pipeline-queue/")) {
      result = queueRoute(state, path, method, body);
    } else if (path.startsWith("/pipeline-schedules/")) {
      result = schedulesRoute(state, path, method, body);
    } else if (path.startsWith("/pipeline-profiles")) {
      const id = path.split("/")[2];
      if (path.endsWith("/stats")) result = { stageRunsLast7Days: 3 };
      else if (path.endsWith("/launch")) {
        const session = {
          id: "launched",
          name: "Profile session",
          tool: "codex",
          accountId: "local-codex",
          cwd: body.cwd,
          status: "running",
        };
        state.sessions.push(session);
        result = { session };
      } else if (method === "DELETE") {
        state.profiles = state.profiles.filter((p) => p.id !== id);
        result = {};
      } else if (method === "POST" || method === "PATCH") {
        const next = { ...body, id: id || "profile-new", revision: 2 };
        state.profiles = [...state.profiles.filter((p) => p.id !== next.id), next];
        result = { profile: next };
      } else
        result = id
          ? { profile: state.profiles.find((p) => p.id === id) }
          : { profiles: state.profiles };
    } else if (path.startsWith("/pipelines")) {
      const id = path.split("/")[2];
      if (method === "DELETE") {
        state.pipelines = state.pipelines.filter((p) => p.id !== id);
        result = {};
      } else if (method === "POST" || method === "PATCH") {
        const next = { ...body, id: id || "pipeline-new", revision: 2 };
        state.pipelines = [...state.pipelines.filter((p) => p.id !== next.id), next];
        result = { pipeline: next };
      } else
        result = id
          ? { pipeline: state.pipelines.find((p) => p.id === id) }
          : { pipelines: state.pipelines };
    } else if (path === "/pipeline-run-counts") {
      result = runCountsAnswer(state.runs, url.searchParams.get("projectId"));
    } else if (path === "/pipeline-runs") {
      if (method === "POST") {
        const run = {
          id: "new-run",
          pipelineId: body.pipelineId,
          pipelineName: "Entwicklungsablauf",
          task: body.task,
          cwd: body.cwd,
          projectId: "project-one",
          status: "running",
          nodes: [],
          actions: ["abort"],
          usage: null,
        };
        state.runs.push(run);
        result = { run };
      } else {
        const filtered = state.runs.filter(
          (run) =>
            (!url.searchParams.get("projectId") ||
              run.projectId === url.searchParams.get("projectId")) &&
            (!url.searchParams.get("status") ||
              run.status === url.searchParams.get("status")),
        );
        const pageNumber = Number(url.searchParams.get("page") || 1);
        result = {
          runs: filtered.slice((pageNumber - 1) * 20, pageNumber * 20),
          total: filtered.length,
          page: pageNumber,
          pageSize: 20,
        };
      }
    } else if (path.startsWith("/pipeline-runs/")) {
      const id = path.split("/")[2],
        run = state.runs.find((run) => run.id === id);
      if (path.endsWith("/artifacts"))
        result = {
          artifacts: [
            {
              nodeId: "stage-one",
              artifacts: [{ path: "report.md", label: "Prüfbericht" }],
            },
          ],
        };
      else if (path.endsWith("/artifact"))
        result = { content: "Fixture report evidence", truncated: false };
      else if (path.endsWith("/diff")) result = { diff: stageDiffText, truncated: true };
      else if (path.includes("/verify-logs/"))
        result = { log: "Fixture verification log", truncated: false };
      else if (path.includes("/spec/revisions/"))
        result = {
          content: `Revision ${path.split("/").at(-1)} text`,
          truncated: false,
          ...(path.endsWith("/1") ? { changed: true } : {}),
        };
      else if (path.endsWith("/verdict-status"))
        result = { present: true, result: "pass" };
      else if (method === "DELETE") {
        state.runs = state.runs.filter((run) => run.id !== id);
        result = {};
      } else if (method === "POST") {
        if (path.endsWith("/gate") && body.action === "feedback") {
          run.status = "running";
          run.actions = ["abort"];
        } else if (path.endsWith("/cancel")) {
          run.status = "cancelled";
          run.actions = ["delete"];
        }
        result = { run };
      } else result = { run };
    } else if (path.endsWith("/models"))
      result = { currentModel: null, picker: null, pending: false };
    else if (path.endsWith("/chat"))
      result = { messages: [], tasks: [], availability: "ready" };
    else if (/\/sessions\/[^/]+\/github$/.test(path))
      result = { configured: true, hosts: [], remote: null };
    else if (isChangesRead(path)) result = noChanges;
    else if (isModsRead(method, path)) result = noMods;
    else throw Error(`Unexpected pipeline fixture request ${method} ${path}`);
    await route.fulfill({ json: result });
  });
  await page.routeWebSocket("**/terminal", (socket) =>
    socket.send(JSON.stringify({ type: "status", status: "running" })),
  );
  return state;
}
// The queue routes of one project: the view, its settings and its items.
function queueRoute(state, path, method, body) {
  const [, , projectId, part, itemId, operation] = path.split("/");
  const { queue } = state;
  const view = () => ({ projectId, settings: queue.settings, items: queue.items });
  if (part === "settings") return (queue.settings = body);
  if (part !== "items") return view();
  if (!itemId) {
    const item = {
      id: `item-${queue.items.length + 1}`,
      projectId,
      pipelineName: "Entwicklungsablauf",
      state: "queued",
      error: null,
      source: { kind: "user" },
      ...body,
    };
    queue.items.push(item);
    return { item };
  }
  const index = queue.items.findIndex((item) => item.id === itemId);
  if (method === "DELETE") return queue.items.splice(index, 1) && {};
  if (operation === "retry") {
    Object.assign(queue.items[index], { state: "queued", error: null });
    return { item: queue.items[index] };
  }
  const other = index + (body.direction === "up" ? -1 : 1);
  [queue.items[index], queue.items[other]] = [queue.items[other], queue.items[index]];
  return view();
}
// The schedule routes of one project, whose host is in Berlin (run-schedules.js `view`).
function schedulesRoute(state, path, method, body) {
  const [, , projectId, id, operation] = path.split("/");
  const { schedules } = state;
  const nextRunAt = Date.UTC(2027, 0, 5, 6);
  if (!id) {
    if (method === "GET") return { projectId, timeZone: "Europe/Berlin", schedules };
    const schedule = sampleSchedule({
      ...body,
      id: `schedule-${schedules.length + 1}`,
      nextRunAt,
    });
    schedules.push(schedule);
    return { schedule };
  }
  const schedule = schedules.find((entry) => entry.id === id);
  if (method === "DELETE") return schedules.splice(schedules.indexOf(schedule), 1) && {};
  if (operation === "start")
    schedule.lastRun = { id: "run-now", at: Date.UTC(2027, 0, 4, 11), state: "queued" };
  else Object.assign(schedule, body, { nextRunAt: body.paused ? null : nextRunAt });
  return { schedule };
}
export const sampleSchedule = (extra = {}) => ({
  id: "schedule-one",
  projectId: "project-one",
  pipelineId: "pipeline-one",
  pipelineName: "Entwicklungsablauf",
  task: "Check for new CLI releases",
  when: { repeat: "daily", time: "07:00" },
  paused: false,
  nextRunAt: Date.UTC(2027, 0, 5, 6),
  lastRun: null,
  skippedAt: null,
  error: null,
  ...extra,
});
export async function openPipelines(page, path = "profiles") {
  await page.goto(baseURL + "/pipelines/" + path);
  await expect(
    page.getByRole("heading", { name: "Pipelines", exact: true }),
  ).toBeVisible();
}

// A run waiting for a decision on its single stage; tests adjust it per case.
export function sampleRun(state, id = "run-one") {
  return {
    id,
    pipelineId: "pipeline-one",
    pipelineName: "Entwicklungsablauf",
    projectId: "project-one",
    cwd: "/fixture/project",
    task: "Review the application",
    status: "awaiting-human",
    currentNodeId: "stage-one",
    usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500 },
    nodes: [
      {
        id: "stage-one",
        profileSnapshot: state.profiles[0],
        status: "awaiting-gate",
        sessionId: "stage-session",
        startedAt: "2026-09-07T12:00:00Z",
        verdict: {
          result: "fail",
          summary: "Review requires changes",
          findings: [
            {
              severity: "high",
              title: "Missing validation",
              detail: "Validate the input",
            },
          ],
        },
        verifyResult: { steps: [{ name: "Check", exitCode: 1, blocking: true }] },
      },
    ],
    actions: ["accept", "feedback", "loop-back", "override", "abort", "reconcile"],
    executionLog: [],
  };
}
