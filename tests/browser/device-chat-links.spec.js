import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { chatFixture } from "../helpers/assistant-chat-fixture.js";
import { decoded, deviceView, pixel } from "../helpers/device-view-fixture.js";
import { device, installed, view } from "../helpers/devices-fixture.js";

// The device an agent or a session works with is one click away from its chat: the
// strip under an agent chat's header and beside a session's previews
// (`agent.devices:<id>`, `session.devices:<id>`: `usedAt`, `takeoverRequested`), and
// the take-over link they write into the chat, which is a button to the device's
// view. The view's back arrow returns to that chat (`returnTo` in the link's address);
// from the device list it returns to the list. Set AGENTPIER_SCREENSHOT_DIR to keep a screenshot of the strip.
const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `devices-pr4-ui-${name}.png`) });
}
const tablet = "d-0000000000b2";
const idle = "d-0000000000c3";
const devices = [
  device({ id: pixel, name: "Pixel test", state: "running" }),
  device({ id: tablet, name: "Tablet", state: "stopped" }),
  device({ id: idle, name: "Never used" }),
];
// An agent's or a session's access as the server reports it (agent-device-access.js,
// session-device-access.js); `use` gives each device its `usedAt` and request.
const access = (use) => ({
  availability: { available: true, reason: null },
  eligible: true,
  create: false,
  devices: devices.map((entry) => ({
    id: entry.id,
    name: entry.name,
    state: entry.state,
    creator: entry.creator,
    assigned: true,
    manage: false,
    own: false,
    held: false,
    usedAt: null,
    takeoverRequested: false,
    ...use[entry.id],
  })),
});
const copy = {
  en: {
    strip: "Android devices in use",
    inUse: "In use here",
    asks: "Asks you to take over",
    open: (name) => `Open the live view of ${name}`,
    takeOver: (name) => `Take over ${name}`,
    link: "Take over the device",
    watching: /^You are watching\./,
    take: "Take over",
    handBack: "Hand back",
    screen: "Screen of Pixel test",
    running: "Running",
    stopped: "Stopped",
    backAgent: "Back to Home assistant",
    backSession: "Back to Session shop",
  },
  de: {
    strip: "Android-Geräte in Benutzung",
    inUse: "Hier in Benutzung",
    asks: "Bittet dich zu übernehmen",
    open: (name) => `Live-Ansicht von ${name} öffnen`,
    takeOver: (name) => `${name} übernehmen`,
    link: "Take over the device",
    watching: /^Du siehst zu\./,
    take: "Übernehmen",
    handBack: "Zurückgeben",
    screen: "Bildschirm von Pixel test",
    running: "Läuft",
    stopped: "Gestoppt",
    backAgent: "Zurück zu Home assistant",
    backSession: "Zurück zu Session shop",
  },
};
const link = `[Take over the device](agentpier:device-takeover/${pixel})`;
// The address of a device's view opened from `origin`, as the links carry it.
const viewPath = (id, origin, takeover = false) =>
  `/devices/${id}?${takeover ? "takeover=1&" : ""}${new URLSearchParams({ returnTo: origin })}`;
const viewUrl = (id, origin) => baseURL + viewPath(id, origin);
const agentChatPath = "/agents/home/chats/dinner";
const sessionPath = "/sessions/shop/chat";
const back = (page, name) => page.getByRole("button", { name, exact: true });

async function agentChat(page, language, use) {
  const state = await chatFixture(page, {
    language,
    history: {
      messages: [
        { id: "question", role: "user", text: `Sign in to the shop. ${link}` },
        {
          id: "answer",
          role: "assistant",
          text: `The shop asks for your password.\n\n${link}`,
        },
      ],
      requests: [],
      stale: false,
    },
  });
  state.use = use;
  await page.route(/\/api\/assistants\/[^/]+\/devices$/, (route) =>
    route.fulfill({ json: access(state.use) }),
  );
  const stub = await deviceView(page, { app: false });
  // The device list as the strip's host check reads it: every device.
  await page.route(/\/api\/devices(\/installation)?$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: route.request().url().endsWith("/installation")
            ? installed()
            : view(devices),
        })
      : route.fallback(),
  );
  return { state, stub };
}

