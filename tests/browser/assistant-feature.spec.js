import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fixture } from "./providers-fixture.js";
import { openMenu } from "../helpers/navigation.js";
import { isLiveStubRequest } from "../helpers/live-stub.js";

const assistant = (id, extra = {}) => ({
  id,
  name: id,
  instructions: "",
  model: { connectionId: "router", modelId: "openai/gpt-4.1-mini" },
  revision: 1,
  effectiveRevision: 1,
  ...extra,
});

async function featureFixture(
  page,
  {
    enabled = false,
    error = null,
    assistants = [],
    failChecks = 0,
    delay = 0,
    failPut = false,
  } = {},
) {
  await fixture(page);
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  const feature = { enabled, error };
  const requests = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/assistant/.test(path) && !isLiveStubRequest(request))
      requests.push(`${request.method()} ${path}`);
  });
  await page.route(/\/api\/assistant/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/assistant-feature") {
      if (request.method() === "GET" && failChecks > 0) {
        failChecks -= 1;
        return route.fulfill({ status: 500, json: {} });
      }
      if (request.method() === "GET" && delay)
        await new Promise((r) => setTimeout(r, delay));
      if (request.method() === "PUT" && failPut)
        return route.fulfill({ status: 409, json: { code: "ASSISTANT_RUNTIME_BUSY" } });
      if (request.method() === "PUT") feature.enabled = request.postDataJSON().enabled;
      return route.fulfill({ json: { ...feature } });
    }
    if (!feature.enabled)
      return route.fulfill({ status: 404, json: { code: "ASSISTANTS_DISABLED" } });
    if (path === "/api/assistants")
      return route.fulfill({
        json: {
          assistants,
          conversations: [],
          models: [],
          policies: {},
          teamSettings: { revision: 0, hostMaxConcurrent: 8 },
        },
      });
    if (path === "/api/assistant-runtime/enable" && request.method() === "POST") {
      feature.serviceStarts = (feature.serviceStarts || 0) + 1;
      return route.fulfill({ status: 202, json: { availability: "starting" } });
    }
    if (path === "/api/assistant-runtime")
      return route.fulfill({
        json: { availability: "ready", sync: "current", version: "2026.10.3" },
      });
    return route.fallback();
  });
  return { requests, feature };
}

const agentsNav = (page) =>
  page.locator("#sidebar-menu").getByRole("button", { name: "Agents", exact: true });
// "Agents" stays in the menu while agents are off and then says so (AC-NAV-4).
const agentsOff = (page) => agentsNav(page).locator(".sidebar-menu-hint");
const hasAssistantCss = (page) =>
  page.evaluate(() =>
    [...document.styleSheets].some((sheet) => {
      try {
        return [...sheet.cssRules].some((rule) =>
          rule.cssText.includes(".assistant-message"),
        );
      } catch {
        return false;
      }
    }),
  );
const saveSettings = (page) =>
  page.getByRole("button", { name: "Save settings", exact: true }).click();

