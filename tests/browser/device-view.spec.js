import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { decoded, deviceView, pixel } from "../helpers/device-view-fixture.js";

// The owner's live view of a device (/devices/<id>, DeviceViewPage.jsx)
// against a stubbed device stream: every state in words, the picture, the takeover
// with its lease, the input commands in device pixels, refusals, takeover requests
// and the device list's side of it. Set AGENTPIER_SCREENSHOT_DIR to keep
// screenshots of the main states.
const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `devices-pr4-ui-${name}.png`) });
}
const address = `${baseURL}/devices/${pixel}`;
const picture = (page, name = "Pixel test") =>
  page.getByRole("img", { name: `Screen of ${name}` });
// What the page sent besides its own housekeeping (whether it is shown, and that it
// can decode video).
const inputs = (stub) =>
  stub.commands.filter((command) => !["visible", "video"].includes(command.type));
const fits = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
// The client point at the fractions `fx`, `fy` of the picture.
async function at(page, fx, fy) {
  const box = await picture(page).boundingBox();
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}
const requests = [
  {
    kind: "agent",
    id: "home",
    name: "Home",
    reason: "The shop asks for your password",
    at: 1795000000000,
  },
  { kind: "session", id: "s1", name: "Checkout flow", reason: "", at: 1795000001000 },
];

