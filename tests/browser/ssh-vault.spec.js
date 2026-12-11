// Zugänge › SSH/SFTP-Zugänge › Schlüssel with the SSH key vault (ssh.vault topic,
// GET /api/ssh-vault): the file mode notice and its setup dialog, vault mode with its
// warnings and the key card without a download, and the "Sessions may use my own SSH
// agent" switch (preference sessionsUseOwnSshAgent).
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fixture } from "./ssh-fixture.js";
import { detail as card, openKey, showKeys } from "./ssh-settings-helpers.js";

const setupCommand =
  "sudo '/usr/local/bin/node' '/opt/agentpier/scripts/vault.mjs' install --user 'dev' --data-dir '/fixture/data'";
const exportCommand =
  "sudo '/usr/local/bin/node' '/opt/agentpier/scripts/vault.mjs' export --data-dir '/fixture/data'";
const setupAndRestartCommand = `${setupCommand} && '/opt/agentpier/bin/agentpier' service restart`;
const fileMode = {
  mode: "file",
  reachable: true,
  updateNeeded: false,
  passwordlessSudo: false,
  setupCommand,
  exportCommand,
  keysNeedingAttention: 0,
  passwordsNeedingAttention: 0,
};
const vaultMode = { ...fileMode, mode: "vault", passwordsInVault: true };

const fileNotice =
  "Sessions and agents run as your user and can read these key files, saved SFTP passwords, email passwords and API tokens.";
const vaultLine = "Your SSH keys and SFTP passwords are in the key vault.";
const switchLabel = "Sessions may use my own SSH agent";

/** The SSH fixture plus GET /api/ssh-vault answering `state.vault` (null: no answer). */
async function vaultFixture(page, vault, { english = true } = {}) {
  const state = await fixture(page);
  state.vault = vault;
  await page.route("**/api/ssh-vault", async (route) => {
    if (state.vault === null) return; // Never answers: the value stays unknown.
    if (state.vault === "error")
      return route.fulfill({ status: 500, json: { error: "Fixture outage" } });
    return route.fulfill({ json: state.vault });
  });
  if (english)
    await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  return state;
}

const notice = (page) => page.getByRole("region", { name: "SSH key vault" });
// The line's Details toggle (collapsed by default): the explanation, the advice about
// the own SSH agent and the export command live behind it.
const detailsToggle = (page, name = "Details") =>
  notice(page).getByRole("button", { name, exact: true });
async function openDetails(page, name) {
  await detailsToggle(page, name).click();
  await expect(detailsToggle(page, name)).toHaveAttribute("aria-expanded", "true");
}

