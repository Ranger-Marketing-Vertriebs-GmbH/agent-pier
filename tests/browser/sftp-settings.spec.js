import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { setupAssistantSettings as setup } from "../helpers/assistant-settings-browser.js";
import { settingsPath } from "../helpers/agent-settings-page.js";
import { catalog, opnsense } from "./assistant-ssh-fixture.js";
import { fixture } from "./ssh-fixture.js";
import { openAccess, showAccesses } from "./ssh-settings-helpers.js";

const sftpHost = (state, extra = {}) => ({
  ...state.access,
  id: "sftp-one",
  name: "Files box",
  host: "files.example.test",
  username: "uploader",
  type: "sftp",
  auth: "password",
  keyId: null,
  keyName: null,
  publicKey: null,
  remoteRoot: "/srv/files",
  hasPassword: true,
  ...extra,
});

async function english(page) {
  await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
}

const vaultMode = {
  mode: "vault",
  reachable: true,
  updateNeeded: false,
  passwordlessSudo: false,
  keysNeedingAttention: 0,
  passwordsNeedingAttention: 0,
  passwordsInVault: true,
};

/** GET /api/ssh-vault (the ssh.vault topic's read) answering `vault`. */
async function vaultState(page, vault = vaultMode) {
  await page.route("**/api/ssh-vault", (route) => route.fulfill({ json: vault }));
}

const rebindHint =
  "The key vault binds the password to this server. Enter it again when you change the host, port, username or host key.";
const missingHint =
  "The saved password is not available, for example after restoring a backup on another computer. Enter it again.";

/** Opens Edit of "Files box" and changes its host to `host`, with the new host key. */
async function changeHost(page, host, { edit = "Edit", fetch = "Fetch host key" } = {}) {
  await openAccess(page, "Files box");
  await page.getByRole("button", { name: edit, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Host", { exact: true }).fill(host);
  await dialog.getByRole("button", { name: fetch }).click();
  await dialog.getByRole("checkbox").check();
  return dialog;
}

async function fillHost(page) {
  await page.getByLabel("Name", { exact: true }).fill("Files box");
  await page.getByLabel("Host", { exact: true }).fill("files.example.test");
  await page.getByLabel("Username", { exact: true }).fill("uploader");
}

test("adds a password SFTP host", async ({ page }) => {
  const state = await fixture(page);
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await page.getByRole("button", { name: "Add access", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "SFTP", exact: true }).check();
  await expect(dialog.getByRole("radiogroup", { name: "Sign-in" })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "SSH key" })).toHaveCount(0);
  await fillHost(page);
  await dialog.locator("input[type=password]").fill("fixture-secret");
  await dialog.getByLabel("Allowed remote folder").fill("/srv/files");
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await page.screenshot({ path: ".cache/sftp-settings-form-en.png" });
  await dialog.getByRole("checkbox").check();
  await expect(save).toBeEnabled();
  await save.click();
  const post = state.calls.find(
    (call) => call.method === "POST" && call.path === "/api/ssh-accesses",
  );
  expect(post.body).toMatchObject({
    type: "sftp",
    auth: "password",
    password: "fixture-secret",
    remoteRoot: "/srv/files",
    username: "uploader",
    hostKey: state.access.hostKey,
  });
  expect(post.body.keyId).toBeUndefined();
  const button = page.getByRole("button", { name: "Files box", exact: true });
  const row = page.locator(".long-list-row").filter({ has: button });
  await expect(row).toContainText("SFTP");
  await expect(row).toContainText("/srv/files");
  await button.click();
  await page.screenshot({ path: ".cache/sftp-settings-list-en.png" });
});

