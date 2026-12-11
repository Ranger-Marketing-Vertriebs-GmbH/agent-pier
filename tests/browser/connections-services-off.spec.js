import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fixture } from "./providers-fixture.js";

// AGENTPIER-551: with agents off (a fresh installation) Connections still lists
// Services for agents, where the Brave and Deepgram keys go. The category shows one
// line that they come with agents and links to the existing way to switch agents on.
// What ⌘K finds for the providers' names: tests/unit/search-index.test.js and
// quick-open.test.js.

test.use({ locale: "en-GB" });

async function setup(page, { english = true } = {}) {
  await fixture(page);
  await page.addInitScript(
    (language) => localStorage.setItem("agentpier-language", language),
    english ? "en" : "de",
  );
}

const categories = (page) =>
  page.getByRole("navigation", { name: /Categories|Kategorien/ });

test("services stay listed while agents are off and lead to Enable agents", async ({
  page,
}) => {
  await setup(page);
  await page.goto(baseURL + "/connections");
  const link = categories(page).getByRole("link", { name: /^Services for agents/ });
  await expect(link).toContainText("Agents off");
  await link.click();
  await expect(page).toHaveURL(/\/connections\?section=services$/);
  const section = page.getByRole("region", { name: "Services for agents" });
  await expect(section).toContainText("Available once agents are switched on");
  await expect(section).toContainText(
    "Web search (Brave), speech recognition (Deepgram)",
  );
  // An entry address of a service falls back to the category while agents are off.
  await page.goto(baseURL + "/connections?section=services&item=speech");
  await expect(page).toHaveURL(/\/connections\?section=services$/);
  await section.getByRole("link", { name: /Enable agents/ }).click();
  await expect(page).toHaveURL(/\/agents/);
  await expect(page.getByRole("heading", { name: "Agents are off" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable agents" })).toBeVisible();
});

test("the line reads correctly in German", async ({ page }) => {
  await setup(page, { english: false });
  await page.goto(baseURL + "/connections?section=services");
  const section = page.getByRole("region", { name: "Dienste für Agenten" });
  await expect(section).toContainText("Verfügbar, sobald Agenten eingeschaltet sind");
  await expect(section.getByRole("link", { name: /Agenten aktivieren/ })).toBeVisible();
  await expect(
    categories(page).getByRole("link", { name: /^Dienste für Agenten/ }),
  ).toContainText("Agenten aus");
});

// Until the switch is known, a deep link to Services shows no "agents off" line: agents
// that turn out to be on would see it flash first.
test("the line waits until the agents switch is known", async ({ page }) => {
  await setup(page);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/assistant-feature", async (route) => {
    await held;
    await route.fulfill({ json: { enabled: false, error: null } });
  });
  await page.goto(baseURL + "/connections?section=services");
  await expect(categories(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByText("Available once agents are switched on")).toHaveCount(0);
  release();
  await expect(page.getByRole("region", { name: "Services for agents" })).toContainText(
    "Available once agents are switched on",
  );
});
