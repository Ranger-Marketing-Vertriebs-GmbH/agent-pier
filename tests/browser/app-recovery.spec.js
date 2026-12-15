import { test, expect } from "../helpers/browser-test.js";
import { startupCopy } from "../../web/lib/i18n/de/startup.js";
import { baseURL } from "../helpers/browser.js";

test("failed startup module leaves a visible way to reopen the app", async ({ page }) => {
  await page.route("**/assets/*.js", (route) => route.abort());
  await page.goto(baseURL);
  await expect(page.getByRole("link", { name: startupCopy.retry })).toBeVisible();
});

test("a failed lazy module shows recovery instead of removing the whole interface", async ({
  page,
}) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: {
        tools: [],
        accounts: [],
        home: "/fixture",
        sessions: [
          {
            id: "recovery",
            name: "Recovery",
            tool: "codex",
            cwd: "/fixture",
            status: "running",
          },
        ],
        messages: [],
        tasks: [],
        availability: "ready",
      },
    }),
  );
  await page.route("**/assets/TerminalView-*.js", (route) => route.abort());
  await page.goto(baseURL + "/sessions/recovery/chat");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Ansicht neu laden" })).toBeVisible();
});

test("the error screen reloads without mods and the app then comes up with mods off", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: {
        tools: [],
        accounts: [],
        home: "/fixture",
        sessions: [
          {
            id: "recovery",
            name: "Recovery",
            tool: "codex",
            cwd: "/fixture",
            status: "running",
          },
        ],
        messages: [],
        tasks: [],
        availability: "ready",
      },
    }),
  );
  let broken = true;
  await page.route("**/assets/TerminalView-*.js", (route) =>
    broken ? route.abort() : route.fallback(),
  );
  await page.goto(baseURL + "/sessions/recovery/chat");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const link = page.getByRole("link", { name: "Reload without mods" });
  await expect(link).toBeVisible();
  // The current address with mods=off added; the app keeps its own address parts.
  await expect(link).toHaveAttribute("href", /^\/sessions\/recovery\/[a-z]+\?mods=off$/);
  broken = false;
  await link.click();
  await expect(page.getByText("Mods are off in this tab.")).toBeVisible();
});
