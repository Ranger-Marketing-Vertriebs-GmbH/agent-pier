import fs from "node:fs";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { createModDocs } from "../../server/features/mods/mod-docs.js";

// Mods › Documentation (/mods/docs) on stubbed routes: GET /api/mods (the live topic
// `mods`), and GET /api/mods/docs with its screenshots answered from the real sources
// (server/features/mods/mod-docs.js). AGENTPIER_SCREENSHOT_DIR keeps a screenshot.

const docs = createModDocs();
const docsAnswer = docs.read();
const echo = {
  id: "echo",
  manifest: {
    id: "echo",
    name: "Echo",
    version: "1.0.0",
    description: "Repeats what a session says.",
    permissions: ["notify"],
    hooks: [{ point: "session.turnFinished", version: 1 }],
    server: "server.js",
  },
  revision: "0123456789abcdef",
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
};

const imageFile = (name) => {
  try {
    return docs.image(name);
  } catch {
    return null;
  }
};

async function setup(page, language = "en", { answer = docsAnswer, mods = [echo] } = {}) {
  await page.addInitScript(
    (value) => localStorage.setItem("agentpier-language", value),
    language,
  );
  await page.route(/\/api\/mods(?:\/[^?]*)?(?:\?.*)?$/, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/mods")
      return route.fulfill({ json: { enabledGlobally: true, mods } });
    if (pathname.endsWith("/logs")) return route.fulfill({ json: { lines: [] } });
    if (pathname === "/api/mods/docs") return route.fulfill({ json: answer });
    const image = /^\/api\/mods\/docs\/images\/([^/]+)$/.exec(pathname);
    const file = image && imageFile(decodeURIComponent(image[1]));
    if (file)
      return route.fulfill({ contentType: "image/png", body: fs.readFileSync(file) });
    return route.fulfill({ status: 404, body: "" });
  });
}