test("SSH hosts keep the plain SSH request", async ({ page }) => {
  const state = await fixture(page);
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await page.getByRole("button", { name: "Add access", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await fillHost(page);
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const post = state.calls.find(
    (call) => call.method === "POST" && call.path === "/api/ssh-accesses",
  );
  expect(Object.keys(post.body).sort()).toEqual(
    [
      "hostKey",
      "host",
      "interactiveShell",
      "keyId",
      "legacyAlgorithms",
      "name",
      "port",
      "projectId",
      "username",
    ].sort(),
  );
});

test("edit form never shows the saved password", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [sftpHost(state)];
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await openAccess(page, "Files box");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio", { name: "SSH", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("radio", { name: "SFTP", exact: true })).toBeChecked();
  const password = dialog.locator("input[type=password]");
  await expect(password).toHaveValue("");
  await expect(password).toHaveAttribute("type", "password");
  await expect(password).not.toHaveAttribute("required", "");
  await expect(
    dialog.getByText("Saved. Enter a new password to replace it."),
  ).toBeVisible();
  await dialog.getByLabel("Allowed remote folder").fill("");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const patch = state.calls.find((call) => call.method === "PATCH");
  expect(patch.body).toMatchObject({ auth: "password", remoteRoot: "" });
  expect(patch.body).not.toHaveProperty("password");
  expect(patch.body).not.toHaveProperty("type");
});

test("key sign-in offers saved keys", async ({ page }) => {
  const state = await fixture(page);
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await page.getByRole("button", { name: "Add access", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "SFTP", exact: true }).check();
  await dialog.getByRole("radio", { name: "Key", exact: true }).check();
  await expect(dialog.locator("input[type=password]")).toHaveCount(0);
  await expect(dialog.getByRole("combobox", { name: "SSH key" })).toHaveValue("key-one");
  await fillHost(page);
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  const post = state.calls.find(
    (call) => call.method === "POST" && call.path === "/api/ssh-accesses",
  );
  expect(post.body).toMatchObject({ type: "sftp", auth: "key", keyId: "key-one" });
  expect(post.body).not.toHaveProperty("password");
});

test("a host whose key was deleted needs a new key before Save", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [
    sftpHost(state, {
      auth: "key",
      keyId: "key-gone",
      keyName: null,
      keyMissing: true,
      hasPassword: false,
    }),
  ];
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  const button = page.getByRole("button", { name: "Files box", exact: true });
  const row = page.locator(".long-list-row").filter({ has: button });
  await expect(row).toContainText("Key deleted");
  await openAccess(page, "Files box");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const key = dialog.getByRole("combobox", { name: "SSH key" });
  await expect(key).toHaveValue("");
  await expect(
    dialog.getByText("The key of this host was deleted. Choose another key."),
  ).toBeVisible();
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await key.selectOption("key-one");
  await expect(save).toBeEnabled();
  await save.click();
  const patch = state.calls.find((call) => call.method === "PATCH");
  expect(patch.body).toMatchObject({ auth: "key", keyId: "key-one" });
});

test("test connection reports success", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [sftpHost(state)];
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await showAccesses(page);
  await page.getByRole("button", { name: "Files box", exact: true }).click();
  const card = page.getByRole("article");
  await expect(card).toContainText("/srv/files");
  await expect(card.getByRole("button", { name: "Copy public key" })).toHaveCount(0);
  await card.getByRole("button", { name: "Test connection", exact: true }).click();
  await expect(card.getByText("Connection successful")).toBeVisible();
  expect(
    state.calls.filter((call) => call.path === "/api/ssh-accesses/sftp-one/test"),
  ).toHaveLength(1);
});

test("Work tab shows SFTP mode texts", async ({ page }) => {
  const sftp = {
    ...opnsense,
    id: "44444444-4444-4444-8444-444444444444",
    name: "files-box",
    host: "files.invalid",
    username: "uploader",
    type: "sftp",
  };
  await setup(page, { catalog: catalog([{ ...opnsense, type: "ssh" }, sftp]) });
  await page.goto(baseURL + settingsPath("work", "ssh"));
  await page.getByLabel("files-box", { exact: true }).check();
  const modes = page.getByRole("group", { name: "Mode" });
  await expect(
    modes.getByText("Reads run without asking; every change asks."),
  ).toBeVisible();
  await expect(
    modes.getByText(
      "Changes run without asking, also in routines. Deletes always ask; routines never delete.",
    ),
  ).toBeVisible();
  await expect(modes.getByText("You confirm every command.")).toHaveCount(0);
  await page.getByLabel("opnsense", { exact: true }).check();
  await expect(page.getByText("You confirm every command.")).toBeVisible();
});

