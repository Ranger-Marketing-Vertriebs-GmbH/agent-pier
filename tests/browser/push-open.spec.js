import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { chatFixture } from "../helpers/assistant-chat-fixture.js";

// Tapping an agent's push while AgentPier is open shows that agent's chat in the open
// window, through the app's own router (AGENTPIER-297): no reload, no second window.
const serviceWorkerTest = test.extend({ serviceWorkers: "allow" });

// Dispatches a notification tap in the real worker, against the real open window.
const tap = (worker, data) =>
  worker.evaluate(async (data) => {
    const opened = [];
    self.clients.openWindow = async (url) => {
      opened.push(url);
    };
    let pending;
    const event = new Event("notificationclick");
    Object.assign(event, {
      notification: { close() {}, data },
      waitUntil: (promise) => {
        pending = promise;
      },
    });
    self.dispatchEvent(event);
    await pending;
    return opened;
  }, data);

// An app on the Home Screen stays open for days: the worker of an update must not wait
// until it is closed, or notices of new kinds only open the start page.
serviceWorkerTest(
  "an updated worker takes over while the app stays open, and a mod's notice opens the mod",
  async ({ page, context, browserName }) => {
    test.skip(
      browserName !== "chromium",
      "Playwright service-worker automation is Chromium-only",
    );
    await chatFixture(page);
    let outdated = true;
    await context.route("**/sw.js", async (route) => {
      if (!outdated) return route.continue();
      await route.fulfill({
        contentType: "text/javascript",
        body: "self.addEventListener('message', (e) => e.ports[0].postMessage('old'));",
      });
    });
    await page.goto(baseURL + "/inbox");
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await expect(page.locator(".app")).toBeVisible();
    const isOld = () =>
      page.evaluate(
        () =>
          new Promise((resolve) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => resolve(true);
            navigator.serviceWorker.controller.postMessage({}, [channel.port2]);
            setTimeout(() => resolve(false), 500);
          }),
      );
    expect(await isOld()).toBe(true);

    outdated = false;
    await page.evaluate(async () => {
      window.__sameDocument = true;
      await (await navigator.serviceWorker.getRegistration("/")).update();
    });
    await expect.poll(isOld).toBe(false);

    const worker = context
      .serviceWorkers()
      .filter((item) => item.url().endsWith("/sw.js"))
      .at(-1);
    const link = await worker.evaluate(
      () =>
        self.agentPierNotificationRender.options(
          { v: 2, kind: "mod", eventId: "e1", link: "/mods", modId: "quiet-hours" },
          self.agentPierNotificationCopyEn,
        ).data.link,
    );
    expect(await tap(worker, { link })).toEqual([]);
    await expect(page).toHaveURL(baseURL + "/mods/quiet-hours");
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
  },
);

// Coming back from the background loads no page, so the app itself asks for a newer worker.
test("an app that comes back looks for a newer worker, at most once an hour", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__updates = 0;
    Object.defineProperty(navigator, "serviceWorker", {
      value: Object.assign(new EventTarget(), {
        getRegistration: async () => ({
          update: async () => void window.__updates++,
          active: { postMessage() {} },
          pushManager: { getSubscription: async () => null },
        }),
      }),
    });
  });
  await page.clock.install();
  await chatFixture(page);
  await page.goto(baseURL + "/inbox");
  await expect(page.locator(".app")).toBeVisible();
  const comeBack = async (minutes) => {
    await page.clock.fastForward(minutes * 60_000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    return page.evaluate(() => window.__updates);
  };
  expect(await comeBack(5)).toBe(0);
  await comeBack(56);
  await expect.poll(() => page.evaluate(() => window.__updates)).toBe(1);
  expect(await comeBack(5)).toBe(1);
});

serviceWorkerTest(
  "an agent push opens the agent's chat in the open window",
  async ({ page, context, browserName }) => {
    test.skip(
      browserName !== "chromium",
      "Playwright service-worker automation is Chromium-only",
    );
    await chatFixture(page);
    await page.goto(baseURL + "/inbox");
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    // AgentPier is open: the app renders after its sign-in check, and only then does it
    // answer the worker. A page that does not answer within 1.5 s is navigated instead
    // (public/sw.js openLink), which is a reload.
    await expect(page.locator(".app")).toBeVisible();
    const worker = context.serviceWorkers().find((item) => item.url().endsWith("/sw.js"));
    // Survives only a navigation inside the page, never a reload.
    await page.evaluate(() => (window.__sameDocument = true));
    const opened = await tap(worker, { link: "/agents/home/chats/dinner" });
    expect(opened).toEqual([]);
    await expect(page).toHaveURL(baseURL + "/agents/home/chats/dinner");
    await expect(page.getByText("We can plan dinner together.")).toBeVisible();
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    expect(context.pages()).toHaveLength(1);
  },
);
