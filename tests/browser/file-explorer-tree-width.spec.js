import { test, expect } from "../helpers/browser-test.js";
import {
  explorerFixture,
  explorerEntry,
  explorerListing,
  selectEnglish,
} from "../helpers/file-explorer-browser.js";
import { baseURL } from "../helpers/browser.js";

// A deeply nested folder squeezed the tree column: names wrapped character by
// character and the folder icons shrank to dots (the narrow tree column).
const deep =
  "/home/test/Projects/autonomous-trading-lab/services/backend-gateway/src/modules/billing-and-invoicing";
const siblings = [
  "Applications",
  "ComCavaloAddressManagement",
  "Eine App die das gleiche kann wie die andere",
];

async function deepTreeFixture(page) {
  await explorerFixture(page);
  await page.route("**/api/files/**/entries**", async (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") || "/";
    const segments = deep.split("/").filter(Boolean);
    const depth = path === "/" ? 0 : path.split("/").filter(Boolean).length;
    const next = segments[depth];
    const names = next ? [next, ...siblings] : ["README.md"];
    const entries = names
      .sort((a, b) => a.localeCompare(b))
      .map((name) => explorerEntry(name, next ? "directory" : "file", path));
    return route.fulfill({
      json: explorerListing(path, entries, { snapshotId: `snapshot:${path}` }),
    });
  });
}

async function expectReadableTree(tree, current) {
  await expect(tree.getByRole("button", { name: current, exact: true })).toBeVisible();
  const rows = await tree.locator(".tree-node-row").evaluateAll((items) =>
    items.map((row) => {
      const name = row.querySelector("button:last-child span");
      const range = document.createRange();
      range.selectNodeContents(name);
      // The used size: an open node's chevron is rotated, which swaps its box.
      const [chevron, icon] = [...row.querySelectorAll("svg")].map((svg) => {
        const style = getComputedStyle(svg);
        return { width: parseFloat(style.width), height: parseFloat(style.height) };
      });
      return {
        text: name.textContent,
        title: row.querySelector("button:last-child").title,
        lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)))
          .size,
        nameWidth: name.getBoundingClientRect().width,
        chevron: chevron.width,
        icon: [icon.width, icon.height],
      };
    }),
  );
  expect(rows.length).toBeGreaterThan(12);
  for (const row of rows) {
    expect(row.lines, row.text).toBe(1);
    expect(row.title, row.text).toBe(row.text);
    expect(row.chevron, row.text).toBe(13);
    expect(row.icon, row.text).toEqual([18, 18]);
    expect(row.nameWidth, row.text).toBeGreaterThanOrEqual(
      Math.min(80, row.text.length * 4),
    );
  }
  // The current folder is scrolled into view, never clipped at the tree's edge.
  const clipped = await tree.locator(".tree-root").evaluate((root) => {
    const row = root.querySelector('[aria-current="location"]').parentElement;
    return row.getBoundingClientRect().right - root.getBoundingClientRect().right;
  });
  expect(clipped).toBeLessThanOrEqual(1);
  // The page itself never scrolls sideways; a deep tree scrolls inside its own box.
  expect(
    await tree.page().evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
}

for (const language of ["en", "de"])
  test(`a deep folder keeps every tree name on one line with full-size icons in ${language}`, async ({
    page,
  }) => {
    await deepTreeFixture(page);
    if (language === "en") await selectEnglish(page);
    const treeName = language === "en" ? "Directory tree" : "Ordnerbaum";
    const openTree = language === "en" ? "Open directory tree" : "Ordnerbaum öffnen";
    for (const viewport of [
      { width: 1440, height: 1000 },
      { width: 1024, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(baseURL + `/files?path=${encodeURIComponent(deep)}`);
      const tree = page
        .locator(".explorer-tree-column")
        .getByRole("navigation", { name: treeName, exact: true });
      await expectReadableTree(tree, "billing-and-invoicing");
      const name = tree.getByRole("button", {
        name: "ComCavaloAddressManagement",
        exact: true,
      });
      await expect(name.first()).toHaveAttribute("title", "ComCavaloAddressManagement");
    }
    // Phones open the same tree in a dialog.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(baseURL + `/files?path=${encodeURIComponent(deep)}`);
    await page.getByRole("button", { name: openTree, exact: true }).click();
    await expectReadableTree(
      page.getByRole("dialog").getByRole("navigation", { name: treeName, exact: true }),
      "billing-and-invoicing",
    );
  });