test("file mode shows the notice and the setup command", async ({ page }) => {
  await vaultFixture(page, fileMode);
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  // One short line with the setup action; the explanation behind Details.
  await expect(notice(page)).toContainText(
    "Key vault not set up: sessions and agents can read keys, passwords and API tokens.",
  );
  await expect(notice(page)).not.toContainText(fileNotice);
  await openDetails(page);
  await expect(notice(page)).toContainText(fileNotice);
  await expect(notice(page)).toContainText("can be used but not read");
  await expect(notice(page)).not.toContainText(vaultLine);
  // The key card keeps today's download in file mode.
  await openKey(page, "Deployment key");
  await expect(
    card(page, "Deployment key").getByRole("button", {
      name: "Download private key",
      exact: true,
    }),
  ).toBeVisible();
  await notice(page).getByRole("button", { name: "Set up vault", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Set up the SSH key vault" });
  await expect(dialog).toBeVisible();
  // The command exactly as the server built it, read-only, with a copy action.
  await expect(dialog.getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Copy command", exact: true }).click();
  expect(await page.evaluate(() => window.copiedText)).toBe(setupCommand);
  await expect(dialog).toContainText("administrator rights (sudo)");
  await expect(dialog).toContainText("restart AgentPier");
  await expect(dialog).toContainText(
    "moves the keys, SFTP passwords, email passwords and API tokens into the vault",
  );
  await expect(dialog).toContainText("stay marked");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("a server run as the installed service shows the command that also restarts it", async ({
  page,
}) => {
  await vaultFixture(page, { ...fileMode, setupAndRestartCommand });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await notice(page).getByRole("button", { name: "Set up vault", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Set up the SSH key vault" });
  await expect(dialog.getByLabel("Setup command", { exact: true })).toHaveText(
    setupAndRestartCommand,
  );
  await dialog.getByRole("button", { name: "Copy command", exact: true }).click();
  expect(await page.evaluate(() => window.copiedText)).toBe(setupAndRestartCommand);
  await expect(dialog).toContainText(
    "The command then restarts AgentPier; running sessions keep going.",
  );
  await expect(dialog).not.toContainText("Afterwards, restart AgentPier");
});

test("an update that needs a restart chains it; a reload-only one does not", async ({
  page,
  liveStub,
}) => {
  const state = await vaultFixture(page, {
    ...vaultMode,
    updateNeeded: true,
    vaultProtocol: 8,
    setupAndRestartCommand,
  });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page)).toContainText(
    "Run the setup command again. It also restarts AgentPier, which moves the remaining files; running sessions keep going:",
  );
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
    setupAndRestartCommand,
  );
  await expect(notice(page)).not.toContainText("then restart AgentPier");
  // Protocol 9 and an unknown access key need only the install and a reload.
  for (const vault of [
    { ...vaultMode, updateNeeded: true, vaultProtocol: 9, setupAndRestartCommand },
    { ...vaultMode, vaultProtocol: 10, accessKeyUnknown: true, setupAndRestartCommand },
  ]) {
    state.vault = vault;
    await liveStub.pushRest("ssh.vault");
    await expect(notice(page)).toContainText(
      "After the command has finished, reload this page.",
    );
    await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
      setupCommand,
    );
  }
});

test("vault mode is one line with counts; details are collapsed until asked for", async ({
  page,
}) => {
  await vaultFixture(page, {
    ...vaultMode,
    keysInVault: 1,
    sftpPasswordsInVault: 2,
    mailPasswordsInVault: 1,
    tokensInVault: 4,
    passwordlessSudo: true,
  });
  await page.goto(baseURL + "/settings/ssh");
  await expect(notice(page)).toContainText(
    "Key vault active · 4 logins, 3 passwords, 1 key",
  );
  await expect(detailsToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(notice(page)).not.toContainText(vaultLine);
  await expect(notice(page).getByLabel("Export command", { exact: true })).toHaveCount(0);
  // A warning that needs action stays visible while the details are shut.
  await expect(notice(page).getByRole("status")).toContainText("without a password");
  await openDetails(page);
  await expect(notice(page)).toContainText(vaultLine);
  await expect(notice(page).getByLabel("Export command", { exact: true })).toHaveText(
    exportCommand,
  );
  await detailsToggle(page).click();
  await expect(detailsToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(notice(page)).not.toContainText(vaultLine);
});

test("the line also heads Connections, once per page, with its setup action", async ({
  page,
}) => {
  await vaultFixture(page, fileMode);
  await page.goto(baseURL + "/connections?section=mail");
  await expect(notice(page)).toHaveCount(1);
  await expect(notice(page)).toContainText("Key vault not set up");
  await notice(page).getByRole("button", { name: "Set up vault", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Set up the SSH key vault" });
  await expect(dialog.getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  // SSH/SFTP accesses show the same line themselves: still one on the page.
  await page.goto(baseURL + "/connections?section=ssh");
  await expect(page.getByRole("tab", { name: /^Keys/ })).toBeVisible();
  await expect(notice(page)).toHaveCount(1);
  // Phones show it above the categories, not in a category's list.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseURL + "/connections");
  await expect(notice(page)).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Categories" })).toBeVisible();
  await page.goto(baseURL + "/connections?section=mail");
  await expect(
    page.getByRole("heading", { name: "Email accounts", exact: true }),
  ).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test("vault mode hides the key download and shows the pre-vault badge", async ({
  page,
}) => {
  const state = await vaultFixture(page, vaultMode);
  state.keys[0] = { ...state.keys[0], preVault: true, needsAttention: false };
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(vaultLine);
  await expect(notice(page)).toContainText("cannot read them");
  await expect(notice(page)).not.toContainText(fileNotice);
  await expect(notice(page).getByRole("button", { name: "Set up vault" })).toHaveCount(0);
  await openKey(page, "Deployment key");
  const keyCard = card(page, "Deployment key");
  await expect(
    keyCard.getByRole("button", { name: "Download private key", exact: true }),
  ).toHaveCount(0);
  await expect(keyCard).toContainText("cannot be downloaded from the vault");
  await expect(keyCard).toContainText(
    "Export keys, passwords and API tokens back to files",
  );
  await expect(keyCard).not.toContainText("npm run vault");
  await expect(
    keyCard.getByText("Created before the vault", { exact: true }),
  ).toBeVisible();
  await expect(keyCard).toContainText("Replace it with a new key");
  await expect(keyCard.getByText("Needs attention", { exact: true })).toHaveCount(0);
  // Edit and Delete stay.
  await expect(keyCard.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await expect(
    keyCard.getByRole("button", { name: "Delete", exact: true }),
  ).toBeVisible();
});

test("vault mode offers the server's export command once, in the line's details", async ({
  page,
}) => {
  await vaultFixture(page, vaultMode);
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page).getByLabel("Export command", { exact: true })).toHaveCount(0);
  await openDetails(page);
  await expect(
    notice(page).getByRole("region", {
      name: "Export keys, passwords and API tokens back to files",
    }),
  ).toBeVisible();
  // Read-only, exactly the value's command, with a copy action.
  await expect(notice(page).getByLabel("Export command", { exact: true })).toHaveText(
    exportCommand,
  );
  await expect(notice(page).getByRole("textbox")).toHaveCount(0);
  await notice(page).getByRole("button", { name: "Copy command", exact: true }).click();
  expect(await page.evaluate(() => window.copiedText)).toBe(exportCommand);
  await expect(notice(page)).toContainText("administrator rights (sudo)");
});

test("without an export command the card says so without naming one", async ({
  page,
}) => {
  const value = { ...vaultMode };
  delete value.exportCommand;
  await vaultFixture(page, value);
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(vaultLine);
  await expect(
    notice(page).getByText("Export keys, passwords and API tokens back to files"),
  ).toHaveCount(0);
  await openKey(page, "Deployment key");
  const keyCard = card(page, "Deployment key");
  await expect(keyCard).toContainText(
    "An administrator can export all keys, passwords and API tokens back to files.",
  );
  await expect(keyCard).not.toContainText(
    "Export keys, passwords and API tokens back to files",
  );
  // The fingerprint is the card's only code.
  await expect(keyCard.locator("code")).toHaveText(["SHA256:public"]);
  await expect(keyCard).not.toContainText(/vault\.mjs|npm run vault/);
});

test("without a setup command there is no dead button and no empty field", async ({
  page,
  liveStub,
}) => {
  const state = await vaultFixture(page, { ...fileMode, setupCommand: "" });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(fileNotice);
  await expect(notice(page).getByRole("button", { name: "Set up vault" })).toHaveCount(0);
  state.vault = { ...vaultMode, updateNeeded: true, setupCommand: undefined };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("older than this AgentPier version needs");
  await expect(notice(page).getByLabel("Setup command")).toHaveCount(0);
  await expect(notice(page)).not.toContainText("Run the setup command again");
  await expect(notice(page)).not.toContainText("then restart AgentPier");
});

test("an unreachable vault shows the warning", async ({ page, liveStub }) => {
  const state = await vaultFixture(page, vaultMode);
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page)).toContainText("Key vault active");
  await expect(notice(page)).not.toContainText("dev.agentpier.vault");
  // The topic pushes the change; the page follows without a reload.
  state.vault = { ...vaultMode, reachable: false };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("dev.agentpier.vault");
  await expect(notice(page)).toContainText("does not fall back to files");
});

test("vault warnings: update, passwordless sudo and keys needing attention", async ({
  page,
}) => {
  const state = await vaultFixture(page, {
    ...vaultMode,
    updateNeeded: true,
    passwordlessSudo: true,
    keysNeedingAttention: 2,
  });
  state.keys[0] = { ...state.keys[0], preVault: true, needsAttention: true };
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page)).toContainText("older than this AgentPier version needs");
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  await expect(notice(page)).toContainText("without a password");
  await expect(notice(page)).toContainText("2 keys could not be moved into the vault");
  await openKey(page, "Deployment key");
  await expect(
    card(page, "Deployment key").getByText("Needs attention", { exact: true }),
  ).toBeVisible();
});

test("vault mode says keys and passwords are in the vault and counts passwords needing attention", async ({
  page,
  liveStub,
}) => {
  const state = await vaultFixture(page, { ...vaultMode, passwordsNeedingAttention: 2 });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(
    "Your SSH keys and SFTP passwords are in the key vault. Sessions and agents can use them but cannot read them.",
  );
  const warnings = notice(page).getByRole("status");
  await expect(warnings).toContainText(
    "2 SFTP passwords are not in the key vault. Restart AgentPier to move them there; if they stay marked “Needs attention”, enter them again in their SFTP accesses.",
  );
  await expect(warnings).not.toContainText("keys could not be moved");
  state.vault = { ...vaultMode, passwordsNeedingAttention: 1 };
  await liveStub.pushRest("ssh.vault");
  await expect(warnings).toContainText(
    "1 SFTP password is not in the key vault. Restart AgentPier to move it there; if it stays marked “Needs attention”, enter it again in its SFTP access.",
  );
  state.vault = vaultMode;
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).not.toContainText("not in the key vault");
});

test("a vault that serves no relay says only the keys are in it", async ({ page }) => {
  await vaultFixture(page, { ...vaultMode, passwordsInVault: false });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(
    "Your SSH keys are in the key vault. Sessions and agents can use them but cannot read them.",
  );
  await expect(notice(page)).not.toContainText("SFTP passwords are in the key vault");
});

test("an unreachable vault hides the password warning", async ({ page, liveStub }) => {
  const state = await vaultFixture(page, { ...vaultMode, passwordsNeedingAttention: 1 });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page)).toContainText("1 SFTP password is not in the key vault");
  state.vault = { ...vaultMode, passwordsNeedingAttention: 1, reachable: false };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("dev.agentpier.vault");
  await expect(notice(page)).not.toContainText("not in the key vault");
});

test("an access key the vault does not know or refuses asks for the setup command", async ({
  page,
  liveStub,
}) => {
  const state = await vaultFixture(page, { ...vaultMode, accessKeyUnknown: true });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page)).toContainText(
    "The key vault does not know this installation's access key, so it refuses every request. Run the setup command again:",
  );
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  // The topic pushes a refused key; the page names why, with the same command.
  state.vault = { ...vaultMode, accessKeyRefused: true };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("This happens when the key file was replaced");
  await expect(notice(page)).toContainText(
    "After the command has finished, reload this page.",
  );
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  // An unusable key file names its folder and what to do before the setup command.
  state.vault = {
    ...vaultMode,
    accessKeyUnknown: true,
    accessKeyUnusable: { folder: "/fixture/data/vault-access", reason: "folder-mode" },
  };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText(
    "The access key file in /fixture/data/vault-access cannot be used (folder-mode).",
  );
  await expect(notice(page)).not.toContainText("does not know this installation");
  await expect(notice(page)).toContainText("If the file itself is damaged");
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  // While the vault needs its update, only the update speaks.
  state.vault = { ...vaultMode, updateNeeded: true, accessKeyUnknown: true };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("older than this AgentPier version needs");
  await expect(notice(page)).not.toContainText("does not know this installation");
  // A protocol 9 vault holds everything; it only does not check who uses it yet.
  state.vault = { ...vaultMode, updateNeeded: true, vaultProtocol: 9 };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("does not yet check who uses it");
  await expect(notice(page)).not.toContainText("stay in files");
  await expect(notice(page)).not.toContainText("then restart AgentPier");
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveText(
    setupCommand,
  );
  await expect(notice(page)).toContainText(
    "After the command has finished, reload this page.",
  );
  // An older vault and an unusable key file: the command shows once.
  state.vault = {
    ...vaultMode,
    updateNeeded: true,
    vaultProtocol: 8,
    accessKeyUnusable: { folder: "/fixture/data/vault-access", reason: "folder-mode" },
  };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("older than this AgentPier version needs");
  await expect(notice(page)).toContainText(
    "Until the file can be used, the setup command does not help.",
  );
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveCount(1);
  // Without a command the unusable text ends its sentence, with no dangling colon.
  state.vault = {
    ...vaultMode,
    setupCommand: undefined,
    accessKeyUnusable: { folder: "/fixture/data/vault-access", reason: "folder-mode" },
  };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("the setup command does not help.");
  await expect(notice(page)).not.toContainText("does not help:");
  await expect(notice(page).getByLabel("Setup command", { exact: true })).toHaveCount(0);
});

