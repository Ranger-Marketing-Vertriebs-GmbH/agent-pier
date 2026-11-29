import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { decoded, deviceView, pixel } from "../helpers/device-view-fixture.js";

// The owner's view of a device as video (DeviceScreen.jsx, useDeviceStream.js,
// device-video.js) against a stubbed device stream that sends real H.264: the
// browser's own decoder draws it. Video is chosen in a secure context with
// WebCodecs, pictures everywhere else and from a decoder error on, and the pointer
// is a live finger on the video. Set AGENTPIER_SCREENSHOT_DIR to keep screenshots.
const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `devices-scrcpy-ui-${name}.png`) });
}
const address = `${baseURL}/settings/devices/${pixel}`;
const screenOf = (page) => page.getByRole("img", { name: "Screen of Pixel test" });
const tagOf = (locator) => locator.evaluate((element) => element.tagName);
// The grey the canvas shows at the fractions `fx`, `fy` of the screen.
const greyAt = (page, fx, fy) =>
  screenOf(page).evaluate(
    (canvas, [x, y]) =>
      canvas
        .getContext("2d")
        .getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1)
        .data[0],
    [fx, fy],
  );
// Whether this browser build decodes the device's H.264 at all. One that does not
// (a build without the codec, or without WebCodecs) is shown pictures by the view,
// which the last tests of this file cover; the video itself cannot be tested in it.
const decodes = (page) =>
  page.evaluate(
    async () =>
      window.isSecureContext &&
      "VideoDecoder" in window &&
      (await VideoDecoder.isConfigSupported({ codec: "avc1.42c02a" })).supported === true,
  );
const noDecoder = "this browser build decodes no H.264 with WebCodecs";
const sent = (stub, type) => stub.commands.filter((command) => command.type === type);
const near = (value, wanted, by) => Math.abs(value - wanted) <= by;