test("disabled agents make one request and render no assistant UI", async ({ page }) => {
  const { requests } = await featureFixture(page);
  await page.goto(baseURL + "/");
  await expect(page.getByRole("navigation", { name: /main|navigation/i })).toBeVisible();
  await page.waitForTimeout(500);
  expect(requests).toEqual(["GET /api/assistant-feature"]);
  await openMenu(page);
  await expect(agentsOff(page)).toHaveText("off");
  await expect(page.getByRole("button", { name: "Agent chats" })).toHaveCount(0);
  expect(await hasAssistantCss(page)).toBe(false);
  await page.goto(baseURL + "/settings/assistants");
  await expect(page.getByRole("switch", { name: "Enable agents" })).toBeVisible();
  expect(await hasAssistantCss(page)).toBe(false);
  await page.goto(baseURL + "/accounts");
  await expect(
    page.getByRole("heading", { name: "Connections", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText(/speech recognition/i)).toHaveCount(0);
  await expect(page.getByText("Agent model connections")).toHaveCount(0);
  expect(await hasAssistantCss(page)).toBe(false);
  // The speech settings are a core route: dictation uses them without agents (AGENTPIER-554).
  expect(
    requests.every((r) =>
      ["GET /api/assistant-feature", "GET /api/assistant-speech"].includes(r),
    ),
  ).toBe(true);
});

test("settings switch enables agents and shows navigation after artifacts", async ({
  page,
}) => {
  const { feature } = await featureFixture(page, { assistants: [assistant("home")] });
  await page.goto(baseURL + "/settings/assistants");
  const toggle = page.getByRole("switch", { name: "Enable agents" });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await saveSettings(page);
  await expect(toggle).toBeChecked();
  await expect.poll(() => feature.enabled).toBe(true);
  const menu = await openMenu(page);
  const labels = await menu
    .locator(".nav-item .sidebar-menu-entry")
    .evaluateAll((items) => items.map((item) => item.textContent.trim()));
  expect(labels.indexOf("Agents")).toBeGreaterThan(labels.indexOf("Artifacts"));
  await expect(page.getByRole("button", { name: "Agent chats" })).toBeVisible();
});

test("without agents the group appears once the list loaded, with its +", async ({
  page,
}) => {
  await featureFixture(page, { enabled: true });
  // Hold the first agent list: until it arrives, neither the group nor the hub's
  // first-agent start shows, so nothing flashes "no agents" for a moment.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/assistants", async (route) => {
    await held;
    return route.fallback();
  });
  await page.goto(baseURL + "/agents");
  await expect(page.locator(".sessions-group")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Agents", level: 1 })).toBeVisible();
  const group = page.getByRole("button", { name: "Agent chats" });
  await expect(group).toHaveCount(0);
  await expect(page.locator(".agents-hub-start")).toHaveCount(0);
  release();
  await expect(group).toBeVisible();
  await expect(group).toContainText("0");
  const section = page.locator(".assistant-chats-group");
  await expect(section).toContainText("Create your first agent to start a conversation.");
  await expect(page.locator(".agents-hub-start").first()).toBeVisible();
  await openMenu(page);
  await expect(agentsNav(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await section.getByRole("link", { name: "New agent", exact: true }).click();
  await expect(page).toHaveURL(/\/agents\?new=1$/);
});

test("team members are collapsed under their parent", async ({ page }) => {
  await featureFixture(page, {
    enabled: true,
    assistants: [
      assistant("lead"),
      assistant("scout", {
        teamMemberId: "m1",
        parentAssistantId: "lead",
        lifetime: "task",
        teamId: "t1",
      }),
    ],
  });
  await page.goto(baseURL + "/");
  await expect(page.getByRole("button", { name: /^lead, / })).toBeVisible();
  await expect(page.getByRole("button", { name: /^scout, / })).toHaveCount(0);
  await page.getByRole("button", { name: /Show team members/ }).click();
  await expect(page.getByRole("button", { name: /^scout, / })).toBeVisible();
});

test("enabled agents with a storage error show a translated diagnostic", async ({
  page,
}) => {
  await featureFixture(page, { enabled: true, error: "ASSISTANT_STORAGE_UNSAFE" });
  await page.goto(baseURL + "/settings/assistants");
  await expect(page.getByRole("alert")).toContainText(/owned by AgentPier/);
  await expect(page.getByRole("alert")).not.toContainText("ASSISTANT_STORAGE_UNSAFE");
});

test("a failed first check shows a diagnostic and recovers without a reload", async ({
  page,
}) => {
  await featureFixture(page, {
    enabled: true,
    failChecks: 2,
    assistants: [assistant("home")],
  });
  await page.goto(baseURL + "/settings/assistants");
  await expect(page.getByRole("alert")).toContainText("Could not check");
  await expect(page.getByRole("switch", { name: "Enable agents" })).toBeChecked({
    timeout: 12000,
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await openMenu(page);
  await expect(agentsNav(page)).toBeVisible();
});

test("the workspace renders without waiting for a slow feature check", async ({
  page,
}) => {
  await featureFixture(page, { enabled: true, delay: 3000 });
  await page.goto(baseURL + "/");
  await openMenu(page);
  await expect(
    page.locator("#sidebar-menu").getByRole("button", { name: "Overview" }),
  ).toBeVisible({
    timeout: 1500,
  });
  // Unknown while the check runs: the entry shows, but never as off.
  await expect(agentsNav(page)).toBeVisible();
  await expect(agentsOff(page)).toHaveCount(0);
  await page.waitForTimeout(3500);
  await expect(agentsOff(page)).toHaveCount(0);
});

test("toggling agents keeps local application state", async ({ page }) => {
  await featureFixture(page);
  await page.goto(baseURL + "/settings/assistants");
  await page.getByRole("button", { name: "Collapse navigation" }).click();
  await expect(page.locator(".app.sidebar-collapsed")).toHaveCount(1);
  await page.getByRole("switch", { name: "Enable agents" }).click();
  await saveSettings(page);
  await expect(page.getByRole("switch", { name: "Enable agents" })).toBeChecked();
  await expect(page.locator(".app.sidebar-collapsed")).toHaveCount(1);
  await page.getByRole("button", { name: "Expand navigation" }).first().click();
  await openMenu(page);
  await expect(agentsNav(page)).toBeVisible();
});

test("switching agents off removes navigation and ends the agent list subscription", async ({
  page,
  liveStub,
}) => {
  await featureFixture(page, { enabled: true, assistants: [assistant("home")] });
  // The switch moved from Settings › General to Agenten › Laufzeit; a link row stays.
  await page.goto(baseURL + "/settings");
  await expect(page.getByRole("switch", { name: "Enable agents" })).toHaveCount(0);
  await page.getByRole("link", { name: /^Agents.*On/ }).click();
  await expect(page).toHaveURL(/\/agents\?tab=runtime$/);
  await expect(page.getByRole("button", { name: "Agent chats" })).toBeVisible();
  await expect.poll(() => liveStub.subscriptions()).toContain("agent.list");
  await page.getByRole("switch", { name: "Enable agents" }).click();
  await saveSettings(page);
  await openMenu(page);
  await expect(agentsOff(page)).toHaveText("off");
  await expect(page.getByRole("button", { name: "Agent chats" })).toHaveCount(0);
  await expect.poll(() => liveStub.subscriptions()).not.toContain("agent.list");
});

test("a rejected switch change reports the problem and stays off", async ({ page }) => {
  await featureFixture(page, { failPut: true });
  await page.goto(baseURL + "/settings/assistants");
  const toggle = page.getByRole("switch", { name: "Enable agents" });
  await toggle.click();
  await saveSettings(page);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(toggle).not.toBeChecked();
  await openMenu(page);
  await expect(agentsOff(page)).toHaveText("off");
});

test("agents off: every hub tab offers Enable agents, Runtime keeps the switch", async ({
  page,
}) => {
  const { requests, feature } = await featureFixture(page, {
    assistants: [assistant("home")],
  });
  await page.goto(baseURL + "/agents?tab=teams");
  await expect(page.getByRole("heading", { name: "Agents are off" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Runtime" })).toBeVisible();
  expect(requests.every((r) => r === "GET /api/assistant-feature")).toBe(true);
  expect(await hasAssistantCss(page)).toBe(false);
  await page.getByRole("tab", { name: "Runtime" }).click();
  await expect(page).toHaveURL(/\/agents\?tab=runtime$/);
  await expect(page.getByRole("switch", { name: "Enable agents" })).not.toBeChecked();
  await page.getByRole("tab", { name: "All agents" }).click();
  await page.getByRole("button", { name: "Enable agents" }).click();
  await expect.poll(() => feature.enabled).toBe(true);
  // Switching agents on starts the agent service too, without a second click.
  await expect.poll(() => feature.serviceStarts).toBe(1);
  await expect(page.getByRole("heading", { name: "Agent groups" })).toBeVisible();
});
