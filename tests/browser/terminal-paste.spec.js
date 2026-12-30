import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";

async function loginTerminal(page) {
  const input = [];
  const session = {
    id: "paste-login",
    name: "Claude login",
    accountId: "local-claude",
    tool: "claude",
    purpose: "login",
    status: "running",
    cwd: "/fixture",
  };
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json:
        new URL(route.request().url()).pathname === "/api/state"
          ? {
              tools: [{ id: "claude", name: "Claude Code", installed: true }],
              accounts: [
                { id: "local-claude", name: "Claude", tool: "claude", kind: "local" },
              ],
              sessions: [session],
              home: "/fixture",
            }
          : {},
    }),
  );
  await page.routeWebSocket("**/api/sessions/*/terminal", (socket) => {
    socket.onMessage((message) => {
      const value = JSON.parse(message);
      if (value.type === "input") input.push(value.data);
    });
    socket.send(
      JSON.stringify({ type: "output", data: "Paste the authentication code here > " }),
    );
  });
  await page.goto(baseURL + "/sessions/paste-login/terminal");
  await expect(page.getByRole("status")).toHaveText("Verbunden");
  await expect(page.locator(".xterm-rows")).toContainText(
    "Paste the authentication code",
  );
  return input;
}
async function pasteAtFocus(page, text) {
  // A browser paste event without reading or replacing the user's OS clipboard.
  await page.evaluate((value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    document.activeElement.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, clipboardData }),
    );
  }, text);
}

test("Claude login terminal accepts a paste exactly once without submitting it", async ({
  page,
}) => {
  const input = await loginTerminal(page);
  await page.getByLabel("Interaktives Terminal").click();
  await pasteAtFocus(page, "synthetic-login-code#state");
  await expect.poll(() => input.join("")).toBe("synthetic-login-code#state");
});

test("selecting the active Terminal tab restores the paste target", async ({ page }) => {
  const input = await loginTerminal(page);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
  await pasteAtFocus(page, "synthetic-login-code#state");
  await expect.poll(() => input.join("")).toBe("synthetic-login-code#state");
});

// Chromium has no iOS keyboard. This proves what the user agent alone decides: xterm's
// hidden field always holds a character iOS can delete, and none of it is ever sent.
test.describe("on an iPhone", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1",
  });

  test("a held delete key always finds a character and sends one delete per repeat", async ({
    page,
  }) => {
    const input = await loginTerminal(page);
    const field = page.locator(".xterm-helper-textarea");
    const expectReady = () =>
      expect
        .poll(() =>
          field.evaluate((node) => [
            node.value,
            node.selectionStart,
            getComputedStyle(node).whiteSpace,
          ]),
        )
        .toEqual([" ", 1, "pre"]);
    await page.getByLabel("Interaktives Terminal").click();
    await expectReady();
    await page.keyboard.type("ab");
    // Playwright marks a second down without an up as an automatic repeat.
    for (let tick = 0; tick < 3; tick++) await page.keyboard.down("Backspace");
    await page.keyboard.up("Backspace");
    await expectReady();
    await page.keyboard.press("Enter");
    await expectReady();
    await pasteAtFocus(page, "code");
    await expectReady();
    await page.keyboard.press("Backspace");
    await expect.poll(() => input.join("")).toBe("ab\x7f\x7f\x7f\rcode\x7f");
  });

  test("the by-word stage of a held delete key sends one word delete per repeat", async ({
    page,
  }) => {
    const input = await loginTerminal(page);
    const field = page.locator(".xterm-helper-textarea");
    await page.getByLabel("Interaktives Terminal").click();
    await expect(field).toHaveValue(" ");
    // The events iOS 26.5 sends for a tap that turns into a hold.
    const left = await field.evaluate((node) => {
      const key = (type, repeat) =>
        node.dispatchEvent(
          new KeyboardEvent(type, {
            key: "Backspace",
            code: "Backspace",
            keyCode: 8,
            repeat,
            bubbles: true,
            cancelable: true,
          }),
        );
      const announce = (inputType) =>
        node.dispatchEvent(
          new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }),
        );
      const announced = [];
      for (const inputTypes of [
        [],
        ["deleteContentBackward"],
        ["deleteWordBackward", "deleteWordBackward"],
        ["deleteWordBackward", "deleteWordBackward"],
      ]) {
        const prevented = !key("keydown", inputTypes.length > 0);
        announced.push(prevented, ...inputTypes.map(announce));
        key("keyup", inputTypes.length > 0);
      }
      return announced;
    });
    // xterm prevents the first keydown; every later deletion is cancelled in the field.
    expect(left).toEqual([true, false, false, false, false, false, false, false, false]);
    await expect.poll(() => input.join("")).toBe("\x7f\x7f\x17\x17");
    await expect(field).toHaveValue(" ");
  });
});
