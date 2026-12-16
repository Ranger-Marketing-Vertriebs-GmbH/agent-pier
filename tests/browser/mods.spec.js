import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { openNewSession } from "../helpers/navigation.js";
import { operationsFixture } from "./operations-fixture.js";

// The Mods page (/mods) on stubbed routes: GET /api/mods (the live topic `mods` is
// answered by the live stub from it), the decisions on a mod and its log. English UI.
// Set AGENTPIER_SCREENSHOT_DIR to keep screenshots; AGENTPIER_MODS_SCREENSHOT=1
// rewrites docs/screenshots/mods-page.png and mods-approval-events.png.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
});

const revision = "0123456789abcdef";
const manifest = (fields = {}) => ({
  id: "echo",
  name: "Echo",
  version: "1.0.0",
  description: "Repeats what a session says.",
  author: "Homelab session",
  permissions: ["notify", "sessions.start", "tools"],
  tools: [{ name: "echo_back", description: "Says it back." }],
  appliesTo: "all",
  server: "server.js",
  ...fields,
});
const record = (fields = {}) => ({
  id: "echo",
  manifest: manifest(),
  revision,
  previousRevision: null,
  enabled: false,
  developmentMode: false,
  order: 0,
  appliesTo: null,
  projectIds: "all",
  startLimitPerHour: 6,
  pending: null,
  status: "stopped",
  effectiveAppliesTo: "all",
  ...fields,
});
const pendingMod = () =>
  record({
    // As GET /api/mods sends it: no installed manifest before the first approval.
    revision: null,
    manifest: null,
    pending: {
      revision,
      manifest: manifest(),
      widening: ["new"],
      changedFiles: ["added: mod.json", "added: server.js"],
      sessionId: "s-1",
      createdAt: new Date().toISOString(),
    },
  });

/** The mod routes over `state.mods`; `state.calls` lists every write. */
async function setup(page, { mods = [], enabledGlobally = true, logs = {} } = {}) {
  const state = { mods, enabledGlobally, calls: [] };
  await page.route(/\/api\/mods(?:\/[^?]*)?(?:\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const [, , , id, action] = url.pathname.split("/");
    const method = request.method();
    const mod = state.mods.find((one) => one.id === id);
    if (method === "GET" && !id)
      return route.fulfill({
        json: { enabledGlobally: state.enabledGlobally, mods: state.mods },
      });
    if (method === "GET" && action === "logs")
      return route.fulfill({ json: { lines: logs[id] ?? [] } });
    state.calls.push({
      method,
      path: `${url.pathname}${url.search}`,
      body: request.postDataJSON?.() ?? null,
    });
    if (action === "approve") {
      Object.assign(mod, {
        manifest: mod.pending.manifest,
        revision: mod.pending.revision,
        pending: null,
      });
    } else if (action === "enable")
      Object.assign(mod, {
        enabled: true,
        status: mod.hasServer === false ? "app" : "running",
      });
    else if (action === "disable")
      Object.assign(mod, { enabled: false, status: "stopped" });
    else if (method === "DELETE") state.mods = state.mods.filter((one) => one.id !== id);
    return route.fulfill({ json: method === "DELETE" ? { ok: true } : mod });
  });
  return state;
}

