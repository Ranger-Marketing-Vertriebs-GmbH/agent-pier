import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { heldRendering } from "../helpers/held-rendering.js";
import { secretsFixture } from "./secrets-fixture.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
});

const list = (page) => page.getByRole("navigation", { name: "Secrets" });
const item = (page, name) =>
  list(page).getByRole("button", { name: new RegExp(`^${name}\\b`) });
const writes = (state) => state.calls.filter((call) => call.method !== "GET");

test("the old secrets address opens the secrets list in Zugänge", async ({ page }) => {
  await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await expect(page).toHaveURL(/\/connections\?section=secrets$/);
  await expect(page.getByRole("heading", { name: "Secrets", exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "Agents and sessions that receive a secret can read its value. Use tokens with the fewest rights the task needs.",
    ),
  ).toBeVisible();
  await expect(item(page, "GITHUB_TOKEN")).toContainText("Read-only token");
  await expect(item(page, "GITHUB_TOKEN")).toContainText("Global");
  await expect(item(page, "DATABASE_URL")).toContainText("Agent app");
});

test("a new secret is created, listed and shows its value only as saved", async ({
  page,
}) => {
  const state = await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await page.getByRole("button", { name: "New secret", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("ZABBIX_TOKEN");
  await page.getByLabel("Description", { exact: true }).fill("Zabbix API");
  await expect(page.getByLabel("Project", { exact: true })).toHaveValue("");
  await expect(
    page.getByLabel("Project", { exact: true }).getByRole("option"),
  ).toHaveText(["Global", "Agent app", "Docs"]);
  await page.getByLabel("Value", { exact: true }).fill("zbx-s3cr3t");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(item(page, "ZABBIX_TOKEN")).toContainText("Zabbix API");
  expect(writes(state)).toEqual([
    {
      path: "/api/secrets",
      method: "POST",
      body: {
        name: "ZABBIX_TOKEN",
        description: "Zabbix API",
        projectId: null,
        value: "zbx-s3cr3t",
      },
    },
  ]);
  await expect(page.getByText("Value saved", { exact: true })).toBeVisible();
  // The form remounts for the created secret; its heading keeps the focus.
  await expect(
    page.getByRole("heading", { name: "ZABBIX_TOKEN", exact: true }),
  ).toBeFocused();
  await expect(page.getByLabel("Value", { exact: true })).toHaveCount(0);
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  await expect(page.getByText("zbx-s3cr3t")).toHaveCount(0);
});

test("the project picker names each folder once, an older entry only while a secret names it", async ({
  page,
}) => {
  const state = await secretsFixture(page);
  // Rows of one folder the server keeps: its current row and an older row a secret
  // still names; an older row nothing names may still reach an old client.
  const lab = { name: "electronic-lab", cwd: "/work/electronic-lab", kind: "git" };
  state.projects.push(
    { id: "lab-current", ...lab },
    { id: "lab-older", ...lab, duplicateOf: "lab-current" },
    { id: "lab-oldest", ...lab, kind: "directory", duplicateOf: "lab-current" },
  );
  state.secrets.push({
    id: "secret-lab",
    name: "LAB_TOKEN",
    description: "",
    projectId: "lab-older",
    updatedAt: 1761382800000,
    hasValue: true,
  });
  await page.goto(baseURL + "/settings/secrets");
  await expect(item(page, "LAB_TOKEN")).toContainText("electronic-lab (older entry)");
  await page.getByRole("button", { name: "New secret", exact: true }).click();
  await expect(
    page.getByLabel("Project", { exact: true }).getByRole("option"),
  ).toHaveText([
    "Global",
    "Agent app",
    "Docs",
    "electronic-lab",
    "electronic-lab (older entry)",
  ]);
});

test("saving keeps the value unless it is replaced", async ({ page }) => {
  const state = await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await item(page, "DATABASE_URL").click();
  await expect(page.getByLabel("Project", { exact: true })).toHaveValue("project-app");
  await page.getByLabel("Description", { exact: true }).fill("Staging database");
  await page.getByLabel("Project", { exact: true }).selectOption("");
  // A save from the keyboard keeps the focus on Save.
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(item(page, "DATABASE_URL")).toContainText("Global");
  await expect(save).toBeFocused();
  expect(writes(state)).toEqual([
    {
      path: "/api/secrets/secret-db",
      method: "PATCH",
      body: { name: "DATABASE_URL", description: "Staging database", projectId: null },
    },
  ]);
  const replace = page.getByRole("button", { name: "Replace value", exact: true });
  await replace.click();
  const value = page.getByLabel("Value", { exact: true });
  await expect(value).toBeFocused();
  await value.fill("typed by mistake");
  await page.getByRole("button", { name: "Keep saved value", exact: true }).click();
  await expect(page.getByText("Value saved", { exact: true })).toBeVisible();
  await expect(replace).toBeFocused();
  await replace.click();
  await expect(value).toBeFocused();
  await expect(value).toHaveValue("");
  await expect(value).toHaveAttribute("autocomplete", "new-password");
  await expect(value).toHaveAttribute("data-1p-ignore", "true");
  await expect(value).toHaveAttribute("data-lpignore", "true");
  await expect(value).toHaveAttribute("type", "password");
  await value.fill("postgres://new");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Value saved", { exact: true })).toBeVisible();
  expect(writes(state).at(-1)).toEqual({
    path: "/api/secrets/secret-db",
    method: "PATCH",
    body: {
      name: "DATABASE_URL",
      description: "Staging database",
      projectId: null,
      value: "postgres://new",
    },
  });
});

test("an invalid or taken name shows the translated error", async ({ page }) => {
  await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await page.getByRole("button", { name: "New secret", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("zabbix-token");
  await page.getByLabel("Value", { exact: true }).fill("zbx");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Invalid secret name. Use capital letters, digits and underscores, starting with a letter or underscore, at most 64 characters.",
  );
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("zabbix-token");
  await page.getByLabel("Name", { exact: true }).fill("GITHUB_TOKEN");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "A secret with this name already exists.",
  );
});

test("delete asks for confirmation and sends DELETE", async ({ page }) => {
  const state = await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await item(page, "GITHUB_TOKEN").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete secret 'GITHUB_TOKEN'?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes(state)).toEqual([]);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(item(page, "GITHUB_TOKEN")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "New secret", exact: true }),
  ).toBeFocused();
  expect(writes(state)).toEqual([
    { path: "/api/secrets/secret-github", method: "DELETE", body: null },
  ]);
});

