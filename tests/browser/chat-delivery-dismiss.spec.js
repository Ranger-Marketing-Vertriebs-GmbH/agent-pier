import { test, expect } from "../helpers/browser-test.js";
import { mockChatStream } from "../helpers/chat-stream-fixture.js";
import { baseURL } from "../helpers/browser.js";

// A session whose first message ends uncertain (Enter unconfirmed) and whose
// redelivery is always refused, as for an old message nothing can prove any more.
async function fixture(page, { shared = null, dismissStatus = 200 } = {}) {
  const state = shared || {
    inputs: [],
    recoveries: [],
    dismissals: [],
    receipts: new Map(),
  };
  await mockChatStream(page, () => ({ availability: "ready", messages: [], tasks: [] }));
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const receipt = (id) => ({
      deliveryId: id,
      attemptId: id,
      ...state.receipts.get(id),
    });
    if (url.pathname === "/api/state")
      return route.fulfill({
        json: {
          tools: [{ id: "claude", name: "Claude Code", installed: true }],
          accounts: [],
          sessions: [
            {
              id: "dismiss",
              accountId: "local-claude",
              tool: "claude",
              createdAt: "2026-12-24",
              name: "Delivery",
              cwd: "/fixture",
              status: "running",
            },
          ],
          home: "/fixture",
        },
      });
    if (url.pathname.endsWith("/chat"))
      return route.fulfill({ json: { availability: "ready", messages: [], tasks: [] } });
    if (url.pathname.endsWith("/dismiss")) {
      const id = url.pathname.split("/").at(-2);
      state.dismissals.push({ id, body: route.request().postDataJSON() });
      if (dismissStatus !== 200)
        return route.fulfill({
          status: dismissStatus,
          json: { error: "Diese Zustellung ist nicht bekannt." },
        });
      state.receipts.set(id, { ...state.receipts.get(id), dismissed: true });
      return route.fulfill({ json: receipt(id) });
    }
    if (url.pathname.endsWith("/recovery")) {
      const id = url.pathname.split("/").at(-2);
      const body = route.request().postDataJSON();
      state.recoveries.push(body);
      return route.fulfill({
        json: {
          ...receipt(id),
          recovery: {
            requestId: body.attemptId,
            action: "blocked",
            reason: "Der native Composer enthält anderen Text.",
          },
        },
      });
    }
    if (url.pathname.endsWith("/input")) {
      const body = route.request().postDataJSON();
      state.inputs.push(body);
      state.receipts.set(
        body.deliveryId,
        state.inputs.length === 1
          ? { status: "uncertain", reason: "CHAT_SUBMIT_UNCONFIRMED", pasted: true }
          : { status: "handed-off" },
      );
      return route.fulfill({ json: receipt(body.deliveryId) });
    }
    if (url.pathname.includes("/input/"))
      return route.fulfill({ json: receipt(url.pathname.split("/").at(-1)) });
    return route.fulfill({ json: {} });
  });
  await page.goto(baseURL + "/sessions/dismiss/chat");
  await expect(page.getByLabel(/^(Nachricht|Message)$/)).toBeVisible();
  return state;
}

const input = (page) => page.getByLabel("Nachricht", { exact: true });
const send = (page) => page.getByRole("button", { name: "Senden", exact: true });
const card = (page, text) =>
  page.locator(".chat-delivery-message").filter({ hasText: text });
const dismiss = (page) => page.getByRole("button", { name: "Verwerfen", exact: true });

async function sendMessage(page, text) {
  await input(page).fill(text);
  await send(page).click();
  await expect(card(page, text)).toBeVisible();
}