for (const language of ["en", "de"])
  test(`an agent chat shows the devices its agent works with, and its take-over link as a button (${language})`, async ({
    page,
  }) => {
    const text = copy[language];
    const { stub } = await agentChat(page, language, {
      [pixel]: { usedAt: 1795000000000, takeoverRequested: true },
      [tablet]: { usedAt: 1794999990000 },
    });
    await page.goto(baseURL + "/agents/home/chats/dinner");
    const strip = page.getByRole("region", { name: text.strip });
    await expect(strip).toBeVisible();
    // Who asks comes first; a device the agent never used is not listed.
    const rows = strip.locator(".list-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Pixel test");
    await expect(rows.nth(0)).toContainText(`${text.asks} · ${text.running}`);
    await expect(rows.nth(1)).toContainText("Tablet");
    await expect(rows.nth(1)).toContainText(`${text.inUse} · ${text.stopped}`);
    await expect(strip).not.toContainText("Never used");
    await expect(strip.getByRole("link", { name: text.open("Tablet") })).toHaveAttribute(
      "href",
      viewPath(tablet, agentChatPath),
    );
    await expect(
      strip.getByRole("link", { name: text.takeOver("Pixel test") }),
    ).toHaveAttribute("href", viewPath(pixel, agentChatPath, true));
    // The agent's link is a button; the same text in the owner's own message is not.
    const answer = page.locator(".assistant-message.assistant");
    const button = answer.getByRole("link", { name: text.link });
    await expect(button).toHaveAttribute("href", viewPath(pixel, agentChatPath, true));
    await expect(button).toHaveClass(/button/);
    await expect(page.locator(".assistant-message.user a.button")).toHaveCount(0);
    await expect(page.locator(`.assistant-message.user a[href*="${pixel}"]`)).toHaveCount(
      0,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    if (language === "en") await shoot(page, "strip-agent-chat-desktop-en");
    // The button opens the view, which takes the device over.
    await button.click();
    // The address drops the take-over request and keeps the chat it came from.
    await expect(page).toHaveURL(viewUrl(pixel, agentChatPath));
    await decoded(page.getByRole("img", { name: text.screen }));
    // The link only leads to the view: taking over is the owner's own click there.
    const take = page.getByRole("button", { name: text.take, exact: true });
    await expect(take).toBeFocused();
    await page.waitForTimeout(300);
    expect(stub.commands.filter((command) => command.type === "take")).toEqual([]);
    await take.click();
    await expect(page.getByRole("button", { name: text.handBack })).toBeVisible();
    expect(stub.commands.filter((command) => command.type === "take")).toEqual([
      { type: "take" },
    ]);
    // The back arrow names the agent and returns to its chat.
    await back(page, text.backAgent).click();
    await expect(page).toHaveURL(baseURL + agentChatPath);
    await expect(page.getByText("The shop asks for your password.")).toBeVisible();
  });

test("the strip's Open only watches, and a chat without a device in use shows no strip", async ({
  page,
}) => {
  const { state, stub } = await agentChat(page, "en", {
    [tablet]: { usedAt: 1794999990000 },
    [pixel]: { usedAt: 1795000000000 },
  });
  await page.goto(baseURL + "/agents/home/chats/dinner");
  const strip = page.getByRole("region", { name: copy.en.strip });
  // The latest use first.
  await expect(strip.locator(".list-row").nth(0)).toContainText("Pixel test");
  await strip.getByRole("link", { name: copy.en.open("Pixel test") }).click();
  await expect(page).toHaveURL(viewUrl(pixel, agentChatPath));
  await decoded(page.getByRole("img", { name: copy.en.screen }));
  await expect(page.getByText(copy.en.watching)).toBeVisible();
  expect(stub.commands.filter((command) => command.type === "take")).toEqual([]);
  // Back from the strip's view leads to the chat as well, also after a reload.
  await page.reload();
  await back(page, copy.en.backAgent).click();
  await expect(page).toHaveURL(baseURL + agentChatPath);
  await expect(page.getByRole("region", { name: copy.en.strip })).toBeVisible();
  state.use = {};
  await page.goto(baseURL + "/agents/home/chats/dinner");
  await expect(page.getByText("The shop asks for your password.")).toBeVisible();
  await expect(page.getByRole("region", { name: copy.en.strip })).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the strip fits a phone", async ({ page }) => {
    await agentChat(page, "en", {
      [pixel]: { usedAt: 1795000000000, takeoverRequested: true },
    });
    await page.goto(baseURL + "/agents/home/chats/dinner");
    const strip = page.getByRole("region", { name: copy.en.strip });
    await expect(strip).toContainText("Pixel test");
    const box = await strip.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(390.5);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await shoot(page, "strip-agent-chat-phone-en");
  });

  test("a session names its devices at the composer and in the More menu", async ({
    page,
    context,
  }) => {
    const text = copy.en;
    await session(context, page, "en", {
      [pixel]: { usedAt: 1795000000000, takeoverRequested: true },
    });
    await page.goto(`${baseURL}/sessions/shop/chat`);
    // The header keeps no dropdown on a phone.
    await expect(page.locator(".session-devices-strip")).toHaveCount(0);
    const status = page
      .locator(".chat-compose-area")
      .getByRole("button", { name: text.strip });
    await expect(status).toHaveClass(/asks/);
    await status.click();
    const sheet = page.getByRole("dialog", { name: text.strip });
    await expect(sheet.locator(".list-row")).toHaveCount(1);
    await expect(sheet.locator(".list-row")).toContainText("Pixel test");
    await expect(sheet.locator(".list-row")).toContainText(text.asks);
    await sheet.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: text.strip }).click();
    await expect(sheet.locator(".list-row")).toHaveCount(1);
    // The row's link leaves for the device's view.
    await sheet.getByRole("link", { name: text.takeOver("Pixel test") }).click();
    await expect(page).toHaveURL(/\/devices\//);
  });
});

