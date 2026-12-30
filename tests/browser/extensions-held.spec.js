import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { expectNoHorizontalOverflow, openTab } from "../helpers/extensions.js";

// What sandboxed accounts of a CLI hold back from the shared extensions.

const topic = "account.heldExtensions:local-claude";
const planted = {
  id: "a".repeat(32),
  hash: "1".repeat(64),
  kind: "mcp",
  name: "planted",
  replaces: false,
  detail: "npx",
  argumentCount: 2,
  environmentKeys: ["API_KEY"],
  inAccount: true,
};
const changed = {
  id: "b".repeat(32),
  hash: "2".repeat(64),
  kind: "plugin",
  name: "tools@market",
  replaces: true,
};
const boxed = (entries, more = {}) => ({
  accountId: "boxed",
  name: "Boxed",
  sandboxedAt: "2026-12-29T10:15:00.000Z",
  folder: "/fixture/profiles/boxed/claude",
  entries,
  total: entries.length,
  ...more,
});

async function setup(page, language, accounts) {
  const state = { accounts, posts: [], refuse: null };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/state")
      return route.fulfill({
        json: {
          accounts: [
            { id: "local-claude", name: "Claude", tool: "claude", kind: "local" },
          ],
          tools: [{ id: "claude", name: "claude", installed: true }],
          sessions: [],
          home: "/fixture",
        },
      });
    if (pathname.includes("/extensions/held")) {
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        state.posts.push([pathname.split("/").pop(), body]);
        if (state.refuse) return route.fulfill({ status: 409, json: state.refuse });
        state.accounts = state.accounts.map((account) => ({
          ...account,
          entries: account.entries.filter((entry) => entry.id !== body.entryId),
        }));
      }
      return route.fulfill({ json: { tool: "claude", accounts: state.accounts } });
    }
    if (pathname.endsWith("/extensions"))
      return route.fulfill({
        json: {
          accountId: "local-claude",
          tool: "claude",
          mcp: { path: "/fixture/.claude.json", servers: [] },
          skills: { installPath: "/fixture/.claude/skills", items: [] },
        },
      });
    if (pathname.endsWith("/plugins"))
      return route.fulfill({
        json: {
          available: true,
          capabilities: {},
          installed: [],
          marketplaces: [],
          catalog: [],
        },
      });
    if (pathname === "/api/mcp-servers") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(
    (value) => localStorage.setItem("agentpier-language", value),
    language,
  );
  await page.goto(`${baseURL}/coding/clis/extensions/local-claude`);
  return state;
}

test("lists held entries on every tab, takes one over and discards another", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page, "en", [boxed([planted, changed])]);
  const held = page.getByRole("region", { name: "Changes from sandboxed accounts" });
  await expect(held).toContainText("Sandboxed sessions have run in: Boxed.");
  await expect(held.locator(".list-row")).toHaveCount(2);
  const row = held.locator(".list-row").first();
  await expect(row).toContainText("MCP server “planted”");
  await expect(row).toContainText("Boxed · added · npx, 2 arguments");
  await expect(held.locator(".list-row").last()).toContainText("Boxed · changed");
  await openTab(page, "Plugins");
  await expect(row).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await row.getByRole("button", { name: /Take over/ }).click();
  const dialog = page.getByRole("dialog", { name: "Take over MCP server “planted”?" });
  await expect(dialog).toContainText("also outside a sandbox");
  await expect(dialog).toContainText("Source or command: npx, 2 arguments");
  await expect(dialog).toContainText("Environment variables: API_KEY");
  await expect(dialog).toContainText("/fixture/profiles/boxed/claude");
  await expect(dialog).toContainText("can still change them after you take it over");
  // Enter never takes over what a session wrote.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();

  // The entry changed since it was shown: said in the dialog, nothing taken.
  state.refuse = {
    error: "Der Eintrag hat sich inzwischen geändert. Bitte die Liste erneut prüfen.",
    messageKey: "cliProfiles.heldEntryChanged",
  };
  await dialog.getByRole("button", { name: "Take over" }).click();
  await expect(dialog.getByRole("alert")).toContainText("has changed in the meantime");
  state.refuse = null;
  await dialog.getByRole("button", { name: "Take over" }).click();
  await expect(dialog).toBeHidden();
  await expect(held.locator(".list-row")).toHaveCount(1);
  expect(state.posts.at(-1)).toEqual([
    "take-over",
    { accountId: "boxed", entryId: planted.id, hash: planted.hash },
  ]);

  await held.getByRole("button", { name: "Discard “tools@market” from “Boxed”" }).click();
  const discard = page.getByRole("dialog", { name: "Discard Plugin “tools@market”?" });
  await expect(discard).toContainText("“Boxed” gets the shared version back.");
  await discard.getByRole("button", { name: "Discard" }).click();
  await expect(discard).toBeHidden();
  await expect(held).toContainText("Nothing is waiting for your decision.");
  expect(state.posts.at(-1)[0]).toBe("discard");

  // An entry a running session adds arrives over the live channel.
  await liveStub.waitForSubscribe(topic);
  liveStub.push(topic, { tool: "claude", accounts: [boxed([planted])] });
  await expect(held.locator(".list-row")).toHaveCount(1);
});

test("is German too, and names an account it cannot read", async ({ page }) => {
  await setup(page, "de", [boxed([], { unreadable: true })]);
  const held = page.getByRole("region", { name: "Änderungen aus Sandbox-Accounts" });
  await expect(held).toContainText("Sessions in einer Sandbox liefen in: Boxed.");
  await expect(held.getByRole("alert")).toContainText(
    "Die Konfiguration von „Boxed“ ist nicht lesbar.",
  );
});

test("shows nothing without a sandboxed account", async ({ page, liveStub }) => {
  await setup(page, "en", []);
  await liveStub.waitForSubscribe(topic);
  await expect(page.getByRole("tab", { name: /^Skills/ })).toBeVisible();
  await expect(page.locator(".extension-held")).toHaveCount(0);
});
