import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { operationsFixture } from "./operations-fixture.js";

// Codex 0.180.0 asks before its first prompt whether to leave an older model.
const request = {
  id: "codex-model",
  sessionId: "fixture-session",
  revision: 1,
  status: "pending",
  source: "codex",
  kind: "permission",
  presentation: "codexStartupPrompt",
  subject: {
    dialog: "modelChoice",
    description: "Meet GPT-6 Sol\n\nOur latest Sol is more intelligent.",
  },
  options: [
    { id: "try", label: "Try new model" },
    { id: "existing", label: "Use existing model" },
  ],
};
const text = {
  "en-GB": {
    message: "Message",
    title: "Use a newer Codex model?",
    use: "Use the new model",
    keep: "Keep the current model",
  },
  "de-DE": {
    message: "Nachricht",
    title: "Neueres Codex-Modell verwenden?",
    use: "Neues Modell verwenden",
    keep: "Bisheriges Modell behalten",
  },
};

for (const locale of ["de-DE", "en-GB"])
  for (const width of [1280, 390])
    test.describe(`Codex model question ${locale} ${width}`, () => {
      test.use({ locale });
      test("shows Codex's text and sends the owner's choice", async ({ page }) => {
        const t = text[locale];
        await page.setViewportSize({ width, height: 844 });
        const state = await operationsFixture(page);
        await page.goto(baseURL + "/sessions/fixture-session/chat");
        const input = page.getByRole("textbox", { name: t.message, exact: true });
        await expect(input).toBeEnabled();
        await input.fill("Keep my message");
        state.requests = [request];
        await expect(page.getByText(t.title, { exact: true })).toBeVisible();
        await expect(page.getByText("Our latest Sol is more intelligent.")).toBeVisible();
        await expect(
          page.getByRole("button", { name: t.use, exact: true }),
        ).toBeVisible();
        await page
          .locator(".chat-container .native-requests")
          .screenshot({ path: test.info().outputPath("codex-model-question.png") });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        ).toBe(true);
        await page.getByRole("button", { name: t.keep, exact: true }).click();
        await expect(input).toHaveValue("Keep my message");
        const answer = state.calls.filter((c) => c.path.endsWith("/answer")).at(-1);
        expect(answer.body).toEqual({ expectedRevision: 1, choice: "existing" });
      });
    });
