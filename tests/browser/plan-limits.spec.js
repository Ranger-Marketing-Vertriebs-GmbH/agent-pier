import { test, expect } from "../helpers/browser-test.js";
import { docScreenshot } from "../helpers/doc-screenshots.js";
import { serveLongLists } from "../helpers/long-lists-browser.js";
import { startPageLoaded } from "../helpers/start-page.js";
import { fixture } from "./providers-fixture.js";

// The plan limits of the Claude Code and Codex accounts on the start page and in an
// account's detail (docs/system-status.md#plan-limits), with sample data only.
test.use({ locale: "de-DE", timezoneId: "Europe/Berlin" });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TOPIC = "accounts.limits";
// Wednesday, 14 October 2026, 12:00 in Berlin.
const NOW = Date.UTC(2026, 9, 14, 10);
const at = (day, hour) => Date.UTC(2026, 9, day, hour - 2);

const limit = (usedPercent, extra = {}) => ({
  id: extra.model ? "week:fable" : "week",
  kind: "week",
  model: null,
  windowMinutes: 10_080,
  usedPercent,
  resetsAt: at(16, 16),
  forecast: { state: "unknown" },
  ...extra,
});
const account = (id, name, limits, extra = {}) => ({
  id,
  name,
  tool: "claude",
  state: "ok",
  checkedAt: NOW - 4 * MINUTE,
  limits,
  ...extra,
});
const work = (extra) =>
  account("work", "Arbeit", [limit(77), limit(100, { model: "Fable" })], extra);
const home = (extra) =>
  account(
    "home",
    "Privat",
    [limit(52, { resetsAt: at(17, 9), forecast: { state: "runsOut", at: at(15, 14) } })],
    extra,
  );
const codex = () => ({
  ...account("local-codex", "Codex · Lokal", [limit(1, { resetsAt: at(15, 3) })]),
  tool: "codex",
  nameKey: "accounts.localAccountName",
  nameArgs: ["Codex"],
});
const view = (accounts, refreshing = false) => ({ refreshing, accounts });

// Answers the route and the topic from `server.view`; `push` changes it live.
async function serveLimits(page, liveStub, accounts, { status = 202 } = {}) {
  const server = {
    view: view(accounts),
    refreshes: 0,
    async push(next) {
      server.view = next;
      await liveStub.reread(TOPIC);
    },
  };
  await page.route("**/api/accounts/limits", (route) =>
    route.fulfill({ json: server.view }),
  );
  await page.route("**/api/accounts/limits/refresh", (route) => {
    server.refreshes += 1;
    return route.fulfill({
      status,
      json: status === 202 ? server.view : { error: "Nicht möglich" },
    });
  });
  return server;
}

async function openStart(page, liveStub, accounts, options = {}) {
  await page.clock.setFixedTime(NOW);
  await serveLongLists(page, options);
  const server = await serveLimits(page, liveStub, accounts, options);
  await page.goto("/");
  await startPageLoaded(page);
  return server;
}
const card = (page) => page.getByRole("region", { name: /^Plan(-L| l)imits$/ });
const entry = (page, name) =>
  card(page).locator(".plan-limits-account").filter({ hasText: name });