test("an uncertain delivery never blocks sending and can be dismissed for good", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await sendMessage(page, "Alte Nachricht");
  const old = card(page, "Alte Nachricht");
  await expect(old).toContainText("Zustellung unklar");
  // Chat never blocks: the composer is free while the old message stays uncertain.
  await expect(input(page)).toHaveValue("");
  await expect(input(page)).not.toHaveAttribute("readonly");
  await sendMessage(page, "Zweite Nachricht");
  await expect(card(page, "Zweite Nachricht")).toContainText("An TUI gesendet");
  expect(state.inputs.map((body) => body.text)).toEqual([
    "Alte Nachricht",
    "Zweite Nachricht",
  ]);
  // A refused redelivery adds "TUI öffnen": every action still fits a phone.
  await old.getByRole("button", { name: "Neu zustellen", exact: true }).click();
  await expect(
    old.getByRole("button", { name: "TUI öffnen", exact: true }),
  ).toBeVisible();
  await expect(old).toContainText("Verwerfen beendet die Zustellung");
  const buttons = old.locator(".chat-delivery-actions").getByRole("button");
  expect(await buttons.count()).toBeGreaterThanOrEqual(3);
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await old.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/chat-delivery-dismiss-mobile.png" });
  await dismiss(page).click();
  await expect(old).toHaveCount(0);
  await expect(page.getByText("Zustellung unklar")).toHaveCount(0);
  expect(state.dismissals).toHaveLength(1);
  expect(state.dismissals[0]).toEqual({
    id: state.inputs[0].deliveryId,
    body: { deliveryScope: state.inputs[0].deliveryScope },
  });
  // Dismissing writes nothing: no further input and no further redelivery.
  expect(state.inputs).toHaveLength(2);
  expect(state.recoveries).toHaveLength(1);
  await page.screenshot({ path: "test-results/chat-delivery-dismissed-mobile.png" });
  await page.reload();
  await expect(card(page, "Zweite Nachricht")).toBeVisible();
  await expect(card(page, "Alte Nachricht")).toHaveCount(0);
  await expect(page.getByText("Zustellung unklar")).toHaveCount(0);
  await sendMessage(page, "Dritte Nachricht");
  await expect(card(page, "Dritte Nachricht")).toContainText("An TUI gesendet");
  expect(state.inputs).toHaveLength(3);
  expect(state.dismissals).toHaveLength(1);
});

test("a dismissal made elsewhere reaches the chat through the live channel", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page);
  await sendMessage(page, "Alte Nachricht");
  await expect(dismiss(page)).toBeVisible();
  await liveStub.waitForSubscribe("session.deliveries:dismiss");
  const id = state.inputs[0].deliveryId;
  state.receipts.set(id, { ...state.receipts.get(id), dismissed: true });
  liveStub.changed("session.deliveries:dismiss");
  await expect(card(page, "Alte Nachricht")).toHaveCount(0);
  expect(state.dismissals).toHaveLength(0);
});

test("a dismissal clears the notice in a second tab", async ({ page, context }) => {
  const state = await fixture(page);
  await sendMessage(page, "Alte Nachricht");
  const other = await context.newPage();
  await fixture(other, { shared: state });
  await expect(card(other, "Alte Nachricht")).toContainText("Zustellung unklar");
  await dismiss(page).click();
  for (const tab of [page, other])
    await expect(card(tab, "Alte Nachricht")).toHaveCount(0);
  expect(state.dismissals).toHaveLength(1);
});

test("a delivery the server no longer knows is dismissed all the same", async ({
  page,
}) => {
  const state = await fixture(page, { dismissStatus: 404 });
  await sendMessage(page, "Alte Nachricht");
  await dismiss(page).click();
  await expect(card(page, "Alte Nachricht")).toHaveCount(0);
  expect(state.dismissals).toHaveLength(1);
});

test("a failed dismissal keeps the notice and says why", async ({ page }) => {
  const state = await fixture(page, { dismissStatus: 503 });
  await sendMessage(page, "Alte Nachricht");
  await dismiss(page).click();
  await expect.poll(() => state.dismissals.length).toBe(1);
  await expect(page.getByText("Diese Zustellung ist nicht bekannt.")).toBeVisible();
  await expect(card(page, "Alte Nachricht")).toContainText("Zustellung unklar");
  await expect(input(page)).not.toHaveAttribute("readonly");
});

test("an uncertain message returns to the composer once after checking", async ({
  page,
}) => {
  const state = await fixture(page);
  await sendMessage(page, "Alte Nachricht");
  const restore = page.getByRole("button", {
    name: "Nach Prüfung als Entwurf übernehmen",
  });
  await restore.click();
  await expect(input(page)).toHaveValue("Alte Nachricht");
  await expect(restore).toHaveCount(0);
  await expect(card(page, "Alte Nachricht")).toContainText("Zustellung unklar");
  await dismiss(page).click();
  await expect(card(page, "Alte Nachricht")).toHaveCount(0);
  await expect(input(page)).toHaveValue("Alte Nachricht");
  expect(state.inputs).toHaveLength(1);
});

test.describe("in English", () => {
  test.use({ locale: "en-GB", viewport: { width: 390, height: 844 } });

  test("the uncertain notice names the dismissal and its action dismisses it", async ({
    page,
  }) => {
    const state = await fixture(page);
    await page.getByLabel("Message", { exact: true }).fill("Old message");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const old = card(page, "Old message");
    await expect(old).toContainText("Delivery uncertain");
    await expect(old).toContainText(
      "Dismiss ends the delivery and removes this notice; nothing changes in the TUI.",
    );
    await expect(
      old.getByRole("button", { name: "Deliver again", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: "test-results/chat-delivery-dismiss-mobile-en.png" });
    await old.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(old).toHaveCount(0);
    expect(state.dismissals).toHaveLength(1);
    expect(state.inputs).toHaveLength(1);
  });
});