test("an older vault keeps the passwords in files and says so", async ({ page }) => {
  await vaultFixture(page, { ...vaultMode, updateNeeded: true, passwordsInVault: false });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(
    "Your SSH keys are in the key vault. Sessions and agents can use them but cannot read them.",
  );
  await expect(notice(page)).not.toContainText("SFTP passwords are in the key vault");
  await expect(notice(page)).toContainText(
    "Until it is updated, email passwords and, with an even older vault, SFTP passwords or API tokens stay in files that sessions and agents can read.",
  );
  await expect(notice(page)).toContainText(
    "Run the setup command again, then restart AgentPier:",
  );
});

const tokenFields = {
  tokensInVault: 0,
  tokensNeedingAttention: 0,
  tokensLeftAsFiles: 0,
  tokensFileReason: null,
};

test("vault mode names the tokens in the vault", async ({ page }) => {
  await vaultFixture(page, { ...vaultMode, ...tokenFields, tokensInVault: 3 });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(
    "3 API tokens (GitHub, Plane, Telegram bots, agents' own Telegram bots, speech, web search, provider keys, MCP server headers, MCP OAuth logins) are in the key vault. AgentPier can use them but cannot read them.",
  );
});

test("a token the vault lacks is a warning, but not while the vault is unreachable", async ({
  page,
  liveStub,
}) => {
  const state = await vaultFixture(page, {
    ...vaultMode,
    ...tokenFields,
    tokensNeedingAttention: 1,
  });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await expect(notice(page).getByRole("status")).toContainText(
    "1 API token is no longer in the key vault. Enter it again where it is used (GitHub connection, ticket connection, Telegram channel, an agent's own Telegram bot, speech settings, web search settings, provider connection, account or an MCP server).",
  );
  state.vault = { ...state.vault, reachable: false };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).toContainText("dev.agentpier.vault");
  await expect(notice(page)).not.toContainText("API token is no longer");
});