const noSidewaysScroll = async (page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

test("the card shows each account's bars, a forecast and the last read", async ({
  page,
  liveStub,
}) => {
  await openStart(page, liveStub, [work(), home(), codex()]);
  await expect(card(page)).toContainText("Stand vor 4 Min.");
  const meter = (name) => card(page).getByRole("meter", { name, exact: true });
  const week = meter("Claude Code · Arbeit, Woche");
  await expect(week).toHaveAttribute("aria-valuenow", "77");
  await expect(week).toHaveAttribute("aria-valuetext", /^77\s%, Reset Fr 16:00$/);
  await expect(meter("Claude Code · Arbeit, Fable")).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
  await expect(entry(page, "Arbeit")).toContainText(/77\s%/);
  await expect(entry(page, "Privat")).toContainText("reicht bis etwa Do 14:00");
  await expect(entry(page, "Codex")).toContainText("Reset Do 03:00");
  await expect(card(page).getByRole("meter")).toHaveCount(4);
  // The bar is as long as its share.
  const share = await week.evaluate(
    (bar) =>
      bar.firstElementChild.getBoundingClientRect().width /
      bar.getBoundingClientRect().width,
  );
  expect(share).toBeCloseTo(0.77, 1);
  // Full width, below the sessions row.
  const box = await card(page).boundingBox();
  const row = await page.locator(".start-row-sessions").boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(row.y + row.height);
  expect(Math.abs(box.width - row.width)).toBeLessThanOrEqual(1);
  await card(page).getByRole("link", { name: "Claude Code · Arbeit" }).click();
  await expect(page).toHaveURL(/\/coding\/clis\?tab=accounts&item=work/);
});

test("an account that is not current says why and how old its values are", async ({
  page,
  liveStub,
}) => {
  const none = { checkedAt: null };
  const server = await openStart(page, liveStub, [
    work({ state: "stale", checkedAt: NOW - 3 * HOUR }),
    account("u", "Umbau", [], { state: "unreadable", checkedAt: NOW - HOUR }),
    account("w", "Wortlaut", [limit(33)], {
      state: "unreadable",
      checkedAt: NOW - HOUR,
    }),
    account("o", "Offen", [], { state: "signedOut", ...none }),
    account("n", "Neu", [], { state: "pending", ...none }),
    account("f", "Fehler", [], { state: "stale", ...none }),
    account("r", "Neustart", [limit(10)], {
      state: "pending",
      checkedAt: NOW - 2 * HOUR,
    }),
  ]);
  await expect(entry(page, "Arbeit")).toContainText(
    "Letzter Abruf fehlgeschlagen · Stand vor 3 Std.",
  );
  await expect(entry(page, "Umbau")).toContainText(
    "Die Antwort der CLI konnte nicht gelesen werden",
  );
  await expect(entry(page, "Umbau").getByRole("meter")).toHaveCount(0);
  await expect(entry(page, "Wortlaut").getByRole("meter")).toHaveCount(1);
  await expect(entry(page, "Wortlaut")).toContainText(
    "Die Antwort der CLI konnte nicht gelesen werden · Stand vor 1 Std.",
  );
  await expect(entry(page, "Offen")).toContainText("Nicht angemeldet");
  await expect(entry(page, "Neu").first()).toContainText("Wird gelesen …");
  await expect(entry(page, "Fehler")).toContainText("Konnte nicht gelesen werden");
  await expect(entry(page, "Neustart")).toContainText("Stand vor 2 Std.");
  // No account is current, so the card names no time for all of them.
  await expect(card(page).locator(".start-card-head")).not.toContainText("Stand");
  // Pushed, without a reload.
  await server.push(view([work()]));
  await expect(card(page)).toContainText("Stand vor 4 Min.");
  await expect(card(page)).not.toContainText("fehlgeschlagen");
});

test("a limit whose reset passes disappears without a push", async ({
  page,
  liveStub,
}) => {
  await page.clock.install({ time: NOW });
  await serveLongLists(page);
  const session = { id: "session", kind: "session", windowMinutes: 300 };
  await serveLimits(page, liveStub, [
    account("work", "Arbeit", [
      limit(90, { ...session, resetsAt: NOW + 10 * MINUTE }),
      limit(20),
    ]),
  ]);
  await page.goto("/");
  await expect(entry(page, "Arbeit")).toContainText("5 Stunden");
  liveStub.dispose();
  await page.clock.fastForward(5 * MINUTE);
  await expect(card(page)).toContainText("Stand vor 9 Min.");
  await expect(entry(page, "Arbeit")).toContainText("5 Stunden");
  await page.clock.fastForward(5 * MINUTE + 1000);
  await expect(entry(page, "Arbeit")).not.toContainText("5 Stunden");
  await expect(entry(page, "Arbeit")).toContainText("Woche");
});

test("Refresh now asks once and stays disabled while the accounts are read", async ({
  page,
  liveStub,
}) => {
  const server = await openStart(page, liveStub, [work()]);
  const refresh = card(page).getByRole("button");
  await expect(refresh).toHaveText("Jetzt aktualisieren");
  await refresh.dblclick();
  await expect(refresh).toBeDisabled();
  await server.push(view([work()], true));
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveText("Wird aktualisiert …");
  expect(server.refreshes).toBe(1);
  await server.push(view([work({ checkedAt: NOW })]));
  await expect(refresh).toBeEnabled();
  await expect(card(page)).toContainText("Stand gerade eben");
  expect(server.refreshes).toBe(1);
});

test("a refused refresh says so and can be tried again", async ({ page, liveStub }) => {
  await openStart(page, liveStub, [work()], { status: 500 });
  await card(page).getByRole("button", { name: "Jetzt aktualisieren" }).click();
  await expect(card(page).getByRole("alert")).toContainText(
    "Aktualisieren fehlgeschlagen",
  );
  await expect(card(page).getByRole("button")).toBeEnabled();
  await expect(card(page).getByRole("meter")).toHaveCount(2);
});

test("without an eligible account there is no card", async ({ page, liveStub }) => {
  const server = await openStart(page, liveStub, []);
  await expect(card(page)).toHaveCount(0);
  await server.push(view([work()]));
  await expect(card(page)).toBeVisible();
  await server.push(view([]));
  await expect(card(page)).toHaveCount(0);
});

for (const [name, viewport] of [
  ["desktop", { width: 1440, height: 1000 }],
  ["tablet", { width: 820, height: 1100 }],
  ["phone", { width: 360, height: 780 }],
])
  test(`a skeleton holds the room the card had last time (${name})`, async ({
    page,
    liveStub,
  }) => {
    await page.setViewportSize(viewport);
    await openStart(page, liveStub, [work(), home(), codex()]);
    await expect(card(page).getByRole("meter")).toHaveCount(4);
    const loaded = await card(page).boundingBox();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route("**/api/accounts/limits", async (route) => {
      await gate;
      await route.fallback();
    });
    await page.reload();
    await startPageLoaded(page);
    await expect(card(page)).toHaveAttribute("aria-busy", "true");
    await expect(card(page).locator(".visually-hidden")).toHaveText("Wird geladen");
    const waiting = await card(page).boundingBox();
    expect(Math.abs(waiting.height - loaded.height)).toBeLessThanOrEqual(2);
    release();
    await expect(card(page).getByRole("meter")).toHaveCount(4);
    await expect(card(page)).not.toHaveAttribute("aria-busy");
    await noSidewaysScroll(page);
  });

test("the skeleton also fits after a change of the layout", async ({
  page,
  liveStub,
}) => {
  const desktop = { width: 1440, height: 1000 };
  const phone = { width: 360, height: 780 };
  await page.setViewportSize(desktop);
  await openStart(page, liveStub, [work(), home(), codex()]);
  await expect(card(page).getByRole("meter")).toHaveCount(4);
  let release;
  await page.route("**/api/accounts/limits", async (route) => {
    await new Promise((resolve) => (release = resolve));
    await route.fallback();
  });
  for (const viewport of [phone, desktop]) {
    await page.setViewportSize(viewport);
    await page.reload();
    await startPageLoaded(page);
    await expect(card(page)).toHaveAttribute("aria-busy", "true");
    const waiting = await card(page).boundingBox();
    await expect.poll(() => Boolean(release)).toBe(true);
    release();
    release = null;
    await expect(card(page).getByRole("meter")).toHaveCount(4);
    const loaded = await card(page).boundingBox();
    expect(Math.abs(waiting.height - loaded.height)).toBeLessThanOrEqual(2);
  }
});

test("on a phone the card follows the system status and a long name fits", async ({
  page,
  liveStub,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const long = "Ein sehr langer Accountname ".repeat(4).slice(0, 100);
  await openStart(page, liveStub, [work({ name: long }), home()]);
  await expect(card(page).getByRole("meter")).toHaveCount(3);
  await noSidewaysScroll(page);
  const system = await page.locator(".start-system").boundingBox();
  const box = await card(page).boundingBox();
  const sessions = await page.locator(".start-sessions").boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(system.y + system.height);
  expect(sessions.y).toBeGreaterThanOrEqual(box.y + box.height);
  const targets = card(page).locator("a, button");
  for (const target of await targets.all())
    expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
});

test("the search leads to the card", async ({ page, liveStub }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await openStart(page, liveStub, [work()]);
  await expect(card(page)).not.toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: /Suche/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").fill("Kontingent");
  await dialog.getByRole("option", { name: /Plan-Limits/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card(page)).toBeInViewport({ ratio: 1 });
  await expect(card(page)).toBeFocused();
});

const managed = (id, name, extra = {}) => ({
  id,
  tool: "claude",
  name,
  kind: "managed",
  hasSecret: false,
  ...extra,
});

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 900 }],
  ["phone", { width: 360, height: 780 }],
])
  test(`an account's detail shows the same bars, an account without a plan none (${name})`, async ({
    page,
    liveStub,
  }) => {
    await page.setViewportSize(viewport);
    await page.clock.setFixedTime(NOW);
    const controls = await fixture(page, { account: managed("work", "Arbeit") });
    controls.state.accounts.push(managed("key", "Mit Schlüssel", { hasSecret: true }));
    // Signed in with a key of its own: AgentPier stores none, the server leaves it out.
    controls.state.accounts.push(managed("console", "Konsole"));
    await serveLimits(page, liveStub, [work()]);
    await page.goto("/coding/clis?tab=accounts&item=work");
    const group = page.getByRole("region", { name: "Plan-Limits" });
    await expect(group.getByRole("meter")).toHaveCount(2);
    await expect(
      group.getByRole("meter", { name: "Claude Code · Arbeit, Woche" }),
    ).toHaveAttribute("aria-valuenow", "77");
    await expect(group).toContainText("Reset Fr 16:00");
    await expect(group).toContainText("Stand vor 4 Min.");
    await noSidewaysScroll(page);
    await page.screenshot({ path: test.info().outputPath(`detail-${name}.png`) });
    await page.goto("/coding/clis?tab=accounts&item=key");
    await expect(page.locator(".accounts-detail")).toContainText("Mit Schlüssel");
    await liveStub.waitForSubscribe(TOPIC);
    await expect(group).toHaveCount(0);
    await page.goto("/coding/clis?tab=accounts&item=console");
    await expect(page.locator(".accounts-detail")).toContainText("Konsole");
    await expect(group).toHaveCount(0);
  });

