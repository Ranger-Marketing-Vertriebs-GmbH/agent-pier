import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { decoded, frame } from "../helpers/agent-browser-live-fixture.js";
import { addGrant } from "../helpers/grant-picker.js";
import { openNewSession } from "../helpers/navigation.js";
import { talkFixture } from "./session-agent-talk-fixture.js";
import { hubFixture } from "./projects-fixture.js";

// Browsers for coding sessions (docs/browsers.md) on stubbed routes: the Browsers page
// (GET/POST /api/browsers, PATCH, live topic `browsers` answered by the live stub from
// the GET route), a session's Browsers dialog (GET/PUT /api/sessions/:id/browsers,
// topic `session.browsers:<id>`) and a browser's live view
// (/api/browsers/<id>/stream). The sessions are talkFixture's: "Homelab deploy" in the
// project "Homelab". Set AGENTPIER_SCREENSHOT_DIR to keep screenshots.
const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `browsers-${name}.png`) });
}

const homelab = { id: "homelab", name: "Homelab", cwd: "/work/homelab" };
const host = { available: true, problem: null, installing: false };

/**
 * talkFixture plus the browser routes. `state.browsers` is the store,
 * `state.grants[sessionId]` a session's explicit browsers, `state.posts`,
 * `state.patches` and `state.puts` the writes.
 */
async function setup(
  page,
  { browsers = [], hostState = host, projects = [homelab] } = {},
) {
  const state = await talkFixture(page, { language: "en" });
  Object.assign(state, {
    browsers,
    host: hostState,
    grants: { deploy: [], bare: [] },
    posts: [],
    patches: [],
    puts: [],
    installs: 0,
  });
  const session = (id) => state.sessions.find((one) => one.id === id);
  const view = (browser) => ({
    held: false,
    holder: null,
    running: false,
    takeoverRequests: [],
    headless: false,
    allowPrivateNetwork: false,
    ...browser,
    sessions: state.sessions
      .filter((one) => one.status === "running")
      .flatMap((one) =>
        browser.projectIds.includes(homelab.id) && one.id === "deploy"
          ? [{ id: one.id, name: one.name, via: "project" }]
          : state.grants[one.id]?.includes(browser.id)
            ? [{ id: one.id, name: one.name, via: "session" }]
            : [],
      ),
  });
  const list = () => ({ browsers: state.browsers.map(view), host: state.host });
  await page.route(/\/api\/ssh-projects$/, (route) =>
    route.fulfill({ json: { projects } }),
  );
  await page.route(/\/api\/tools\/chromium\/install$/, (route) => {
    state.installs++;
    state.host = { ...state.host, installing: true };
    return route.fulfill({ json: { tool: "chromium", status: "running" } });
  });
  await page.route(/\/api\/browsers(\/[^/]+)?$/, (route) => {
    const request = route.request();
    const method = request.method();
    const id = new URL(request.url()).pathname.split("/")[3];
    if (method === "POST" && !id) {
      const body = request.postDataJSON();
      state.posts.push(body);
      const browser = {
        id: `b-00000000000${state.browsers.length + 1}`,
        projectIds: [],
        ...body,
      };
      state.browsers.push(browser);
      return route.fulfill({ status: 201, json: { browser: view(browser) } });
    }
    if (method === "PATCH") {
      const body = request.postDataJSON();
      state.patches.push({ id, body });
      const browser = state.browsers.find((one) => one.id === id);
      Object.assign(browser, body);
      return route.fulfill({ json: { browser: view(browser) } });
    }
    return route.fulfill({ json: list() });
  });
  await page.route(/\/api\/sessions\/[^/]+\/browsers$/, (route) => {
    const request = route.request();
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/")[3]);
    if (request.method() === "PUT") {
      state.puts.push({ id, body: request.postDataJSON() });
      state.grants[id] = request.postDataJSON().browserIds;
    }
    const inherited =
      id === "deploy"
        ? state.browsers
            .filter((browser) => browser.projectIds.includes(homelab.id))
            .map(({ id: browserId, name }) => ({
              id: browserId,
              name,
              projectId: homelab.id,
            }))
        : [];
    return route.fulfill({
      json: {
        browserIds: state.grants[id] ?? [],
        inherited,
        tools: state.tools[id],
        eligible: Boolean(session(id)),
      },
    });
  });
  return state;
}

