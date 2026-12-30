import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { englishServerMessages } from "../../server/lib/i18n/catalog-en.js";

const messageKey = "chat.openCodeHistoryUnavailable";

for (const [locale, messages] of [
  ["de-DE", serverMessages],
  ["en-GB", englishServerMessages],
])
  test.describe(locale, () => {
    test.use({ locale });
    test("a stopped session whose history cannot be read says so", async ({ page }) => {
      const error = serverMessages.chat.openCodeHistoryUnavailable;
      await page.routeWebSocket(/\/chat-stream(\?.*)?$/, (socket) =>
        socket.send(JSON.stringify({ type: "error", message: error, messageKey })),
      );
      await page.route("**/api/**", (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.endsWith("/chat"))
          return route.fulfill({ status: 409, json: { error, messageKey } });
        const session = {
          id: "stopped",
          name: "Stopped",
          accountId: "local-opencode",
          tool: "opencode",
          status: "exited",
          cwd: "/fixture",
        };
        const state = {
          tools: [{ id: "opencode", name: "OpenCode", installed: true }],
          accounts: [],
          sessions: [session],
          home: "/fixture",
        };
        return route.fulfill({ json: pathname === "/api/state" ? state : {} });
      });
      await page.goto(baseURL + "/sessions/stopped/chat");
      await expect(page.getByRole("alert")).toContainText(
        messages.chat.openCodeHistoryUnavailable,
      );
      await expect(page.locator(".chat-empty")).toHaveCount(0);
    });
  });