test.describe("English", () => {
  test.use({ locale: "en-GB" });

  test("a live device shows its screen, scaled to fit, and only watches", async ({
    page,
  }) => {
    const stub = await deviceView(page, {
      recentUsers: [
        { kind: "agent", id: "home", name: "Home", at: 1795000000000 },
        { kind: "session", id: "s1", name: "Checkout flow", at: 1794999990000 },
      ],
    });
    await page.goto(address);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pixel test");
    await expect(page.getByRole("status").filter({ hasText: "Live" })).toBeVisible();
    await decoded(picture(page));
    await expect(picture(page)).toHaveAttribute("src", /^blob:/);
    // The device's proportions, and the whole screen within the window.
    const box = await picture(page).boundingBox();
    expect(box.width / box.height).toBeCloseTo(720 / 1600, 1);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
    await expect(
      page.getByText("Recently used by agent Home, session Checkout flow."),
    ).toBeVisible();
    await expect(
      page.getByText(/^You are watching\. Take over to operate/),
    ).toBeVisible();
    // Watching sends nothing: a click on the picture is no input.
    await picture(page).click();
    expect(inputs(stub)).toEqual([]);
    await expect(page.getByRole("group", { name: "Device keys" })).toHaveCount(0);
    expect(await fits(page)).toBe(true);
    await shoot(page, "view-live-desktop-en");
    // A hidden tab tells the server, which then sends it no frames.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect
      .poll(() => stub.commands)
      .toContainEqual({ type: "visible", visible: false });
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect
      .poll(() => stub.commands.at(-1))
      .toEqual({ type: "visible", visible: true });
  });

  test("a stopped device is started from the view, which starts nothing itself", async ({
    page,
  }) => {
    const stub = await deviceView(page, { status: "stopped", screen: null });
    await page.goto(address);
    await expect(
      page.getByRole("status").filter({ hasText: "Not running" }),
    ).toBeVisible();
    await expect(
      page.getByText("The device is not running. Start it to see its screen."),
    ).toBeVisible();
    expect(stub.requests).toEqual([]);
    await expect(page.getByRole("button", { name: "Take over" })).toHaveCount(0);
    await page.getByRole("button", { name: "Start device" }).click();
    await expect
      .poll(() => stub.requests)
      .toEqual([{ method: "POST", path: `/${pixel}/start` }]);
    await expect(
      page.getByText("The device is starting. Its screen shows as soon as it is up."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Start device" })).toHaveCount(0);
    // It comes up: the first picture follows the state.
    stub.push({ status: "live", screen: { width: 720, height: 1600 } });
    await expect(
      page.getByText("Waiting for the first picture of the screen …"),
    ).toBeVisible();
    stub.sendFrame();
    await decoded(picture(page));
  });

  for (const [status, chip, words, extra] of [
    ["stopping", "Stopping", "The device is stopping.", {}],
    [
      "busy",
      "Being reset or deleted",
      "The device is being reset or deleted. Its screen returns when that is done.",
      {},
    ],
    [
      "failed",
      "Failed",
      "The device could not be started. Start it again; if it keeps failing, restart AgentPier.",
      { failure: { code: "DEVICE_START_FAILED", at: 1795000000000 } },
    ],
  ])
    test(`a ${status} device says so in words`, async ({ page }) => {
      await deviceView(page, { status, screen: null, ...extra });
      await page.goto(address);
      await expect(page.getByRole("status").filter({ hasText: chip })).toBeVisible();
      await expect(page.getByText(words)).toBeVisible();
      await expect(page.getByRole("button", { name: "Start device" })).toHaveCount(
        status === "failed" ? 1 : 0,
      );
      await expect(page.getByRole("button", { name: "Take over" })).toHaveCount(0);
    });

  test("a deleted device ends the view, and an unknown one is not shown", async ({
    page,
  }) => {
    const stub = await deviceView(page);
    await page.goto(address);
    await decoded(picture(page));
    stub.push({ status: "gone" });
    stub.close(1000);
    await expect(page.getByText("This device was deleted.")).toBeVisible();
    await expect(picture(page)).toHaveCount(0);
    const connects = stub.connects;
    await page.getByRole("link", { name: "Back to the device list" }).click();
    await expect(page).toHaveURL(/\/devices$/);
    expect(stub.connects).toBe(connects);
    // A device that does not exist: the list knows none, the stream never opens,
    // and after one look at the devices it is not tried again.
    const sockets = [];
    page.on("websocket", (ws) => {
      if (ws.url().includes("/api/devices/d-00000000dead/stream")) sockets.push(ws);
    });
    await page.goto(`${baseURL}/devices/d-00000000dead`);
    await expect(page.getByText("This device was deleted.")).toBeVisible();
    await expect.poll(() => sockets.length).toBe(1);
    await page.waitForTimeout(3500);
    expect(sockets.length).toBe(1);
    await page.goto(`${baseURL}/devices/not-a-device`);
    await expect(page.getByText("Pixel test")).toHaveCount(0);
  });

  test("too many views are said so, and a dropped view connects again", async ({
    page,
  }) => {
    const stub = await deviceView(page, { closeWith: { code: 1013 } });
    await page.goto(address);
    await expect(
      page.getByText(
        /^Eight views show this device already.*tries again every ten seconds/,
      ),
    ).toBeVisible();
    await expect(picture(page)).toHaveCount(0);
    // A drop for another reason is tried again after a second.
    const dropped = await deviceView(page, { closeWith: { code: 1011 }, app: false });
    await page.goto(address);
    await decoded(picture(page));
    expect(dropped.connects).toBe(2);
    await expect(page.getByText(/Connecting again/)).toHaveCount(0);
    expect(stub.connects).toBe(1);
  });

  test("a press whose end never arrives does not block the next press", async ({
    page,
  }) => {
    const stub = await deviceView(page);
    await page.goto(address);
    await decoded(picture(page));
    await page.getByRole("button", { name: "Take over", exact: true }).click();
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
    stub.commands.length = 0;
    // A press goes down and the browser takes the pointer away without an up or a
    // cancel (it only says that the capture is lost): a pen lifted out of range, a
    // system gesture.
    const spot = await at(page, 0.5, 0.5);
    await picture(page).evaluate((img, { x, y }) => {
      const event = (type) =>
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 77,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          clientX: x,
          clientY: y,
        });
      img.dispatchEvent(event("pointerdown"));
      img.dispatchEvent(event("lostpointercapture"));
    }, spot);
    // Nothing was sent for it, not even its long press ...
    await page.waitForTimeout(700);
    expect(inputs(stub)).toEqual([]);
    // ... and the next press works.
    await page.mouse.click(spot.x, spot.y);
    await expect.poll(() => inputs(stub)).toHaveLength(1);
    expect(inputs(stub)[0].type).toBe("tap");
  });

  test("a hidden view that made room for another one connects again when it is shown", async ({
    page,
  }) => {
    const stub = await deviceView(page);
    await page.goto(address);
    await decoded(picture(page));
    const show = (visible) =>
      page.evaluate((state) => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => state,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, visible);
    await show("hidden");
    await expect
      .poll(() => stub.commands.at(-1))
      .toEqual({ type: "visible", visible: false });
    // The server ends the hidden view to make room: nothing is tried while hidden.
    stub.close(4409);
    await page.waitForTimeout(1500);
    expect(stub.connects).toBe(1);
    await show("visible");
    await expect.poll(() => stub.connects).toBe(2);
    await decoded(picture(page));
    await expect(page.getByText(/Connecting again/)).toHaveCount(0);
  });

  test("a view the server did not understand says so, and a login that ended too", async ({
    page,
  }) => {
    const stub = await deviceView(page);
    await page.goto(address);
    await decoded(picture(page));
    stub.close(4400);
    await expect(
      page.getByText(
        /^AgentPier did not understand what this view sent.*Reload the page/,
      ),
    ).toBeVisible();
    await expect(page.getByText(/Your login has ended/)).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(stub.connects).toBe(1);
    // The login ended: said as such, and not tried again either.
    const ended = await deviceView(page, { app: false });
    await page.goto(address);
    await decoded(picture(page));
    ended.close(4401);
    await expect(
      page.getByText("Your login has ended. Sign in again to see this device."),
    ).toBeVisible();
    await page.waitForTimeout(1500);
    expect(ended.connects).toBe(1);
  });

  test("taking over shows the lease, warns before it ends, extends and hands back", async ({
    page,
  }) => {
    const stub = await deviceView(page);
    await page.goto(address);
    await decoded(picture(page));
    await page.getByRole("button", { name: "Take over" }).click();
    await expect(
      page.getByText(/^You control this device; agents and sessions wait\./),
    ).toBeVisible();
    const clock = page.getByRole("timer");
    await expect(clock).toHaveText(/^(10:00|9:5\d)$/);
    await expect(page.getByRole("button", { name: "Extend" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Device keys" })).toBeVisible();
    await shoot(page, "view-held-desktop-en");
    // The last minute: the server warns, the view offers to extend.
    stub.push({
      control: { held: true, mine: true, warning: true, expiresAt: Date.now() + 42000 },
    });
    await expect(page.getByText(/^Your control ends in/)).toBeVisible();
    await expect(clock).toHaveText(/^0:(4[0-2]|3\d)$/);
    const first = await clock.textContent();
    await expect.poll(() => clock.textContent()).not.toBe(first);
    await page.getByRole("button", { name: "Extend" }).click();
    await expect.poll(() => stub.commands.at(-1)).toEqual({ type: "extend" });
    await expect(clock).toHaveText(/^(10:00|9:5\d)$/);
    await expect(page.getByRole("button", { name: "Extend" })).toHaveCount(0);
    await page.getByRole("button", { name: "Hand back" }).click();
    await expect.poll(() => stub.commands.at(-1)).toEqual({ type: "handBack" });
    await expect(page.getByText(/^You are watching\./)).toBeVisible();
    await expect(page.getByRole("group", { name: "Device keys" })).toHaveCount(0);
    await expect(page.getByRole("timer")).toHaveCount(0);
  });

  test("another login's hold is moved here", async ({ page }) => {
    const stub = await deviceView(page, {
      control: {
        held: true,
        mine: false,
        warning: false,
        expiresAt: Date.now() + 500000,
      },
    });
    await page.goto(address);
    await decoded(picture(page));
    await expect(
      page.getByText(/^Another of your logins controls this device\./),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Take over", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Take over here" }).click();
    await expect.poll(() => inputs(stub)).toEqual([{ type: "take", move: true }]);
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
  });

  for (const [label, use] of [
    ["a large window", { viewport: { width: 1440, height: 1000 } }],
    [
      "a small window at twice the pixel density",
      { viewport: { width: 900, height: 620 }, deviceScaleFactor: 2 },
    ],
  ])
    test.describe(label, () => {
      test.use(use);
      test("gestures, keys and text reach the device in its own pixels", async ({
        page,
      }) => {
        const stub = await deviceView(page);
        await page.goto(address);
        await decoded(picture(page));
        await page.getByRole("button", { name: "Take over" }).click();
        await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
        const box = await picture(page).boundingBox();
        // The scale differs between the two windows; the device pixels do not.
        expect(box.width).toBeLessThan(720);
        stub.commands.length = 0;
        // A tap in the middle of the left half.
        const tap = await at(page, 0.25, 0.5);
        await page.mouse.click(tap.x, tap.y);
        await expect.poll(() => inputs(stub)).toHaveLength(1);
        const [sentTap] = inputs(stub);
        expect(sentTap.type).toBe("tap");
        expect(sentTap.longPress).toBeUndefined();
        expect(Math.abs(sentTap.x - 180)).toBeLessThanOrEqual(2);
        expect(Math.abs(sentTap.y - 800)).toBeLessThanOrEqual(3);
        // The last pixel of the right and of the bottom edge stays inside the screen.
        const right = await at(page, 1, 0.5);
        await page.mouse.click(right.x - 0.6, right.y);
        await expect.poll(() => inputs(stub)).toHaveLength(2);
        expect(inputs(stub)[1].x).toBeGreaterThanOrEqual(712);
        expect(inputs(stub)[1].x).toBeLessThanOrEqual(719);
        const bottom = await at(page, 0.5, 1);
        await page.mouse.click(bottom.x, bottom.y - 0.6);
        await expect.poll(() => inputs(stub)).toHaveLength(3);
        expect(inputs(stub)[2].y).toBeGreaterThanOrEqual(1590);
        expect(inputs(stub)[2].y).toBeLessThanOrEqual(1599);
        stub.commands.length = 0;
        // Press and hold: one long press, sent while the button is still down.
        const hold = await at(page, 0.5, 0.25);
        await page.mouse.move(hold.x, hold.y);
        await page.mouse.down();
        await expect.poll(() => inputs(stub), { timeout: 3000 }).toHaveLength(1);
        await page.mouse.up();
        await page.waitForTimeout(100);
        expect(inputs(stub)).toHaveLength(1);
        expect(inputs(stub)[0]).toMatchObject({ type: "tap", longPress: true });
        expect(Math.abs(inputs(stub)[0].x - 360)).toBeLessThanOrEqual(2);
        expect(Math.abs(inputs(stub)[0].y - 400)).toBeLessThanOrEqual(3);
        // A drag is one swipe from where it began to where it ended.
        const from = await at(page, 0.5, 0.75);
        const to = await at(page, 0.5, 0.25);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 8 });
        await page.mouse.up();
        await expect.poll(() => inputs(stub)).toHaveLength(2);
        const swipe = inputs(stub)[1];
        expect(swipe.type).toBe("swipe");
        expect(Math.abs(swipe.x1 - 360)).toBeLessThanOrEqual(2);
        expect(Math.abs(swipe.y1 - 1200)).toBeLessThanOrEqual(3);
        expect(Math.abs(swipe.x2 - 360)).toBeLessThanOrEqual(2);
        expect(Math.abs(swipe.y2 - 400)).toBeLessThanOrEqual(3);
        expect(Number.isInteger(swipe.durationMs)).toBe(true);
        expect(swipe.durationMs).toBeGreaterThanOrEqual(50);
        expect(swipe.durationMs).toBeLessThanOrEqual(5000);
        // The keys, each by its name.
        stub.commands.length = 0;
        const keys = page.getByRole("group", { name: "Device keys" });
        for (const name of [
          "Back",
          "Home",
          "App switch",
          "Enter",
          "Delete",
          "Power",
          "Volume up",
          "Volume down",
        ])
          await keys.getByRole("button", { name, exact: true }).click();
        expect(inputs(stub)).toEqual(
          [
            "back",
            "home",
            "app_switch",
            "enter",
            "delete",
            "power",
            "volume_up",
            "volume_down",
          ].map((key) => ({ type: "key", key })),
        );
        // Text goes out on Enter, whatever its characters.
        stub.commands.length = 0;
        const field = page.getByLabel("Text to type on the device");
        await field.fill("hello world 42");
        await field.press("Enter");
        await expect
          .poll(() => inputs(stub))
          .toEqual([{ type: "text", text: "hello world 42" }]);
        await expect(field).toHaveValue("");
        await field.fill("Grüße aus Köln – 你好 😀");
        await page.getByRole("button", { name: "Send" }).click();
        await expect
          .poll(() => inputs(stub).at(-1))
          .toEqual({ type: "text", text: "Grüße aus Köln – 你好 😀" });
        await expect(field).toHaveValue("");
        await expect(
          page.getByText(
            /text beyond plain ASCII .* is pasted through the device's clipboard/,
          ),
        ).toBeVisible();
        // The field keeps 1000 characters and never half an emoji: a text that
        // would end in the middle of one loses it.
        await field.fill(`${"x".repeat(999)}😀 and more`);
        await expect(field).toHaveValue("x".repeat(999));
        await field.fill("");
        expect(await fits(page)).toBe(true);
      });
    });

  test("a refused input and a lost lease are said in words", async ({ page }) => {
    const stub = await deviceView(page, { refuse: { tap: "DEVICE_INPUT_DROPPED" } });
    await page.goto(address);
    await decoded(picture(page));
    await page.getByRole("button", { name: "Take over" }).click();
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
    await picture(page).click();
    await expect(page.getByRole("alert")).toHaveText(
      "The device could not keep up, so this input was not sent. Try again in a moment.",
    );
    // The next command clears it.
    await page
      .getByRole("group", { name: "Device keys" })
      .getByRole("button", { name: "Home" })
      .click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    // The server's own refusals arrive the same way.
    stub.error("DEVICE_NOT_HOLDER");
    await expect(page.getByRole("alert")).toHaveText(
      "You are not in control of this device. Take it over first to operate it.",
    );
    stub.error("DEVICE_LEASE_HELD");
    await expect(page.getByRole("alert")).toHaveText(
      "You already control this device in another browser or on another device of yours.",
    );
    stub.error("DEVICE_SOMETHING_NEW");
    await expect(page.getByRole("alert")).toContainText("DEVICE_SOMETHING_NEW");
  });

  test("takeover requests show who asks and why, and are dismissed", async ({ page }) => {
    const stub = await deviceView(page, { takeoverRequests: requests });
    await page.goto(address);
    await decoded(picture(page));
    const asked = page.getByRole("group", { name: "Takeover requests" });
    await expect(asked).toContainText(
      "Agent Home asks you to take this device over. Reason: The shop asks for your password",
    );
    await expect(asked).toContainText(
      "Session Checkout flow asks you to take this device over.",
    );
    await asked
      .getByRole("button", { name: "Dismiss the takeover requests for Pixel test" })
      .click();
    await expect
      .poll(() => stub.requests)
      .toEqual([{ method: "DELETE", path: `/${pixel}/takeover-requests` }]);
    await expect(asked).toHaveCount(0);
  });

  test("the device list shows the hold, the views, who used it and who asks", async ({
    page,
  }) => {
    const until = new Date();
    until.setHours(14, 32, 0, 0);
    const stub = await deviceView(page, {
      takeoverRequests: requests,
      listed: {
        held: true,
        hold: { until: until.getTime(), by: "owner" },
        viewers: 2,
        recentUsers: [{ kind: "agent", id: "home", name: "Home", at: 1795000000000 }],
      },
    });
    await page.goto(`${baseURL}/devices`);
    const row = page.getByRole("group", { name: "Pixel test", exact: true });
    await expect(row).toContainText(/You control this device until (14:32|0?2:32\sPM)/);
    await expect(row).toContainText("2 open views");
    await expect(row).toContainText("Recently used by agent Home");
    const asked = row.getByRole("group", { name: "Takeover requests" });
    await expect(asked).toContainText("Agent Home asks you to take this device over.");
    expect(await fits(page)).toBe(true);
    await shoot(page, "list-hold-request-desktop-en");
    await expect(
      asked.getByRole("link", { name: "Take over Pixel test" }),
    ).toHaveAttribute("href", `/devices/${pixel}?takeover=1`);
    await asked.getByRole("button", { name: /^Dismiss the takeover requests/ }).click();
    await expect
      .poll(() => stub.requests)
      .toEqual([{ method: "DELETE", path: `/${pixel}/takeover-requests` }]);
    await expect(asked).toHaveCount(0);
    // Open leads to the view, and back to the list.
    await row.getByRole("link", { name: "Open the live view of Pixel test" }).click();
    await expect(page).toHaveURL(new RegExp(`/devices/${pixel}$`));
    await decoded(picture(page));
    await page
      .getByRole("button", { name: "Back to the device list", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/devices$/);
  });

  test("a take-over link opens the view with Take over in focus, and never takes over by itself", async ({
    page,
  }) => {
    const stub = await deviceView(page, { status: "stopped", screen: null });
    await page.goto(`${address}?takeover=1`);
    await expect(
      page.getByText("Start the device first. You can take it over once it runs."),
    ).toBeVisible();
    // The address drops the request at once, so a reload or a later visit only watches.
    await expect(page).toHaveURL(new RegExp(`/devices/${pixel}$`));
    expect(stub.requests).toEqual([]);
    expect(inputs(stub)).toEqual([]);
    stub.push({ status: "live", screen: { width: 720, height: 1600 } });
    stub.sendFrame();
    const take = page.getByRole("button", { name: "Take over", exact: true });
    await expect(take).toBeFocused();
    // Nothing is taken until the owner says so: also not a moment later.
    await page.waitForTimeout(400);
    expect(inputs(stub)).toEqual([]);
    await expect(page.getByRole("button", { name: "Hand back" })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
    expect(inputs(stub)).toEqual([{ type: "take" }]);
  });

  test("a take-over link for a live device waits for the owner's click", async ({
    page,
  }) => {
    const stub = await deviceView(page);
    await page.goto(`${address}?takeover=1`);
    await decoded(picture(page));
    await expect(
      page.getByRole("button", { name: "Take over", exact: true }),
    ).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/devices/${pixel}$`));
    await page.waitForTimeout(400);
    expect(inputs(stub)).toEqual([]);
    // Another of the owner's logins holds it: moving control here is a click too.
    stub.push({
      control: { held: true, mine: false, warning: false, expiresAt: Date.now() + 60000 },
    });
    await expect(page.getByRole("button", { name: "Take over here" })).toBeVisible();
    await page.waitForTimeout(200);
    expect(inputs(stub)).toEqual([]);
  });

  test("a phone view shows the offline line and ends a takeover with its reason", async ({
    page,
  }) => {
    const phone = {
      kind: "phone",
      source: "bridge",
      image: null,
      place: { kind: "bridge", id: "b-0000000000a1", name: "Studio Mac" },
      presence: { online: true, reason: null },
    };
    const stub = await deviceView(page, { name: "Pixel 9", listed: phone });
    stub.push({ presence: { online: true, reason: null } });
    await page.goto(address);
    await decoded(picture(page, "Pixel 9"));
    await expect(
      page.getByText(
        "While the phone is locked, agents cannot tap, swipe or type on it.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Take over" }).click();
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
    await shoot(page, "view-phone-held-en");
    // The computer goes away: the hold ends, and the view says why.
    stub.list({
      state: "stopped",
      presence: { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
    });
    stub.push({
      status: "stopped",
      screen: null,
      presence: { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
      control: { held: false, mine: false },
    });
    await expect(page.getByRole("alert")).toHaveText(
      "Takeover ended: the computer disconnected.",
    );
    await expect(
      page.getByRole("status").filter({ hasText: "Not connected" }),
    ).toBeVisible();
    await expect(
      page.getByText("The computer of this phone is not connected."),
    ).toBeVisible();
    // A phone is never started from here.
    await expect(page.getByRole("button", { name: "Start device" })).toHaveCount(0);
    await shoot(page, "view-phone-offline-en");
    // Back again: the line goes.
    stub.push({
      status: "live",
      screen: { width: 720, height: 1600 },
      presence: { online: true, reason: null },
    });
    await expect(
      page.getByText("Takeover ended: the computer disconnected."),
    ).toHaveCount(0);
  });

  test("a simulator view speaks of the simulator and its Mac, and of WebDriverAgent", async ({
    page,
  }) => {
    const simulator = {
      kind: "simulator",
      platform: "ios",
      source: "simulator",
      image: null,
      owned: false,
      place: { kind: "bridge", id: "b-0000000000a1", name: "Studio Mac" },
      presence: { online: true, reason: null },
    };
    const stub = await deviceView(page, { name: "iPhone 17", listed: simulator });
    stub.push({
      platform: "ios",
      keys: ["home", "enter", "tab", "delete", "power"],
      driver: "failed",
      presence: { online: true, reason: null },
    });
    await page.goto(address);
    await decoded(picture(page, "iPhone 17"));
    await expect(page.getByText(/could not stream the simulator's screen/)).toBeVisible();
    // Another WebDriverAgent (the owner's Appium) is named as the cause.
    stub.push({ driver: "in-use" });
    await expect(
      page.getByText(/Another WebDriverAgent runs on this simulator/),
    ).toBeVisible();
    await expect(page.getByText(/could not stream the simulator's screen/)).toHaveCount(
      0,
    );
    // No phone's lock line.
    await expect(page.getByText(/While the phone is locked/)).toHaveCount(0);
    await page.getByRole("button", { name: "Take over" }).click();
    const keys = page.getByRole("group", { name: "Device keys" });
    await expect(keys.getByRole("button")).toHaveText([
      "Home",
      "Enter",
      "Delete",
      "Lock",
    ]);
    await keys.getByRole("button", { name: "Lock" }).click();
    await expect.poll(() => inputs(stub).at(-1)).toEqual({ type: "key", key: "power" });
    // Its Mac goes away: the hold ends, and the view says why in its words.
    stub.list({
      state: "stopped",
      presence: { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
    });
    stub.push({
      status: "stopped",
      screen: null,
      driver: null,
      presence: { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
      control: { held: false, mine: false },
    });
    await expect(page.getByRole("alert")).toHaveText(
      "Takeover ended: the Mac disconnected.",
    );
    await expect(
      page.getByText("The Mac of this simulator is not connected."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Start/ })).toHaveCount(0);
    // Back, shut down: it can be started from here.
    stub.list({ state: "stopped", presence: { online: true, reason: null } });
    stub.push({ presence: { online: true, reason: null } });
    await expect(
      page.getByText("The simulator is shut down. Start it to see its screen."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Start simulator" }).click();
    await expect(
      page.getByText("The simulator is booting. Its screen shows as soon as it is up."),
    ).toBeVisible();
    await shoot(page, "view-simulator-starting-en");
  });

  test.describe("phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test("the device fits the phone with its controls in reach, and a finger operates it", async ({
      page,
    }) => {
      const stub = await deviceView(page);
      await page.goto(address);
      await decoded(picture(page));
      expect(await fits(page)).toBe(true);
      await shoot(page, "view-live-phone-en");
      await page.getByRole("button", { name: "Take over" }).tap();
      await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
      const box = await picture(page).boundingBox();
      const height = page.viewportSize().height;
      // The whole screen and its keys fit the window's height without scrolling.
      expect(box.height).toBeLessThanOrEqual(height);
      expect(box.width / box.height).toBeCloseTo(720 / 1600, 1);
      const keys = await page.getByRole("group", { name: "Device keys" }).boundingBox();
      expect(keys.y + keys.height).toBeLessThanOrEqual(height + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
      for (const button of await page
        .getByRole("group", { name: "Device keys" })
        .getByRole("button")
        .all())
        expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await fits(page)).toBe(true);
      await shoot(page, "view-held-phone-en");
      // A finger on the picture never scrolls the page.
      expect(
        await picture(page).evaluate((img) => getComputedStyle(img).touchAction),
      ).toBe("none");
      stub.commands.length = 0;
      const point = await at(page, 0.75, 0.5);
      await page.touchscreen.tap(point.x, point.y);
      await expect.poll(() => inputs(stub)).toHaveLength(1);
      expect(inputs(stub)[0].type).toBe("tap");
      expect(Math.abs(inputs(stub)[0].x - 540)).toBeLessThanOrEqual(3);
      expect(Math.abs(inputs(stub)[0].y - 800)).toBeLessThanOrEqual(4);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });
  });
});

test.describe("German", () => {
  test.use({ locale: "de-DE" });

  test("die Ansicht, die Übernahme und die Anfragen auf Deutsch", async ({ page }) => {
    const stub = await deviceView(page, { takeoverRequests: requests });
    await page.goto(address);
    await decoded(page.getByRole("img", { name: "Bildschirm von Pixel test" }));
    await expect(page.getByText(/^Du siehst zu\. Übernimm das Gerät/)).toBeVisible();
    const asked = page.getByRole("group", { name: "Übernahme-Anfragen" });
    await expect(asked).toContainText(
      "Agent Home bittet dich, dieses Gerät zu übernehmen. Grund: The shop asks for your password",
    );
    await page.getByRole("button", { name: "Übernehmen", exact: true }).click();
    await expect(
      page.getByText(/^Du steuerst dieses Gerät; Agenten und Sessions warten\./),
    ).toBeVisible();
    await expect(asked).toHaveCount(0);
    const keys = page.getByRole("group", { name: "Gerätetasten" });
    for (const name of [
      "Zurück",
      "Home",
      "App-Wechsel",
      "Enter",
      "Löschen",
      "Ein/Aus",
      "Lauter",
      "Leiser",
    ])
      await expect(keys.getByRole("button", { name, exact: true })).toBeVisible();
    await expect(page.getByLabel("Text, der auf dem Gerät getippt wird")).toBeVisible();
    await expect(page.getByRole("button", { name: "Senden" })).toBeVisible();
    expect(await fits(page)).toBe(true);
    await shoot(page, "view-held-desktop-de");
    stub.push({
      control: { held: true, mine: true, warning: true, expiresAt: Date.now() + 30000 },
    });
    await expect(page.getByText(/^Deine Steuerung endet in/)).toBeVisible();
    await page.getByRole("button", { name: "Verlängern" }).click();
    await expect.poll(() => stub.commands.at(-1)).toEqual({ type: "extend" });
    await page.getByRole("button", { name: "Zurückgeben" }).click();
    await expect(page.getByText(/^Du siehst zu\./)).toBeVisible();
    stub.push({ status: "stopped" });
    await expect(page.getByRole("button", { name: "Gerät starten" })).toBeVisible();
  });
});