/** The live view's stream of `id`: live with a picture, held by "Homelab deploy". */
async function stream(page, id) {
  const commands = [];
  await page.routeWebSocket(`**/api/browsers/${id}/stream*`, (ws) => {
    const state = (control) =>
      ws.send(
        JSON.stringify({
          type: "state",
          state: {
            status: "live",
            url: "https://shop.example/",
            title: "Shop",
            targetId: "t1",
            tabs: [{ targetId: "t1", title: "Shop", url: "https://shop.example/" }],
            control,
            busy: false,
            // The owner's control keeps a tab of its own: the view offers to follow.
            pinned: control.held === true,
            holder: control.held ? null : { sessionId: "deploy", name: "Homelab deploy" },
          },
        }),
      );
    ws.onMessage((message) => {
      const command = JSON.parse(message);
      commands.push(command);
      if (command.type === "take") state({ held: true, mine: true, warning: false });
      if (command.type === "handBack") state({ held: false, mine: false });
    });
    state({ held: false, mine: false });
    ws.send(frame());
  });
  return commands;
}

const dialog = (page) => page.getByRole("dialog");

test("a new browser gets a project, and the project's session sees it as Project managed", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page);
  await page.goto(`${baseURL}/browsers`);
  await liveStub.waitForSubscribe("browsers");
  await expect(page.getByRole("heading", { name: "Browsers", level: 1 })).toBeVisible();
  await expect(
    page.getByText("No browsers yet. Add one with New browser."),
  ).toBeVisible();
  await page.getByRole("button", { name: "New browser" }).click();
  const form = dialog(page);
  await expect(form.getByRole("heading", { name: "New browser" })).toBeVisible();
  await form.getByLabel("Name").fill("Shop testing");
  await expect(form.getByRole("switch", { name: "Headless" })).not.toBeChecked();
  await expect(
    form.getByRole("switch", { name: "Allow private networks" }),
  ).not.toBeChecked();
  await addGrant(form, "Add Project", "Homelab");
  await form.getByRole("button", { name: "Create browser" }).click();
  await expect(form).toHaveCount(0);
  expect(state.posts).toEqual([
    {
      name: "Shop testing",
      headless: false,
      allowPrivateNetwork: false,
      projectIds: [homelab.id],
    },
  ]);
  const id = state.browsers[0].id;
  await expect(page).toHaveURL(`${baseURL}/browsers/${id}`);
  const detail = page.locator(".browsers-detail");
  await expect(detail.getByRole("heading", { name: "Shop testing" })).toBeVisible();
  await expect(detail.getByText("Homelab", { exact: true })).toBeVisible();
  // The project's running session may use it, through the project.
  const used = detail.getByRole("group", { name: "Used by" });
  await expect(used.getByText("Homelab deploy")).toBeVisible();
  await expect(used.getByText("Project managed")).toBeVisible();
  await shoot(page, "page-desktop");

  // The session's Browsers dialog lists it as allowed, Project managed and fixed.
  await page.goto(`${baseURL}/sessions/deploy/chat`);
  await page.getByRole("button", { name: "Browsers", exact: true }).first().click();
  await liveStub.waitForSubscribe("session.browsers:deploy");
  const access = dialog(page);
  await expect(access.getByRole("heading", { name: "Browsers" })).toBeVisible();
  const shop = access.getByRole("checkbox", { name: "Shop testing" });
  await expect(shop).toBeChecked();
  await expect(shop).toBeDisabled();
  await expect(shop).toHaveAccessibleDescription(/Project managed/);
  await shoot(page, "session-dialog-desktop");
});