test("in vault mode a changed host asks for the password again", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [sftpHost(state, { passwordInVault: true })];
  await vaultState(page);
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await openAccess(page, "Files box");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  let dialog = page.getByRole("dialog");
  const password = dialog.locator("input[type=password]");
  // A rename keeps the binding: no password, no hint.
  await expect(password).not.toHaveAttribute("required", "");
  await expect(dialog.getByText(rebindHint)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  dialog = await changeHost(page, "files2.example.test");
  await expect(dialog.getByText(rebindHint)).toBeVisible();
  await expect(dialog.getByText("Saved. Enter a new password")).toHaveCount(0);
  await expect(password).toHaveAttribute("required", "");
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await page.screenshot({ path: ".cache/sftp-settings-rebind-en.png" });
  // Back to the saved host and its key: nothing to bind again.
  await dialog.getByLabel("Host", { exact: true }).fill("files.example.test");
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await expect(dialog.getByText(rebindHint)).toHaveCount(0);
  await expect(password).not.toHaveAttribute("required", "");
  await dialog.getByLabel("Host", { exact: true }).fill("files2.example.test");
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await dialog.getByRole("checkbox").check();
  await expect(save).toBeDisabled();
  await password.fill("fixture-secret");
  await expect(save).toBeEnabled();
  await save.click();
  const patch = state.calls.find((call) => call.method === "PATCH");
  expect(patch.body).toMatchObject({
    host: "files2.example.test",
    password: "fixture-secret",
  });
});

test("a changed port, user or host key also asks; a password in a file does not", async ({
  page,
}) => {
  const state = await fixture(page);
  state.accesses = [sftpHost(state, { passwordInVault: true })];
  await vaultState(page);
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await openAccess(page, "Files box");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const password = dialog.locator("input[type=password]");
  for (const [field, value] of [
    ["Port", "2222"],
    ["Username", "other"],
  ]) {
    const input = dialog.getByLabel(field, { exact: true });
    const before = await input.inputValue();
    await input.fill(value);
    await expect(dialog.getByText(rebindHint)).toBeVisible();
    await expect(password).toHaveAttribute("required", "");
    await input.fill(before);
    await dialog.getByRole("button", { name: "Fetch host key" }).click();
    await expect(dialog.getByText(rebindHint)).toHaveCount(0);
  }
  // A rotated host key: the scan returns another key.
  await page.route("**/api/ssh-accesses/scan", (route) =>
    route.fulfill({
      json: { hostKey: "ssh-ed25519 rotated", hostFingerprint: "SHA256:rotated" },
    }),
  );
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await expect(dialog.getByText(rebindHint)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  // The same access with its password still a file keeps it on a host change.
  state.accesses = [sftpHost(state)];
  await page.reload();
  const fileDialog = await changeHost(page, "files2.example.test");
  await expect(fileDialog.getByText(rebindHint)).toHaveCount(0);
  await expect(fileDialog.locator("input[type=password]")).not.toHaveAttribute(
    "required",
    "",
  );
  await expect(
    fileDialog.getByRole("button", { name: "Save", exact: true }),
  ).toBeEnabled();
});

test("a rebind the server still requires is shown at the password", async ({ page }) => {
  const state = await fixture(page);
  // The browser's knowledge is stale: no mark, yet the server asks.
  state.accesses = [sftpHost(state)];
  await vaultState(page);
  await english(page);
  const message =
    "The password is kept in the key vault. Enter it again to change the host, port, username or host key.";
  await page.route("**/api/ssh-accesses/sftp-one", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          status: 409,
          json: { code: "SSH_PASSWORD_REBIND_REQUIRED", error: message },
        })
      : route.fallback(),
  );
  await page.goto(baseURL + "/settings/ssh");
  const dialog = await changeHost(page, "files2.example.test");
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await save.click();
  const field = dialog
    .locator("label")
    .filter({ has: page.locator("input[type=password]") });
  await expect(field.getByRole("alert")).toHaveText(message);
  await expect(dialog.locator("input[type=password]")).toHaveAttribute("required", "");
  await expect(save).toBeDisabled();
  // Reverting the change ends the requirement; changing again brings it back.
  await dialog.getByLabel("Host", { exact: true }).fill("files.example.test");
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await expect(field.getByRole("alert")).toHaveCount(0);
  await expect(dialog.locator("input[type=password]")).not.toHaveAttribute(
    "required",
    "",
  );
  await dialog.getByLabel("Host", { exact: true }).fill("files2.example.test");
  await dialog.getByRole("button", { name: "Fetch host key" }).click();
  await dialog.getByRole("checkbox").check();
  await expect(field.getByRole("alert")).toHaveText(message);
  await expect(save).toBeDisabled();
  await dialog.locator("input[type=password]").fill("fixture-secret");
  await expect(save).toBeEnabled();
});

