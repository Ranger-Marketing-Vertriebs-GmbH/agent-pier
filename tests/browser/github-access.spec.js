import { test, expect } from "../helpers/browser-test.js";

import { baseURL as base } from "../helpers/browser.js";
import {
  fixture,
  openCloneDialog,
  openRepositories,
  stamp,
} from "../helpers/repository-browser.js";

test("GitHub access tokens support multiple profiles, private blank-preserving edits and deletion", async ({
  page,
}) => {
  const { writes } = await fixture(page);
  await page.goto(base + "/settings/github");
  await page.getByRole("button", { name: "Zugang hinzufügen" }).click();
  await page.getByLabel("Profilname").fill("Arbeit");
  await page.getByLabel("GitHub-Host").fill("https://github.com");
  await page.getByLabel("Access Token", { exact: true }).fill("private-token-value");
  await page.getByRole("button", { name: "Token speichern", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Arbeit", exact: true })).toBeVisible();
  const list = page.getByRole("list", { name: "GitHub-Zugänge", exact: true });
  await expect(
    list.getByRole("heading", { name: "Arbeit", level: 2, exact: true }),
  ).toBeVisible();
  await expect(page.getByText("private-token-value")).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Arbeit bearbeiten" }).click();
  await expect(page.getByLabel("Access Token", { exact: true })).toHaveValue("");
  await page.getByLabel("Profilname").fill("Arbeit privat");
  await page.getByRole("button", { name: "Token speichern", exact: true }).click();
  expect(writes.find((write) => write.method === "PATCH").body).toEqual({
    name: "Arbeit privat",
    host: "https://github.com",
    agentDefault: false,
  });
  await page.getByRole("button", { name: "Arbeit privat löschen" }).click();
  await page.getByRole("button", { name: "Token löschen", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Arbeit privat", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Persönlich", exact: true }),
  ).toBeVisible();
});

test("agent defaults are selected per host and refresh all badges", async ({ page }) => {
  const { repositories, writes } = await fixture(page);
  repositories.credentials.push({
    id: "enterprise",
    name: "Enterprise",
    host: "https://git.example.org",
    hasSecret: true,
    agentDefault: true,
    createdAt: stamp,
  });
  await page.goto(base + "/settings/github");
  const profile = (name) =>
    page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name, exact: true }) });
  await expect(profile("Persönlich")).toContainText("Standard für Agenten");
  await expect(profile("Enterprise")).toContainText("Standard für Agenten");
  await expect(
    page.getByText(
      "Neue Agent-Sessions erhalten je Host den Standardzugang. Geklonte Projekte verwenden ihren gewählten Zugang.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Zugang hinzufügen", exact: true }).click();
  await page.getByLabel("Profilname").fill("Arbeit");
  await page.getByLabel("Access Token", { exact: true }).fill("never-render-this-token");
  const toggle = page.getByRole("checkbox", {
    name: "Standard für Agenten auf diesem Host",
    exact: true,
  });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.getByRole("button", { name: "Token speichern", exact: true }).click();
  await expect(profile("Arbeit")).toContainText("Standard für Agenten");
  await expect(profile("Persönlich")).not.toContainText("Standard für Agenten");
  await expect(profile("Enterprise")).toContainText("Standard für Agenten");
  await expect(page.getByText("never-render-this-token")).toHaveCount(0);
  await page.getByRole("button", { name: "Arbeit bearbeiten" }).click();
  await expect(toggle).toBeChecked();
  await page.getByLabel("GitHub-Host").fill("https://git.other.example:8443");
  await expect(page.getByText("GitHub CLI unterstützt Hosts ohne Port.")).toBeVisible();
  await page.getByRole("button", { name: "Token speichern", exact: true }).click();
  await expect(profile("Persönlich")).toContainText("Standard für Agenten");
  expect(
    writes.find(
      (write) => write.method === "POST" && write.path === "/api/git-credentials",
    ).body.agentDefault,
  ).toBe(true);
  expect(writes.find((write) => write.method === "PATCH").body).toEqual({
    name: "Arbeit",
    host: "https://git.other.example:8443",
    agentDefault: true,
  });
});