for (const [reason, text] of [
  ["update-needed", "The installed key vault is too old for API tokens."],
  ["no-forwarder", "The key vault does not serve its connection for API tokens"],
  ["proxy-or-ca", "AgentPier runs with a proxy or its own certificate authority"],
  ["outside-limits", "Some API tokens are too short or too long, or contain characters"],
  [
    "update-recovery",
    "Telegram bot tokens stay files until the pending agent update is recovered.",
  ],
  ["login-renewal", "MCP OAuth logins made before this version move into the key vault"],
  ["login-own-reason", "An MCP OAuth login stays a file; its server under Connections"],
  [null, "Restart AgentPier to move API tokens into the key vault."],
])
  test(`tokens left as files show their count and the reason ${reason}`, async ({
    page,
  }) => {
    await vaultFixture(page, {
      ...vaultMode,
      ...tokenFields,
      tokensLeftAsFiles: 2,
      tokensFileReason: reason,
    });
    await page.goto(baseURL + "/settings/ssh");
    await showKeys(page);
    const warnings = notice(page).getByRole("status");
    await expect(warnings).toContainText("2 API tokens are still readable files.");
    await expect(warnings).toContainText(text);
  });

test("a proxy is named when every token is in the vault, other reasons are not", async ({
  page,
  liveStub,
}) => {
  const state = await vaultFixture(page, {
    ...vaultMode,
    ...tokenFields,
    tokensInVault: 3,
    tokensFileReason: "proxy-or-ca",
  });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const warnings = notice(page).getByRole("status");
  await expect(warnings).toContainText(
    "AgentPier runs with a proxy or its own certificate authority",
  );
  await expect(warnings).not.toContainText("still readable file");
  state.vault = { ...state.vault, tokensFileReason: "no-forwarder" };
  await liveStub.pushRest("ssh.vault");
  await expect(notice(page)).not.toContainText("proxy");
  await expect(notice(page)).not.toContainText("does not serve its connection");
  await openDetails(page);
  await expect(notice(page)).toContainText(
    "3 API tokens (GitHub, Plane, Telegram bots, agents' own Telegram bots, speech, web search, provider keys, MCP server headers, MCP OAuth logins)",
  );
});

