import { openNewSession } from "../helpers/navigation.js";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fixture } from "./providers-fixture.js";
import {
  accountDetail,
  accountRow,
  keyInput,
  openAccountItem,
  saveBar,
} from "../helpers/accounts-browser.js";
function nativeAccounts(controls) {
  controls.state.accounts = ["codex", "claude", "opencode"].map((tool) => ({
    id: `local-${tool}`,
    name: `Native ${tool}`,
    tool,
    kind: "local",
  }));
}
test("a central provider connection stores one key without choosing a CLI or model and preserves edits on failure", async ({
  page,
}) => {
  const controls = await fixture(page);
  nativeAccounts(controls);
  await page.goto(baseURL + "/accounts");
  await page
    .getByRole("button", { name: "Provider-Zugang hinzufügen", exact: true })
    .click();
  const dialog = accountDetail(page);
  await dialog.getByLabel("Name des Zugangs", { exact: true }).fill("Shared OpenRouter");
  await dialog.getByLabel("API-Anbieter", { exact: true }).selectOption("openrouter");
  await (await keyInput(dialog, "API-Key")).fill("fixture-central-key");
  await expect(dialog.getByLabel("Anbietermodell", { exact: true })).toHaveCount(0);
  controls.failConnection = true;
  await saveBar(page)
    .getByRole("button", { name: "Zugang speichern", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText("Fixture connection conflict");
  await expect(dialog.getByLabel("Name des Zugangs", { exact: true })).toHaveValue(
    "Shared OpenRouter",
  );
  controls.failConnection = false;
  await saveBar(page)
    .getByRole("button", { name: "Zugang speichern", exact: true })
    .click();
  await expect(saveBar(page)).toHaveCount(0);
  expect(
    controls.calls
      .filter(
        (call) => call.path === "/api/provider-connections" && call.method === "POST",
      )
      .at(-1).body,
  ).toEqual({
    name: "Shared OpenRouter",
    providerId: "openrouter",
    apiKey: "fixture-central-key",
  });
  await expect(page.locator("body")).not.toContainText("fixture-central-key");
  await openAccountItem(page, "Shared OpenRouter");
  await expect(await keyInput(accountDetail(page), "API-Key")).toHaveValue("");
  await expect(saveBar(page)).toHaveCount(0);
  expect(controls.calls.some((call) => call.method === "PATCH")).toBe(false);
});
test("mobile launch selects the CLI before compatible access and shares one connection across CLIs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const controls = await fixture(page);
  nativeAccounts(controls);
  controls.state.providerConnections = [
    {
      id: "router",
      name: "Shared OpenRouter",
      providerId: "openrouter",
      hasSecret: true,
      launchable: true,
      tools: ["codex", "claude", "opencode"],
    },
    {
      id: "zai",
      name: "Z.ai no Responses",
      providerId: "zai",
      hasSecret: true,
      launchable: true,
      tools: ["claude", "opencode"],
    },
  ];
  await page.goto(baseURL + "/");
  await openNewSession(page);
  await page.getByLabel("CLI", { exact: true }).selectOption("codex");
  const access = page.getByLabel("Zugang", { exact: true });
  await expect(access.locator('option[value="local-claude"]')).toHaveCount(0);
  await expect(access.locator('option[value="provider:zai"]')).toHaveCount(0);
  await access.selectOption("provider:router");
  await page.getByLabel("Anbietermodell", { exact: true }).click();
  await page.getByLabel("Modelle suchen", { exact: true }).fill("glm");
  await page.getByLabel("Anbietermodell", { exact: true }).selectOption("z-ai/glm-5.3");
  await expect(page.getByRole("group", { name: "Modellgrenzen" })).toContainText(
    "1.310.720",
  );
  await page.getByLabel("CLI", { exact: true }).selectOption("claude");
  await expect(access).toHaveValue("local-claude");
  await expect(page.getByLabel("Anbietermodell", { exact: true })).toHaveCount(0);
  await access.selectOption("provider:router");
  await page.getByLabel("Anbietermodell", { exact: true }).selectOption("z-ai/glm-5.3");
  await page.getByLabel("Arbeitsverzeichnis", { exact: true }).fill("/fixture");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Session starten", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const body = controls.calls.find(
    (call) => call.path === "/api/sessions" && call.method === "POST",
  ).body;
  expect(body).toMatchObject({
    tool: "claude",
    providerConnectionId: "router",
    providerModelId: "z-ai/glm-5.3",
    launchMode: "auto",
  });
  expect(body).not.toHaveProperty("accountId");
  expect(body).not.toHaveProperty("apiKey");
  await expect(page.locator(".session-heading")).toContainText("Shared OpenRouter");
  await expect(page.locator("body")).not.toContainText("internal-isolated-profile");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
});
test("missing keys cannot be selected or launched and native model IDs remain session-specific", async ({
  page,
}) => {
  const controls = await fixture(page);
  nativeAccounts(controls);
  controls.state.providerConnections = [
    {
      id: "no-key",
      name: "Missing key",
      providerId: "openrouter",
      hasSecret: false,
      launchable: false,
      tools: ["codex", "claude", "opencode"],
    },
  ];
  await page.goto(baseURL + "/");
  await openNewSession(page);
  const access = page.getByLabel("Zugang", { exact: true });
  await access.click();
  await expect(page.getByRole("option", { name: /Missing key/ })).toBeDisabled();
  await access.press("End");
  await access.press("Enter");
  await expect(access).toHaveValue("local-codex");
  await page
    .getByLabel("Natives Modell (optional)", { exact: true })
    .fill("native-model-fixture");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Session starten", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const body = controls.calls.find(
    (call) => call.path === "/api/sessions" && call.method === "POST",
  ).body;
  expect(body).toMatchObject({
    tool: "codex",
    accountId: "local-codex",
    nativeModelId: "native-model-fixture",
  });
  expect(body).not.toHaveProperty("providerConnectionId");
});
test("central connection rotation removal and deletion preserve one immutable provider identity", async ({
  page,
}) => {
  const controls = await fixture(page);
  nativeAccounts(controls);
  controls.state.providerConnections = [
    {
      id: "zai-one",
      name: "Shared Z.ai",
      providerId: "zai",
      hasSecret: true,
      launchable: true,
      tools: ["claude", "opencode"],
      responsesAccess: false,
    },
  ];
  await page.goto(baseURL + "/accounts");
  await openAccountItem(page, "Shared Z.ai");
  await expect(page.getByLabel("API-Anbieter", { exact: true })).toBeDisabled();
  await (await keyInput(accountDetail(page), "API-Key")).fill("fixture-rotation");
  await page.getByLabel("Responses-API-Zugang bestätigt", { exact: true }).check();
  await saveBar(page)
    .getByRole("button", { name: "Zugang speichern", exact: true })
    .click();
  await expect(saveBar(page)).toHaveCount(0);
  expect(controls.calls.filter((call) => call.method === "PATCH").at(-1).body).toEqual({
    name: "Shared Z.ai",
    apiKey: "fixture-rotation",
    responsesAccess: true,
  });
  // The rotated key is stored: the field returns to its status line.
  await expect(
    accountDetail(page).getByRole("button", { name: "Ersetzen", exact: true }),
  ).toBeVisible();
  await expect(accountDetail(page).getByLabel("API-Key", { exact: true })).toHaveCount(0);
  await expect(
    accountDetail(page).getByRole("group", { name: "Kompatible CLIs" }),
  ).toContainText("Codex");
  await accountDetail(page)
    .getByRole("button", { name: "Zugang löschen", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Provider-Zugang „Shared Z.ai“ und seinen gespeicherten Key löschen?",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await openAccountItem(page, "Shared Z.ai");
  await page.getByLabel("Gespeicherten API-Key entfernen", { exact: true }).check();
  await saveBar(page)
    .getByRole("button", { name: "Zugang speichern", exact: true })
    .click();
  await expect(accountRow(page, "Shared Z.ai")).toContainText("API-Key fehlt");
  expect(controls.calls.filter((call) => call.method === "PATCH").at(-1).body).toEqual({
    name: "Shared Z.ai",
    removeApiKey: true,
  });
  await accountDetail(page)
    .getByRole("button", { name: "Zugang löschen", exact: true })
    .click();
  // A keyless connection has no saved key to delete.
  await expect(page.getByRole("dialog")).toContainText(
    "Provider-Zugang „Shared Z.ai“ löschen?",
  );
  await expect(page.getByRole("dialog")).not.toContainText("Key");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Jetzt löschen", exact: true })
    .click();
  await expect(accountRow(page, "Shared Z.ai")).toHaveCount(0);
});

// Where each key is kept while the key vault is on (keyStorage on the records): a
// subtle line in the list row and under the key field, and the live `state` topic
// carries a change of the vault.
const endpointOn = (openaiBaseUrl, authHeader = null) => ({
  preset: "custom",
  openaiBaseUrl,
  anthropicBaseUrl: null,
  protocols: { messages: false, responses: false, chatCompletions: true },
  authHeader,
  models: [
    {
      modelId: "qwen3",
      label: "qwen3",
      contextTokens: 32768,
      outputTokens: null,
      source: "detected",
      contextEdited: false,
    },
  ],
  lastTest: null,
});
const storedConnections = () => [
  {
    id: "router",
    name: "Vault OpenRouter",
    providerId: "openrouter",
    hasSecret: true,
    launchable: true,
    tools: ["codex", "claude", "opencode"],
    keyStorage: "vault",
    keyFileReason: null,
  },
  {
    id: "gpu",
    name: "Local GPU",
    providerId: "endpoint",
    endpoint: endpointOn("http://127.0.0.1:11434/v1"),
    hasSecret: true,
    launchable: true,
    tools: ["codex", "opencode"],
    keyStorage: "file",
    keyFileReason: "plain-http",
  },
  {
    id: "lab",
    name: "Restored lab",
    providerId: "endpoint",
    endpoint: endpointOn("https://lab.example.test/v1"),
    hasSecret: true,
    launchable: true,
    tools: ["codex", "opencode"],
    keyStorage: "missing",
    keyFileReason: null,
  },
  {
    id: "zai",
    name: "File Z.ai",
    providerId: "zai",
    hasSecret: true,
    launchable: true,
    tools: ["claude", "opencode"],
    keyStorage: "file",
    keyFileReason: "no-forwarder",
  },
];
test("the connection list and page say where each key is kept and follow vault changes live in English", async ({
  page,
  liveStub,
}) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  const controls = await fixture(page);
  nativeAccounts(controls);
  controls.state.providerConnections = storedConnections();
  await page.goto(baseURL + "/accounts");
  await expect(accountRow(page, "Vault OpenRouter")).toContainText(
    "OpenRouter · Key in the key vault.",
  );
  await expect(accountRow(page, "Local GPU")).toContainText(
    "127.0.0.1:11434 · Key is a readable file: the endpoint uses plain HTTP, which the key vault does not send keys over.",
  );
  await expect(accountRow(page, "Restored lab")).toContainText(
    "lab.example.test · Key is no longer in the key vault. Edit the connection and enter the key again.",
  );
  await expect(accountRow(page, "File Z.ai")).toContainText(
    "Key is a readable file: the key vault has no HTTPS connection for it.",
  );
  await expect(page.locator(".accounts-hub")).not.toContainText("API key saved");
  if (process.env.KEY_STORAGE_SCREENSHOT)
    await page.screenshot({ path: process.env.KEY_STORAGE_SCREENSHOT });
  // A vault change pushes `state`; the row switches from "file" to "vault".
  await liveStub.waitForSubscribe("state");
  controls.state.providerConnections = controls.state.providerConnections.map((item) =>
    item.id === "zai" ? { ...item, keyStorage: "vault", keyFileReason: null } : item,
  );
  await liveStub.pushRest("state");
  await expect(accountRow(page, "File Z.ai")).toContainText("Key in the key vault.");
  await expect(accountRow(page, "File Z.ai")).not.toContainText("readable file");
  // The connection's page shows the line under the key, without a badge.
  const detail = await openAccountItem(page, "Restored lab");
  const line = detail.getByText(
    "Key is no longer in the key vault. Edit the connection and enter the key again.",
    { exact: true },
  );
  await expect(line).toBeVisible();
  await expect(line).toHaveClass("field-description");
  // A plain-HTTP endpoint names its reason on its page as well.
  await openAccountItem(page, "Local GPU");
  await expect(detail.getByText(/^Key is a readable file: the endpoint/)).toBeVisible();
});

// A key in the vault is bound to its header as well: changing it needs the key again;
// a plaintext key keeps the origin-only rule.
test("a vaulted endpoint key needs entering again when its auth header changes", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  const controls = await fixture(page);
  nativeAccounts(controls);
  controls.state.providerConnections = [
    {
      ...storedConnections()[2],
      name: "Vault lab",
      keyStorage: "vault",
    },
    {
      ...storedConnections()[2],
      id: "plain",
      name: "Plain lab",
      keyStorage: "file",
      keyFileReason: "outside-limits",
    },
  ];
  await page.goto(baseURL + "/accounts");
  for (const [name, blocked] of [
    ["Vault lab", true],
    ["Plain lab", false],
  ]) {
    const detail = await openAccountItem(page, name);
    const header = detail.getByLabel("Auth header name");
    if (!(await header.isVisible()))
      await detail.getByText("Advanced", { exact: true }).click();
    await header.fill("api-key");
    const hint = detail.getByText(
      "The address or the auth header changed. Enter the API key again or remove it.",
      { exact: true },
    );
    if (blocked) {
      await expect(hint).toBeVisible();
      await expect(
        saveBar(page).getByRole("button", { name: "Save connection", exact: true }),
      ).toBeDisabled();
    } else await expect(hint).toHaveCount(0);
    await saveBar(page).getByRole("button", { name: "Cancel", exact: true }).click();
  }
});

