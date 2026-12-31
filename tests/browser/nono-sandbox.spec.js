import { openNewSession } from "../helpers/navigation.js";
import { accountDetail, openAccountItem } from "../helpers/accounts-browser.js";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL as base } from "../helpers/browser.js";

// These tests assert the presentation of a sandbox profile picker, not a
// successful sandboxed launch. GET /api/sandbox-profiles is mocked in every one
// of them: the disposable server answers it from whatever nono the host happens
// to have, so an unmocked test asserts one thing on a developer machine with
// nono installed and another on a machine without it.

async function unavailableSandbox(page) {
  await page.route("**/api/sandbox-profiles", (route) =>
    route.fulfill({ json: { available: false, profiles: [] } }),
  );
}

async function launchFixture(page) {
  await unavailableSandbox(page);
  await page.route("**/api/state", (route) =>
    route.fulfill({
      json: {
        tools: [{ id: "codex", installed: true, name: "Codex" }],
        accounts: [{ id: "local-codex", tool: "codex", name: "Codex", kind: "local" }],
        sessions: [],
        home: "/home/test",
        remoteUrl: null,
      },
    }),
  );
  await page.goto(base);
  await openNewSession(page);
}

test("the launch dialog shows a disabled sandbox-profile selector defaulting to no sandbox", async ({
  page,
}) => {
  await launchFixture(page);
  const dialog = page.getByRole("dialog");
  // The dialog holds more than one fieldset (the SSH access catalog has its
  // own), so the sandbox group is addressed by its accessible name.
  await expect(dialog.getByRole("group", { name: "Sandbox" })).toBeVisible();
  const select = dialog.getByLabel("Sandbox-Profil", { exact: true });
  await expect(select).toBeVisible();
  await expect(select).toBeDisabled();
  await expect(select).toHaveValue("");
  await expect(select.locator('option[value=""]')).toHaveText("Keine Sandbox");
  await expect(
    dialog.getByText("nono ist auf diesem Rechner nicht installiert.", {
      exact: true,
    }),
  ).toBeVisible();
});

test("the sandbox-profile selector is absent for a login launch", async ({ page }) => {
  await unavailableSandbox(page);
  await page.route("**/api/state", (route) =>
    route.fulfill({
      json: {
        tools: [{ id: "codex", installed: true, name: "Codex" }],
        accounts: [
          {
            id: "managed-codex",
            tool: "codex",
            name: "Managed Codex",
            kind: "managed",
            hasSecret: false,
          },
        ],
        sessions: [],
        home: "/home/test",
        remoteUrl: null,
      },
    }),
  );
  await page.route("**/api/accounts/*/auth-status", (route) =>
    route.fulfill({ json: { state: "unauthenticated", checkedAt: Date.now() } }),
  );
  await page.goto(base + "/coding/clis?tab=accounts");
  await openAccountItem(page, "Managed Codex");
  await accountDetail(page)
    .getByRole("button", { name: "Anmelden", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Codex anmelden" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Sandbox-Profil")).toHaveCount(0);
  await expect(dialog.getByRole("group", { name: "Sandbox" })).toHaveCount(0);
});