test.describe("English", () => {
  test.use({ locale: "en-GB" });

  test("in a secure context with a decoder the view asks for video and draws it", async ({
    page,
  }) => {
    const stub = await deviceView(page, { video: true });
    await page.goto(address);
    test.skip(!(await decodes(page)), noDecoder);
    // The page is served from loopback: a secure context, with WebCodecs.
    expect(
      await page.evaluate(() => window.isSecureContext && "VideoDecoder" in window),
    ).toBe(true);
    await expect
      .poll(() => sent(stub, "video"))
      .toEqual([{ type: "video", wanted: true }]);
    // The screen is a canvas of the device's size, with the picture's name.
    await expect(screenOf(page)).toBeVisible();
    expect(await tagOf(screenOf(page))).toBe("CANVAS");
    await expect(screenOf(page)).toHaveAttribute("width", "720");
    await expect(screenOf(page)).toHaveAttribute("height", "1600");
    // The key frame's grey, decoded by the browser.
    await expect.poll(() => greyAt(page, 0.5, 0.5)).toBeGreaterThan(110);
    expect(await greyAt(page, 0.5, 0.5)).toBeLessThan(146);
    // The device's proportions, within the window, like a picture.
    const box = await screenOf(page).boundingBox();
    expect(box.width / box.height).toBeCloseTo(720 / 1600, 1);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
    // Frames follow: a new key frame with bands, and deltas that keep it.
    stub.videoKey([40, 200]);
    await expect.poll(() => greyAt(page, 0.5, 0.25)).toBeLessThan(60);
    await expect.poll(() => greyAt(page, 0.5, 0.75)).toBeGreaterThan(180);
    stub.videoDelta();
    stub.videoDelta();
    await page.waitForTimeout(150);
    expect(await greyAt(page, 0.5, 0.75)).toBeGreaterThan(180);
    // No picture element, and nothing said of a decoder.
    await expect(page.locator("img.device-view-picture")).toHaveCount(0);
    expect(sent(stub, "video")).toHaveLength(1);
    // Watching sends nothing.
    await screenOf(page).click();
    expect(sent(stub, "touch")).toEqual([]);
    await shoot(page, "video-watching");
  });

  test("on the video the pointer is a live finger, in the device's own pixels", async ({
    page,
  }) => {
    const stub = await deviceView(page, { video: true });
    await page.goto(address);
    test.skip(!(await decodes(page)), noDecoder);
    await expect(screenOf(page)).toBeVisible();
    await page.getByRole("button", { name: "Take over" }).click();
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
    await expect(
      page.getByText(/the device follows your pointer while you move it/),
    ).toBeVisible();
    const box = await screenOf(page).boundingBox();
    expect(box.width).toBeLessThan(720);
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    // A click is a finger that goes down and lifts at once: no command of its own.
    const tap = at(0.25, 0.5);
    await page.mouse.click(tap.x, tap.y);
    await expect.poll(() => sent(stub, "touch")).toHaveLength(2);
    const [down, up] = sent(stub, "touch");
    expect([down.action, up.action]).toEqual(["down", "up"]);
    for (const touch of [down, up]) {
      expect(near(touch.x, 180, 2)).toBe(true);
      expect(near(touch.y, 800, 3)).toBe(true);
    }
    expect(sent(stub, "tap")).toEqual([]);
    // A drag streams: down where it began, moves on the way, up where it ended,
    // while the button is still held.
    stub.commands.length = 0;
    const [from, to] = [at(0.5, 0.75), at(0.5, 0.25)];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await expect.poll(() => sent(stub, "touch")).toHaveLength(1);
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(from.x, from.y + ((to.y - from.y) * step) / 8);
      await page.waitForTimeout(30);
    }
    // The moves arrived before the lift.
    await expect.poll(() => sent(stub, "touch").length).toBeGreaterThan(3);
    expect(sent(stub, "touch").every((touch) => touch.action !== "up")).toBe(true);
    await page.mouse.up();
    await expect.poll(() => sent(stub, "touch").at(-1).action).toBe("up");
    const drag = sent(stub, "touch");
    expect(drag[0]).toMatchObject({ action: "down" });
    expect(near(drag[0].x, 360, 2) && near(drag[0].y, 1200, 3)).toBe(true);
    expect(drag.slice(1, -1).every((touch) => touch.action === "move")).toBe(true);
    // Downwards on the device's screen, monotonically, to where the pointer stopped.
    const ys = drag.map((touch) => touch.y);
    expect([...ys].sort((a, b) => b - a)).toEqual(ys);
    expect(near(drag.at(-1).x, 360, 2) && near(drag.at(-1).y, 400, 3)).toBe(true);
    expect(sent(stub, "swipe")).toEqual([]);
    // Holding still sends no long-press command: the finger simply stays down.
    stub.commands.length = 0;
    const hold = at(0.5, 0.5);
    await page.mouse.move(hold.x, hold.y);
    await page.mouse.down();
    await page.waitForTimeout(800);
    expect(sent(stub, "touch").map((touch) => touch.action)).toEqual(["down"]);
    await page.mouse.up();
    await expect
      .poll(() => sent(stub, "touch").map((touch) => touch.action))
      .toEqual(["down", "up"]);
    // The edges stay inside the screen.
    stub.commands.length = 0;
    const right = at(1, 0.5);
    await page.mouse.click(right.x - 0.6, right.y);
    await expect.poll(() => sent(stub, "touch")).toHaveLength(2);
    expect(sent(stub, "touch")[0].x).toBeGreaterThanOrEqual(712);
    expect(sent(stub, "touch")[0].x).toBeLessThanOrEqual(719);
    const bottom = at(0.5, 1);
    await page.mouse.click(bottom.x, bottom.y - 0.6);
    await expect.poll(() => sent(stub, "touch")).toHaveLength(4);
    expect(sent(stub, "touch")[2].y).toBeGreaterThanOrEqual(1590);
    expect(sent(stub, "touch")[2].y).toBeLessThanOrEqual(1599);
    // Keys and text go out as before, any text included.
    await page
      .getByRole("group", { name: "Device keys" })
      .getByRole("button", { name: "Back", exact: true })
      .click();
    const field = page.getByLabel("Text to type on the device");
    await field.fill('Grüße aus Köln – 你好 😀 "quotes" ñ');
    await field.press("Enter");
    await expect
      .poll(() => stub.commands.slice(-2))
      .toEqual([
        { type: "key", key: "back" },
        { type: "text", text: 'Grüße aus Köln – 你好 😀 "quotes" ñ' },
      ]);
    await shoot(page, "video-controlling");
  });

  for (const [why, script] of [
    [
      "without WebCodecs",
      () => {
        delete window.VideoDecoder;
      },
    ],
    [
      "outside a secure context",
      () => {
        Object.defineProperty(window, "isSecureContext", { get: () => false });
      },
    ],
  ])
    test(`${why} the view asks for no video and shows pictures`, async ({ page }) => {
      await page.addInitScript(script);
      const stub = await deviceView(page);
      await page.goto(address);
      await decoded(screenOf(page));
      expect(await tagOf(screenOf(page))).toBe("IMG");
      expect(sent(stub, "video")).toEqual([]);
      // Its gestures are commands, as before video existed.
      await page.getByRole("button", { name: "Take over" }).click();
      await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
      await expect(page.getByText(/Each gesture is sent when you lift/)).toBeVisible();
      const box = await screenOf(page).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect.poll(() => sent(stub, "tap")).toHaveLength(1);
      expect(sent(stub, "touch")).toEqual([]);
    });

  test("a server without video shows pictures to a view that asked", async ({ page }) => {
    // An installation without the helper: the view asks, and pictures come.
    const stub = await deviceView(page);
    await page.goto(address);
    test.skip(
      !(await page.evaluate(() => window.isSecureContext && "VideoDecoder" in window)),
      "this browser has no WebCodecs, so its view asks for no video",
    );
    await decoded(screenOf(page));
    expect(await tagOf(screenOf(page))).toBe("IMG");
    expect(sent(stub, "video")).toEqual([{ type: "video", wanted: true }]);
  });

  test("a decoder error in the middle of the stream falls back to pictures", async ({
    page,
  }) => {
    const stub = await deviceView(page, { video: true });
    await page.goto(address);
    test.skip(!(await decodes(page)), noDecoder);
    await expect(screenOf(page)).toBeVisible();
    await expect.poll(() => greyAt(page, 0.5, 0.5)).toBeGreaterThan(110);
    await page.getByRole("button", { name: "Take over" }).click();
    await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
    // A frame the decoder cannot read: the view asks for pictures, once.
    stub.videoBroken();
    await expect
      .poll(() => sent(stub, "video"))
      .toEqual([
        { type: "video", wanted: true },
        { type: "video", wanted: false },
      ]);
    // Nothing of the broken stream stays on the page meanwhile.
    await expect(page.locator("canvas.device-view-picture")).toHaveCount(0);
    stub.sendFrame();
    await decoded(screenOf(page));
    expect(await tagOf(screenOf(page))).toBe("IMG");
    // And the pointer makes commands again, mapped as ever.
    const box = await screenOf(page).boundingBox();
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.5);
    await expect.poll(() => sent(stub, "tap")).toHaveLength(1);
    const [tap] = sent(stub, "tap");
    expect(near(tap.x, 180, 2) && near(tap.y, 800, 3)).toBe(true);
    expect(sent(stub, "touch")).toEqual([]);
    // Further video is ignored: this page said it cannot decode it.
    stub.videoKey([200]);
    await page.waitForTimeout(200);
    expect(await tagOf(screenOf(page))).toBe("IMG");
  });

  for (const video of [true, false])
    test(`nothing of an earlier run shows when a device stops and starts again (${video ? "video" : "pictures"})`, async ({
      page,
    }) => {
      const stub = await deviceView(page, { video });
      await page.goto(address);
      test.skip(video && !(await decodes(page)), noDecoder);
      await expect(screenOf(page)).toBeVisible();
      stub.push({ status: "stopped", screen: null });
      await expect(
        page.getByText("The device is not running. Start it to see its screen."),
      ).toBeVisible();
      await expect(page.locator(".device-view-picture")).toHaveCount(0);
      // It runs again: until its first picture arrives, none is shown.
      stub.push({ status: "live", screen: { width: 720, height: 1600 } });
      await expect(
        page.getByText("Waiting for the first picture of the screen …"),
      ).toBeVisible();
      await expect(page.locator(".device-view-picture")).toHaveCount(0);
      if (video) {
        stub.videoKey([200]);
        await expect(screenOf(page)).toBeVisible();
        await expect.poll(() => greyAt(page, 0.5, 0.5)).toBeGreaterThan(180);
      } else {
        stub.sendFrame();
        await decoded(screenOf(page));
      }
    });

  test.describe("phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test("a finger on the video operates the device and never scrolls the page", async ({
      page,
    }) => {
      const stub = await deviceView(page, { video: true });
      await page.goto(address);
      test.skip(!(await decodes(page)), noDecoder);
      await expect(screenOf(page)).toBeVisible();
      await page.getByRole("button", { name: "Take over" }).tap();
      await expect(page.getByRole("button", { name: "Hand back" })).toBeVisible();
      await expect(page.getByRole("group", { name: "Device keys" })).toBeVisible();
      expect(
        await screenOf(page).evaluate((element) => getComputedStyle(element).touchAction),
      ).toBe("none");
      const box = await screenOf(page).boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await expect
        .poll(() => sent(stub, "touch").map((touch) => touch.action))
        .toEqual(["down", "up"]);
      const [down] = sent(stub, "touch");
      // Within one pixel of the page, which is about four of the device here (a
      // touch is reported in whole page pixels).
      const pixel = Math.ceil(720 / box.width) + 1;
      expect(near(down.x, 360, pixel) && near(down.y, 800, pixel)).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await shoot(page, "video-phone");
    });
  });
});

test.describe("German", () => {
  test.use({ locale: "de-DE" });
  test("das Video und sein Hinweis auf Deutsch", async ({ page }) => {
    await deviceView(page, { video: true });
    await page.goto(address);
    test.skip(!(await decodes(page)), noDecoder);
    await expect(
      page.getByRole("img", { name: "Bildschirm von Pixel test" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Übernehmen" }).click();
    await expect(
      page.getByText(/Das Gerät folgt deinem Zeiger, während du ihn bewegst/),
    ).toBeVisible();
    await expect(
      page.getByText(/wird über die Zwischenablage des Geräts eingefügt/),
    ).toBeVisible();
  });
});
