import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";

// Pairing a computer for real, against the isolated test server (no live stub): the
// owner opens Pair a computer, a computer (tests/fixtures/fake-bridge.mjs: the real
// client with the fake adb, its own home and adb port) runs the shown code, and the
// dialog says Connected without a reload or any polling. The phone plugged into it
// shows under the computer and becomes a device with Add phone. Set
// AGENTPIER_SCREENSHOT_DIR to keep screenshots.
test.use({ live: "real", locale: "en-GB" });

const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(target, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await target.screenshot({ path: path.join(shots, `device-bridges-real-${name}.png`) });
}
const origin = { origin: new URL(baseURL).origin };

test("pairing with the shown command is noticed without reloading, and its phone can be added", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-fake-bridge-"));
  // The phone plugged into that computer (fake-adb.mjs).
  fs.writeFileSync(
    path.join(state, "phone-PWSERIAL1.json"),
    JSON.stringify({
      state: "device",
      serialno: "PWSERIAL1",
      model: "Pixel 9 Pro XL",
      manufacturer: "Google",
      release: "16",
      sdk: 36,
      transport: "usb",
    }),
  );
  let child = null;
  let output = "";
  let bridgeId = null;
  try {
    await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
    await page.goto(baseURL + "/devices");
    const computers = page.getByRole("region", { name: "Computers", exact: true });
    await expect(computers).toBeVisible();
    await page.getByRole("button", { name: "+ Pair a computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Pair a computer" });
    const command = dialog.locator("pre").first();
    await expect(command).toContainText("/bridge/install.sh | sh -s -- --pair ");
    const code = /--pair ([A-Z2-9]{8})/.exec(await command.textContent())[1];
    // From here on the page learns everything over the live channel.
    const requests = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/") && pathname !== "/api/live")
        requests.push(`${request.method()} ${pathname}`);
    });
    child = spawn(
      process.execPath,
      [
        "tests/fixtures/fake-bridge.mjs",
        "--url",
        baseURL,
        "--code",
        code,
        "--state",
        state,
        "--name",
        "Fake Mac",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    await expect(
      dialog.getByText("Connected: Fake Mac. Its phones show under Computers."),
      output,
    ).toBeVisible({ timeout: 30_000 });
    expect(requests).toEqual([]);
    await shoot(dialog, "connected");
    await dialog.getByRole("button", { name: "Done" }).click();

    const fake = computers.getByRole("group", { name: "Fake Mac", exact: true });
    await expect(fake.locator(".list-row-status").first()).toHaveText("Connected");
    const phone = fake
      .getByRole("group", { name: "Phones on Fake Mac" })
      .getByRole("group", { name: "Google Pixel 9 Pro XL", exact: true });
    await expect(phone).toContainText("Android 16 · USB", { timeout: 20_000 });
    await shoot(page, "found");
    await phone.getByRole("button", { name: "Add Google Pixel 9 Pro XL …" }).click();
    const add = page.getByRole("dialog", { name: "Add phone “Google Pixel 9 Pro XL”?" });
    await expect(add.getByLabel("Name")).toHaveValue("Pixel 9 Pro XL");
    await add.getByRole("button", { name: "Offer to agents and sessions" }).click();
    await expect(add).toHaveCount(0);
    await expect(phone).toContainText("Added as Pixel 9 Pro XL");
    const device = page
      .getByRole("region", { name: "Devices", exact: true })
      .getByRole("group", { name: "Pixel 9 Pro XL", exact: true });
    await expect(device).toContainText("Phone on Fake Mac");
    await expect(device.locator(".list-row-status").first()).toHaveText("Connected");
    await shoot(page, "added");
    const listed = await (
      await page.request.get(baseURL + "/api/devices/bridges")
    ).json();
    bridgeId = listed.bridges.find((entry) => entry.name === "Fake Mac")?.id ?? null;
  } finally {
    // The test server is shared: unpair, which ends the bridge and forgets its phone.
    if (!bridgeId) {
      const listed = await page.request
        .get(baseURL + "/api/devices/bridges")
        .then((answer) => answer.json())
        .catch(() => null);
      bridgeId = listed?.bridges.find((entry) => entry.name === "Fake Mac")?.id ?? null;
    }
    if (bridgeId)
      await page.request.delete(`${baseURL}/api/devices/bridges/${bridgeId}`, {
        headers: origin,
      });
    if (child && child.exitCode === null) {
      const ended = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    fs.rmSync(state, { recursive: true, force: true });
  }
});
