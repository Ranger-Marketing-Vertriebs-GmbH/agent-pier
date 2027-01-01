import { test, expect } from "../helpers/browser-test.js";
import { openPipelines, pipelinesFixture, sampleSchedule } from "./pipelines-fixture.js";

const speak = (page, language) =>
  page.addInitScript(
    (value) => localStorage.setItem("agentpier-language", value),
    language,
  );
const calls = (state, method) =>
  state.calls.filter(
    (call) => call.path.startsWith("/pipeline-schedules/") && call.method === method,
  );

// One schedule per state: fine, skipped, paused and failing. Times are in Berlin.
function seeded(state) {
  const monday = Date.UTC(2027, 0, 4, 6);
  state.schedules.push(
    sampleSchedule({
      id: "fine",
      lastRun: { id: "run-fine", at: monday, status: "completed" },
    }),
    sampleSchedule({
      id: "skipped",
      pipelineName: "Security review",
      task: "Review the changes of the week",
      when: { repeat: "weekly", time: "18:30", weekday: 5 },
      lastRun: { id: "run-parked", at: monday, status: "awaiting-human" },
      skippedAt: monday,
    }),
    sampleSchedule({
      id: "paused",
      pipelineName: "Dependencies",
      task: "Update the dependencies",
      when: { repeat: "weekdays", time: "09:15" },
      paused: true,
      nextRunAt: null,
    }),
    sampleSchedule({
      id: "failing",
      pipelineName: "Nightly build",
      task: "Build and test main",
      error: {
        message:
          "Diese Pipeline erstellt einen Pull Request, aber das Repository hat kein Remote. Bitte ein Remote hinzufügen oder den Pull-Request-Schritt entfernen.",
        at: monday,
      },
    }),
  );
}

for (const [language, text] of Object.entries({
  de: {
    tab: "Zeitpläne",
    zone: "Uhrzeiten gelten in der Zeitzone des Hosts (Europe/Berlin).",
    daily: "Täglich um 07:00 · Nächster Lauf: Di., 5. Jan., 07:00",
    last: "Letzter Lauf: Mo., 4. Jan., 07:00 · Abgeschlossen",
    weekly: "Jeden Freitag um 18:30",
    skipped:
      "Ausgelassen: Mo., 4. Jan., 07:00, weil der vorherige Lauf noch nicht beendet war",
    weekdays: "Montag bis Freitag um 09:15",
    failed: "aber das Repository hat kein Remote",
    states: ["Aktiv", "Aktiv", "Pausiert", "Fehler"],
  },
  en: {
    tab: "Schedules",
    zone: "Times are in the host's time zone (Europe/Berlin).",
    daily: /Daily at 07:00 AM · Next run: Tue, Jan 5, 07:00 AM/,
    last: /Last run: Mon, Jan 4, 07:00 AM · Completed/,
    weekly: "Every Friday at 06:30 PM",
    skipped: "because the previous run was not over yet",
    weekdays: "Weekdays at 09:15 AM",
    failed: "but the repository has no remote",
    states: ["Active", "Active", "Paused", "Failing"],
  },
}))
  test(`the tab shows each schedule's times, last run and state (${language})`, async ({
    page,
  }) => {
    await speak(page, language);
    const state = await pipelinesFixture(page);
    seeded(state);
    await openPipelines(page, "schedules");
    await expect(page).toHaveURL(/\/pipelines\/schedules\/project-one$/);
    await expect(page.getByRole("tab", { name: text.tab })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByText(text.zone)).toBeVisible();
    const rows = page.locator(".queue-item");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText(text.daily);
    await expect(rows.nth(0)).toContainText(text.last);
    await expect(rows.nth(1)).toContainText(text.weekly);
    await expect(rows.nth(1)).toContainText(text.skipped);
    await expect(rows.nth(2)).toContainText(text.weekdays);
    await expect(rows.nth(3)).toContainText(text.failed);
    await expect(rows.locator(".status-chip")).toHaveText(text.states);
  });

test("the owner adds a schedule, by default daily at 07:00 host time", async ({
  page,
}) => {
  await speak(page, "en");
  const state = await pipelinesFixture(page);
  await openPipelines(page, "schedules/project-one");
  await expect(page.getByText("No schedules yet.")).toBeVisible();
  await page.getByRole("button", { name: "Add schedule" }).click();
  const dialog = page.getByRole("dialog", { name: "Add schedule" });
  await expect(dialog).toContainText("Project: Projekt");
  await expect(dialog.getByRole("radio", { name: "Daily" })).toBeChecked();
  await expect(dialog.getByLabel("Time", { exact: true })).toHaveValue("07:00");
  await expect(dialog).toContainText("Local time of the host (Europe/Berlin).");
  await expect(dialog.getByText("Day of the week")).toHaveCount(0);
  await dialog.getByRole("radio", { name: "Entwicklungsablauf" }).check();
  await dialog.getByLabel("Task").fill("Check the releases");
  await dialog.getByRole("button", { name: "Add schedule" }).click();
  await expect(dialog).toBeHidden();
  expect(calls(state, "POST")[0].body).toEqual({
    pipelineId: "pipeline-one",
    task: "Check the releases",
    when: { repeat: "daily", time: "07:00" },
    paused: false,
  });
  await expect(page.locator(".queue-item")).toContainText("Check the releases");
});

