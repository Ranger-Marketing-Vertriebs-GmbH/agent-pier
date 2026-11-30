import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { inboxFixture } from "./inbox-fixture.js";

// A Claude approval handed off to the terminal: session beta waits in Claude's own
// dialog with no open request. The start page's chip, its heading and the Inbox agree,
// and the item opens the session's terminal instead of answering.
test.use({ viewport: { width: 1440, height: 900 } });

test("a wait in the terminal counts alike on the start page and in the Inbox", async ({
  page,
}, testInfo) => {
  const state = await inboxFixture(page, { language: "en", terminalWait: true });
  await page.goto(baseURL + "/");
  const summary = page.locator(".page-header-summary");
  await expect(summary).toContainText("1 thing needs you");
  const chips = page
    .getByRole("region", { name: /^Sessions/ })
    .getByRole("group", { name: "Filter sessions" });
  await expect(chips.getByRole("button", { name: "Waiting for you 1" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Inbox, 1 waiting", exact: true }),
  ).toBeVisible();
  const needs = page.getByRole("region", { name: "Needs you" });
  await expect(needs.locator(".start-attention-card")).toHaveCount(1);
  await expect(needs).toContainText("Waiting in the terminal");
  await expect(needs).toContainText("Approval · Session beta");
  await page.screenshot({ path: testInfo.outputPath("start-page-terminal-wait.png") });
  // Open goes straight to the terminal, where the dialog is answered.
  await needs.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/beta\/terminal$/);

  await page.goto(baseURL + "/inbox");
  const tabs = page.getByRole("tablist", { name: "Filter inbox" });
  await expect(tabs.getByRole("tab", { name: "All 1" })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: "Approvals 1" })).toBeVisible();
  const rows = page
    .getByRole("navigation", { name: "Waiting on you" })
    .getByRole("button");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Waiting in the terminal");
  await expect(rows.first()).toContainText("Approval · Session beta");
  await rows.first().click();
  await expect(page).toHaveURL(/\/inbox\/terminal\/beta$/);
  const detail = page.getByRole("article", { name: "Waiting in the terminal" });
  await expect(detail).toContainText("its own terminal dialog");
  // Read only: no decision buttons, only the way to the terminal.
  await expect(detail.getByRole("button", { name: /Allow|Deny/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("inbox-terminal-wait.png") });
  await detail.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/beta\/terminal$/);
  // Nothing was answered on the way.
  expect(state.calls.filter((call) => call.method === "POST")).toEqual([]);
});

test("in German the item reads Wartet im Terminal and opens with Öffnen", async ({
  page,
}) => {
  await inboxFixture(page, { language: "de", terminalWait: true });
  await page.goto(baseURL + "/inbox/terminal/beta");
  const detail = page.getByRole("article", { name: "Wartet im Terminal" });
  await expect(detail).toContainText("Freigabe · Session beta");
  await detail.getByRole("button", { name: "Öffnen", exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/beta\/terminal$/);
});
