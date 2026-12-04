import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { docScreenshot, updateDocScreenshots } from "../helpers/doc-screenshots.js";
import { openNewSession } from "../helpers/navigation.js";
import { operationsFixture } from "./operations-fixture.js";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
});

// The workspace state lists REA and Craft Anything as installed utilities (the
// operations fixture spreads its `preferences` into GET /api/state).
async function launchFixture(page, utilities) {
  const state = await operationsFixture(page);
  state.preferences = { utilities };
  state.launches = [];
  await page.route("**/api/ssh-accesses", (route) =>
    route.fulfill({ json: { accesses: [] } }),
  );
  await page.route("**/api/sessions", (route) => {
    state.launches.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: "Launch rejected" } });
  });
  return state;
}
const dialog = (page) => page.getByRole("dialog");
async function openExtensions(page) {
  await page.goto(baseURL);
  await openNewSession(page);
  await dialog(page).locator(".launch-extensions > summary").click();
}
const start = (page) =>
  dialog(page).getByRole("button", { name: "Start session", exact: true }).click();
const installed = [
  { id: "rea", name: "REA", utility: true, installed: true },
  { id: "craft-anything", name: "Craft Anything", utility: true, installed: true },
];

test("REA and Craft Anything start off and are sent only when switched on", async ({
  page,
}) => {
  const state = await launchFixture(page, installed);
  await openExtensions(page);
  const tools = dialog(page).locator("[data-session-tools]");
  const rea = tools.getByRole("switch", { name: "REA", exact: true });
  const craft = tools.getByRole("switch", { name: "Craft Anything", exact: true });
  await expect(rea).not.toBeChecked();
  await expect(craft).not.toBeChecked();
  await expect(rea).toHaveAccessibleDescription(/Off for every new session/);
  await start(page);
  await expect(page.getByRole("alert")).toContainText("Launch rejected");
  expect("toolAccess" in state.launches[0]).toBe(false);
  await craft.check();
  await expect(dialog(page).locator(".launch-extensions > summary")).toContainText(
    "1 reverse-engineering tool",
  );
  if (updateDocScreenshots)
    await dialog(page)
      .locator(".launch-extensions")
      .screenshot({
        path: docScreenshot("docs/screenshots/launch-session-tools.png"),
        animations: "disabled",
      });
  await start(page);
  await expect.poll(() => state.launches.length).toBe(2);
  expect(state.launches[1].toolAccess).toEqual(["craft-anything"]);
});

test("a tool that is not installed offers no switch", async ({ page }) => {
  await launchFixture(page, [{ ...installed[0], installed: false }]);
  await openExtensions(page);
  await expect(dialog(page).getByText("SSH accesses").first()).toBeVisible();
  await expect(dialog(page).locator("[data-session-tools]")).toHaveCount(0);
});
