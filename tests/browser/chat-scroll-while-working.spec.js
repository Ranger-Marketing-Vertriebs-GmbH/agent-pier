import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";

// While the session works, the streamed reply grows with every frame. A reader who
// scrolls up, even by a short trackpad or finger step, must stay where they are; a
// view left at the bottom keeps following, and "Jump to latest" resumes following.
const TURN = "0c9a7c4e-6f1b-4d2a-8e3f-5b7d9a1c2e40";
const RUN = `claude-mod-${TURN}-0-0`;
const messages = Array.from({ length: 30 }, (_, index) => ({
  id: `m${index}`,
  role: index % 2 ? "assistant" : "user",
  text: `Message ${index}: ${"a sentence that fills the column ".repeat(4)}`,
}));

async function chatFixture(page) {
  const session = {
    id: "scroll-working",
    accountId: "fixture",
    tool: "claude",
    cwd: "/fixture",
    status: "running",
    name: "Scroll while working",
    activity: { state: "busy", observedAt: new Date(1000).toISOString() },
  };
  const data = {
    availability: "ready",
    providerSessionId: "conversation",
    messages,
    tasks: [],
  };
  const sockets = new Set();
  await page.routeWebSocket("**/api/sessions/*/chat-stream", (socket) => {
    sockets.add(socket);
    socket.onClose(() => sockets.delete(socket));
    socket.send(JSON.stringify({ type: "snapshot", sequence: 1, snapshot: data }));
  });
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    let result = {};
    if (pathname === "/api/state")
      result = {
        sessions: [session],
        accounts: [],
        tools: [{ id: "claude", name: "claude", installed: true }],
        home: "/fixture",
      };
    if (pathname.endsWith("/chat")) result = data;
    await route.fulfill({ json: result });
  });
  await page.goto(`${baseURL}/sessions/scroll-working/chat`);
  await expect(page.getByText("Message 29:")).toBeVisible();
  const list = page.locator(".chat-messages");
  let text = "";
  return {
    list,
    gap: () => list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
    top: () => list.evaluate((el) => el.scrollTop),
    // Where a scroll comes to rest. WebKit on Linux animates a wheel step over
    // many frames; a position read on the way is not one the view has to hold.
    rest: () =>
      list.evaluate(
        (el) =>
          new Promise((resolve) => {
            let last = el.scrollTop;
            let still = 0;
            const frame = () => {
              still = el.scrollTop === last ? still + 1 : 0;
              last = el.scrollTop;
              if (still >= 10) resolve(last);
              else requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          }),
      ),
    // One more line of the streamed reply, as a working session sends it.
    async stream(line) {
      const from = text.length;
      const chunk = `${from ? "\n\n" : ""}${line}`;
      text += chunk;
      for (const socket of sockets)
        socket.send(
          JSON.stringify({ type: "stream", runId: RUN, from, text: chunk, turn: TURN }),
        );
      await expect(list).toContainText(line);
    },
  };
}

async function expectStaysPut(chat, before, from) {
  for (let index = from; index < from + 6; index++) {
    await chat.stream(`Streamed line ${index} of the working reply.`);
    expect(Math.abs((await chat.top()) - before)).toBeLessThanOrEqual(2);
  }
}

test.use({ locale: "en-GB" });

test("a short wheel step up stays put while the reply streams; the bottom follows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const chat = await chatFixture(page);
  await chat.stream("Streamed line 0 of the working reply.");
  await expect.poll(chat.gap).toBeLessThan(2);
  // A view at the bottom follows every frame.
  for (let index = 1; index < 4; index++) {
    await chat.stream(`Streamed line ${index} of the working reply.`);
    await expect.poll(chat.gap).toBeLessThan(2);
  }
  // A short step up, like the start of a trackpad gesture.
  const box = await chat.list.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -40);
  await expect.poll(chat.gap).toBeGreaterThan(30);
  await expectStaysPut(chat, await chat.rest(), 4);
  // Further up, the jump control shows and keeps showing while output arrives.
  await page.mouse.wheel(0, -400);
  await expect.poll(chat.gap).toBeGreaterThan(300);
  const jump = page.getByRole("button", { name: "Jump to latest", exact: true });
  await expect(jump).toBeVisible();
  await expectStaysPut(chat, await chat.rest(), 10);
  await expect(jump).toBeVisible();
  // The control returns to the bottom and the view follows again.
  await jump.click();
  await expect.poll(chat.gap).toBeLessThan(2);
  await expect(jump).toHaveCount(0);
  for (let index = 16; index < 19; index++) {
    await chat.stream(`Streamed line ${index} of the working reply.`);
    await expect.poll(chat.gap).toBeLessThan(2);
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });

  test("a short finger drag up stays put while the reply streams", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "touch input is dispatched over CDP");
    const chat = await chatFixture(page);
    await chat.stream("Streamed line 0 of the working reply.");
    await expect.poll(chat.gap).toBeLessThan(2);
    const box = await chat.list.boundingBox();
    // Real touch input, a few pixels per move like a finger, so Chromium scrolls
    // the list natively (Input.synthesizeScrollGesture scrolled nothing on the
    // Linux CI runner). A 60px drag down, less the touch slop, scrolls the
    // transcript up by less than the old 80px threshold.
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, dy = 0) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x, y: y + dy }],
      });
    await touch("touchStart");
    for (let step = 1; step <= 12; step++) await touch("touchMove", step * 5);
    // The finger rests before it lifts, so no fling scrolls on after the drag.
    await page.waitForTimeout(200);
    await touch("touchMove", 60);
    await touch("touchEnd");
    await cdp.detach();
    await expect.poll(chat.gap).toBeGreaterThan(20);
    // Measure from where the drag came to rest.
    await expect
      .poll(async () => {
        const before = await chat.top();
        await page.waitForTimeout(100);
        return (await chat.top()) - before;
      })
      .toBe(0);
    expect(await chat.gap()).toBeLessThan(80);
    await expectStaysPut(chat, await chat.top(), 1);
  });
});
