import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { fakeXcode } from "../helpers/fake-xcode.js";

// A Mac's iOS Simulators on the Devices page for real, against the isolated test
// server (no live stub): a Mac (tests/fixtures/fake-bridge.mjs with the fake Xcode
// of tests/helpers/fake-xcode.js) is paired; its row says iOS Simulators are ready
// with Xcode's and iOS's versions, its Simulator apps switch (on by default; the
// owner turns it off and on, and the Mac follows), and lists the simulator it found. The owner adds it (use only:
// Remove, no reset or delete), creates a new one (AgentPier's own: reset and delete),
// and the unpair confirmation names the created one, which stays on the Mac.
// Nothing reaches a real simulator or the network. Set AGENTPIER_SCREENSHOT_DIR to
// keep screenshots.
test.use({ live: "real", locale: "en-GB" });

const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name, target = page) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await target.screenshot({ path: path.join(shots, `device-bridges-ios-${name}.png`) });
}
const origin = { origin: new URL(baseURL).origin };
const UDID = "5A1E0000-0000-4000-8000-0000000000C1";
const MAC = "Fake Mac mini";

test("a Mac's simulators are listed, added for use only, created, and named at unpair", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const xcode = fakeXcode(null, {
    simulators: [{ name: "Owner's iPhone", udid: UDID, state: "Booted" }],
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
          return mac?.online === true && mac.simulators?.length === 1;
        },
        { timeout: 30_000, message: () => output },
      )
      .toBe(true);

    await page.goto(`${baseURL}/devices`);
    const row = page.getByRole("group", { name: MAC, exact: true });
    await expect(
      row.getByText(/^iOS Simulators: ready \(Xcode 26\.6, iOS 26\.5/),
    ).toBeVisible();
    // Simulator apps are on by default; the switch turns them off and on on the Mac.
    const apps = row.getByRole("switch", { name: `Simulator apps on ${MAC}` });
    await expect(apps).toBeChecked();
    await expect(row.getByText(/runs as your user on that Mac/)).toBeVisible();
    await apps.click();
    await expect(apps).not.toBeChecked();
    await apps.click();
    await expect(apps).toBeChecked();
    await expect(row.getByText(/^0 of 5 simulators created by AgentPier/)).toBeVisible();
    const found = row.getByRole("group", { name: `iOS Simulators on ${MAC}` });
    await expect(found.getByText("Owner's iPhone")).toBeVisible();
    await shoot(page, "computer", row);

    // Added: for use only.
    await found.getByRole("button", { name: "Add Owner's iPhone …" }).click();
    const add = page.getByRole("dialog", { name: "Add simulator “Owner's iPhone”?" });
    await expect(add.getByText(/never erases or deletes a simulator/)).toBeVisible();
    await add.getByLabel("Name").fill("Found iPhone");
    await shoot(page, "add");
    await add.getByRole("button", { name: "Offer to agents and sessions" }).click();
    await expect(add).toHaveCount(0);
    await expect(found.getByText("Added as Found iPhone")).toBeVisible();
    const foundRow = page.getByRole("group", { name: "Found iPhone", exact: true });
    await expect(foundRow.getByText(`iOS Simulator on ${MAC}`)).toBeVisible();
    await expect(foundRow.getByText("Found on the Mac, for use only")).toBeVisible();
    await expect(
      foundRow.getByRole("button", { name: "Remove Found iPhone …" }),
    ).toBeVisible();
    await expect(foundRow.getByRole("button", { name: /^(Reset|Delete) / })).toHaveCount(
      0,
    );

    // Created: AgentPier's own.
    await row.getByRole("button", { name: `New simulator on ${MAC} …` }).click();
    const create = page.getByRole("dialog", { name: "New simulator" });
    // The only Mac that can take one is named.
    await expect(create.getByText(`On ${MAC}`)).toBeVisible();
    await create.getByLabel("Name").fill("Made iPhone");
    await expect(create.getByLabel("Device type")).toHaveValue(/iPhone/);
    await expect(create.getByLabel("iOS version")).toHaveValue(/iOS-26-5/);
    await expect(create.getByText(/of 5 simulators created by AgentPier/)).toBeVisible();
    await shoot(page, "create");
    await create.getByRole("button", { name: "Create simulator" }).click();
    await expect(create).toHaveCount(0, { timeout: 30_000 });
    const madeRow = page.getByRole("group", { name: "Made iPhone", exact: true });
    await expect(madeRow.getByText(/Created by you/)).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      madeRow.getByRole("button", { name: "Reset Made iPhone …" }),
    ).toBeVisible();
    await expect(
      madeRow.getByRole("button", { name: "Delete Made iPhone …" }),
    ).toBeVisible();
    await expect(row.getByText(/^1 of 5 simulators created by AgentPier/)).toBeVisible();
    await shoot(page, "devices");

    // Remove of a found one says it stays on the Mac; cancelled here.
    await foundRow.getByRole("button", { name: "Remove Found iPhone …" }).click();
    const remove = page.getByRole("dialog", { name: "Remove simulator “Found iPhone”?" });
    await expect(remove.getByText(/stays on the Mac as it is/)).toBeVisible();
    await remove.getByRole("button", { name: "Cancel" }).click();

    // Unpair names what is forgotten and what stays.
    await row.getByRole("button", { name: `Unpair ${MAC} …` }).click();
    const unpair = page.getByRole("dialog", { name: `Unpair “${MAC}”?` });
    await expect(
      unpair.getByText(/These simulators are forgotten as devices.*Found iPhone/),
    ).toBeVisible();
    await expect(
      unpair.getByText(/AgentPier created on this Mac stay on it.*: Made iPhone\./),
    ).toBeVisible();
    await shoot(page, "unpair");
    await unpair.getByRole("button", { name: "Unpair" }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    // Both simulators are still on the Mac.
    expect(
      Object.values(xcode.devices().devices)
        .flat()
        .map((entry) => entry.name)
        .sort(),
    ).toEqual(["Made iPhone", "Owner's iPhone"]);
    bridgeId = null;
  } finally {
    if (!bridgeId)
      bridgeId =
        (await bridges().catch(() => [])).find((entry) => entry.name === MAC)?.id ?? null;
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
    fs.rmSync(xcode.dir, { recursive: true, force: true });
  }
});