// The deletion is answered outside a user event, so React renders the closed
// confirmation in a later task. The add button was focused in an animation frame,
// which on a busy page came first: the confirmation was still open, the page behind
// it inert, and the focus ended on the body.
test("the add button takes the focus after a deletion that renders late", async ({
  page,
}) => {
  const rendering = await heldRendering(page);
  await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await item(page, "GITHUB_TOKEN").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete secret 'GITHUB_TOKEN'?" });
  await expect(dialog).toBeVisible();
  const deleted = page.waitForResponse(
    (response) => response.request().method() === "DELETE",
  );
  await rendering.hold();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await (await deleted).finished();
  // Two animation frames pass while the page still shows the confirmation.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await rendering.release();
  await expect(item(page, "GITHUB_TOKEN")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "New secret", exact: true }),
  ).toBeFocused();
});

test("a narrow viewport opens a secret as its own view and closes it", async ({
  page,
}) => {
  await secretsFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseURL + "/settings/secrets");
  await item(page, "GITHUB_TOKEN").click();
  await expect(list(page)).toBeHidden();
  await expect(page.getByText("Value saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "All secrets", exact: true }).click();
  await expect(item(page, "GITHUB_TOKEN")).toBeVisible();
  await expect(page.getByText("Value saved", { exact: true })).toBeHidden();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
});

test("unsaved edits ask before switching secrets", async ({ page }) => {
  const state = await secretsFixture(page);
  await page.goto(baseURL + "/settings/secrets");
  await item(page, "GITHUB_TOKEN").click();
  await page.getByLabel("Description", { exact: true }).fill("Changed");
  await item(page, "DATABASE_URL").click();
  const sheet = page.getByRole("dialog", { name: "Save changes?" });
  await expect(sheet).toContainText("1 change in GITHUB_TOKEN is not saved yet.");
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Changed");
  await item(page, "DATABASE_URL").click();
  await sheet.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "DATABASE_URL", exact: true }),
  ).toBeVisible();
  await item(page, "GITHUB_TOKEN").click();
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue(
    "Read-only token",
  );
  await page.getByLabel("Description", { exact: true }).fill("Saved on switch");
  await page.getByRole("button", { name: "New secret", exact: true }).click();
  await sheet.getByRole("button", { name: "Save and switch", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "New secret", exact: true }),
  ).toBeVisible();
  expect(writes(state)).toEqual([
    {
      path: "/api/secrets/secret-github",
      method: "PATCH",
      body: { name: "GITHUB_TOKEN", description: "Saved on switch", projectId: null },
    },
  ]);
});
