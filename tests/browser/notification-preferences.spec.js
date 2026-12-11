import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { notifications, ownDeviceId } from "./notifications-fixture.js";

const shots = process.env.AGENTPIER_NOTIFICATION_SHOTS;
const userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const viewports = {
  desktop: { width: 1440, height: 1000 },
  phone: { width: 390, height: 844 },
};

test.use({ timezoneId: "Europe/Berlin" });

async function open(page, size, { subscribed = true, language = "en" } = {}) {
  await page.setViewportSize(viewports[size]);
  await page.addInitScript(
    (value) => localStorage.setItem("agentpier-language", value),
    language,
  );
  const state = await notifications(page, {
    subscriptions: subscribed
      ? [
          {
            id: "subscription-own",
            deviceId: ownDeviceId,
            label: "Office Mac",
            createdAt: "2026-10-13T19:13:52.167Z",
          },
        ]
      : [],
    device: { subscribed, userAgent },
  });
  await page.goto(baseURL + "/settings/notifications");
  return state;
}

const noHorizontalScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const size of ["desktop", "phone"])
  test(`${size}: a device's detail level, events, grouping and quiet hours are saved together`, async ({
    page,
  }) => {
    const state = await open(page, size);
    await page
      .getByRole("button", { name: "Notification settings for Office Mac", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Notifications on Office Mac" });
    await expect(dialog).toBeVisible();
    // A device stored without preferences keeps the event type only.
    await expect(dialog.getByRole("radio", { name: "Event type only" })).toBeChecked();
    // What needs you and what went wrong notify by default; the rest is opt-in.
    for (const name of ["Needs you", "Problems", "For information"])
      await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible();
    for (const name of [
      "Question from a CLI",
      "Agent approval or question (shell, SSH, tasks, team proposals)",
      "Pipeline failed",
      "Session reached its usage limit",
      "Session could not be resumed",
      "Hook limit reached",
      "Update failed",
      "Message from a session",
    ])
      await expect(dialog.getByRole("checkbox", { name })).toBeChecked();
    for (const name of [
      "Response ready",
      "Session ended",
      "Pipeline completed",
      "Agent check-in",
      "Routine or hook result",
      "Update available",
      "Also what Telegram delivered",
    ])
      await expect(dialog.getByRole("checkbox", { name })).not.toBeChecked();
    await dialog.getByRole("radio", { name: "With preview" }).check();
    await dialog.getByRole("checkbox", { name: "Response ready" }).check();
    await dialog.getByRole("checkbox", { name: "Pipeline completed" }).check();
    // A hook's throttle notice has its own switch beside routine results.
    await dialog.getByRole("checkbox", { name: "Hook limit reached" }).setChecked(false);
    await dialog
      .getByRole("switch", { name: "Group by session, agent or run" })
      .uncheck();
    await expect(dialog.getByLabel("From", { exact: true })).toHaveCount(0);
    await dialog.getByRole("switch", { name: "Quiet hours" }).check();
    await expect(dialog).toContainText("Times in Europe/Berlin.");
    await dialog.getByLabel("From", { exact: true }).fill("21:30");
    await dialog.getByLabel("To", { exact: true }).fill("06:45");
    await dialog
      .getByRole("switch", { name: "Let questions and approvals through" })
      .check();
    expect(await noHorizontalScroll(page)).toBe(true);
    if (shots)
      await page.screenshot({ path: `${shots}/notification-settings-${size}.png` });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const put = state.calls.find((call) => call.method === "PUT");
    expect(put.path).toBe(
      "/api/notifications/subscriptions/subscription-own/preferences",
    );
    expect(put.body).toMatchObject({
      level: "preview",
      grouping: false,
      timeZone: "Europe/Berlin",
      quiet: { enabled: true, from: "21:30", to: "06:45", blockingThrough: true },
    });
    expect(put.body.events).toMatchObject({
      "session-completed": true,
      "session-ended": false,
      "pipeline-completed": true,
      "pipeline-failed": true,
      "agent-hook-throttled": false,
    });
    // Opening again shows what was saved; Cancel changes nothing.
    await page
      .getByRole("button", { name: "Notification settings for Office Mac", exact: true })
      .click();
    await expect(dialog.getByRole("radio", { name: "With preview" })).toBeChecked();
    await dialog.getByRole("radio", { name: "With names" }).check();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(state.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    expect(state.subscriptions[0].preferences.level).toBe("preview");
  });

test("a new device starts with names and asks nothing more", async ({ page }) => {
  const state = await open(page, "phone", { subscribed: false });
  await page.getByRole("switch", { name: "Notifications", exact: true }).click();
  await expect(page.getByText("Enabled on this device.", { exact: true })).toBeVisible();
  expect(state.subscriptions[0].preferences.level).toBe("label");
  expect(state.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
  await expect(page.getByRole("group", { name: /names in notifications/ })).toHaveCount(
    0,
  );
  expect(await noHorizontalScroll(page)).toBe(true);
});

for (const [language, group, problems, name] of [
  ["en", "Needs you", "Problems", "Message from a session"],
  ["de", "Braucht dich", "Probleme", "Nachricht von einer Session"],
])
  test(`${language}: a session's message is on by default under ${group} and saves off`, async ({
    page,
  }) => {
    const state = await open(page, "desktop", { language });
    await page
      .getByRole("button", {
        name:
          language === "de"
            ? "Benachrichtigungseinstellungen für Office Mac"
            : "Notification settings for Office Mac",
        exact: true,
      })
      .click();
    const dialog = page.getByRole("dialog");
    const row = dialog.getByRole("checkbox", { name, exact: true });
    await expect(row).toBeChecked();
    // The row sits between its group's heading and the next group's.
    const after = (first, second) =>
      first.evaluate(
        (a, b) =>
          Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
        second,
      );
    const heading = await dialog
      .getByRole("heading", { name: group, exact: true })
      .elementHandle();
    const next = await dialog
      .getByRole("heading", { name: problems, exact: true })
      .elementHandle();
    const handle = await row.elementHandle();
    expect(await after(heading, handle)).toBe(true);
    expect(await after(handle, next)).toBe(true);
    if (shots)
      await dialog.screenshot({
        path: `${shots}/notification-session-message-${language}.png`,
      });
    await row.uncheck();
    await dialog
      .getByRole("button", {
        name: language === "de" ? "Speichern" : "Save",
        exact: true,
      })
      .click();
    await expect(dialog).toHaveCount(0);
    const put = state.calls.find((call) => call.method === "PUT");
    expect(put.body.events["session-message"]).toBe(false);
  });