test("the sandbox-profile selector is reachable for a shell launch", async ({ page }) => {
  await unavailableSandbox(page);
  await page.route("**/api/state", (route) =>
    route.fulfill({
      json: {
        tools: [{ id: "shell", installed: true, name: "Shell" }],
        accounts: [{ id: "local-shell", tool: "shell", name: "Shell", kind: "local" }],
        sessions: [],
        home: "/home/test",
        remoteUrl: null,
      },
    }),
  );
  await page.goto(base);
  await openNewSession(page);
  const dialog = page.getByRole("dialog");
  // Keep the tool selector available while hiding coding-only access fields.
  await expect(dialog.getByLabel("CLI", { exact: true })).toHaveValue("shell");
  await expect(dialog.getByLabel("Zugang", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Sandbox-Profil", { exact: true })).toBeVisible();
});

test("selecting a task profile disables the sandbox-profile selector with an explanation", async ({
  page,
}) => {
  await page.route("**/api/state", (route) =>
    route.fulfill({
      json: {
        tools: [{ id: "codex", installed: true, name: "Codex" }],
        accounts: [{ id: "local-codex", tool: "codex", name: "Codex", kind: "local" }],
        sessions: [],
        home: "/home/test",
        remoteUrl: null,
      },
    }),
  );
  // Mocked available/enabled here (unlike the other tests) specifically so the
  // task-profile explanation can be observed instead of always being masked by
  // the real "nono not installed" one.
  await page.route("**/api/sandbox-profiles", (route) =>
    route.fulfill({ json: { available: true, profiles: ["default"] } }),
  );
  await page.route("**/api/pipeline-profiles", (route) =>
    route.fulfill({
      json: {
        profiles: [
          {
            id: "profile-one",
            name: "Planer",
            enabled: true,
            config: {
              accountId: "local-codex",
              cliTool: "codex",
              models: { available: [""], default: "" },
              prompts: { params: [] },
              permissions: { mode: "never" },
            },
          },
        ],
      },
    }),
  );
  await page.goto(base);
  await openNewSession(page);
  const dialog = page.getByRole("dialog");
  const select = dialog.getByLabel("Sandbox-Profil", { exact: true });
  await expect(select).toBeEnabled();
  // Choosing a sandbox profile before the task profile must not survive the
  // switch: the picker disables and the choice itself is discarded, not just
  // hidden, so a later request never carries a sandbox profile the operator
  // can no longer see or change.
  await select.selectOption("default");
  await expect(select).toHaveValue("default");
  await dialog.getByLabel("Aufgabenprofil", { exact: true }).selectOption("profile-one");
  await expect(select).toBeDisabled();
  await expect(select).toHaveValue("");
  await expect(
    dialog.getByText(
      "Das Sandbox-Profil ist bei Starts mit Aufgabenprofil nicht verfügbar.",
      { exact: true },
    ),
  ).toBeVisible();
  await dialog.getByLabel("Aufgabenprofil", { exact: true }).selectOption("");
  await expect(select).toBeEnabled();
  await expect(select).toHaveValue("");
});

test("the sidebar shows the sandbox-profile badge only for a sandboxed session", async ({
  page,
}) => {
  // The real disposable server never produces a sandboxed session (no nono
  // binary), so /api/state is mocked here to seed one directly, the same
  // justification as the task-profile test above.
  await page.route("**/api/state", (route) =>
    route.fulfill({
      json: {
        tools: [{ id: "codex", installed: true, name: "Codex" }],
        accounts: [{ id: "local-codex", tool: "codex", name: "Codex", kind: "local" }],
        sessions: [
          {
            id: "sandboxed",
            name: "Sandboxed Session",
            tool: "codex",
            accountId: "local-codex",
            cwd: "/work/sandboxed",
            status: "running",
            sandbox: { profile: "default" },
          },
          {
            // No `sandbox` key at all: the public record omits it entirely for
            // an unsandboxed session, it is never set to null.
            id: "plain",
            name: "Plain Session",
            tool: "codex",
            accountId: "local-codex",
            cwd: "/work/plain",
            status: "running",
          },
        ],
        home: "/work",
        remoteUrl: null,
      },
    }),
  );
  await page.goto(base);
  const row = (name) =>
    page.locator(".session-item").filter({ has: page.getByText(name, { exact: true }) });
  await expect(row("Sandboxed Session")).toContainText("Sandbox · default");
  await expect(row("Plain Session")).not.toContainText("Sandbox");
});

// A login kept in the macOS keychain cannot be read inside a sandbox. The server
// names those accounts with the profile list; the dialog says so once a profile is
// chosen, and stays quiet for an account whose login is in its folder.
async function hiddenLoginFixture(page) {
  await page.route("**/api/state", (route) =>
    route.fulfill({
      json: {
        tools: [{ id: "claude", installed: true, name: "Claude Code" }],
        accounts: [
          { id: "local-claude", tool: "claude", name: "Claude Lokal", kind: "local" },
          { id: "pending", tool: "claude", name: "Claude Alt", kind: "managed" },
          { id: "settled", tool: "claude", name: "Claude Neu", kind: "managed" },
        ],
        sessions: [],
        home: "/home/test",
        remoteUrl: null,
      },
    }),
  );
  await page.route("**/api/sandbox-profiles", (route) =>
    route.fulfill({
      json: {
        available: true,
        profiles: ["default"],
        hiddenLogins: { "local-claude": "local", pending: "pending" },
      },
    }),
  );
  await page.goto(base);
  await openNewSession(page);
  return page.getByRole("dialog");
}

test("the launch dialog says when the sandbox cannot read the account's sign-in", async ({
  page,
}) => {
  const dialog = await hiddenLoginFixture(page);
  const local = dialog.getByText(
    /Die Sandbox kann die Anmeldung dieses Accounts nicht lesen/,
  );
  const pending = dialog.getByText(/liegt noch im macOS-Schlüsselbund/);
  const access = dialog.getByLabel("Zugang", { exact: true });
  await access.selectOption("local-claude");
  // Without a sandbox there is nothing to warn about.
  await expect(local).toHaveCount(0);
  await dialog.getByLabel("Sandbox-Profil", { exact: true }).selectOption("default");
  await expect(local).toBeVisible();
  await expect(local).toContainText("Die Session startet abgemeldet.");
  await access.selectOption("pending");
  await expect(local).toHaveCount(0);
  await expect(pending).toBeVisible();
  await expect(pending).toContainText("sobald keine Session dieses Accounts läuft");
  await access.selectOption("settled");
  await expect(pending).toHaveCount(0);
  await expect(local).toHaveCount(0);
});

test("the hidden sign-in notes are available in English", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  const dialog = await hiddenLoginFixture(page);
  await dialog.getByLabel("Connection", { exact: true }).selectOption("local-claude");
  await dialog.getByLabel("Sandbox profile", { exact: true }).selectOption("default");
  await expect(
    dialog.getByText(/The sandbox cannot read this account's sign-in/),
  ).toBeVisible();
  await dialog.getByLabel("Connection", { exact: true }).selectOption("pending");
  await expect(
    dialog.getByText(/still in the macOS keychain, which the sandbox cannot read/),
  ).toBeVisible();
});

for (const [language, label, name, note] of [
  [
    "de",
    "Sandbox-Profil",
    "node-dev · nicht startbar",
    /allow_domain und upstream_proxy .* entfernen/,
  ],
  [
    "en",
    "Sandbox profile",
    "node-dev · cannot start",
    /Remove allow_domain and upstream_proxy/,
  ],
])
  test(`a sandbox profile nono cannot start is shown, explained and not selectable (${language})`, async ({
    page,
  }) => {
    await page.addInitScript(
      (value) => localStorage.setItem("agentpier-language", value),
      language,
    );
    await page.route("**/api/state", (route) =>
      route.fulfill({
        json: {
          tools: [{ id: "codex", installed: true, name: "Codex" }],
          accounts: [{ id: "local-codex", tool: "codex", name: "Codex", kind: "local" }],
          sessions: [],
          home: "/home/test",
          remoteUrl: null,
        },
      }),
    );
    await page.route("**/api/sandbox-profiles", (route) =>
      route.fulfill({
        json: {
          available: true,
          profiles: ["default", "node-dev"],
          refusedProfiles: ["node-dev"],
        },
      }),
    );
    await page.goto(base);
    await openNewSession(page);
    const dialog = page.getByRole("dialog");
    const select = dialog.getByLabel(label, { exact: true });
    await expect(select.locator('option[value="default"]')).toBeEnabled();
    const refused = select.locator('option[value="node-dev"]');
    await expect(refused).toBeDisabled();
    await expect(refused).toHaveText(name);
    await expect(dialog.getByText(note)).toBeVisible();
  });