test("outside vault mode a changed host keeps the saved password", async ({ page }) => {
  const state = await fixture(page);
  // The projection's mark alone does not ask: the vault value says file mode.
  state.accesses = [sftpHost(state, { passwordInVault: true })];
  await vaultState(page, { ...vaultMode, mode: "file" });
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  const dialog = await changeHost(page, "files2.example.test");
  await expect(dialog.getByText(rebindHint)).toHaveCount(0);
  await expect(dialog.locator("input[type=password]")).not.toHaveAttribute(
    "required",
    "",
  );
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("a password not in the vault is marked Needs attention", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [sftpHost(state, { passwordNeedsAttention: true })];
  await vaultState(page, { ...vaultMode, passwordsNeedingAttention: 1 });
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await showAccesses(page);
  const button = page.getByRole("button", { name: "Files box", exact: true });
  const row = page.locator(".long-list-row").filter({ has: button });
  await expect(row).toContainText("Needs attention");
  await button.click();
  const card = page.getByRole("article");
  await expect(card.getByText("Needs attention", { exact: true })).toBeVisible();
  await page.screenshot({ path: ".cache/sftp-settings-needs-attention-en.png" });
  // Its form says why and what to do, never "Saved".
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(
      "This password is not in the key vault. If it is still a file, restarting AgentPier moves it there; otherwise enter it again.",
    ),
  ).toBeVisible();
  await expect(dialog.getByText("Saved. Enter a new password")).toHaveCount(0);
});

test("With problems counts passwords that are missing or not in the vault", async ({
  page,
}) => {
  const state = await fixture(page);
  state.accesses = [
    sftpHost(state),
    sftpHost(state, { id: "sftp-two", name: "Restored box", hasPassword: false }),
    sftpHost(state, {
      id: "sftp-three",
      name: "Moved box",
      passwordNeedsAttention: true,
    }),
  ];
  // While the problems are unknown, each row's own state decides.
  await page.route("**/api/connections/problems", (route) =>
    route.fulfill({ status: 500, json: { error: "Fixture outage" } }),
  );
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await showAccesses(page);
  await page.getByRole("radio", { name: "With problems · 2", exact: true }).check();
  await expect(
    page.getByRole("button", { name: "Restored box", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Moved box", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Files box", exact: true })).toHaveCount(
    0,
  );
});

test("a restored host without a password shows Password missing", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [sftpHost(state, { hasPassword: false })];
  await english(page);
  await page.goto(baseURL + "/settings/ssh");
  await showAccesses(page);
  const button = page.getByRole("button", { name: "Files box", exact: true });
  const row = page.locator(".long-list-row").filter({ has: button });
  await expect(row).toContainText("Password missing");
  await button.click();
  const card = page.getByRole("article");
  await expect(card.getByText("Password missing", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(missingHint)).toBeVisible();
  await page.screenshot({ path: ".cache/sftp-settings-missing-en.png" });
  const password = dialog.locator("input[type=password]");
  await expect(password).toHaveAttribute("required", "");
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await password.fill("fixture-secret");
  await expect(save).toBeEnabled();
  // A password access that has its password and a key access carry no mark.
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  state.accesses = [sftpHost(state)];
  await page.reload();
  await showAccesses(page);
  await expect(page.getByText("Password missing")).toHaveCount(0);
});