test("mobile GitHub access and Enterprise profile errors preserve input without horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto(base + "/settings/github");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBeTruthy();
  await page.getByRole("button", { name: "Zugang hinzufügen" }).click();
  await page.getByLabel("Profilname").fill("Enterprise");
  await page.getByLabel("GitHub-Host").fill("https://github.enterprise.example:8443");
  await expect(
    page.getByRole("checkbox", {
      name: "Standard für Agenten auf diesem Host",
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    page.getByRole("checkbox", {
      name: "Standard für Agenten auf diesem Host",
      exact: true,
    }),
  ).toBeDisabled();
  await page
    .getByRole("dialog", { name: "Zugang hinzufügen", exact: true })
    .screenshot({ path: "/tmp/agentpier-gh-credentials-mobile.png" });
  await page.getByLabel("Access Token", { exact: true }).fill("enterprise-private-token");
  await page.route(
    "**/api/git-credentials",
    (route) =>
      route.fulfill({
        status: 500,
        json: { error: "Profil konnte nicht gespeichert werden" },
      }),
    { times: 1 },
  );
  await page.getByRole("button", { name: "Token speichern", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Profil konnte nicht gespeichert werden",
  );
  await expect(page.getByLabel("GitHub-Host")).toHaveValue(
    "https://github.enterprise.example:8443",
  );
  await expect(page.getByLabel("Access Token", { exact: true })).toHaveValue(
    "enterprise-private-token",
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBeTruthy();
  await page.getByRole("button", { name: "Token speichern", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Enterprise", exact: true }),
  ).toBeVisible();
});

test("token changes wait while a clone started elsewhere is running", async ({
  page,
}) => {
  await fixture(page);
  await openRepositories(page);
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/repositories/clone", async (route) => {
    await pending;
    await route.fulfill({ status: 409, json: { error: "Klonen abgebrochen" } });
  });
  const dialog = await openCloneDialog(page);
  await dialog.getByLabel("Repository-URL oder owner/repo").fill("acme/project");
  await dialog.getByLabel("Neuer Ordnername").fill("pending-project");
  await dialog.getByRole("button", { name: "Repository klonen", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Wird geklont …" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
  // GitHub-Zugänge moved from Settings › Zugriff to Zugänge; open it in-app so the
  // pending clone survives (an unindexed history entry is navigated in place).
  await page.evaluate(() => {
    history.pushState(null, "", "/connections?section=github");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveURL(/\/connections\?section=github$/);
  const edit = page.getByRole("button", { name: "Persönlich bearbeiten" });
  const remove = page.getByRole("button", { name: "Persönlich löschen" });
  const add = page.getByRole("button", { name: "Zugang hinzufügen" });
  try {
    await expect(edit).toBeDisabled();
    await expect(remove).toBeDisabled();
    await expect(add).toBeDisabled();
  } finally {
    release();
  }
  await expect(edit).toBeEnabled();
  await expect(remove).toBeEnabled();
  await expect(add).toBeEnabled();
});

test.describe("where a connection's token is kept", () => {
  const vaultLine = "Token in the key vault.";
  const fileLine =
    "Token is a readable file: the key vault cannot verify this host's certificate.";

  async function openList(page, credentials) {
    await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
    const { repositories } = await fixture(page);
    repositories.credentials = credentials.map((entry, index) => ({
      id: `c${index}`,
      host: "https://github.com",
      hasSecret: true,
      agentDefault: index === 0,
      createdAt: stamp,
      ...entry,
    }));
    await page.goto(base + "/settings/github");
    return page.getByRole("list", { name: "GitHub connections", exact: true });
  }

  test("each connection says whether its token is in the key vault or a file", async ({
    page,
  }) => {
    const list = await openList(page, [
      { name: "In vault", tokenStorage: "vault", tokenFileReason: null },
      { name: "As file", tokenStorage: "file", tokenFileReason: "host-tls" },
    ]);
    const rows = list.getByRole("listitem");
    await expect(rows.nth(0)).toContainText(vaultLine);
    await expect(rows.nth(0)).not.toContainText("readable file");
    await expect(rows.nth(1)).toContainText(fileLine);
    await expect(rows.nth(1)).not.toContainText(vaultLine);
  });

  test("file mode and a file without a reason show no storage line", async ({ page }) => {
    const list = await openList(page, [
      { name: "Plain", tokenStorage: "file", tokenFileReason: null },
    ]);
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).not.toContainText("key vault");
    await expect(list).not.toContainText("readable file");
  });

  test("a connection whose records the key vault no longer holds says so", async ({
    page,
  }) => {
    const list = await openList(page, [
      { name: "Missing", tokenStorage: "missing", tokenFileReason: null },
    ]);
    const row = list.getByRole("listitem");
    await expect(row).toContainText(
      "Token is no longer in the key vault. Edit the connection and enter the token again.",
    );
    await expect(row).not.toContainText(vaultLine);
    await expect(row).not.toContainText("readable file");
  });

  test("every reason has its own text", async ({ page }) => {
    const reasons = {
      "update-needed": "the installed key vault is too old and must be set up again",
      "no-forwarder": "the key vault has no HTTPS connection for it",
      "proxy-or-ca":
        "AgentPier runs with a proxy or its own certificate authority, which the key vault does not support yet",
      "outside-limits":
        "the value is too short or too long, or contains characters the key vault does not accept",
      "host-tls": "the key vault cannot verify this host's certificate",
      "host-unreachable": "the key vault cannot reach this host",
      "host-unsupported":
        "the key vault's GitHub access serves only a full host name on port 443",
    };
    const list = await openList(
      page,
      Object.keys(reasons).map((reason) => ({
        name: reason,
        tokenStorage: "file",
        tokenFileReason: reason,
      })),
    );
    const rows = list.getByRole("listitem");
    for (const [index, text] of Object.values(reasons).entries())
      await expect(rows.nth(index)).toContainText(`Token is a readable file: ${text}.`);
  });
});