test("the update advice is not repeated for tokens", async ({ page }) => {
  await vaultFixture(page, {
    ...vaultMode,
    ...tokenFields,
    updateNeeded: true,
    tokensLeftAsFiles: 1,
    tokensFileReason: "update-needed",
  });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const warnings = notice(page).getByRole("status");
  await expect(warnings).toContainText("1 API token is still a readable file.");
  await expect(warnings).toContainText("Run the setup command again");
  await expect(warnings).not.toContainText("too old for API tokens");
});

test("without tokens the notice has no token text", async ({ page }) => {
  await vaultFixture(page, { ...vaultMode, ...tokenFields });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(vaultLine);
  await expect(notice(page)).not.toContainText("API tokens (Plane");
  await expect(notice(page)).not.toContainText("API token is");
  await expect(notice(page)).not.toContainText("still readable file");
});

test("the token texts read correctly in German", async ({ page }) => {
  await vaultFixture(
    page,
    { ...vaultMode, ...tokenFields, tokensInVault: 1, tokensLeftAsFiles: 2 },
    { english: false },
  );
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const region = page.getByRole("region", { name: "SSH-Key-Vault" });
  await expect(region).toContainText("Key-Vault aktiv · 1 Zugang, 0 Passwörter");
  await region.getByRole("button", { name: "Details", exact: true }).click();
  await expect(region).toContainText(
    "1 API-Token (GitHub, Plane, Telegram-Bot, eigener Telegram-Bot eines Agenten, Sprachausgabe, Websuche, Provider-Schlüssel, MCP-Server-Header oder MCP-OAuth-Anmeldung) liegt im Key-Vault.",
  );
  await expect(region).toContainText("2 API-Tokens sind noch lesbare Dateien.");
  await expect(region).toContainText(
    "Starte AgentPier neu, um API-Tokens in den Key-Vault zu verschieben.",
  );
});