test("the SFTP form reads correctly in English and German", async ({ page }) => {
  const state = await fixture(page);
  state.accesses = [
    sftpHost(state, { passwordInVault: true }),
    sftpHost(state, { id: "sftp-two", name: "Restored box", hasPassword: false }),
    sftpHost(state, {
      id: "sftp-three",
      name: "Moved box",
      passwordNeedsAttention: true,
    }),
  ];
  await vaultState(page);
  await page.goto(baseURL + "/settings/ssh");
  await showAccesses(page);
  const rowOf = (name) =>
    page
      .locator(".long-list-row")
      .filter({ has: page.getByRole("button", { name, exact: true }) });
  await expect(rowOf("Restored box")).toContainText("Passwort fehlt");
  await expect(rowOf("Moved box")).toContainText("Bitte prüfen");
  await page.screenshot({ path: ".cache/sftp-settings-marks-de.png" });
  await openAccess(page, "Restored box");
  await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
  await expect(
    page
      .getByRole("dialog")
      .getByText(
        "Das gespeicherte Passwort ist nicht verfügbar, etwa nach dem Wiederherstellen eines Backups auf einem anderen Rechner. Gib es erneut ein.",
      ),
  ).toBeVisible();
  await page.screenshot({ path: ".cache/sftp-settings-missing-de.png" });
  await page.getByRole("button", { name: "Abbrechen", exact: true }).click();
  const german = await changeHost(page, "files2.example.test", {
    edit: "Bearbeiten",
    fetch: "Hostschlüssel abrufen",
  });
  await expect(
    german.getByText(
      "Der Key-Vault bindet das Passwort an diesen Server. Gib es erneut ein, wenn du Host, Port, Benutzername oder Hostschlüssel änderst.",
    ),
  ).toBeVisible();
  await page.screenshot({ path: ".cache/sftp-settings-rebind-de.png" });
  await page.evaluate(() => localStorage.setItem("agentpier-language", "en"));
  await page.reload();
  const dialog = await changeHost(page, "files2.example.test");
  await expect(dialog.getByText(rebindHint)).toBeVisible();
  await expect(dialog).not.toContainText(/Passwort|Gib |Hostschlüssel|Benutzer/);
});

for (const english of [true, false])
  test(`screenshots of the SFTP marks and form lines in ${english ? "English" : "German"}`, async ({
    page,
  }) => {
    const folder = process.env.SSH_VAULT_SCREENSHOTS;
    test.skip(!folder, "only with SSH_VAULT_SCREENSHOTS");
    const lang = english ? "en" : "de";
    const label = english
      ? { problems: "With problems · 2", edit: "Edit", cancel: "Cancel" }
      : { problems: "Mit Problemen · 2", edit: "Bearbeiten", cancel: "Abbrechen" };
    const state = await fixture(page);
    state.accesses = [
      sftpHost(state, { passwordInVault: true }),
      sftpHost(state, { id: "sftp-two", name: "Restored box", hasPassword: false }),
      sftpHost(state, {
        id: "sftp-three",
        name: "Moved box",
        passwordNeedsAttention: true,
      }),
    ];
    await vaultState(page, { ...vaultMode, passwordsNeedingAttention: 1 });
    if (english)
      await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
    await page.goto(baseURL + "/settings/ssh");
    await showAccesses(page);
    // The count comes from GET /connections/problems and matches the marked rows.
    await expect(
      page.getByRole("radio", { name: label.problems, exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: `${folder}/sftp-list-marks-${lang}.png` });
    const form = async (name, file) => {
      await openAccess(page, name);
      await page.getByRole("button", { name: label.edit, exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await dialog.screenshot({ path: `${folder}/${file}-${lang}.png` });
      await dialog.getByRole("button", { name: label.cancel, exact: true }).click();
    };
    await form("Moved box", "sftp-form-needs-attention");
    await form("Restored box", "sftp-form-password-missing");
    const dialog = await changeHost(
      page,
      "files2.example.test",
      english ? {} : { edit: "Bearbeiten", fetch: "Hostschlüssel abrufen" },
    );
    await expect(dialog.locator("input[type=password]")).toHaveAttribute("required", "");
    // A tall viewport and the form scrolled to its top: the whole form, rebind line included.
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width, height: 1400 });
    await dialog.evaluate((root) => {
      for (const node of [root, ...root.querySelectorAll("*")]) node.scrollTop = 0;
    });
    await dialog.screenshot({ path: `${folder}/sftp-form-rebind-${lang}.png` });
    await page.setViewportSize(size);
  });