test("the owner opens the documentation, switches chapters and copies one", async ({
  page,
  context,
}) => {
  // WebKit knows no clipboard permissions, so the test records what is copied.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => void (window.copiedText = text) },
    });
  });
  await setup(page);
  await page.goto(`${baseURL}/mods`);
  await page.getByRole("button", { name: /Documentation/ }).click();
  await expect(page).toHaveURL(`${baseURL}/mods/docs`);
  await expect(
    page.getByRole("heading", { name: "Documentation", level: 1 }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Documentation" });
  await expect(nav.getByText("For you")).toBeVisible();
  await expect(nav.getByText("For mod authors")).toBeVisible();

  // The owner's guide with an allowlisted screenshot; links to other docs are text.
  const article = page.getByRole("article", { name: "How mods work" });
  // The page's h1 stays the only one: the guide's own headings sit a level down.
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(article.getByRole("heading", { name: "Mods", level: 2 })).toBeVisible();
  await expect(article.locator("#mods-doc-the-web-part")).toHaveCount(1);
  const screenshot = article.locator('img[src="/api/mods/docs/images/mods-page.png"]');
  await expect(screenshot).toBeVisible();
  await expect
    .poll(() => screenshot.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(article.getByRole("link", { name: "ADR 0019" })).toHaveCount(0);
  await expect(article.getByText("ADR 0019")).toBeVisible();
  // The guide shows the page's own screenshot too (shipped and allowlisted).
  await expect(
    article.locator('img[src="/api/mods/docs/images/mods-docs-page.png"]'),
  ).toBeVisible();
  if (process.env.AGENTPIER_SCREENSHOT_DIR)
    await page.screenshot({
      path: `${process.env.AGENTPIER_SCREENSHOT_DIR}/mods-docs.png`,
    });

  // An author chapter, exactly the Markdown mod_guide returns, copied as a whole.
  await nav.getByRole("button", { name: "Replacing parts of the app" }).click();
  await expect(page).toHaveURL(`${baseURL}/mods/docs/parts`);
  const parts = page.getByRole("article", { name: "Replacing parts of the app" });
  // The chosen chapter takes the focus.
  await expect(parts).toBeFocused();
  await expect(parts.getByRole("heading", { name: "Parts", level: 4 })).toBeVisible();
  await parts.getByRole("button", { name: "Copy chapter" }).click();
  await expect(parts.locator(".copy-status")).toHaveText("Copied");
  const markdown = docsAnswer.author.find((doc) => doc.id === "parts").markdown;
  expect(await page.evaluate(() => window.copiedText)).toBe(markdown);

  // Deep links open the chapter directly.
  await page.goto(`${baseURL}/mods/docs/hooks`);
  await expect(
    page.getByRole("article", { name: "Server hooks" }).getByRole("heading", {
      name: "Server hooks",
      level: 3,
    }),
  ).toBeVisible();
  // docs/mods.md shows this chapter (not the owner's guide, which holds the picture).
  if (process.env.AGENTPIER_MODS_SCREENSHOT === "1")
    await page.screenshot({ path: "docs/screenshots/mods-docs-page.png" });
});

test("About events beside what a mod may do opens the hooks chapter", async ({
  page,
}) => {
  await setup(page);
  await page.goto(`${baseURL}/mods/echo`);
  const reacts = page.getByRole("region", { name: "What this mod may do" });
  await reacts.getByRole("button", { name: "About events" }).click();
  await expect(page).toHaveURL(`${baseURL}/mods/docs/hooks`);
  await expect(page.getByRole("article", { name: "Server hooks" })).toBeVisible();
  await page.locator(".settings-shell-leading").click();
  await expect(page).toHaveURL(`${baseURL}/mods`);
});

test("the documentation's own words are German in German", async ({ page }) => {
  await setup(page, "de");
  await page.goto(`${baseURL}/mods`);
  await page.getByRole("button", { name: /Dokumentation/ }).click();
  await expect(
    page.getByRole("heading", { name: "Dokumentation", level: 1 }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Dokumentation" });
  await expect(nav.getByText("Für dich")).toBeVisible();
  await expect(nav.getByText("Für Mod-Autoren")).toBeVisible();
  await nav.getByRole("button", { name: "Server hooks" }).click();
  await expect(page.getByRole("button", { name: "Kapitel kopieren" })).toBeVisible();
});

test("on a phone the list comes first, then the chapter with a way back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await setup(page);
  await page.goto(`${baseURL}/mods/docs`);
  const nav = page.getByRole("navigation", { name: "Documentation" });
  await nav.getByRole("button", { name: "Server hooks" }).click();
  const hooks = page.getByRole("article", { name: "Server hooks" });
  await expect(hooks).toBeVisible();
  await expect(nav).toBeHidden();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Documentation" }).click();
  await expect(page).toHaveURL(`${baseURL}/mods/docs`);
  await expect(nav).toBeVisible();
});

test("without the owner's guide the page says so and keeps the author guide", async ({
  page,
}) => {
  await setup(page, "en", { answer: { ...docsAnswer, owner: null } });
  await page.goto(`${baseURL}/mods/docs`);
  await expect(
    page.getByText("This documentation is not available in this installation."),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Documentation" });
  await nav.getByRole("button", { name: "Server hooks" }).click();
  await expect(page.getByRole("article", { name: "Server hooks" })).toBeVisible();
});

test("a mod installed as docs before the id was reserved keeps its details", async ({
  page,
}) => {
  const legacy = {
    ...echo,
    id: "docs",
    manifest: { ...echo.manifest, id: "docs", name: "Old docs" },
  };
  await setup(page, "en", { mods: [legacy] });
  await page.goto(`${baseURL}/mods`);
  await page
    .getByRole("navigation", { name: "Mods" })
    .getByRole("button", { name: /Old docs/ })
    .click();
  await expect(page).toHaveURL(`${baseURL}/mods/docs?mod=1`);
  await expect(
    page.locator(".mods-detail").getByRole("heading", { name: "Old docs" }),
  ).toBeVisible();
  await page.goto(`${baseURL}/mods/docs`);
  await expect(
    page.getByRole("heading", { name: "Documentation", level: 1 }),
  ).toBeVisible();
});
