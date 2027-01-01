import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { chatFixture } from "../helpers/assistant-chat-fixture.js";
import { userAppFixture, userChat } from "../helpers/user-app-fixture.js";

// The suggested next message a Hermes agent's chat offers in its empty composer
// (ComposerSuggestion.jsx). The fake feed (agent-feed-fake.js) sends the `suggestion`
// frames of the server's feed (conversation-feeds.js).
const shots = process.env.AGENTPIER_SUGGESTION_SHOTS;
const text = "Create a shopping list for all three dinners and sort it by aisle";
const send = (page, frame, id = "dinner") =>
  page.evaluate(([id, frame]) => window.agentFeed.send(id, frame), [id, frame]);
const suggest = (page, value = text, runId = "run-1", id) =>
  send(page, { type: "suggestion", runId, text: value }, id);
const over = (page) => send(page, { type: "suggestion", runId: null, text: null });
const ready = (page, id = "dinner") =>
  page.waitForFunction((id) => window.agentFeed?.synced(id), id);
const field = (page) => page.getByLabel("Message", { exact: true });
const accept = (page, value = text) =>
  page.getByRole("button", { name: `Use suggestion: ${value}`, exact: true });
const dismiss = (page) =>
  page.getByRole("button", { name: "Dismiss suggestion", exact: true });
const focused = (page) => page.evaluate(() => document.activeElement?.tagName);

async function open(page, options) {
  const state = await chatFixture(page, options);
  await page.goto(`${baseURL}/agents/home/chats/dinner`);
  await ready(page);
  await expect(field(page)).toBeVisible();
  return state;
}

// Where the transcript and the composer are: nothing of it may move.
const places = (page) =>
  page.evaluate(() =>
    [".assistant-composer", ".assistant-composer textarea", ".assistant-send"].map(
      (selector) => {
        const { top, height } = document.querySelector(selector).getBoundingClientRect();
        return [selector, top, height];
      },
    ),
  );

