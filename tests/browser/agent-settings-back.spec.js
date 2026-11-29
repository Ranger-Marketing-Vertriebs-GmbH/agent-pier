import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { chatFixture } from "../helpers/assistant-chat-fixture.js";

// The back arrow of an agent's settings returns to where they were opened: to the
// chat whose header button opened them (`returnTo` in the address), else to the
// agents hub.
const chatPath = "/agents/home/chats/dinner";
const fromChat = `/agents/home/settings?${new URLSearchParams({ returnTo: chatPath })}`;
const copy = {
  en: {
    settings: "Agent settings",
    backChat: "Back to Home assistant",
    backHub: "Back to agents",
    access: "Access",
  },
  de: {
    settings: "Agenten-Einstellungen",
    backChat: "Zurück zu Home assistant",
    backHub: "Zurück zu Agenten",
    access: "Zugriffe",
  },
};
const sizes = {
  desktop: { width: 1440, height: 1000 },
  phone: { width: 390, height: 844 },
};
const back = (page, name) => page.getByRole("button", { name, exact: true });
const history = {
  messages: [
    { id: "question", role: "user", text: "What is for dinner?" },
    { id: "answer", role: "assistant", text: "Pasta with tomatoes." },
  ],
  requests: [],
  stale: false,
};

for (const [language, text] of Object.entries(copy))
  for (const [size, viewport] of Object.entries(sizes))
    test.describe(`agent settings back (${language}, ${size})`, () => {
      test.use({ viewport });

      test("opened from the chat's header, back returns to that chat", async ({
        page,
      }) => {
        await chatFixture(page, { language, history });
        await page.goto(baseURL + chatPath);
        await expect(page.getByText("Pasta with tomatoes.")).toBeVisible();
        await page
          .locator(".assistant-header")
          .getByRole("button", { name: text.settings, exact: true })
          .click();
        await expect(page).toHaveURL(baseURL + fromChat);
        // A tab of the settings keeps the origin, also through a reload.
        await page.getByRole("tab", { name: text.access, exact: true }).click();
        await expect(page).toHaveURL(
          /tab=access&returnTo=%2Fagents%2Fhome%2Fchats%2Fdinner$/,
        );
        await page.reload();
        await expect(back(page, text.backHub)).toHaveCount(0);
        await back(page, text.backChat).click();
        await expect(page).toHaveURL(baseURL + chatPath);
        await expect(page.getByText("Pasta with tomatoes.")).toBeVisible();
      });

      test("opened from the agents hub or by its address, back goes to the hub", async ({
        page,
      }) => {
        await chatFixture(page, { language, history });
        await page.goto(baseURL + "/agents");
        await page.locator('a[href="/agents/home/settings"]').first().click();
        await expect(page).toHaveURL(baseURL + "/agents/home/settings");
        await expect(back(page, text.backChat)).toHaveCount(0);
        await back(page, text.backHub).click();
        await expect(page).toHaveURL(baseURL + "/agents");
        // A foreign origin in the address is dropped.
        await page.goto(
          `${baseURL}/agents/home/settings?returnTo=%2F%2Fevil.example%2Fagents%2Fhome`,
        );
        await expect(page).toHaveURL(baseURL + "/agents/home/settings");
        await back(page, text.backHub).click();
        await expect(page).toHaveURL(baseURL + "/agents");
      });
    });
