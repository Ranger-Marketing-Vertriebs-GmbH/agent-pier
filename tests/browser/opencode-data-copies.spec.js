import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { accountRow, accountDetail } from "../helpers/accounts-browser.js";
import { fixture } from "./providers-fixture.js";

// The OpenCode 1 data copies of an account on CLIs & extensions › Accounts.

const topic = "account.opencodeCopies:local-opencode";
const copy = {
  id: "opencode.opencode1-2026-12-29",
  createdAt: "2026-12-29T10:15:00.000Z",
  bytes: 3 * 1024 * 1024,
};
const generated = {
  id: "generated~opencode.opencode1-2026-12-28",
  account: "Router profile",
  createdAt: "2026-12-28T08:00:00.000Z",
  bytes: 2048,
};

async function setup(page, language = "en", copies = [copy, generated]) {
  const controls = await fixture(page);
  controls.state.accounts = [
    {
      id: "local-opencode",
      name: "OpenCode · Local",
      tool: "opencode",
      kind: "local",
      hasSecret: false,
    },
  ];
  const state = { copies: [...copies], deleted: [] };
  await page.route("**/api/accounts/local-opencode/opencode-copies**", (route) => {
    const request = route.request();
    if (request.method() !== "DELETE")
      return route.fulfill({ json: { copies: state.copies } });
    const id = decodeURIComponent(new URL(request.url()).pathname.split("/").pop());
    state.deleted.push(id);
    state.copies = state.copies.filter((item) => item.id !== id);
    return route.fulfill({ status: 204 });
  });
  await page.addInitScript(
    (value) => localStorage.setItem("agentpier-language", value),
    language,
  );
  return state;
}

test("lists each copy, deletes one after confirmation and follows pushes", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page);
  await page.goto(`${baseURL}/coding/clis?tab=accounts`);
  // The local profile is listed although its sign-in is unknown: it has copies.
  await accountRow(page, "OpenCode · Local").click();
  const detail = accountDetail(page);
  const group = detail.getByRole("group", { name: "OpenCode 1 data copies" });
  await expect(group.locator(".list-row")).toHaveCount(2);
  await expect(group.locator(".list-row").first()).toContainText(
    "Copy from Dec 29, 2026",
  );
  await expect(group.locator(".list-row").first()).toContainText("OpenCode · Local");
  await expect(group.locator(".list-row").first()).toContainText("3 MB");
  await expect(group.locator(".list-row").last()).toContainText("Router profile");

  await group.getByRole("button", { name: /^Delete the copy from Dec 29, 2026/ }).click();
  const dialog = page.getByRole("dialog", { name: /^Delete the copy from/ });
  await expect(dialog).toContainText("deleted for good");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(state.deleted).toEqual([]);

  await group.getByRole("button", { name: /^Delete the copy from Dec 29, 2026/ }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();
  await expect(group.locator(".list-row")).toHaveCount(1);
  expect(state.deleted).toEqual([copy.id]);

  // A copy made meanwhile arrives over the live channel.
  await liveStub.waitForSubscribe(topic);
  liveStub.push(topic, { copies: [copy, generated] });
  await expect(group.locator(".list-row")).toHaveCount(2);
});

test("is German too, and says when there is no copy", async ({ page }) => {
  await setup(page, "de", []);
  await page.goto(`${baseURL}/coding/clis?tab=accounts&item=local-opencode`);
  const detail = accountDetail(page);
  await expect(
    detail.getByRole("heading", { name: "OpenCode-1-Datenkopien" }),
  ).toBeVisible();
  await expect(detail.getByText("Keine Datenkopien.")).toBeVisible();
});

test("says why the last copy failed, in the interface language", async ({
  page,
  liveStub,
}) => {
  await setup(page, "en", []);
  await page.goto(`${baseURL}/coding/clis?tab=accounts&item=local-opencode`);
  const detail = accountDetail(page);
  await liveStub.waitForSubscribe(topic);
  liveStub.push(topic, {
    copies: [],
    problem: {
      message:
        "Für die Kopie der Daten von OpenCode 1 ist nicht genug Speicherplatz frei. OpenCode 2 wurde nicht gestartet, die Daten sind unverändert.",
      messageKey: "accounts.openCodeDataCopyNoSpace",
    },
  });
  await expect(detail.getByRole("alert")).toContainText(
    "There is not enough free disk space to copy the OpenCode 1 data.",
  );
  liveStub.push(topic, { copies: [] });
  await expect(detail.getByRole("alert")).toHaveCount(0);
});