for (const [name, vault] of [
  ["while it loads", null],
  ["after a failed read", "error"],
])
  test(`an unknown vault state ${name} shows neither notice and keeps the key card`, async ({
    page,
  }) => {
    await vaultFixture(page, vault);
    await page.goto(baseURL + "/settings/ssh");
    await openKey(page, "Deployment key");
    const keyCard = card(page, "Deployment key");
    await expect(
      keyCard.getByRole("button", { name: "Download private key", exact: true }),
    ).toBeVisible();
    await expect(keyCard).not.toContainText("cannot be downloaded from the vault");
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByText(fileNotice)).toHaveCount(0);
    await expect(page.getByText(vaultLine)).toHaveCount(0);
  });

test("the own-agent switch saves and survives a reload", async ({ page }) => {
  const state = await vaultFixture(page, fileMode);
  await page.goto(baseURL + "/settings/ssh");
  const toggle = page.getByRole("switch", { name: switchLabel });
  await expect(toggle).toBeChecked();
  await expect(
    page.getByText("use, but not read, every key your own ssh-agent"),
  ).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect
    .poll(() =>
      state.base.calls.find(
        (call) => call.path === "/preferences" && call.method === "PATCH",
      ),
    )
    .toMatchObject({ body: { sessionsUseOwnSshAgent: false } });
  await page.reload();
  await expect(page.getByRole("switch", { name: switchLabel })).not.toBeChecked();
  // A failed save says so and shows the stored value again.
  state.base.fail = "/preferences";
  await page.getByRole("switch", { name: switchLabel }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Fixture conflict" }),
  ).toBeVisible();
  await expect(page.getByRole("switch", { name: switchLabel })).not.toBeChecked();
});