test.describe("on a desktop", () => {
  test("Tab takes the suggestion into the field without sending it", async ({ page }) => {
    const state = await open(page);
    const before = await places(page);
    await suggest(page);
    await expect(accept(page)).toBeVisible();
    expect(await places(page)).toEqual(before);
    await field(page).focus();
    await expect(field(page)).toHaveAccessibleDescription(
      `Suggested message: ${text}. Tab puts it into the field, Escape dismisses it.`,
    );
    if (shots) await page.screenshot({ path: `${shots}/desktop.png` });
    await page.keyboard.press("Tab");
    await expect(field(page)).toHaveValue(text);
    await expect(field(page)).toBeFocused();
    await expect(accept(page)).toHaveCount(0);
    expect(
      await field(page).evaluate((el) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([text.length, text.length]);
    expect(state.posted).toEqual([]);
    // Written, so Tab leaves the field again; the emptied field offers it once more.
    await page.keyboard.press("Tab");
    await expect(field(page)).not.toBeFocused();
    await field(page).fill("");
    await expect(accept(page)).toBeVisible();
  });

  test("Tab keeps its way without a suggestion, backwards and outside the field", async ({
    page,
  }) => {
    await open(page);
    await field(page).focus();
    await page.keyboard.press("Tab");
    await expect(field(page)).not.toBeFocused();
    await suggest(page);
    await expect(accept(page)).toBeVisible();
    await field(page).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(field(page)).not.toBeFocused();
    await expect(field(page)).toHaveValue("");
    // The offer's own buttons are reached and used by keyboard as well.
    await accept(page).focus();
    await page.keyboard.press("Tab");
    await expect(dismiss(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
    await accept(page).focus();
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue(text);
    await expect(field(page)).toBeFocused();
  });

  test("Escape puts it away until the next one", async ({ page }) => {
    await open(page);
    await suggest(page);
    await field(page).focus();
    await page.keyboard.press("Escape");
    await expect(accept(page)).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    // The same one again, as after a reconnect, stays away; Tab moves on.
    await suggest(page);
    await expect(accept(page)).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(field(page)).not.toBeFocused();
    await suggest(page, "And the costs?", "run-2");
    await expect(accept(page, "And the costs?")).toBeVisible();
    await dismiss(page).click();
    await expect(accept(page, "And the costs?")).toHaveCount(0);
    await expect(field(page)).toBeFocused();
  });

  test("a draft hides it, a new turn ends it, a lost connection too", async ({
    page,
  }) => {
    await open(page);
    await suggest(page);
    await field(page).fill("M");
    await expect(accept(page)).toHaveCount(0);
    await field(page).fill("");
    await expect(accept(page)).toBeVisible();
    await over(page);
    await expect(accept(page)).toHaveCount(0);
    await suggest(page, text, "run-2");
    await expect(accept(page)).toBeVisible();
    await page.evaluate(() => window.agentFeed.drop("dinner"));
    await expect(accept(page)).toHaveCount(0);
  });

  test("sending a message uses it up", async ({ page }) => {
    const state = await open(page);
    await suggest(page);
    await field(page).fill("Something else");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue("");
    await expect.poll(() => state.posted.length).toBe(1);
    await expect(accept(page)).toHaveCount(0);
  });

  test("a running turn shows none", async ({ page }) => {
    const attempt = { id: "a-1", runtimeRunId: "run-1", state: "running" };
    await open(page, {
      history: {
        messages: [{ id: "q", role: "user", text: "Plan", requestId: "q-1" }],
        requests: [{ id: "q-1", state: "running", text: "Plan", attempt }],
        stale: false,
      },
    });
    await suggest(page);
    // A later frame is on the page, so the suggestion was read before.
    await page.evaluate(() =>
      window.agentFeed.stream("dinner", "run-1", "Here is the plan"),
    );
    await expect(page.getByText("Here is the plan", { exact: true })).toBeVisible();
    await expect(accept(page)).toHaveCount(0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const [language, copy] of Object.entries({
    en: {
      field: "Message",
      accept: "Use suggestion: ",
      dismiss: "Dismiss suggestion",
      text: "Write the shopping list for all three",
    },
    de: {
      field: "Nachricht",
      accept: "Vorschlag übernehmen: ",
      dismiss: "Vorschlag ausblenden",
      text: "Schreib die Einkaufsliste für alle drei",
    },
  }))
    test(`a tap fills the field, another puts it away (${language})`, async ({
      page,
    }) => {
      const state = await chatFixture(page, { language });
      await page.goto(`${baseURL}/agents/home/chats/dinner`);
      await ready(page);
      const input = page.getByLabel(copy.field, { exact: true });
      await expect(input).toBeVisible();
      const before = await places(page);
      await suggest(page, copy.text);
      const use = page.getByRole("button", { name: `${copy.accept}${copy.text}` });
      const away = page.getByRole("button", { name: copy.dismiss, exact: true });
      await expect(use).toBeVisible();
      expect(await places(page)).toEqual(before);
      // Readable: all of it on two lines, and full touch targets.
      const label = page.locator(".composer-suggestion-text");
      expect(await label.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(
        true,
      );
      for (const button of [use, away]) {
        const box = await button.evaluate((el) => {
          const { width } = el.getBoundingClientRect();
          return [width, parseFloat(getComputedStyle(el, "::after").height)];
        });
        expect(Math.min(...box)).toBeGreaterThanOrEqual(44);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
      if (shots) await page.screenshot({ path: `${shots}/phone-${language}.png` });
      // The longest one is cut off after two lines, not made higher.
      await suggest(page, "Longer words ".repeat(9).trim());
      expect(await places(page)).toEqual(before);
      await suggest(page, copy.text);
      await use.tap();
      await expect(input).toHaveValue(copy.text);
      await expect(input).toBeFocused();
      expect(state.posted).toEqual([]);
      await input.fill("");
      await expect(away).toBeVisible();
      await input.blur();
      await away.tap();
      await expect(use).toHaveCount(0);
      // Putting it away does not open the keyboard.
      expect(await focused(page)).not.toBe("TEXTAREA");
    });

  test("a user's chat with their own agent offers it the same way", async ({ page }) => {
    await userAppFixture(page, {
      chats: {
        lotta: [
          userChat(),
          userChat({ id: "old", main: false, archivedAt: "2026-12-01T09:00:00.000Z" }),
        ],
      },
    });
    await page.goto(`${baseURL}/agents/lotta/chats/main`);
    await ready(page, "main");
    await suggest(page, text, "run-1", "main");
    await accept(page).tap();
    await expect(field(page)).toHaveValue(text);
    await expect(field(page)).toBeFocused();
    // An archived chat is read-only: no composer, nothing to offer.
    await page.goto(`${baseURL}/agents/lotta/chats/old`);
    await expect(
      page.getByRole("button", { name: "Restore", exact: true }),
    ).toBeVisible();
    await suggest(page, text, "run-2", "old");
    await expect(accept(page)).toHaveCount(0);
  });
});