test("the menu starts, pauses, resumes, edits and deletes a schedule (de)", async ({
  page,
}) => {
  await speak(page, "de");
  const state = await pipelinesFixture(page);
  state.schedules.push(sampleSchedule());
  await openPipelines(page, "schedules/project-one");
  const row = page.locator(".queue-item");
  const choose = async (item) => {
    await row
      .getByRole("button", { name: "Aktionen für den Zeitplan Entwicklungsablauf" })
      .click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await choose("Jetzt starten");
  await expect(row).toContainText("Letzter Lauf: Mo., 4. Jan., 12:00 · Wartet");
  expect(calls(state, "POST")[0].path).toMatch(/\/schedule-one\/start$/);

  await choose("Pausieren");
  await expect(row.locator(".status-chip")).toHaveText("Pausiert");
  // Pausing sends the schedule as it is.
  expect(calls(state, "PUT")[0].body).toEqual({
    pipelineId: "pipeline-one",
    task: "Check for new CLI releases",
    when: { repeat: "daily", time: "07:00" },
    paused: true,
  });

  // An edit keeps it paused.
  await choose("Bearbeiten");
  const dialog = page.getByRole("dialog", { name: "Zeitplan bearbeiten" });
  await expect(dialog.getByLabel("Aufgabe")).toHaveValue("Check for new CLI releases");
  await dialog.getByRole("radio", { name: "Wöchentlich" }).check();
  await dialog.getByLabel("Wochentag").selectOption("7");
  await dialog.getByLabel("Uhrzeit").fill("06:45");
  await dialog.getByRole("button", { name: "Zeitplan speichern" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Jeden Sonntag um 06:45");
  expect(calls(state, "PUT")[1].body).toMatchObject({
    when: { repeat: "weekly", time: "06:45", weekday: 7 },
    paused: true,
  });

  await choose("Fortsetzen");
  await expect(row.locator(".status-chip")).toHaveText("Aktiv");
  await choose("Löschen");
  await page
    .getByRole("dialog", { name: "Zeitplan für „Entwicklungsablauf“ löschen?" })
    .getByRole("button", { name: "Löschen", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  expect(calls(state, "DELETE")).toHaveLength(1);
});

test("the last run opens from its row", async ({ page }) => {
  await speak(page, "en");
  const state = await pipelinesFixture(page);
  seeded(state);
  state.runs.push({
    id: "run-fine",
    pipelineId: "pipeline-one",
    pipelineName: "Entwicklungsablauf",
    projectId: "project-one",
    task: "Check",
    status: "completed",
    nodes: [],
    actions: ["delete"],
    executionLog: [],
    usage: null,
  });
  await openPipelines(page, "schedules/project-one");
  await page.getByRole("button", { name: "Open last run" }).first().click();
  await expect(page).toHaveURL(/\/pipelines\/runs\/run-fine$/);
});

for (const start of ["profiles", "schedules/project-one"])
  test(`⌘K Add schedule opens the dialog from ${start}`, async ({ page }) => {
    await speak(page, "en");
    await pipelinesFixture(page);
    // The search's own reads, empty.
    await page.route("**/api/repositories", (route) =>
      route.fulfill({ json: { repositories: [] } }),
    );
    await page.route("**/api/inbox", (route) =>
      route.fulfill({
        json: { instance: "fixture", revision: 1, items: [], counts: { all: 0 } },
      }),
    );
    await openPipelines(page, start);
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    await page.keyboard.press(mac ? "Meta+k" : "Control+k");
    const search = page.getByRole("dialog").filter({ has: page.getByRole("listbox") });
    await search.getByRole("combobox").fill("Add schedule");
    await search.getByRole("option", { name: /^Add schedule/ }).click();
    await expect(page.getByRole("dialog", { name: "Add schedule" })).toBeVisible();
    await expect(page).toHaveURL(/\/pipelines\/schedules\/project-one$/);
  });

for (const language of ["de", "en"])
  test(`list, menu and dialog fit a phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await speak(page, language);
    const state = await pipelinesFixture(page);
    seeded(state);
    await openPipelines(page, "schedules/project-one");
    await expect(page.locator(".queue-item")).toHaveCount(4);
    const fits = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      );
    expect(await fits()).toBe(true);
    for (const button of await page.locator(".queue-item button").all()) {
      const { height, width } = await button.boundingBox();
      expect(Math.min(height, width)).toBeGreaterThanOrEqual(44);
    }
    const row = page.locator(".queue-item").nth(1);
    await row.locator('[aria-haspopup="menu"]').click();
    await page
      .getByRole("menuitem", { name: language === "de" ? "Bearbeiten" : "Edit" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator('input[type="time"]')).toHaveValue("18:30");
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(await fits()).toBe(true);
  });