test("a pending mod is approved only in its dialog, then enabled and running", async ({
  page,
}) => {
  const state = await setup(page, { mods: [pendingMod()] });
  await page.goto(`${baseURL}/mods/echo`);
  const detail = page.locator(".mods-detail");
  await expect(detail.getByRole("heading", { name: "Echo" })).toBeVisible();
  await expect(detail.getByText("Waiting for approval").first()).toBeVisible();
  // Named by its request in the list too, though it has no installed manifest.
  await expect(page.getByRole("navigation", { name: "Mods" })).toContainText("Echo");
  // Not installed: no switch yet, and only the Overview tab.
  await expect(detail.getByRole("switch", { name: "Enabled" })).toHaveCount(0);
  await expect(detail.getByRole("tablist")).toHaveCount(0);
  await detail.getByRole("button", { name: /Review request/ }).click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await expect(dialog).toBeVisible();
  // The mod's own words come first, labelled as its claim.
  await expect(dialog.locator(".mods-approval-claim")).toHaveText(
    "The mod says:Repeats what a session says.",
  );
  await expect(
    dialog.getByText(
      "The server part of a mod runs as a program under your user account. It can read files and use the network like any program you start.",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      "The permissions above only limit what the mod may ask AgentPier to do.",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      "This mod may start sessions, and sessions cost money. You set the limit per hour.",
    ),
  ).toBeVisible();
  const permissions = dialog.getByRole("list", { name: "What this mod may do" });
  await expect(permissions.getByRole("listitem")).toHaveCount(3);
  // Starting sessions costs money: first, and marked.
  await expect(permissions.getByRole("listitem").first()).toContainText(
    "Resume or start sessions and choose how freely they act",
  );
  await expect(permissions.getByRole("listitem").first()).toContainText("Sensitive");
  for (const label of [
    "Send you notifications",
    "Resume or start sessions and choose how freely they act",
    "Offer its own tools to sessions",
  ])
    await expect(permissions.getByText(label)).toBeVisible();
  // A new mod has no section that only says so.
  await expect(dialog.getByText("New mod")).toHaveCount(0);
  await expect(dialog.getByRole("heading", { name: "What is new" })).toHaveCount(0);
  await expect(dialog.getByText("server.js", { exact: true })).toBeVisible();
  await expect(dialog.getByText("echo_back")).toBeVisible();
  // Every section heading looks the same.
  await expect(dialog.locator("h3")).toHaveCount(3);
  await expect(dialog.locator(".group-label h3")).toHaveCount(3);
  await dialog.getByRole("button", { name: "Approve only" }).click();
  await expect(dialog).toHaveCount(0);
  // Approved without turning it on.
  expect(state.calls).toEqual([
    { method: "POST", path: "/api/mods/echo/approve", body: { revision } },
  ]);
  const enabled = detail.getByRole("switch", { name: "Enabled" });
  await expect(enabled).toBeEnabled();
  await enabled.check();
  await expect(detail.getByRole("status").getByText("Running")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Mods" })).toContainText("Running");
  expect(state.calls[1].path).toBe("/api/mods/echo/enable");
  // Running sessions do not get the tools on their own: the page says how.
  await expect(
    detail.getByText(
      "New sessions get these tools; a running session gets them after Reload & resume.",
    ),
  ).toBeVisible();
});

const newer = "fedcba9876543210";
// Replaces echo's pending request with a newer one asking for storage and no tools.
const replacePending = (state) => {
  const mod = state.mods[0];
  mod.pending = {
    ...mod.pending,
    revision: newer,
    manifest: manifest({ permissions: ["notify", "storage"], tools: [] }),
    widening: ["new"],
  };
};
const notice =
  "The session has submitted a new version meanwhile. Review the request again.";

// Every button that approves (a new mod: Approve only, Approve and turn on).
const approveButtons = (dialog) => dialog.getByRole("button", { name: /^Approve/ });

/** Approve absent until Review new version; then Approve sends the newer revision. */
async function reviewNewVersion(dialog, state) {
  await expect(dialog.getByText(notice)).toBeVisible();
  await expect(dialog.getByText("Store its own data")).toBeVisible();
  await expect(approveButtons(dialog)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Review new version" }).click();
  await expect(dialog.getByText(notice)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Approve only" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.calls.at(-1)).toEqual({
    method: "POST",
    path: "/api/mods/echo/approve",
    body: { revision: newer },
  });
}

test("a request refused as changed asks for a new look before Approve", async ({
  page,
}) => {
  const state = await setup(page, { mods: [pendingMod()] });
  let refused = false;
  await page.route(/\/api\/mods\/echo\/approve$/, (route) => {
    if (refused) return route.fallback();
    refused = true;
    replacePending(state);
    return route.fulfill({
      status: 409,
      json: { code: "MOD_PENDING_CHANGED", error: "Changed." },
    });
  });
  await page.goto(`${baseURL}/mods/echo`);
  await page.getByRole("button", { name: /Review request/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Approve only" }).click();
  await expect(dialog.getByText(/sessions cost money/)).toHaveCount(0);
  await reviewNewVersion(dialog, state);
});

test.describe("pushed changes while the dialog is open", () => {
  test.use({ live: "manual" });

  async function open(page, liveStub) {
    await page.goto(`${baseURL}/mods/echo`);
    await liveStub.pushRest("mods");
    await page.getByRole("button", { name: /Review request/ }).click();
    return page.getByRole("dialog");
  }

  test("a newer request pushed meanwhile needs Review new version", async ({
    page,
    liveStub,
  }) => {
    const state = await setup(page, { mods: [pendingMod()] });
    const dialog = await open(page, liveStub);
    await expect(dialog.getByRole("button", { name: "Approve only" })).toBeVisible();
    replacePending(state);
    await liveStub.pushRest("mods");
    await reviewNewVersion(dialog, state);
  });

  test("a request gone meanwhile shows that it is closed, and nothing reopens", async ({
    page,
    liveStub,
  }) => {
    const state = await setup(page, { mods: [record({ status: "running" })] });
    state.mods[0].pending = { ...pendingMod().pending, widening: ["tool:echo_back"] };
    const dialog = await open(page, liveStub);
    await expect(
      dialog.getByRole("button", { name: "Approve", exact: true }),
    ).toBeVisible();
    state.mods[0].pending = null;
    await liveStub.pushRest("mods");
    await expect(dialog.getByText("This request is no longer open.")).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Approve", exact: true }),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // A later request for the same mod waits for the owner instead of opening.
    state.mods[0].pending = { ...pendingMod().pending, revision: newer };
    await liveStub.pushRest("mods");
    await expect(page.getByRole("button", { name: /Review request/ })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test("a mod with only a web part is in the app, not stopped, while enabled", async ({
  page,
}) => {
  const webOnly = record({
    id: "view",
    manifest: manifest({
      id: "view",
      name: "View only",
      server: undefined,
      tools: undefined,
      permissions: [],
      web: "web/main.mjs",
    }),
    hasServer: false,
  });
  const state = await setup(page, { mods: [webOnly] });
  await page.goto(`${baseURL}/mods/view`);
  const detail = page.locator(".mods-detail");
  // Disabled: the normal off state, and a description that fits a web-only mod.
  await expect(detail.getByRole("status").getByText("Stopped")).toBeVisible();
  await expect(
    detail.getByText("Loads the mod’s part in the app. It has no server part to run."),
  ).toBeVisible();
  await expect(detail.getByText("Runs the mod’s server part")).toHaveCount(0);
  await detail.getByRole("switch", { name: "Enabled" }).click();
  await expect(detail.getByRole("status").getByText("Active in the app")).toBeVisible();
  await expect(detail.getByRole("status").getByText("Stopped")).toHaveCount(0);
  const list = page.getByRole("navigation", { name: "Mods" });
  await expect(list).toContainText("Active in the app");
  await expect(list).not.toContainText("Stopped");
  expect(state.calls.map((call) => call.path)).toContain("/api/mods/view/enable");
  // A mod with a server keeps its own description.
  state.mods.push(
    record({ id: "other", manifest: manifest({ id: "other", name: "Other" }) }),
  );
  await page.goto(`${baseURL}/mods/other`);
  await expect(
    page.locator(".mods-detail").getByText("Runs the mod’s server part"),
  ).toBeVisible();
});

test.describe("in UTC", () => {
  test.use({ timezoneId: "UTC" });
  test("a failed mod shows failed and its log; Delete asks about its data", async ({
    page,
  }) => {
    const state = await setup(page, {
      mods: [record({ enabled: true, status: "failed" })],
      logs: {
        echo: [
          { time: null, source: "mod", text: "starting" },
          {
            time: "2026-12-14T20:12:09.119Z",
            source: "agentpier",
            text: "Started revision 01234567 (enabled).",
          },
          // The mod imitates AgentPier: it stays a mod line, without the label.
          { time: "2026-12-14T20:12:10.000Z", source: "mod", text: "AgentPier Stopped." },
          { time: "2026-12-14T20:12:11.000Z", source: "mod", text: "Error: <b>boom</b>" },
        ],
      },
    });
    await page.goto(`${baseURL}/mods`);
    const list = page.getByRole("navigation", { name: "Mods" });
    await expect(list).toContainText("Failed");
    await list.getByRole("button", { name: /Echo/ }).click();
    await expect(page).toHaveURL(`${baseURL}/mods/echo`);
    const detail = page.locator(".mods-detail");
    await expect(detail.getByRole("status").getByText("Failed")).toBeVisible();
    // Overview shows the latest line, plain text; Open log shows the rest.
    await expect(detail.locator(".mods-latest")).toHaveText(
      "2026-12-14 20:12:11 Error: <b>boom</b>",
    );
    await detail.getByRole("button", { name: "Open log" }).click();
    await expect(detail.getByRole("tab", { name: "Log" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // Log lines are plain text, never markup.
    // A stored time shows in local time (here UTC); an older line without one as is.
    const log = detail.locator(".mods-log");
    await expect(log).toHaveText(
      "starting\n2026-12-14 20:12:09 AgentPier Started revision 01234567 (enabled).\n2026-12-14 20:12:10 AgentPier Stopped.\n2026-12-14 20:12:11 Error: <b>boom</b>",
    );
    // Only the line AgentPier wrote carries its label.
    await expect(log.locator(".mods-log-source")).toHaveCount(1);
    await expect(log.locator(".mods-log-source")).toHaveText("AgentPier");
    await detail.getByRole("tab", { name: "Settings" }).click();
    await detail.getByRole("button", { name: /^Delete/ }).click();
    const confirm = page.getByRole("dialog", { name: "Delete mod “Echo”?" });
    const data = confirm.getByRole("checkbox", { name: "Also delete this mod’s data" });
    await expect(data).toBeChecked();
    await data.uncheck();
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    expect(state.calls).toEqual([
      { method: "DELETE", path: "/api/mods/echo?deleteData=false", body: null },
    ]);
    await expect(page).toHaveURL(`${baseURL}/mods`);
  });
});

test("mods switched off and no mods: the banner and the empty state", async ({
  page,
}) => {
  await setup(page, { enabledGlobally: false });
  await page.goto(`${baseURL}/mods`);
  await expect(page.getByText(/AGENTPIER_MODS=off/)).toBeVisible();
  const empty = page.getByRole("region", { name: "What should AgentPier do for you?" });
  await expect(empty).toBeVisible();
  await expect(empty.getByRole("list", { name: "Ideas" }).getByRole("button")).toHaveText(
    [
      "Remind me of open reviews at 5 pm",
      "No “session finished” notifications after 10 pm",
      "A page for my quick notes",
    ],
  );
  await expect(empty.getByRole("button", { name: "Write a mod" })).toBeVisible();
  // No list, and no empty half beside it.
  await expect(page.getByRole("navigation", { name: "Mods" })).toHaveCount(0);
});

test("the page screenshot: one running mod and one pending request", async ({ page }) => {
  await setup(page, {
    mods: [
      record({ enabled: true, status: "running", order: 0 }),
      {
        ...pendingMod(),
        id: "backup-watch",
        order: 1,
        pending: {
          ...pendingMod().pending,
          manifest: manifest({ id: "backup-watch", name: "Backup watch" }),
        },
      },
    ],
    logs: {
      echo: [
        {
          time: "2026-12-14T08:59:58.204Z",
          source: "agentpier",
          text: "Started revision 01234567 (enabled).",
        },
        { time: "2026-12-14T08:59:58.391Z", source: "mod", text: "echo ready" },
      ],
    },
  });
  await page.goto(`${baseURL}/mods/echo`);
  const list = page.getByRole("navigation", { name: "Mods" });
  await expect(list).toContainText("Running");
  await expect(list).toContainText("Waiting for approval");
  await expect(list).toContainText("Backup watch");
  if (process.env.AGENTPIER_MODS_SCREENSHOT === "1")
    await page.screenshot({ path: "docs/screenshots/mods-page.png" });
  const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, "mods-page.png") });
  }
});

test("the launch dialog offers writing mods, off by default", async ({ page }) => {
  // The switch belongs to coding CLIs: a stubbed state with one installed coding CLI,
  // so the dialog does not depend on the CLIs this machine has (none on CI).
  await operationsFixture(page, { tool: "claude" });
  await page.route("**/api/ssh-accesses", (route) =>
    route.fulfill({ json: { accesses: [] } }),
  );
  await page.goto(baseURL);
  await openNewSession(page);
  const dialog = page.getByRole("dialog");
  await dialog.locator(".launch-extensions > summary").click();
  const author = dialog.getByRole("switch", { name: "Write and submit AgentPier mods" });
  await expect(author).toBeVisible();
  await expect(author).not.toBeChecked();
  await expect(
    dialog.getByText(
      "The session may write and submit mods for AgentPier. A mod is code that you approve before it is installed.",
    ),
  ).toBeVisible();
});

// A mod with a web part: its record carries `web.entry`, the address of its module.
const entry = `/api/mods/echo/web/${revision}/web/index.js`;
const webMod = (fields = {}) =>
  record({
    manifest: manifest({ web: "web/index.js" }),
    enabled: true,
    status: "running",
    web: { entry },
    ...fields,
  });
const serveEntry = (page, source) =>
  page.route(`**${entry}`, (route) =>
    route.fulfill({ contentType: "text/javascript", body: source }),
  );
const webStatement =
  "The web part of this mod runs in your browser inside AgentPier. It can see and do there whatever you can.";

test("a request with a web part says what it can do and what is new", async ({
  page,
}) => {
  const pending = pendingMod();
  pending.pending.manifest = manifest({ web: "web/index.js" });
  pending.pending.widening = ["new", "web:new"];
  await setup(page, { mods: [pending] });
  await page.goto(`${baseURL}/mods/echo`);
  await page
    .locator(".mods-detail")
    .getByRole("button", { name: /Review request/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await expect(dialog.getByText(webStatement)).toBeVisible();
  await expect(dialog.getByText("New: a part that runs in your browser")).toBeVisible();
});

test("a request without a web part makes no statement about one", async ({ page }) => {
  await setup(page, { mods: [pendingMod()] });
  await page.goto(`${baseURL}/mods/echo`);
  await page
    .locator(".mods-detail")
    .getByRole("button", { name: /Review request/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await expect(dialog.getByText("Store its own data")).toHaveCount(0);
  await expect(dialog.getByText(/^The server part of a mod runs/)).toBeVisible();
  await expect(dialog.getByText(webStatement)).toHaveCount(0);
});

test("a web part that throws is shown as Failed with its message", async ({ page }) => {
  await setup(page, { mods: [webMod()] });
  await serveEntry(page, 'throw new Error("boom at import");');
  await page.goto(`${baseURL}/mods/echo`);
  const app = page.getByRole("region", { name: "In the app" });
  await expect(app.getByText("Failed", { exact: true })).toBeVisible();
  await expect(app.getByText("import: boom at import")).toBeVisible();
  // The page stays usable.
  await expect(
    page.locator(".mods-detail").getByRole("heading", { name: "Echo" }),
  ).toBeVisible();
});

test("a loaded web part lists what it registered", async ({ page }) => {
  await setup(page, { mods: [webMod()] });
  await serveEntry(
    page,
    'export function activate(api) { api.routes.add({ path: "", component: () => null }); api.commands.add({ id: "hello", label: "Hello", run() {} }); }',
  );
  await page.goto(`${baseURL}/mods/echo`);
  const app = page.getByRole("region", { name: "In the app" });
  await expect(app.getByText("Loaded", { exact: true })).toBeVisible();
  await expect(app.getByText("Pages")).toBeVisible();
  await expect(app.getByText("Commands")).toBeVisible();
  await expect(app.getByText("Failed")).toHaveCount(0);
});

test("?mods=off shows the banner and the mod as not loaded, Turn mods on removes both", async ({
  page,
}) => {
  await setup(page, { mods: [webMod()] });
  let fetched = 0;
  await page.route(`**${entry}`, (route) => {
    fetched += 1;
    return route.fulfill({
      contentType: "text/javascript",
      body: "export function activate() {}",
    });
  });
  await page.goto(`${baseURL}/mods/echo?mods=off`);
  const banner = page
    .getByRole("status")
    .filter({ hasText: "Mods are off in this tab." });
  await expect(banner).toBeVisible();
  const app = page.getByRole("region", { name: "In the app" });
  await expect(app.getByText("Not loaded: mods are off in this tab")).toBeVisible();
  // Kept for the tab: another page shows it too, and nothing was loaded.
  await page.goto(`${baseURL}/mods`);
  await expect(banner).toBeVisible();
  expect(fetched).toBe(0);
  await banner.getByRole("button", { name: "Turn mods on" }).click();
  await expect(banner).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("mods")).toBe(false);
  await page.goto(`${baseURL}/mods/echo`);
  await expect(
    page.getByRole("region", { name: "In the app" }).getByText("Loaded"),
  ).toBeVisible();
  await expect(banner).toHaveCount(0);
});

for (const [name, answer, pageShown] of [
  [
    "fails",
    (route) => route.fulfill({ status: 500, json: { error: "down" } }),
    "This page is not available",
  ],
  // No answer at all: a mod page keeps saying that it loads, the rest of the app works.
  ["never answers", () => {}, ""],
]) {
  test(`the app stays usable when the mods list ${name}`, async ({ page }) => {
    await page.route(/\/api\/mods(?:\?.*)?$/, answer);
    await page.goto(baseURL);
    await expect(page.getByRole("navigation").first()).toBeVisible();
    if (pageShown) {
      // A mod page answers "not available" instead of loading forever.
      await page.goto(`${baseURL}/m/echo`);
      await expect(page.getByText(pageShown)).toBeVisible();
    }
    await page.goto(`${baseURL}/mods`);
    await expect(page.getByRole("heading", { name: "Mods", level: 1 })).toBeVisible();
  });
}

const hooks = [
  { point: "session.turnFinished", version: 1 },
  { point: "notification.beforeSend", version: 1 },
];

test("an approval lists a new event under what is new and what the mod may do", async ({
  page,
}) => {
  const pending = pendingMod();
  pending.pending.manifest = manifest({ hooks });
  pending.pending.widening = ["new", "hook:notification.beforeSend"];
  await setup(page, { mods: [pending] });
  await page.goto(`${baseURL}/mods/echo`);
  await page
    .locator(".mods-detail")
    .getByRole("button", { name: /Review request/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await expect(
    dialog.getByText("New: “Reads and changes informational notifications”"),
  ).toBeVisible();
  const reacts = dialog.getByRole("list", { name: "What this mod may do" });
  await expect(reacts.getByText("Learns when a session finishes a turn")).toBeVisible();
  await expect(
    reacts.getByText(
      "Can also suppress them. Approval requests and warnings always reach you.",
    ),
  ).toBeVisible();
  // The notification filter is sensitive: among the first, with starting sessions,
  // and marked.
  await expect(reacts.getByRole("listitem").nth(1)).toContainText(
    "Reads and changes informational notifications",
  );
  await expect(reacts.getByRole("listitem").nth(1)).toContainText("Sensitive");
  await expect(
    reacts.locator("li", { hasText: "Learns when a session finishes a turn" }),
  ).not.toContainText("Sensitive");
  // Only the new event carries the mark.
  await expect(reacts.locator(".mods-new")).toHaveCount(1);
  await expect(
    reacts.locator("li", { hasText: "Reads and changes informational" }),
  ).toContainText("New");
  if (process.env.AGENTPIER_MODS_SCREENSHOT === "1")
    await dialog.screenshot({ path: "docs/screenshots/mods-approval-events.png" });
  // About events opens the hooks chapter of Mods › Documentation; the dialog closes,
  // and the request stays open on the Mods page.
  await dialog.getByRole("button", { name: "About events" }).click();
  await expect(page).toHaveURL(`${baseURL}/mods/docs/hooks`);
  await expect(dialog).toHaveCount(0);
});

test("a request without events links no events chapter", async ({ page }) => {
  await setup(page, { mods: [pendingMod()] });
  await page.goto(`${baseURL}/mods/echo`);
  await page
    .locator(".mods-detail")
    .getByRole("button", { name: /Review request/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await expect(dialog.getByText("No new permission, tool or event.")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "About events" })).toHaveCount(0);
});

test("the approval notes an event written for another version", async ({ page }) => {
  const mod = record({
    pending: {
      revision: newer,
      manifest: manifest({ hooks }),
      widening: ["hook:session.turnFinished"],
      hookNotes: [{ point: "session.turnFinished", wanted: 2, offered: 1 }],
      changedFiles: ["changed: server.js"],
      sessionId: "s-1",
      createdAt: new Date().toISOString(),
    },
  });
  await setup(page, { mods: [mod] });
  await page.goto(`${baseURL}/mods/echo`);
  await page
    .locator(".mods-detail")
    .getByRole("button", { name: /Review request/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Approve the change to “Echo”?" });
  await expect(
    dialog.getByText(
      "Written for version 2 of this event; this AgentPier has version 1. The mod needs an update.",
    ),
  ).toBeVisible();
});

test("an update that only adds an event asks for approval", async ({ page }) => {
  const mod = record({
    pending: {
      revision: newer,
      manifest: manifest({ hooks }),
      widening: ["hook:notification.beforeSend", "hook:session.turnFinished"],
      changedFiles: ["changed: server.js"],
      sessionId: "s-1",
      createdAt: new Date().toISOString(),
    },
  });
  const state = await setup(page, { mods: [mod] });
  await page.goto(`${baseURL}/mods/echo`);
  await page
    .locator(".mods-detail")
    .getByRole("button", { name: /Review request/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Approve the change to “Echo”?" });
  await expect(dialog.getByText("No new permission, tool or event.")).toHaveCount(0);
  await expect(
    dialog.getByText("New: “Learns when a session finishes a turn”"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.calls.at(-1).body).toEqual({ revision: newer });
  // Approved, the mod's details list what it reacts to.
  const reacts = page.getByRole("region", { name: "What this mod may do" });
  await expect(
    reacts.getByText("Reads and changes informational notifications"),
  ).toBeVisible();
});

test("the details of a mod list its events and note one written for another version", async ({
  page,
}) => {
  const mod = record({
    manifest: manifest({ hooks }),
    hookNotes: [{ point: "session.turnFinished", wanted: 2, offered: 1 }],
  });
  await setup(page, { mods: [mod] });
  await page.goto(`${baseURL}/mods/echo`);
  const reacts = page.getByRole("region", { name: "What this mod may do" });
  await expect(
    reacts.getByText(
      "Can also suppress them. Approval requests and warnings always reach you.",
    ),
  ).toBeVisible();
  await expect(
    reacts.getByText(
      "Written for version 2 of this event; this AgentPier has version 1. The mod needs an update.",
    ),
  ).toBeVisible();
});

test("a mod without events links no events chapter", async ({ page }) => {
  await setup(page, { mods: [record()] });
  await page.goto(`${baseURL}/mods/echo`);
  await expect(page.getByRole("heading", { name: "Tools" })).toBeVisible();
  await expect(page.getByRole("button", { name: "About events" })).toHaveCount(0);
});

// Three mods for the grouped list: one on, one off, one waiting for approval.
const threeMods = () => [
  record({
    id: "on",
    manifest: manifest({ id: "on", name: "On mod" }),
    enabled: true,
    status: "running",
  }),
  record({ id: "off", manifest: manifest({ id: "off", name: "Off mod" }) }),
  {
    ...pendingMod(),
    id: "asks",
    pending: {
      ...pendingMod().pending,
      manifest: manifest({ id: "asks", name: "Asking mod" }),
    },
  },
];

test("the list groups Waiting for you, Active and Off, and shows the waiting mod first", async ({
  page,
}) => {
  await setup(page, {
    mods: [
      ...threeMods(),
      // Failed while on: with the active ones, its failure in view.
      record({
        id: "broken",
        manifest: manifest({ id: "broken", name: "Broken mod" }),
        enabled: true,
        status: "failed",
      }),
    ],
  });
  await page.goto(`${baseURL}/mods`);
  const list = page.getByRole("navigation", { name: "Mods" });
  const groups = list.getByRole("group");
  await expect(groups).toHaveCount(3);
  await expect(groups.nth(0)).toHaveAccessibleName("Waiting for you · 1");
  await expect(groups.nth(1)).toHaveAccessibleName("Active · 2");
  await expect(groups.nth(2)).toHaveAccessibleName("Off · 1");
  await expect(groups.nth(0).getByRole("button")).toHaveText([/Asking mod/]);
  await expect(groups.nth(1).getByRole("button")).toHaveText([/On mod/, /Broken mod/]);
  await expect(groups.nth(2).getByRole("button")).toHaveText([/Off mod/]);
  await expect(groups.nth(1).locator(".mods-item-failed")).toContainText("Failed");
  // Nothing chosen: the waiting mod shows, the address and the history stay.
  const detail = page.locator(".mods-detail");
  await expect(detail.getByRole("heading", { name: "Asking mod" })).toBeVisible();
  await expect(groups.nth(0).getByRole("button")).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(`${baseURL}/mods`);
  // As many entries as a load of a mod's own address leaves.
  const auto = await page.evaluate(() => history.length);
  await page.goto(`${baseURL}/mods/asks`);
  await expect(detail.getByRole("heading", { name: "Asking mod" })).toBeVisible();
  expect(await page.evaluate(() => history.length)).toBe(auto + 1);
  // Without a waiting mod, the first one the list shows.
  await setup(page, { mods: threeMods().slice(0, 2).reverse() });
  await page.goto(`${baseURL}/mods`);
  await expect(detail.getByRole("heading", { name: "On mod" })).toBeVisible();
});

test("unsaved settings survive switching tabs, and the save bar stays in view", async ({
  page,
}) => {
  const state = await setup(page, { mods: [record()] });
  await page.goto(`${baseURL}/mods/echo`);
  const detail = page.locator(".mods-detail");
  await expect(detail.getByRole("tab")).toHaveText(["Overview", "Settings", "Log"]);
  await detail.getByRole("tab", { name: "Settings" }).click();
  const development = detail.getByRole("switch", { name: /Development mode/ });
  await development.click();
  await expect(development).toBeChecked();
  const bar = page.getByRole("region", { name: /unsaved/i });
  await expect(bar).toBeVisible();
  await detail.getByRole("tab", { name: "Overview" }).click();
  await expect(
    detail.getByRole("heading", { name: "What this mod may do" }),
  ).toBeVisible();
  await expect(development).toBeHidden();
  await expect(bar).toBeVisible();
  await detail.getByRole("tab", { name: "Settings" }).click();
  await expect(development).toBeChecked();
  await bar.getByRole("button", { name: "Save" }).click();
  await expect(bar).toHaveCount(0);
  expect(state.calls).toEqual([
    { method: "PATCH", path: "/api/mods/echo", body: { developmentMode: true } },
  ]);
});

test("Approve and turn on approves, then enables; a failed enable keeps the approval", async ({
  page,
}) => {
  const state = await setup(page, { mods: [pendingMod()] });
  await page.goto(`${baseURL}/mods/echo`);
  const detail = page.locator(".mods-detail");
  await detail.getByRole("button", { name: "Review request" }).click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await dialog.getByRole("button", { name: "Approve and turn on" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.calls.map((call) => call.path)).toEqual([
    "/api/mods/echo/approve",
    "/api/mods/echo/enable",
  ]);
  expect(state.calls[0].body).toEqual({ revision });
  await expect(detail.getByRole("switch", { name: "Enabled" })).toBeChecked();
  await expect(detail.getByRole("status").getByText("Running")).toBeVisible();

  // Again, with an enable that fails.
  const failing = await setup(page, { mods: [pendingMod()] });
  await page.route(/\/api\/mods\/echo\/enable$/, (route) =>
    route.fulfill({ status: 500, json: { error: "Port in use." } }),
  );
  await page.goto(`${baseURL}/mods/echo`);
  await detail.getByRole("button", { name: "Review request" }).click();
  await dialog.getByRole("button", { name: "Approve and turn on" }).click();
  await expect(dialog).toHaveCount(0);
  expect(failing.calls.map((call) => call.path)).toEqual(["/api/mods/echo/approve"]);
  await expect(detail.getByRole("alert")).toContainText(
    "The mod is approved, but it could not be turned on: Port in use.",
  );
  await expect(detail.getByRole("switch", { name: "Enabled" })).not.toBeChecked();
  await expect(detail.getByRole("button", { name: "Review request" })).toHaveCount(0);
});

test("a change to a mod is approved with Approve, nothing else", async ({ page }) => {
  const state = await setup(page, {
    mods: [
      record({
        pending: {
          revision: newer,
          manifest: manifest({
            permissions: ["notify", "sessions.start", "tools", "storage"],
          }),
          widening: ["permission:storage"],
          changedFiles: ["changed: server.js"],
          sessionId: "s-1",
          createdAt: new Date().toISOString(),
        },
      }),
    ],
  });
  await page.goto(`${baseURL}/mods/echo`);
  await page.getByRole("button", { name: "Review request" }).click();
  const dialog = page.getByRole("dialog", { name: "Approve the change to “Echo”?" });
  await expect(dialog.getByText("New permission: Store its own data")).toBeVisible();
  await expect(approveButtons(dialog)).toHaveText(["Approve"]);
  await approveButtons(dialog).click();
  await expect(dialog).toHaveCount(0);
  expect(state.calls).toEqual([
    { method: "POST", path: "/api/mods/echo/approve", body: { revision: newer } },
  ]);
});

/** The Mods page without mods over the operations fixture, which has one coding CLI. */
async function launchable(page) {
  const fixture = await operationsFixture(page, { tool: "claude" });
  await page.route("**/api/ssh-accesses", (route) =>
    route.fulfill({ json: { accesses: [] } }),
  );
  return fixture;
}

const writer = {
  id: "mod-writer",
  name: "Claude · fixture",
  tool: "claude",
  accountId: "local-codex",
  status: "running",
  cwd: "/fixture",
  createdAt: "2026-12-16T09:00:00.000Z",
  nativeRequests: { enabled: true, version: 1 },
};
const modsAuthor = { allResources: true, scopes: ["mods:author"] };

/** Answers POST /api/sessions with `writer`, which the next /state then lists. */
async function stubLaunch(page, fixture) {
  const bodies = [];
  await page.route(/\/api\/sessions$/, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    bodies.push(route.request().postDataJSON());
    fixture.preferences = { sessions: [writer] };
    return route.fulfill({ status: 201, json: writer });
  });
  return bodies;
}
const authorSwitch = async (dialog) => {
  await dialog.locator(".launch-extensions > summary").click();
  return dialog.getByRole("switch", { name: "Write and submit AgentPier mods" });
};

test("Write a mod opens the new-session dialog with writing mods on, once", async ({
  page,
}) => {
  const bodies = await stubLaunch(page, await launchable(page));
  await page.goto(`${baseURL}/mods`);
  await page.getByRole("button", { name: "Write a mod" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(await authorSwitch(dialog)).toBeChecked();
  await dialog.getByRole("button", { name: "Start session" }).click();
  await expect(dialog).toHaveCount(0);
  expect(bodies[0].agentpierTools).toEqual(modsAuthor);
  // An ordinary launch afterwards starts with the option off again.
  await openNewSession(page);
  const next = page.getByRole("dialog", { name: "New session" });
  await expect(await authorSwitch(next)).not.toBeChecked();
});

test("a task profile chosen after Write a mod keeps writing mods", async ({ page }) => {
  await launchable(page);
  await page.route("**/api/pipeline-profiles", (route) =>
    route.fulfill({
      json: {
        profiles: [
          {
            id: "review",
            name: "Review",
            enabled: true,
            config: {
              accountId: "local-codex",
              cliTool: "claude",
              models: { available: [""], default: "" },
              prompts: { params: [] },
              permissions: { mode: "plan" },
            },
          },
        ],
      },
    }),
  );
  const launches = [];
  await page.route("**/api/pipeline-profiles/review/launch", (route) => {
    launches.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: "Profile launch captured" } });
  });
  await page.goto(`${baseURL}/mods`);
  await page.getByRole("button", { name: "Write a mod" }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await dialog.getByLabel("Task profile", { exact: true }).selectOption("review");
  await expect(await authorSwitch(dialog)).toBeChecked();
  await dialog.getByRole("button", { name: "Start session" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Profile launch captured");
  expect(launches[0].agentpierTools).toEqual(modsAuthor);
});

test("an idea lands in the new session's chat input and is not sent", async ({
  page,
}) => {
  const fixture = await launchable(page);
  const bodies = await stubLaunch(page, fixture);
  await page.goto(`${baseURL}/mods`);
  const idea = "Remind me of open reviews at 5 pm";
  await page.getByRole("button", { name: idea }).click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  // Nothing is written before the session starts.
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.startsWith("agentpier.chat.v1:")),
    ),
  ).toEqual([]);
  await dialog.getByRole("button", { name: "Start session" }).click();
  await expect(dialog).toHaveCount(0);
  expect(bodies[0].agentpierTools).toEqual(modsAuthor);
  // The new session's chat shows it in its input.
  const text = `Write an AgentPier mod: ${idea}`;
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(text);
  // Never sent behind the owner's back.
  expect(
    fixture.calls.filter(
      (call) => call.method === "POST" && JSON.stringify(call.body ?? "").includes(idea),
    ),
  ).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the list is the start view; a mod opens on its own with Back", async ({
    page,
  }) => {
    await setup(page, { mods: threeMods() });
    await page.goto(`${baseURL}/mods`);
    const list = page.getByRole("navigation", { name: "Mods" });
    await expect(list).toBeVisible();
    await expect(page.locator(".mods-detail")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Write a mod" })).toBeVisible();
    await list.getByRole("button", { name: /Off mod/ }).click();
    await expect(page).toHaveURL(`${baseURL}/mods/off`);
    await expect(list).toBeHidden();
    await expect(page.getByRole("heading", { name: "Off mod", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Write a mod" })).toHaveCount(0);
    const tab = page.getByRole("tab", { name: "Settings" });
    expect((await tab.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: "Mods", exact: true }).click();
    await expect(page).toHaveURL(`${baseURL}/mods`);
    await expect(list).toBeVisible();
  });
});

test.describe("in German", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("agentpier-language", "de"));
  });

  test("the empty page asks what AgentPier should do, with Mod schreiben", async ({
    page,
  }) => {
    await setup(page);
    await page.goto(`${baseURL}/mods`);
    const empty = page.getByRole("region", {
      name: "Was soll AgentPier für dich können?",
    });
    await expect(
      empty.getByRole("list", { name: "Ideen" }).getByRole("button"),
    ).toHaveText([
      "Erinnere mich um 17 Uhr an offene Reviews",
      "Keine „Session fertig“-Nachrichten nach 22 Uhr",
      "Eine Seite für meine schnellen Notizen",
    ]);
    // Only in the body while there are no mods.
    await expect(page.getByRole("button", { name: "Mod schreiben" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Dokumentation" })).toBeVisible();
  });
});

test("Approve and turn on keeps showing the request until enabling ends", async ({
  page,
}) => {
  const state = await setup(page, { mods: [pendingMod()] });
  let release;
  await page.route(/\/api\/mods\/echo\/enable$/, async (route) => {
    await new Promise((resolve) => (release = resolve));
    return route.fallback();
  });
  await page.goto(`${baseURL}/mods/echo`);
  await page.evaluate(() => {
    window.__closedSeen = false;
    new MutationObserver(() => {
      if (document.body.textContent.includes("This request is no longer open."))
        window.__closedSeen = true;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.getByRole("button", { name: "Review request" }).click();
  const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
  await dialog.getByRole("button", { name: "Approve and turn on" }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  // Approved, enabling still runs: the same request, busy and not closable.
  await expect(
    dialog.getByRole("button", { name: "Approve and turn on" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.__closedSeen)).toBe(false);
  expect(state.calls.map((call) => call.path)).toEqual([
    "/api/mods/echo/approve",
    "/api/mods/echo/enable",
  ]);
});

test("a long description stays one low paragraph below AgentPier's statements", async ({
  page,
}) => {
  const long = Array.from({ length: 25 }, (_, i) => `Line ${i} of the claim.\n\n`)
    .join("")
    .slice(0, 500);
  const pending = pendingMod();
  pending.pending.manifest = manifest({ description: long });
  await setup(page, { mods: [pending] });
  for (const size of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto(`${baseURL}/mods/echo`);
    await page.getByRole("button", { name: "Review request" }).click();
    const dialog = page.getByRole("dialog", { name: "Approve mod “Echo”?" });
    await expect(dialog.getByText(/^The server part of a mod runs/)).toBeInViewport();
    const claim = dialog.locator(".mods-approval-claim blockquote");
    expect(await claim.evaluate((node) => node.textContent.includes("\n"))).toBe(false);
    // The rest of it is reachable by scrolling the claim itself.
    expect(await claim.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(
      true,
    );
  }
});

test.describe("a pinned automatic choice", () => {
  test.use({ live: "manual" });

  test("a pushed waiting mod does not replace the shown mod or its draft", async ({
    page,
    liveStub,
  }) => {
    const state = await setup(page, { mods: threeMods().slice(0, 2) });
    await page.goto(`${baseURL}/mods`);
    await liveStub.pushRest("mods");
    const detail = page.locator(".mods-detail");
    await expect(detail.getByRole("heading", { name: "On mod" })).toBeVisible();
    await detail.getByRole("tab", { name: "Settings" }).click();
    const development = detail.getByRole("switch", { name: /Development mode/ });
    await development.click();
    state.mods.push(threeMods()[2]);
    await liveStub.pushRest("mods");
    await expect(page.getByRole("navigation", { name: "Mods" })).toContainText(
      "Asking mod",
    );
    await expect(detail.getByRole("heading", { name: "On mod" })).toBeVisible();
    await expect(development).toBeChecked();
    await expect(page).toHaveURL(`${baseURL}/mods`);
  });
});

test("approving the automatically shown mod keeps it shown, with a failed enable's error", async ({
  page,
}) => {
  await setup(page, { mods: [threeMods()[2], threeMods()[0]] });
  await page.route(/\/api\/mods\/asks\/enable$/, (route) =>
    route.fulfill({ status: 500, json: { error: "Port in use." } }),
  );
  await page.goto(`${baseURL}/mods`);
  const detail = page.locator(".mods-detail");
  await expect(detail.getByRole("heading", { name: "Asking mod" })).toBeVisible();
  await detail.getByRole("button", { name: "Review request" }).click();
  await page.getByRole("button", { name: "Approve and turn on" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(detail.getByRole("heading", { name: "Asking mod" })).toBeVisible();
  await expect(detail.getByRole("alert")).toContainText("Port in use.");
  await expect(page).toHaveURL(`${baseURL}/mods`);
});
