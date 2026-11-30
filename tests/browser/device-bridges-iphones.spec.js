import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { IPHONE_UDID, TEAM, fakeXcode } from "../helpers/fake-xcode.js";

// A Mac's real iPhones on the Devices page for real, against the isolated test
// server (no live stub): a Mac (tests/fixtures/fake-bridge.mjs with the fake Xcode
// of tests/helpers/fake-xcode.js, its fake devicectl and Xcode accounts) is paired
// with one ready iPhone and one that does not trust it yet. Its row asks for the
// Apple team; the owner picks the only paid team Xcode lists, and the ready iPhone
// gets Add iPhone (the other names the step on the phone). Added, it is a device
// for use only: "iPhone on <Mac>", Remove and nothing else. Locked, its live view
// says to unlock it on the phone. Remove names what leaves the phone: AgentPier's
// own UI driver, nothing else. Nothing reaches a real iPhone, Xcode, usbmuxd or the
// network. Set AGENTPIER_SCREENSHOT_DIR to keep screenshots.
test.use({ live: "real", locale: "en-GB" });

const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name, target = page) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await target.screenshot({
    path: path.join(shots, `device-bridges-iphone-${name}.png`),
  });
}
const origin = { origin: new URL(baseURL).origin };
const UNTRUSTED = "00008110-0000000000000002";
const MAC = "Fake iPhone Mac";

test("a Mac's iPhones: the team is chosen, a ready one is added for use only, its view and its removal say what they mean", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const xcode = fakeXcode(null, {
    iphones: [
      { udid: IPHONE_UDID, name: "Owner's iPhone" },
      { udid: UNTRUSTED, name: "Spare iPhone", paired: false },
    ],
    teams: [TEAM],
  });
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-fake-mac-"));
  let child = null;
  let output = "";
  let bridgeId = null;
  const bridges = async () =>
    (await (await page.request.get(baseURL + "/api/devices/bridges")).json()).bridges;
  try {
    await page.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
    const made = await page.request.post(baseURL + "/api/devices/bridges/pairing", {
      headers: origin,
    });
    expect(made.status()).toBe(201);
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
        "--code",
        (await made.json()).code,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    await expect
      .poll(
        async () => {
          const mac = (await bridges()).find((entry) => entry.name === MAC);
          bridgeId = mac?.id ?? null;
          return mac?.online === true && mac.iphones?.length === 2;
        },
        { timeout: 30_000, message: () => output },
      )
      .toBe(true);

    await page.goto(`${baseURL}/devices`);
    const row = page.getByRole("group", { name: MAC, exact: true });
    // No team yet: the row asks for it, and no iPhone can be added.
    await expect(row.getByText("iPhones: not ready")).toBeVisible();
    await expect(row.getByText("Choose your Apple developer team.")).toBeVisible();
    const found = row.getByRole("group", { name: `iPhones on ${MAC}` });
    const owners = found.getByRole("group", { name: "Owner's iPhone", exact: true });
    await expect(owners.getByText(/cannot sign for iPhones yet/)).toBeVisible();
    await expect(owners.getByRole("button", { name: /^Add / })).toHaveCount(0);
    const spare = found.getByRole("group", { name: "Spare iPhone", exact: true });
    await expect(spare.getByText(/Not trusted/)).toBeVisible();
    await expect(spare.getByText("Unlock the iPhone and tap Trust on it.")).toBeVisible();

    // The select offers the paid teams Xcode lists, and None.
    const team = row.getByRole("combobox", { name: "Apple team" });
    await expect(team.locator("option")).toHaveText(["None", "Test Person (ABCDE12345)"]);
    await shoot(page, "team", row);
    await team.selectOption(TEAM.id);
    await expect(row.getByText("iPhones: ready (team Test Person)")).toBeVisible({
      timeout: 15_000,
    });
    await expect(team).toHaveValue(TEAM.id);
    await expect(row.getByText("Choose your Apple developer team.")).toHaveCount(0);
    await shoot(page, "computer", row);

    // Added: for use only.
    await owners.getByRole("button", { name: "Add Owner's iPhone …" }).click();
    const add = page.getByRole("dialog", { name: "Add iPhone “Owner's iPhone”?" });
    await expect(
      add.getByText(/never erases this iPhone or deletes your apps/),
    ).toBeVisible();
    await expect(add.getByText(/only be unlocked by you/)).toBeVisible();
    await add.getByLabel("Name").fill("Work iPhone");
    await shoot(page, "add");
    await add.getByRole("button", { name: "Offer to agents and sessions" }).click();
    await expect(add).toHaveCount(0);
    await expect(owners.getByText("Added as Work iPhone")).toBeVisible();
    const device = page.getByRole("group", { name: "Work iPhone", exact: true });
    await expect(device.getByText(`iPhone on ${MAC}`)).toBeVisible();
    await expect(device.getByText("Connected", { exact: true })).toBeVisible();
    await expect(
      device.getByRole("button", { name: "Remove Work iPhone …" }),
    ).toBeVisible();
    await expect(
      device.getByRole("button", { name: /^(Start|Stop|Reset|Delete) / }),
    ).toHaveCount(0);
    await shoot(page, "devices");

    // Locked: the view says to unlock it on the phone, and offers no start.
    xcode.iphone({ udid: IPHONE_UDID, locked: true });
    await device.getByRole("link", { name: "Open the live view of Work iPhone" }).click();
    await expect(
      page.getByText(/The iPhone is locked\. Unlock it on the phone/),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^Start / })).toHaveCount(0);
    await shoot(page, "view-locked");

    // Unplugged: the view says why the iPhone is away, in its own words, once.
    xcode.unplug(IPHONE_UDID);
    const away = page.getByText(/The Mac does not see this iPhone right now/);
    await expect(away).toHaveCount(1, { timeout: 15_000 });
    await expect(page.getByText("The iPhone cannot be used right now.")).toHaveCount(0);
    await shoot(page, "view-unplugged");
    xcode.iphone({ udid: IPHONE_UDID, transport: "wired", locked: false });

    // Removed: only AgentPier's UI driver leaves the phone.
    await page.goto(`${baseURL}/devices`);
    await page
      .getByRole("group", { name: "Work iPhone", exact: true })
      .getByRole("button", { name: "Remove Work iPhone …" })
      .click();
    const remove = page.getByRole("dialog", { name: "Remove iPhone “Work iPhone”?" });
    await expect(remove.getByText(/removes AgentPier's own UI driver/)).toBeVisible();
    await expect(
      remove.getByText(/stays on the iPhone until you delete it there/),
    ).toBeVisible();
    await shoot(page, "remove");
    await remove.getByRole("button", { name: "Remove now" }).click();
    await expect(
      page.getByRole("group", { name: "Work iPhone", exact: true }),
    ).toHaveCount(0);
    await expect(
      found.getByRole("button", { name: "Add Owner's iPhone …" }),
    ).toBeVisible();
  } finally {
    if (child && child.exitCode === null) {
      const ended = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await ended;
    }
    if (bridgeId)
      await page.request.delete(`${baseURL}/api/devices/bridges/${bridgeId}`, {
        headers: origin,
      });
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(xcode.dir, { recursive: true, force: true });
  }
});