test("project choices name each folder once, an older entry only for the browser naming it", async ({
  page,
}) => {
  // The server's list: Homelab's current row and two older rows; one a browser names.
  const older = (id) => ({ ...homelab, id, duplicateOf: homelab.id });
  await setup(page, {
    projects: [homelab, older("homelab-old"), older("homelab-oldest")],
    browsers: [{ id: "b-000000000007", name: "Lab", projectIds: ["homelab-old"] }],
  });
  await page.goto(`${baseURL}/browsers/b-000000000007`);
  const detail = page.locator(".browsers-detail");
  await expect(detail.getByText("Homelab (older entry)", { exact: true })).toBeVisible();
  await page.goto(`${baseURL}/browsers`);
  await page.getByRole("button", { name: "New browser" }).click();
  const form = dialog(page);
  const field = form.getByRole("combobox", { name: "Add Project", exact: true });
  await field.click();
  await expect(form.getByRole("option")).toHaveText(["Homelab/work/homelab"]);
});

test("the session dialog saves the session's own browsers", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page, {
    browsers: [{ id: "b-000000000009", name: "Docs", projectIds: [] }],
  });
  await page.goto(`${baseURL}/sessions/deploy/chat`);
  await page.getByRole("button", { name: "Browsers", exact: true }).first().click();
  await liveStub.waitForSubscribe("session.browsers:deploy");
  const access = dialog(page);
  await access.getByRole("checkbox", { name: "Docs" }).check();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(access.getByText(/^Saved\./)).toBeVisible();
  expect(state.puts).toEqual([
    { id: "deploy", body: { browserIds: ["b-000000000009"] } },
  ]);
});

