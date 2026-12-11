import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fixture } from "./providers-fixture.js";

// AGENTPIER-551: with agents off (a fresh installation) Connections still lists
// Services for agents, where the Brave and Deepgram keys go. AGENTPIER-554: speech
// recognition stays usable there, since dictation in coding sessions uses it; one line
// says the other services come with agents and links to the way to switch them on.
// What ⌘K finds for the providers' names: tests/unit/search-index.test.js and
// quick-open.test.js.

test.use({ locale: "en-GB" });

async function setup(page, { english = true } = {}) {
  const controls = await fixture(page);
  await page.addInitScript(
    (language) => localStorage.setItem("agentpier-language", language),
    english ? "en" : "de",
  );
  // The speech settings answer as the server does, with or without agents.
  const speech = { revision: 0, model: "nova-3", language: "auto", hasSecret: false };
  const saves = [];
  await page.route("**/api/assistant-speech", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      saves.push(body);
      speech.revision++;
      if (body.apiKey) speech.hasSecret = true;
      if (body.removeApiKey) speech.hasSecret = false;
    }
    await route.fulfill({ json: speech });
  });
  return { controls, saves };
}

const categories = (page) =>
  page.getByRole("navigation", { name: /Categories|Kategorien/ });

test("speech recognition stays usable while agents are off; the rest leads to Enable agents", async ({
  page,
}) => {
  const { controls, saves } = await setup(page);
  await page.goto(baseURL + "/connections");
  const link = categories(page).getByRole("link", { name: /^Services for agents/ });
  await expect(link).toContainText("1");
  await expect(link).not.toContainText("Agents off");
  await link.click();
  await expect(page).toHaveURL(/\/connections\?section=services$/);
  const section = page.getByRole("region", { name: "Services for agents" });
  await expect(section.getByRole("link", { name: /^Speech recognition/ })).toContainText(
    "No key configured",
  );
  await expect(section).not.toContainText("Web search ·");
  await expect(section).toContainText("Available once agents are switched on");
  await expect(section).toContainText(
    "Speech recognition above also serves dictation in coding sessions and works without agents.",
  );
  // The speech entry opens and stores, then removes, the key.
  await section.getByRole("link", { name: /^Speech recognition/ }).click();
  await expect(page).toHaveURL(/\/connections\?section=services&item=speech$/);
  await expect(page.getByText("Works without agents.", { exact: false })).toBeVisible();
  await page.getByLabel("Deepgram API key").fill("synthetic-deepgram");
  await page.getByRole("button", { name: "Save speech settings" }).first().click();
  await expect(page.getByText("Key saved").first()).toBeVisible();
  expect(saves[0]).toMatchObject({ revision: 0, apiKey: "synthetic-deepgram" });
  await page.getByRole("button", { name: "Remove speech key" }).click();
  await expect(page.getByText("No key configured").first()).toBeVisible();
  expect(saves[1]).toMatchObject({ revision: 1, removeApiKey: true });
  // Talk mode's voice belongs to agents: neither asked nor shown.
  await expect(page.getByText(/voice that reads/i)).toHaveCount(0);
  // An entry address of another service falls back to the category.
  await page.goto(baseURL + "/connections?section=services&item=web-search");
  await expect(page).toHaveURL(/\/connections\?section=services$/);
  await section.getByRole("link", { name: /Enable agents/ }).click();
  await expect(page).toHaveURL(/\/agents/);
  await expect(page.getByRole("heading", { name: "Agents are off" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable agents" })).toBeVisible();
  expect(
    controls.calls
      .map((call) => call.path)
      .filter(
        (path) =>
          path.startsWith("/api/assistant") &&
          !["/api/assistant-feature", "/api/assistant-speech"].includes(path),
      ),
  ).toEqual([]);
});

// The speech settings are read only where they are shown: another category with
// agents off sends no request for them.
test("another category with agents off does not read the speech settings", async ({
  page,
}) => {
  await setup(page);
  const reads = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/assistant-speech")
      reads.push(request.method());
  });
  await page.goto(baseURL + "/connections?section=ssh");
  await expect(
    categories(page).getByRole("link", { name: /^Services for agents/ }),
  ).toContainText("1");
  await page.waitForTimeout(500);
  expect(reads).toEqual([]);
  await categories(page)
    .getByRole("link", { name: /^Services for agents/ })
    .click();
  await expect(page.getByRole("link", { name: /^Speech recognition/ })).toBeVisible();
  await expect.poll(() => reads).toEqual(["GET"]);
});

test("the services read correctly in German", async ({ page }) => {
  await setup(page, { english: false });
  await page.goto(baseURL + "/connections?section=services");
  const section = page.getByRole("region", { name: "Dienste für Agenten" });
  await expect(section.getByRole("link", { name: /^Spracherkennung/ })).toBeVisible();
  await expect(section).toContainText("Verfügbar, sobald Agenten eingeschaltet sind");
  await expect(section).toContainText(
    "Die Spracherkennung oben dient auch dem Diktieren in Coding-Sessions",
  );
  await expect(section.getByRole("link", { name: /Agenten aktivieren/ })).toBeVisible();
  await expect(
    categories(page).getByRole("link", { name: /^Dienste für Agenten/ }),
  ).toContainText("1");
});