test("German: the storage lines of a connection and of a catalog-provider account", async ({
  page,
}) => {
  const controls = await fixture(page);
  nativeAccounts(controls);
  controls.state.providerConnections = storedConnections();
  await page.goto(baseURL + "/accounts");
  await expect(accountRow(page, "Vault OpenRouter")).toContainText(
    "Schlüssel im Key-Vault.",
  );
  await expect(accountRow(page, "Local GPU")).toContainText(
    "Schlüssel ist eine lesbare Datei: Der Endpunkt nutzt unverschlüsseltes HTTP, über das der Key-Vault keine Schlüssel sendet.",
  );
  await expect(accountRow(page, "Restored lab")).toContainText(
    "Der Schlüssel ist nicht mehr im Key-Vault. Bearbeite den Zugang und gib den Schlüssel erneut ein.",
  );
  controls.state.accounts = [
    {
      id: "router-account",
      name: "Router account",
      tool: "opencode",
      kind: "managed",
      hasSecret: true,
      provider: { id: "openrouter", modelId: "z-ai/glm-5.3" },
      keyStorage: "missing",
      keyFileReason: null,
    },
    {
      id: "vendor-account",
      name: "Vendor account",
      tool: "claude",
      kind: "managed",
      hasSecret: true,
      keyStorage: null,
      keyFileReason: null,
    },
  ];
  await page.goto(baseURL + "/coding/clis?tab=accounts");
  const detail = await openAccountItem(page, "Router account");
  await expect(
    detail.getByText(
      "Der Schlüssel ist nicht mehr im Key-Vault. Bearbeite das Konto und gib den Schlüssel erneut ein.",
      { exact: true },
    ),
  ).toBeVisible();
  // A vendor key (Anthropic on Claude) never shows a storage line.
  await openAccountItem(page, "Vendor account");
  await expect(accountDetail(page)).not.toContainText("Key-Vault");
  await expect(accountDetail(page)).not.toContainText("lesbare Datei");
});