test("an account's detail holds the room of its limits while they load", async ({
  page,
  liveStub,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(NOW);
  const controls = await fixture(page, { account: managed("work", "Arbeit") });
  controls.state.accounts.push(managed("key", "Mit Schlüssel", { hasSecret: true }));
  await serveLimits(page, liveStub, [work()]);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/accounts/limits", async (route) => {
    await gate;
    await route.fallback();
  });
  const group = page.getByRole("region", { name: "Plan-Limits" });
  // An account that cannot have plan limits gets no skeleton.
  await page.goto("/coding/clis?tab=accounts&item=key");
  await expect(page.locator(".accounts-detail")).toContainText("Mit Schlüssel");
  await expect(group).toHaveCount(0);
  await page.goto("/coding/clis?tab=accounts&item=work");
  await expect(group).toHaveAttribute("aria-busy", "true");
  await expect(group.locator(".visually-hidden")).toHaveText("Wird geladen");
  const name = page.locator('.accounts-detail input[name="name"]');
  const before = await name.boundingBox();
  release();
  await expect(group.getByRole("meter")).toHaveCount(2);
  await expect(group).not.toHaveAttribute("aria-busy");
  const after = await name.boundingBox();
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
});

test("the card reads in English", async ({ page, liveStub }) => {
  await openStart(page, liveStub, [work(), home({ state: "stale" }), codex()], {
    language: "en",
  });
  await expect(card(page).getByRole("heading")).toHaveText("Plan limits");
  await expect(card(page)).toContainText("Read 4 min. ago");
  await expect(entry(page, "Arbeit")).toContainText("Week");
  await expect(entry(page, "Arbeit")).toContainText("resets Fri 4:00 PM");
  await expect(entry(page, "Privat")).toContainText("lasts until about Thu 2:00 PM");
  await expect(entry(page, "Privat")).toContainText("Last read failed");
  await expect(entry(page, "Codex")).toContainText("Codex · Local");
  await expect(card(page).getByRole("button", { name: "Refresh now" })).toBeEnabled();
});

for (const [name, viewport] of [
  ["desktop", { width: 1440, height: 1000 }],
  ["phone", { width: 360, height: 780 }],
])
  test(`screenshot of the card (${name})`, async ({ page, liveStub }) => {
    await page.setViewportSize(viewport);
    await openStart(
      page,
      liveStub,
      [work({ name: "Work" }), home({ name: "Private" }), codex()],
      {
        language: "en",
      },
    );
    await expect(card(page)).toContainText("Codex · Local");
    await card(page).screenshot({
      path:
        name === "desktop"
          ? docScreenshot("docs/screenshots/plan-limits.png")
          : test.info().outputPath("plan-limits-phone.png"),
    });
  });