async function session(context, page, language, use) {
  const state = { use };
  await context.addInitScript(
    (value) => localStorage.setItem("agentpier-language", value),
    language,
  );
  await context.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    let json = {};
    if (pathname === "/api/state")
      json = {
        tools: [{ id: "claude", name: "Claude Code", installed: true }],
        accounts: [],
        home: "/fixture",
        sessions: [
          {
            id: "shop",
            name: "Session shop",
            tool: "claude",
            cwd: "/fixture/shop",
            status: "running",
          },
        ],
      };
    else if (pathname === "/api/previews")
      json = { settings: {}, previews: [], slots: [], serve: null };
    else if (pathname === "/api/artifacts") json = { items: [], total: 0, page: 1 };
    else if (pathname === "/api/devices") json = view(devices);
    else if (pathname === "/api/devices/installation") json = installed();
    else if (pathname === "/api/sessions/shop/devices") json = access(state.use);
    else if (pathname.endsWith("/chat"))
      json = {
        availability: "ready",
        tasks: [],
        messages: [
          { id: "ask", role: "user", text: `Check the login. ${link}` },
          {
            id: "answer",
            role: "assistant",
            text: `The app asks for a code only you have.\n\n${link}`,
          },
        ],
      };
    return route.fulfill({ json });
  });
  const stub = await deviceView(page, { app: false });
  return { state, stub };
}

