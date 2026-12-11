import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { settingsRow } from "../helpers/settings.js";
import { operationsFixture } from "./operations-fixture.js";
test("diagnostics uses explicit probes and retains failures with remedies", async ({
  page,
}) => {
  const state = await operationsFixture(page);
  await page.goto(baseURL + "/settings/diagnostics");
  await expect(
    page.getByText("Noch kein Diagnosebericht.", { exact: true }),
  ).toBeVisible();
  expect(
    state.calls.some(
      (call) => call.path === "/operations/doctor" && call.method === "POST",
    ),
  ).toBe(false);
  await page.getByRole("button", { name: "Prüfungen starten", exact: true }).click();
  await expect(page.getByText("Not installed", { exact: true })).toBeVisible();
  await expect(page.getByText("Install tmux", { exact: true })).toBeVisible();
  expect(
    state.calls.find(
      (call) => call.path === "/operations/doctor" && call.method === "POST",
    ).body.deep,
  ).toBe(false);
});
test("backup planning binds confirmed options and observes one durable job after reload", async ({
  page,
}) => {
  const state = await operationsFixture(page);
  await page.goto(baseURL + "/settings/backups");
  await page.getByRole("button", { name: "Sicherung vorbereiten", exact: true }).click();
  await page
    .getByLabel("Zugangsdaten verschlüsselt einschließen", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "Sicherungsumfang prüfen", exact: true })
    .click();
  await expect(
    page.getByText("Externe lokale CLI-Profile und Betriebssystem-Schlüsselbunde", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByLabel("Passphrase", { exact: true }).fill("fixture passphrase");
  await page.getByRole("button", { name: "Sicherung erstellen", exact: true }).click();
  await expect(page).toHaveURL(/job=job-backup/);
  await expect(
    page.getByRole("region", { name: "Vorgang", exact: true }).getByRole("status"),
  ).toContainText("Abgeschlossen");
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Vorgang", exact: true }).getByRole("status"),
  ).toContainText("Abgeschlossen");
  expect(
    state.calls.filter(
      (call) => call.path === "/operations/backups" && call.method === "POST",
    ),
  ).toHaveLength(1);
});
test("mobile archive inspection restores only into the specified fresh target with project mapping", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await operationsFixture(page);
  await page.goto(baseURL + "/settings/backups");
  await page
    .getByRole("button", { name: "Sicherung prüfen und wiederherstellen", exact: true })
    .click();
  await page.getByLabel("Sicherungsdatei", { exact: true }).setInputFiles({
    name: "fixture.apb",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("fixture archive"),
  });
  await page.getByRole("button", { name: "Archiv prüfen", exact: true }).click();
  await page
    .getByLabel("Neues Datenverzeichnis", { exact: true })
    .fill("/fixture/restored");
  await page.getByLabel("Imported project", { exact: true }).fill("/fixture/project");
  await page
    .getByRole("button", { name: "In neuem Verzeichnis wiederherstellen", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Jetzt wiederherstellen", exact: true })
    .click();
  await expect(page).toHaveURL(/job=job-restore/);
  await expect(page.getByText("/fixture/restored", { exact: true })).toBeVisible();
  // The report's lines and headings keep a gap, none sits tight against the text above.
  const gap = (locator, side) =>
    locator.evaluate((node, name) => parseFloat(getComputedStyle(node)[name]), side);
  const heading = page.getByRole("heading", { level: 3 }).first();
  expect(await gap(heading, "marginTop")).toBeGreaterThanOrEqual(12);
  expect(await gap(heading, "marginBottom")).toBeGreaterThanOrEqual(6);
  expect(
    await gap(
      page.getByRole("status").filter({ hasText: "Abgeschlossen" }),
      "marginBottom",
    ),
  ).toBeGreaterThanOrEqual(6);
  // Flags read as words, not as raw "true" or "false".
  await expect(
    page.getByText("Zugangsdaten wiederhergestellt", { exact: true }).locator("+ dd"),
  ).toHaveText("Nein");
  // Logins that came back without their secret, one row per kind, by name.
  await expect(
    page.getByText("E-Mail-Zugänge ohne ihr Passwort", { exact: true }).locator("+ dd"),
  ).toHaveText("Office mail (Passwort neu eingeben)");
  await expect(
    page
      .getByText("GitHub-Zugänge mit ihrem Token im Key-Vault", { exact: true })
      .locator("+ dd"),
  ).toHaveText(
    "Work GitHub (liegt im Key-Vault der Installation, aus der die Sicherung stammt; neu eingeben, außer dieses Datenverzeichnis nutzt diesen Key-Vault)",
  );
  await expect(
    page.getByText("Nicht geprüft", { exact: true }).locator("+ dd"),
  ).toHaveText("Schlüssel der Websuche im Key-Vault");
  await expect(page.getByText("Provider-Zugänge mit ihrem Schlüssel")).toHaveCount(0);
  await expect(
    page.getByText(/MCP-OAuth-Anmeldungen und die Sprach-Schlüssel/),
  ).toBeVisible();
  // config.json settings: what came back, and what to set again on this host.
  const settings = page.getByRole("region", { name: "Einstellungen", exact: true });
  await expect(
    settings.getByText("Aus der Sicherung übernommen", { exact: true }).locator("+ dd"),
  ).toHaveText(
    "Pipeline-Einstellungen und Port-Bereich der Stufen, Vorschauen und ihr Port-Bereich",
  );
  await expect(
    settings
      .getByText("In der wiederhergestellten Instanz neu einrichten", { exact: true })
      .locator("+ dd"),
  ).toHaveText("Tailscale-Adresse, Tailscale-Konto des Besitzers");
  await expect(
    settings.getByRole("link", { name: "Fernzugriff-Einstellungen öffnen", exact: true }),
  ).toHaveAttribute("href", "/settings/remote");
  expect(
    state.calls.find(
      (call) => call.path === "/operations/restore" && call.method === "POST",
    ).body.projectMap,
  ).toEqual({ "old-project": "/fixture/project" });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
});
test("restore names a missing target, and a project without a folder stays historical", async ({
  page,
}) => {
  const state = await operationsFixture(page);
  await page.goto(baseURL + "/settings/backups");
  await page
    .getByRole("button", { name: "Sicherung prüfen und wiederherstellen", exact: true })
    .click();
  await page.getByLabel("Sicherungsdatei", { exact: true }).setInputFiles({
    name: "fixture.apb",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("fixture archive"),
  });
  await page.getByRole("button", { name: "Archiv prüfen", exact: true }).click();
  const restore = page.getByRole("button", {
    name: "In neuem Verzeichnis wiederherstellen",
    exact: true,
  });
  await restore.click();
  await expect(page.getByRole("alert")).toHaveText("Gib das neue Datenverzeichnis an.");
  await page
    .getByLabel("Neues Datenverzeichnis", { exact: true })
    .fill("/fixture/restored");
  // The project's folder may stay empty: the project is kept as history (W8 B7).
  await restore.click();
  await expect(
    page.getByRole("button", { name: "Jetzt wiederherstellen", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(state.calls.some((call) => call.path === "/operations/restore")).toBe(false);
});
test("release flow stages the checked version then confirms activation without repeating on reload", async ({
  page,
}) => {
  const state = await operationsFixture(page);
  await page.goto(baseURL + "/settings/updates");
  await page.getByRole("button", { name: "Nach Updates suchen", exact: true }).click();
  await page.getByRole("button", { name: "Version vorbereiten", exact: true }).click();
  await expect(page).toHaveURL(/job=job-stage/);
  await page
    .getByRole("button", { name: "Vorbereitete Version aktivieren: 1.1.0", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Jetzt aktivieren", exact: true })
    .click();
  await expect(
    page.getByText("Aktivierung und Zustandsprüfung bestätigt", { exact: true }),
  ).toBeVisible();
  await page.reload();
  expect(
    state.calls.filter((call) => call.path === "/operations/releases/activate"),
  ).toHaveLength(1);
});
test("running update jobs prevent duplicate mutations and a failed activation never claims health success", async ({
  page,
}) => {
  const state = await operationsFixture(page);
  state.jobStatus = "running";
  await page.goto(baseURL + "/settings/updates");
  await page.getByRole("button", { name: "Nach Updates suchen", exact: true }).click();
  await page.getByRole("button", { name: "Version vorbereiten", exact: true }).click();
  await expect(page).toHaveURL(/job=job-stage/);
  await expect(
    page.getByRole("button", { name: "Version vorbereiten", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(
    page.getByRole("button", {
      name: "Vorbereitete Version aktivieren: 1.1.0",
      exact: true,
    }),
  ).toBeDisabled();
  state.jobStatus = "succeeded";
  await page
    .getByRole("button", { name: "Vorbereitete Version aktivieren: 1.1.0", exact: true })
    .click();
  state.jobStatus = "failed";
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Jetzt aktivieren", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Vorgang", exact: true }).getByRole("status"),
  ).toContainText("Fehlgeschlagen");
  await expect(
    page.getByText("Aktivierung und Zustandsprüfung bestätigt", { exact: true }),
  ).toHaveCount(0);
  expect(
    state.calls.filter((call) => call.path === "/operations/releases/stage"),
  ).toHaveLength(1);
  expect(
    state.calls.filter((call) => call.path === "/operations/releases/activate"),
  ).toHaveLength(1);
});
test("source checkout exposes server capability boundaries and option changes require a new backup plan", async ({
  page,
}) => {
  const state = await operationsFixture(page);
  state.releases.installed = false;
  state.releases.reason = "Fixture source checkout";
  state.releases.staged = [{ id: "staged-one", version: "1.1.0" }];
  await page.goto(baseURL + "/settings/updates");
  await expect(page.getByText("Fixture source checkout", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Vorbereitete Version aktivieren: 1.1.0",
      exact: true,
    }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Zurück zu Betrieb", exact: true }).click();
  await settingsRow(page, "Sicherungen").click();
  await page.getByRole("button", { name: "Sicherung vorbereiten", exact: true }).click();
  await page
    .getByRole("button", { name: "Sicherungsumfang prüfen", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Sicherung erstellen", exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Zugangsdaten verschlüsselt einschließen", { exact: true })
    .check();
  await expect(
    page.getByRole("button", { name: "Sicherung erstellen", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sicherungsumfang prüfen", exact: true }),
  ).toBeVisible();
  expect(
    state.calls.filter(
      (call) => call.path === "/operations/backups" && call.method === "POST",
    ),
  ).toHaveLength(0);
});

test("updates collapse sorted rollback history and show each newer staged version once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await operationsFixture(page);
  state.releases.current = "1.10.0";
  state.releases.releases = [
    "1.9.0",
    "1.10.0-rc.2",
    "1.10.0",
    "1.11.0",
    "1.10.0-rc.10",
    "1.9.0",
    "1.0.0broken",
  ].map((version) => ({
    version,
    current: version === "1.10.0",
    canRollback: version !== "1.10.0-rc.2",
  }));
  state.releases.staged = [
    { id: "stale", version: "1.9.0" },
    { id: "active", version: "1.10.0" },
    { id: "next", version: "1.11.0" },
    { id: "duplicate", version: "1.11.0" },
  ];
  await page.goto(baseURL + "/settings/updates");
  await expect(
    page.getByText("Installierte Version: 1.10.0", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Vorbereitete Version aktivieren: 1.11.0",
      exact: true,
    }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", {
      name: "Vorbereitete Version aktivieren: 1.9.0",
      exact: true,
    }),
  ).toHaveCount(0);
  const history = page.locator("details").filter({
    has: page.locator("summary", { hasText: "Frühere Versionen und Rollback" }),
  });
  await expect(history).not.toHaveAttribute("open", "");
  await expect(
    page.getByRole("button", { name: "Version zurücksetzen", exact: true }),
  ).toHaveCount(0);
  await history.locator("summary").click();
  await expect(history.locator("h3")).toHaveText([
    "1.10.0-rc.10",
    "1.10.0-rc.2",
    "1.9.0",
    "1.0.0broken",
  ]);
  await expect(history.locator("article").nth(1).getByRole("button")).toBeDisabled();
  await expect(history.locator("article").last().getByRole("button")).toBeDisabled();
  await history.locator("article").nth(2).getByRole("button").click();
  await expect(page.getByRole("dialog")).toContainText("1.9.0");
  expect(
    state.calls.filter((call) => call.path === "/operations/releases/rollback"),
  ).toHaveLength(0);
});