test("vault mode recommends switching the own agent off only while it is on", async ({
  page,
}) => {
  const state = await vaultFixture(page, vaultMode);
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const advice = "switch it off";
  await openDetails(page);
  await expect(notice(page)).toContainText(advice);
  await page.getByRole("switch", { name: switchLabel }).click();
  await expect(page.getByRole("switch", { name: switchLabel })).not.toBeChecked();
  await expect(notice(page)).not.toContainText(advice);
  await page.reload();
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(vaultLine);
  await expect(notice(page)).not.toContainText(advice);
  expect(state.base.preferences.sessionsUseOwnSshAgent).toBe(false);
});

test("the page reads correctly in English", async ({ page }) => {
  await vaultFixture(page, fileMode);
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const german = /Schlüssel|Vault einrichten|Sessions dürfen|Befehl|Rechner/;
  await expect(notice(page)).not.toContainText(german);
  await expect(page.getByRole("switch", { name: switchLabel })).toBeVisible();
  await notice(page).getByRole("button", { name: "Set up vault", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Set up the SSH key vault" });
  await expect(dialog).not.toContainText(german);
});

test("the page reads correctly in German", async ({ page }) => {
  await vaultFixture(
    page,
    { ...vaultMode, passwordsNeedingAttention: 1 },
    { english: false },
  );
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const region = page.getByRole("region", { name: "SSH-Key-Vault" });
  await region.getByRole("button", { name: "Details", exact: true }).click();
  await expect(region).toContainText(
    "Deine SSH-Schlüssel und SFTP-Passwörter liegen im Key-Vault.",
  );
  await expect(region.getByRole("status")).toContainText(
    "1 SFTP-Passwort liegt nicht im Key-Vault. Starte AgentPier neu, um es dorthin zu verschieben; bleibt es mit „Bitte prüfen“ markiert, gib es im SFTP-Zugang erneut ein.",
  );
  await expect(
    page.getByRole("switch", { name: "Sessions dürfen meinen eigenen SSH-Agent nutzen" }),
  ).toBeChecked();
});

// Pull request screenshots: SSH_VAULT_SCREENSHOTS=<folder> npx playwright test …
test("screenshots for the pull request", async ({ page }) => {
  const folder = process.env.SSH_VAULT_SCREENSHOTS;
  test.skip(!folder, "only with SSH_VAULT_SCREENSHOTS");
  const state = await vaultFixture(page, fileMode);
  state.keys.push({
    ...state.keys[0],
    id: "key-two",
    name: "Release signing",
    fingerprint: "SHA256:release",
  });
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  await openDetails(page);
  await expect(notice(page)).toContainText(fileNotice);
  await page.screenshot({ path: `${folder}/ssh-vault-file-mode.png` });
  state.vault = { ...vaultMode, passwordlessSudo: true, keysNeedingAttention: 1 };
  state.keys[0] = { ...state.keys[0], preVault: true, needsAttention: true };
  state.keys[1] = { ...state.keys[1], preVault: true };
  await page.reload();
  await showKeys(page);
  await openKey(page, "Deployment key");
  await openDetails(page);
  await expect(notice(page)).toContainText(vaultLine);
  await page.screenshot({ path: `${folder}/ssh-vault-vault-mode.png` });
  state.vault = { ...vaultMode, passwordsNeedingAttention: 1 };
  await page.reload();
  await showKeys(page);
  await expect(notice(page).getByRole("status")).toContainText("SFTP password");
  await notice(page).screenshot({ path: `${folder}/ssh-vault-passwords-notice-en.png` });
  state.vault = { ...vaultMode, updateNeeded: true, passwordsInVault: false };
  await page.reload();
  await showKeys(page);
  await expect(notice(page)).toContainText("API tokens stay in files");
  await notice(page).screenshot({ path: `${folder}/ssh-vault-update-needed-en.png` });
});

test("German screenshot of the password warning for the pull request", async ({
  page,
}) => {
  const folder = process.env.SSH_VAULT_SCREENSHOTS;
  test.skip(!folder, "only with SSH_VAULT_SCREENSHOTS");
  const state = await vaultFixture(
    page,
    { ...vaultMode, passwordsNeedingAttention: 1 },
    { english: false },
  );
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const region = page.getByRole("region", { name: "SSH-Key-Vault" });
  await expect(region.getByRole("status")).toContainText("SFTP-Passwort");
  await region.screenshot({ path: `${folder}/ssh-vault-passwords-notice-de.png` });
  state.vault = { ...vaultMode, updateNeeded: true, passwordsInVault: false };
  await page.reload();
  await showKeys(page);
  await expect(region).toContainText("API-Tokens weiter in Dateien");
  await region.screenshot({ path: `${folder}/ssh-vault-update-needed-de.png` });
});

test("an older vault reads correctly in German", async ({ page }) => {
  await vaultFixture(
    page,
    { ...vaultMode, updateNeeded: true, passwordsInVault: false },
    { english: false },
  );
  await page.goto(baseURL + "/settings/ssh");
  await showKeys(page);
  const region = page.getByRole("region", { name: "SSH-Key-Vault" });
  await region.getByRole("button", { name: "Details", exact: true }).click();
  await expect(region).toContainText(
    "Deine SSH-Schlüssel liegen im Key-Vault. Sessions und Agenten können sie nutzen, aber nicht lesen.",
  );
  await expect(region).toContainText(
    "Bis er aktualisiert ist, liegen E-Mail-Passwörter und bei einem noch älteren Vault auch SFTP-Passwörter oder API-Tokens weiter in Dateien, die Sessions und Agenten lesen können.",
  );
  await expect(region).toContainText(
    "Führe den Einrichtungsbefehl erneut aus und starte AgentPier danach neu:",
  );
});

for (const english of [true, false])
  test(`screenshots of the vault notice and setup dialog in ${english ? "English" : "German"}`, async ({
    page,
  }) => {
    const folder = process.env.SSH_VAULT_SCREENSHOTS;
    test.skip(!folder, "only with SSH_VAULT_SCREENSHOTS");
    const lang = english ? "en" : "de";
    const state = await vaultFixture(
      page,
      { ...vaultMode, passwordsNeedingAttention: 2 },
      { english },
    );
    const region = page.getByRole("region", {
      name: english ? "SSH key vault" : "SSH-Key-Vault",
    });
    const shoot = async (name) =>
      region.screenshot({ path: `${folder}/vault-notice-${name}-${lang}.png` });
    await page.goto(baseURL + "/settings/ssh");
    await showKeys(page);
    await expect(region.getByRole("status")).toContainText(
      english ? "Restart AgentPier" : "Starte AgentPier neu",
    );
    await shoot("passwords");
    state.vault = { ...vaultMode, updateNeeded: true, passwordsInVault: false };
    await page.reload();
    await showKeys(page);
    await expect(region).toContainText(
      english
        ? "Run the setup command again, then restart AgentPier:"
        : "Führe den Einrichtungsbefehl erneut aus und starte AgentPier danach neu:",
    );
    await shoot("update-needed");
    state.vault = { ...vaultMode, reachable: false, passwordsNeedingAttention: 2 };
    await page.reload();
    await showKeys(page);
    await expect(region.getByRole("status")).toContainText(
      english ? "does not answer" : "antwortet nicht",
    );
    await shoot("unreachable");
    state.vault = fileMode;
    await page.reload();
    await showKeys(page);
    await region
      .getByRole("button", { name: english ? "Set up vault" : "Vault einrichten" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(
      english ? "restart AgentPier" : "Starte AgentPier",
    );
    await dialog.screenshot({ path: `${folder}/vault-setup-dialog-${lang}.png` });
  });