test("the live view names the session using the browser and takes it over", async ({
  page,
}) => {
  const id = "b-000000000007";
  await setup(page, {
    browsers: [{ id, name: "Shop testing", projectIds: [homelab.id], running: true }],
  });
  const commands = await stream(page, id);
  await page.goto(`${baseURL}/browsers/${id}/live`);
  await expect(
    page.getByRole("heading", { name: "Shop testing", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("Used by “Homelab deploy”")).toBeVisible();
  await decoded(
    page.getByRole("img", { name: "Live view of the browser “Shop testing”" }),
  );
  const take = page.getByRole("button", { name: "Take over browser" });
  await expect(take).toBeVisible();
  await shoot(page, "live-desktop");
  await take.click();
  await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Follow the session" })).toBeVisible();
  expect(commands.map((command) => command.type)).toContain("take");
  // Back leads to the browser.
  await page.getByRole("button", { name: "Shop testing", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/browsers/${id}`);
});

test("a session's take-over link opens the live view taking control", async ({
  page,
}) => {
  const id = "b-000000000007";
  await setup(page, { browsers: [{ id, name: "Shop testing", projectIds: [] }] });
  const commands = await stream(page, id);
  await page.goto(`${baseURL}/browsers/${id}/live?take=1`);
  await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
  expect(commands[0]?.type).toBe("take");
  // The address drops ?take=1, so a reload only watches.
  await expect(page).toHaveURL(`${baseURL}/browsers/${id}/live`);
});

test("without a browser app the page offers Install browser", async ({ page }) => {
  const state = await setup(page, {
    hostState: {
      available: false,
      problem: { code: "BROWSER_NO_APP" },
      installing: false,
    },
  });
  await page.goto(`${baseURL}/browsers`);
  await expect(
    page.getByText(/AgentPier has no browser app of its own on this computer/),
  ).toBeVisible();
  await page.getByRole("button", { name: /Install browser/ }).click();
  await expect.poll(() => state.installs).toBe(1);
});

test("the new-session dialog sends the chosen browsers as browserAccess", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page, {
    browsers: [
      { id: "b-000000000008", name: "Docs", projectIds: [] },
      { id: "b-000000000009", name: "Shop testing", projectIds: [] },
    ],
  });
  await page.goto(baseURL);
  await openNewSession(page);
  await dialog(page).getByLabel("Working directory").fill("/work/homelab");
  await dialog(page).locator(".launch-extensions > summary").click();
  await liveStub.waitForSubscribe("browsers");
  const browsers = dialog(page).locator("[data-launch-browsers]");
  await expect(browsers.getByRole("heading", { name: "Browsers" })).toBeVisible();
  await addGrant(browsers, "Add Browser", "Docs");
  await expect(dialog(page).getByText(/· 1 browser\b/)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Start session", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Launch rejected");
  expect(state.launches.at(-1).browserAccess).toEqual({ browserIds: ["b-000000000008"] });
});

test("a session's take-over request in its chat is a Take over browser button", async ({
  page,
}) => {
  const id = "b-000000000007";
  await setup(page, { browsers: [{ id, name: "Shop testing", projectIds: [] }] });
  const link = `[Take over the browser](agentpier:browser-takeover/${id})`;
  await page.route(/\/api\/sessions\/deploy\/chat$/, (route) =>
    route.fulfill({
      json: {
        availability: "ready",
        tasks: [],
        messages: [
          { id: "ask", role: "user", text: `Sign in for me. ${link}` },
          { id: "answer", role: "assistant", text: `The shop wants a code.\n\n${link}` },
        ],
      },
    }),
  );
  const commands = await stream(page, id);
  await page.goto(`${baseURL}/sessions/deploy/chat`);
  await expect(page.getByText("The shop wants a code.")).toBeVisible();
  // Only the session's own message turns it into a button.
  const button = page
    .locator(".message-content")
    .getByRole("link", { name: "Take over browser" });
  await expect(button).toHaveCount(1);
  await expect(button).toHaveAttribute(
    "href",
    `/browsers/${id}/live?take=1&returnTo=%2Fsessions%2Fdeploy%2Fchat`,
  );
  await button.click();
  await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
  expect(commands[0]?.type).toBe("take");
  // The address drops the request and keeps the chat it came from.
  await expect(page).toHaveURL(
    `${baseURL}/browsers/${id}/live?returnTo=%2Fsessions%2Fdeploy%2Fchat`,
  );
  // The back arrow returns to the session's chat.
  await page.getByRole("button", { name: "Back to Homelab deploy", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/sessions/deploy/chat`);
});

test("the session dialog opens each browser's live view and returns to the session", async ({
  page,
  liveStub,
}) => {
  const asked = "b-000000000008";
  const state = await setup(page, {
    browsers: [
      { id: "b-000000000007", name: "Shop testing", projectIds: [homelab.id] },
      {
        id: asked,
        name: "Bank",
        projectIds: [],
        running: true,
        takeoverRequests: [{ sessionId: "deploy", name: "Homelab deploy" }],
      },
      { id: "b-000000000009", name: "Docs", projectIds: [] },
    ],
  });
  state.grants.deploy = [asked];
  const commands = await stream(page, asked);
  await page.goto(`${baseURL}/sessions/deploy/chat`);
  await liveStub.waitForSubscribe("session.browsers:deploy");
  // Two browsers: the header has no direct live view, the dialog is the place.
  await expect(page.getByRole("button", { name: "Open browser live view" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Browsers", exact: true }).first().click();
  const live = dialog(page).getByRole("group", { name: "Live view" });
  // The session's own and its project's browsers, not the one it may not use.
  await expect(live.getByRole("link")).toHaveCount(2);
  await expect(live.getByRole("link", { name: /Docs/ })).toHaveCount(0);
  const shop = live.getByRole("link", { name: /Shop testing/ });
  await expect(shop).toContainText("Stopped");
  await expect(shop).toContainText("Open live view");
  await expect(shop).toHaveAttribute(
    "href",
    "/browsers/b-000000000007/live?returnTo=%2Fsessions%2Fdeploy%2Fchat",
  );
  // The browser this session asks to take over opens taking control.
  const bank = live.getByRole("link", { name: /Bank/ });
  await expect(bank).toContainText("Take over browser");
  await shoot(page, "session-dialog-live");
  await bank.click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
  expect(commands[0]?.type).toBe("take");
  await page.getByRole("button", { name: "Back to Homelab deploy", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/sessions/deploy/chat`);
});

test("a session with one browser opens its live view from the header", async ({
  page,
  liveStub,
}) => {
  const id = "b-000000000007";
  await setup(page, {
    browsers: [
      { id, name: "Shop testing", projectIds: [homelab.id], running: true },
      { id: "b-000000000009", name: "Docs", projectIds: [] },
    ],
  });
  await stream(page, id);
  await page.goto(`${baseURL}/sessions/deploy/chat`);
  await liveStub.waitForSubscribe("session.browsers:deploy");
  await page.getByRole("button", { name: "Open browser live view" }).first().click();
  await expect(page).toHaveURL(
    `${baseURL}/browsers/${id}/live?returnTo=%2Fsessions%2Fdeploy%2Fchat`,
  );
  await expect(page.getByRole("button", { name: "Take over browser" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Homelab deploy", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/sessions/deploy/chat`);
});

test("a project lists its browsers and assigns one", async ({ page, liveStub }) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  const browsers = [
    { id: "b-000000000001", name: "Shop testing", projectIds: ["m1"] },
    { id: "b-000000000002", name: "Docs", projectIds: [] },
  ];
  const patches = [];
  const view = (browser) => ({
    headless: false,
    allowPrivateNetwork: false,
    running: false,
    holder: null,
    held: false,
    sessions: [],
    takeoverRequests: [],
    ...browser,
  });
  await hubFixture(page, {
    intercept: (route, url, method) => {
      if (url.pathname === "/api/browsers")
        return route
          .fulfill({ json: { browsers: browsers.map(view), host } })
          .then(() => true);
      const patch = url.pathname.match(/^\/api\/browsers\/([^/]+)$/);
      if (patch && method === "PATCH") {
        const body = route.request().postDataJSON();
        patches.push({ id: patch[1], body });
        Object.assign(
          browsers.find((one) => one.id === patch[1]),
          body,
        );
        return route
          .fulfill({
            json: { browser: view(browsers.find((one) => one.id === patch[1])) },
          })
          .then(() => true);
      }
      return false;
    },
  });
  await page.goto(`${baseURL}/projects/m1`);
  await liveStub.waitForSubscribe("browsers");
  const section = page.locator(".project-browsers");
  await expect(section.getByRole("heading", { name: "Browsers" })).toBeVisible();
  await expect(section.getByRole("link", { name: /Shop testing/ })).toHaveAttribute(
    "href",
    "/browsers/b-000000000001",
  );
  await section.getByRole("button", { name: "Assign browser" }).click();
  await dialog(page).getByRole("checkbox", { name: "Docs" }).check();
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(patches).toEqual([{ id: "b-000000000002", body: { projectIds: ["m1"] } }]);
  await expect(section.getByRole("link", { name: /Docs/ })).toBeVisible();
  await section
    .getByRole("button", { name: "Remove “Shop testing” from this project" })
    .click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual({ id: "b-000000000001", body: { projectIds: [] } });
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  const id = "b-000000000007";
  const noOverflow = async (page) =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);

  test("the list, a browser, the session dialog and the live view fit", async ({
    page,
    liveStub,
  }) => {
    await setup(page, {
      browsers: [
        { id, name: "Shop testing", projectIds: [homelab.id], running: true },
        { id: "b-000000000008", name: "Docs", projectIds: [] },
      ],
    });
    await stream(page, id);
    await page.goto(`${baseURL}/browsers`);
    await liveStub.waitForSubscribe("browsers");
    await expect(page.getByRole("button", { name: /Shop testing/ })).toBeVisible();
    await noOverflow(page);
    await shoot(page, "list-phone");
    await page.getByRole("button", { name: /Shop testing/ }).click();
    await expect(page.getByRole("heading", { name: "Shop testing" })).toBeVisible();
    await noOverflow(page);
    await shoot(page, "page-phone");
    await page.goto(`${baseURL}/browsers/${id}/live`);
    await expect(page.getByRole("button", { name: "Take over browser" })).toBeVisible();
    await noOverflow(page);
    await shoot(page, "live-phone");
    await page.goto(`${baseURL}/sessions/deploy/chat`);
    await page.getByRole("button", { name: "More actions" }).first().click();
    // Its one browser's live view is an entry of the menu too.
    await expect(
      page.getByRole("menuitem", { name: "Open browser live view" }),
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "Browsers", exact: true }).click();
    await expect(
      dialog(page).getByRole("checkbox", { name: "Shop testing" }),
    ).toBeChecked();
    await noOverflow(page);
    await shoot(page, "session-dialog-phone");
  });
});