for (const language of ["en", "de"])
  test(`a session shows the devices it works with, and its take-over link as a button (${language})`, async ({
    page,
    context,
  }) => {
    const text = copy[language];
    const { stub } = await session(context, page, language, {
      [pixel]: { usedAt: 1795000000000, takeoverRequested: true },
      [tablet]: { usedAt: 1794999990000 },
    });
    await page.goto(`${baseURL}/sessions/shop/chat`);
    const section = page.locator(".session-devices-strip");
    await expect(section.locator("summary")).toHaveText(text.strip);
    await section.locator("summary").click();
    const rows = section.locator(".list-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Pixel test");
    await expect(rows.nth(0)).toContainText(text.asks);
    await expect(rows.nth(1)).toContainText(text.inUse);
    await expect(
      section.getByRole("link", { name: text.open("Tablet") }),
    ).toHaveAttribute("href", viewPath(tablet, sessionPath));
    await expect(
      section.getByRole("link", { name: text.takeOver("Pixel test") }),
    ).toHaveAttribute("href", viewPath(pixel, sessionPath, true));
    if (language === "en") await shoot(page, "strip-session-desktop-en");
    // The session's link is a button to the view; the user's own text is not.
    const buttons = page
      .locator(".message-content")
      .getByRole("link", { name: text.link });
    await expect(buttons).toHaveCount(1);
    await expect(buttons).toHaveAttribute("href", viewPath(pixel, sessionPath, true));
    await buttons.click();
    // The address drops the take-over request and keeps the session it came from.
    await expect(page).toHaveURL(viewUrl(pixel, sessionPath));
    await decoded(page.getByRole("img", { name: text.screen }));
    // The link only leads to the view: taking over is the owner's own click there.
    const take = page.getByRole("button", { name: text.take, exact: true });
    await expect(take).toBeFocused();
    await page.waitForTimeout(300);
    expect(stub.commands.filter((command) => command.type === "take")).toEqual([]);
    await take.click();
    await expect(page.getByRole("button", { name: text.handBack })).toBeVisible();
    expect(stub.commands.filter((command) => command.type === "take")).toEqual([
      { type: "take" },
    ]);
    if (language === "en") await shoot(page, "view-from-session-desktop-en");
    // The back arrow names the session and returns to its chat.
    await back(page, text.backSession).click();
    await expect(page).toHaveURL(baseURL + sessionPath);
    await expect(page.getByText("The app asks for a code only you have.")).toBeVisible();
  });

test("a session's strip and a link opened in a new tab return to the session", async ({
  page,
  context,
}) => {
  await session(context, page, "en", { [pixel]: { usedAt: 1795000000000 } });
  await page.goto(baseURL + sessionPath);
  const section = page.locator(".session-devices-strip");
  await section.locator("summary").click();
  await section.getByRole("link", { name: copy.en.open("Pixel test") }).click();
  await expect(page).toHaveURL(viewUrl(pixel, sessionPath));
  await back(page, copy.en.backSession).click();
  await expect(page).toHaveURL(baseURL + sessionPath);
  // The take-over button's own address, as a new tab loads it.
  const href = await page
    .locator(".message-content")
    .getByRole("link", { name: copy.en.link })
    .getAttribute("href");
  await page.goto(baseURL + href);
  await expect(page).toHaveURL(viewUrl(pixel, sessionPath));
  await back(page, copy.en.backSession).click();
  await expect(page).toHaveURL(baseURL + sessionPath);
});

test("the view opened from the device list or by its address returns to the list", async ({
  page,
  context,
}) => {
  await session(context, page, "en", {});
  await page.goto(`${baseURL}/devices`);
  const row = page.getByRole("group", { name: "Pixel test", exact: true });
  const open = row.getByRole("link", { name: copy.en.open("Pixel test") });
  await expect(open).toHaveAttribute("href", `/devices/${pixel}`);
  await open.click();
  await expect(page).toHaveURL(`${baseURL}/devices/${pixel}`);
  await back(page, "Back to the device list").click();
  await expect(page).toHaveURL(`${baseURL}/devices`);
  // Its bare address, with the take-over request, and one with a foreign origin.
  for (const query of ["?takeover=1", "?returnTo=%2F%2Fevil.example%2Fsessions%2Fshop"]) {
    await page.goto(`${baseURL}/devices/${pixel}${query}`);
    await expect(page).toHaveURL(`${baseURL}/devices/${pixel}`);
    await back(page, "Back to the device list").click();
    await expect(page).toHaveURL(`${baseURL}/devices`);
  }
});

test("a session that used no device shows no devices section", async ({
  page,
  context,
}) => {
  await session(context, page, "en", {});
  await page.goto(`${baseURL}/sessions/shop/chat`);
  await expect(page.getByText("The app asks for a code only you have.")).toBeVisible();
  await expect(page.locator(".session-devices-strip")).toHaveCount(0);
});
