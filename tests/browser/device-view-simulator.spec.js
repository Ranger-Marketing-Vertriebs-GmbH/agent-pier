import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { decoded } from "../helpers/device-view-fixture.js";
import { fakeXcode } from "../helpers/fake-xcode.js";

// The owner's live view of an iOS Simulator for real, against the isolated test
// server (no live stub): a Mac (tests/fixtures/fake-bridge.mjs with the fake Xcode
// of tests/helpers/fake-xcode.js and the fake WebDriverAgent) is paired, its found
// simulator added, and /devices/<id> shows screenshots while WebDriverAgent is
// fetched, then its JPEG frames; the owner takes it over, taps, types and presses
// the keys a simulator has; shutting the simulator down and the Mac going offline
// show in the simulator's words. Nothing reaches a real simulator or the network.
// Set AGENTPIER_SCREENSHOT_DIR to keep screenshots.
test.use({ live: "real", locale: "en-GB" });

const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `device-view-simulator-${name}.png`) });
}
const origin = { origin: new URL(baseURL).origin };
const UDID = "5A1E0000-0000-4000-8000-0000000000B7";
const MAC = "Fake Studio";

// The requests the fake WebDriverAgent got so far (fake-wda.mjs).
const wdaLog = (xcode) => {
  try {
    return fs
      .readFileSync(path.join(xcode.state, "wda-log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

test("a simulator's live view shows screenshots, then video, takes input, and says when it is shut down or its Mac is away", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const xcode = fakeXcode(null, {
    simulators: [{ name: "Owner's iPhone", udid: UDID, state: "Booted" }],
  });
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-fake-mac-"));
  const gate = path.join(state, "wda-gate");
  let child = null;
  let output = "";
  let bridgeId = null;
  const startBridge = (args) => {
    child = spawn(
      process.execPath,
      [
        "tests/fixtures/fake-bridge.mjs",
        "--url",
        baseURL,
        "--state",
        state,
        "--name",
        MAC,
        "--xcode",
        xcode.dir,
        "--wda-gate",
        gate,
        ...args,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
  };
  const stopBridge = async () => {
    if (!child || child.exitCode !== null) return;
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 5000))]);
  };
  const bridges = async () =>
    (await (await page.request.get(baseURL + "/api/devices/bridges")).json()).bridges;
  try {
    await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
    const made = await page.request.post(baseURL + "/api/devices/bridges/pairing", {
      headers: origin,
    });
    expect(made.status()).toBe(201);
    startBridge(["--code", (await made.json()).code]);
    await expect
      .poll(
        async () => {
          const mac = (await bridges()).find((entry) => entry.name === MAC);
          bridgeId = mac?.id ?? null;
          return mac?.online === true && mac.simulators?.length === 1;
        },
        { timeout: 30_000, message: () => output },
      )
      .toBe(true);
    const added = await page.request.post(
      `${baseURL}/api/devices/bridges/${bridgeId}/simulators`,
      { headers: origin, data: { udid: UDID, name: "Test iPhone" } },
    );
    expect(added.status(), await added.text()).toBe(201);
    const { id } = await added.json();

    await page.goto(`${baseURL}/devices/${id}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Test iPhone");
    await expect(page.getByRole("status").filter({ hasText: "Live" })).toBeVisible();
    const picture = page.getByRole("img", { name: "Screen of Test iPhone" });
    // WebDriverAgent is still being fetched: screenshots, and the view says so.
    await expect(page.getByText(/still setting up WebDriverAgent/)).toBeVisible({
      timeout: 15_000,
    });
    await decoded(picture);
    await shoot(page, "screenshots");

    // Fetched: the note goes, and the frames keep coming (each one a new picture).
    fs.writeFileSync(gate, "");
    await expect(page.getByText(/still setting up WebDriverAgent/)).toHaveCount(0, {
      timeout: 30_000,
    });
    const first = await picture.getAttribute("src");
    await expect.poll(() => picture.getAttribute("src")).not.toBe(first);
    await decoded(picture);
    // The device's proportions (1206 x 2622), whatever WebDriverAgent scaled to.
    const box = await picture.boundingBox();
    expect(Math.abs(box.width / box.height - 1206 / 2622)).toBeLessThan(0.02);
    await shoot(page, "video");

    // Taken over: the keys a simulator has, a tap in device pixels, text.
    await page.getByRole("button", { name: "Take over" }).click();
    const keys = page.getByRole("group", { name: "Device keys" });
    await expect(keys.getByRole("button")).toHaveText([
      "Home",
      "Enter",
      "Delete",
      "Lock",
    ]);
    await expect(page.getByText(/typed as it is/)).toBeVisible();
    const before = wdaLog(xcode).length;
    // Measured again: the keys beside it change its size.
    const held = await picture.boundingBox();
    await picture.click({ position: { x: held.width / 4, y: held.height / 4 } });
    await expect
      .poll(() =>
        wdaLog(xcode)
          .slice(before)
          .some((entry) => entry.path.endsWith("/actions")),
      )
      .toBe(true);
    const tap = wdaLog(xcode)
      .slice(before)
      .find((entry) => entry.path.endsWith("/actions"));
    // A quarter of 402 x 874 points.
    const move = JSON.stringify(tap.body);
    expect(Number(/"x":(\d+)/.exec(move)[1])).toBeGreaterThanOrEqual(99);
    expect(Number(/"x":(\d+)/.exec(move)[1])).toBeLessThanOrEqual(102);
    expect(Number(/"y":(\d+)/.exec(move)[1])).toBeGreaterThanOrEqual(217);
    expect(Number(/"y":(\d+)/.exec(move)[1])).toBeLessThanOrEqual(220);
    const field = page.getByRole("textbox", { name: "Text to type on the device" });
    await field.fill("Grüße 👋");
    await field.press("Enter");
    await keys.getByRole("button", { name: "Home" }).click();
    await expect
      .poll(() => wdaLog(xcode).some((entry) => entry.path === "/wda/homescreen"))
      .toBe(true);
    expect(
      wdaLog(xcode).some(
        (entry) =>
          entry.path.endsWith("/wda/keys") &&
          JSON.stringify(entry.body).includes("Grüße 👋"),
      ),
    ).toBe(true);
    await shoot(page, "takeover");
    await page.getByRole("button", { name: "Hand back" }).click();

    // Shut down in Simulator.app.
    xcode.setState(UDID, "Shutdown");
    await expect(
      page.getByText("The simulator is shut down. Start it to see its screen."),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Start simulator" })).toBeVisible();
    await shoot(page, "shut-down");

    // Booted again, then the Mac goes away.
    xcode.setState(UDID, "Booted");
    await decoded(picture);
    await stopBridge();
    await expect(
      page.getByText("The Mac of this simulator is not connected."),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Start simulator" })).toHaveCount(0);
    await shoot(page, "offline");
  } finally {
    // The test server is shared: unpair, which forgets the simulator's record.
    if (!bridgeId)
      bridgeId =
        (await bridges().catch(() => [])).find((entry) => entry.name === MAC)?.id ?? null;
    if (bridgeId)
      await page.request.delete(`${baseURL}/api/devices/bridges/${bridgeId}`, {
        headers: origin,
      });
    await stopBridge();
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(xcode.dir, { recursive: true, force: true });
  }
});
