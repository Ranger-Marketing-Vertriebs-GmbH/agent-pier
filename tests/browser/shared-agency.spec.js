import {
  fulfillDormantAssistantRequest,
  fulfillEnabledAssistantFeature,
} from "../helpers/assistant-browser-fixture.js";
import { isModsRead, noMods } from "../helpers/mods-stub.js";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import {
  closeProfiles,
  expectNoHorizontalOverflow,
  extensionRow,
  extensionTabList,
  openProfiles,
  openTab,
  revealRow,
} from "../helpers/extensions.js";
const revision = "a".repeat(40);
async function fixture(page, { agents = false } = {}) {
  const writes = [];
  const state = {
    home: "/fixture",
    sharedCliExtensions: true,
    tools: [{ id: "claude", installed: true }],
    sessions: [],
    accounts: [
      { id: "local-claude", tool: "claude", name: "Local", kind: "local" },
      { id: "work", tool: "claude", name: "Work", kind: "managed" },
      { id: "local-codex", tool: "codex", name: "Codex", kind: "local" },
    ],
  };
  const installed = [];
  const agencyReads = [];
  await page.route("**/api/**", async (route) => {
    if (agents && (await fulfillEnabledAssistantFeature(route))) return;
    if (await fulfillDormantAssistantRequest(route)) return;
    const request = route.request(),
      url = new URL(request.url()),
      endpoint = url.pathname;
    let result = {};
    if (request.method() !== "GET")
      writes.push({
        path: endpoint,
        body: request.postDataJSON(),
        method: request.method(),
      });
    if (endpoint === "/api/state") result = state;
    // With agents on, the sidebar lists them; this fixture has none.
    else if (agents && endpoint.startsWith("/api/assistant"))
      result =
        endpoint === "/api/assistants" ? { assistants: [], conversations: [] } : {};
    else if (endpoint === "/api/accounts/usage") result = { mcpServers: {} };
    else if (endpoint.endsWith("/extensions"))
      result = {
        sharing: { shared: true, conflicts: [] },
        mcp: { servers: [], note: "Shared", path: "/fixture/.claude.json" },
        skills: { items: [], note: "Shared", installPath: "/fixture/.claude/skills" },
      };
    else if (endpoint.endsWith("/extensions/held"))
      result = { tool: "claude", accounts: [] };
    else if (endpoint.endsWith("/extensions/share")) result = { shared: true };
    else if (endpoint.endsWith("/plugins"))
      result = {
        available: true,
        capabilities: { marketplaces: true, install: true },
        installed: [],
        marketplaces: [],
        catalog: [],
      };
    else if (endpoint.endsWith("/agency/preview"))
      result = {
        id: "engineering__frontend",
        name: "Frontend Expert",
        description: "Accessible frontend code",
        body: "# Frontend\nUse the selected project.",
        revision,
        source:
          "https://github.com/msitarzewski/agency-agents/blob/" +
          revision +
          "/engineering/frontend.md",
      };
    else if (endpoint.endsWith("/agency")) {
      if (request.method() === "GET") agencyReads.push(url.search);
      if (request.method() === "POST")
        installed.push({
          id: "engineering__frontend",
          name: "Frontend Expert",
          revision,
          source: "https://github.com/msitarzewski/agency-agents",
        });
      result = {
        revision,
        categories: ["engineering", "testing"],
        items: [
          {
            id: "engineering__frontend",
            name: "frontend",
            category: "engineering",
            installed: Boolean(installed.length),
          },
        ],
        installed,
        total: 1,
        page: 1,
        hasMore: false,
      };
    } else if (endpoint.includes("/agency/") && request.method() === "DELETE")
      installed.length = 0;
    else if (isModsRead(request.method(), endpoint)) result = noMods;
    else throw Error("Unexpected fixture route: " + endpoint);
    await route.fulfill({ json: result });
  });
  return { writes, agencyReads };
}
for (const mobile of [false, true])
  test(`CLI groups normalize old account links and install a previewed Agency agent (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const { writes, agencyReads } = await fixture(page);
    await page.goto(baseURL + "/extensions/work");
    await expect(page).toHaveURL(/coding\/clis\/extensions\/local-claude$/);
    const profiles = (await openProfiles(page)).getByRole("button");
    await expect(profiles).toHaveCount(2);
    await expect(profiles.filter({ hasText: "Claude Code" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await closeProfiles(page);
    await expect(extensionTabList(page).getByRole("tab")).toHaveText([
      /^Skills/,
      /^Plugins/,
      /^Marketplaces/,
      /^Unteragenten/,
    ]);
    await page
      .getByRole("button", { name: "Vorhandene Account-Konfigurationen übernehmen" })
      .click();
    await expect(
      page.getByText("Vorhandene Erweiterungen wurden zusammengeführt."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Agency Agents" })).toHaveCount(0);
    expect(agencyReads).toEqual([]);
    await openTab(page, "Unteragenten");
    await expect(page).toHaveURL(
      /coding\/clis\/extensions\/local-claude\?tab=subagents$/,
    );
    await expect(
      page.getByText("Installierte Unteragenten gelten für alle Accounts dieser CLI."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Katalog durchsuchen", exact: true }).click();
    await expect(page.getByRole("radio", { name: /^Katalog/ })).toBeChecked();
    await page.getByLabel("Agency-Agenten suchen").fill("frontend");
    await expect(extensionRow(page, "frontend")).toBeVisible();
    await revealRow(page, "frontend");
    await page.getByRole("button", { name: "Agent ansehen" }).click();
    const dialog = page.getByRole("dialog", { name: "Frontend Expert" });
    await expect(dialog).toContainText("Use the selected project.");
    await expect(dialog).toContainText(
      "Modell und Berechtigungen werden von deiner Session geerbt.",
    );
    await expect(dialog.getByRole("link", { name: /Quelle auf GitHub/ })).toBeVisible();
    // Without agents switched on, an entry cannot become an AgentPier agent.
    await expect(
      dialog.getByRole("link", { name: "Persönlichen Agenten anlegen" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: `/tmp/agentpier-agency-preview-${mobile ? "mobile" : "desktop"}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Für diese CLI installieren" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText(
        "Unteragent installiert. Starte eine neue Session, um ihn zu verwenden.",
      ),
    ).toBeVisible();
    expect(writes.find((item) => item.path.endsWith("/agency")).body).toEqual({
      id: "engineering__frontend",
      revision,
    });
    await page.getByRole("radio", { name: /^Installiert/ }).check();
    await revealRow(page, "Frontend Expert");
    await page.getByRole("button", { name: "Unteragent entfernen", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Unteragent entfernen", exact: true })
      .click();
    await expect(page.getByText("Unteragent entfernt.", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByRole("radio", { name: /^Katalog/ }).check();
    await revealRow(page, "frontend");
    await expect(page.getByRole("button", { name: "Agent ansehen" })).toBeVisible();
    await page.screenshot({
      path: `/tmp/agentpier-agency-${mobile ? "mobile" : "desktop"}.png`,
      animations: "disabled",
    });
  });

for (const mobile of [false, true])
  test(`a subagent offers "Create personal agent" while agents are on (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page, { agents: true });
    await page.goto(baseURL + "/extensions/local-claude?tab=agents");
    await page.getByRole("button", { name: "Katalog durchsuchen", exact: true }).click();
    await revealRow(page, "frontend");
    await page.getByRole("button", { name: "Agent ansehen" }).click();
    const dialog = page.getByRole("dialog", { name: "Frontend Expert" });
    const create = dialog.getByRole("link", { name: "Persönlichen Agenten anlegen" });
    await expect(create).toHaveAttribute(
      "href",
      `/agents?new=1&template=engineering__frontend&revision=${revision}`,
    );
    await expectNoHorizontalOverflow(page);
  });

// The agents hub's "Als Unteragent in CLI installieren …" links here with `install`.
test("an install link opens the subagent's preview for a chosen CLI and installs it", async ({
  page,
}) => {
  const { writes } = await fixture(page, { agents: true });
  await page.goto(
    baseURL + "/coding/clis/extensions?tab=subagents&install=engineering__frontend",
  );
  const dialog = page.getByRole("dialog", { name: "Frontend Expert" });
  await expect(dialog).toContainText("Gilt für alle Codex-Accounts");
  await expect(page).toHaveURL(
    /coding\/clis\/extensions\/local-codex\?tab=subagents&install=engineering__frontend$/,
  );
  await expect(
    dialog.getByRole("link", { name: "Persönlichen Agenten anlegen" }),
  ).toHaveAttribute(
    "href",
    `/agents?new=1&template=engineering__frontend&revision=${revision}`,
  );
  // Another CLI: the preview follows the chosen profile and keeps the request.
  await dialog
    .getByRole("combobox", { name: "Installieren für" })
    .selectOption("local-claude");
  await expect(page).toHaveURL(
    /coding\/clis\/extensions\/local-claude\?tab=subagents&install=engineering__frontend$/,
  );
  await expect(dialog).toContainText("Gilt für alle Claude Code-Accounts");
  await dialog.getByRole("button", { name: "Für diese CLI installieren" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/coding\/clis\/extensions\/local-claude\?tab=subagents$/);
  const install = writes.filter((item) => item.method === "POST");
  expect(install.map((item) => item.path)).toEqual(["/api/accounts/local-claude/agency"]);
  expect(install[0].body).toEqual({ id: "engineering__frontend", revision });
  await expect(
    page.getByText(
      "Unteragent installiert. Starte eine neue Session, um ihn zu verwenden.",
    ),
  ).toBeVisible();
});

test("closing an install link's preview drops the request without installing", async ({
  page,
}) => {
  const { writes } = await fixture(page);
  await page.goto(
    baseURL +
      "/coding/clis/extensions/local-claude?tab=subagents&install=engineering__frontend",
  );
  const dialog = page.getByRole("dialog", { name: "Frontend Expert" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Vorschau schließen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/coding\/clis\/extensions\/local-claude\?tab=subagents$/);
  // A reload does not reopen it, and nothing was written.
  await page.reload();
  await expect(page.getByRole("tab", { name: /^Unteragenten/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog).toHaveCount(0);
  expect(writes.filter((item) => item.method === "POST")).toEqual([]);
});
