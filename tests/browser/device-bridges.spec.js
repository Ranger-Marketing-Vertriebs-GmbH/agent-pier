import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { device, installed, notInstalledView, view } from "../helpers/devices-fixture.js";
import { isLiveStubRequest } from "../helpers/live-stub.js";
import { operationsFixture } from "./operations-fixture.js";

test.use({ locale: "en-GB" });

// The Computers group of the Devices page (device bridges, AGENTPIER-515) against
// stubbed routes: every state a computer reports (GET /api/devices/bridges, the live
// topic `devices.bridges`), its update and unpair behind their confirmations, the
// phones it found with Add phone, a phone as a device (no start, stop or reset, use
// only), and the pairing dialog's addresses and terms. Set AGENTPIER_SCREENSHOT_DIR
// to keep screenshots.
const shots = process.env.AGENTPIER_SCREENSHOT_DIR;
async function shoot(page, name, target = page) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await target.screenshot({ path: path.join(shots, `device-bridges-${name}.png`) });
}

const bridgeId = "b-0000000000a1";
const found = (patch = {}) => ({
  identity: "4A1B2C",
  state: "device",
  model: "Pixel 9 Pro XL",
  manufacturer: "Google",
  android: "16",
  sdk: 36,
  transport: "usb",
  transports: ["usb"],
  deviceId: null,
  ...patch,
});
const bridge = (patch = {}) => ({
  id: bridgeId,
  name: "Studio Mac",
  online: true,
  createdAt: 1795000000000,
  lastSeenAt: 1795000100000,
  os: "darwin",
  arch: "arm64",
  node: "24.22.1",
  protocol: { major: 1, supported: true, outdated: false },
  capabilities: {
    android: { adb: { version: "37.0.3", origin: "bundled" }, problem: null },
  },
  autoUpdate: true,
  update: { state: "current", hash: "a", target: "a", failedHash: null, problem: null },
  found: [],
  ...patch,
});
const phoneDevice = (patch = {}) =>
  device({
    id: "d-0000000000p1",
    name: "Pixel 9 Pro XL",
    source: "bridge",
    kind: "phone",
    platform: "android",
    image: null,
    diskBytes: null,
    state: "running",
    place: { kind: "bridge", id: bridgeId, name: "Studio Mac" },
    presence: { online: true, reason: null },
    ...patch,
  });

// The routes as the server answers them (routes/devices.js, routes/device-bridges.js).
async function setup(page, { bridges = [], devices = [], shown, agents = [] } = {}) {
  const state = await operationsFixture(page);
  Object.assign(state, {
    view: shown ?? view(devices),
    bridges: { bridges, codes: [], kit: { state: "ready" } },
    agents: { agents },
    requests: [],
    pairing: null,
  });
  await page.route(/\/api\/devices(\/[^?]*)?$/, async (route) => {
    const request = route.request();
    const method = request.method();
    const target = new URL(request.url()).pathname.slice("/api/devices".length);
    if (method === "GET") {
      const answers = {
        "/installation": installed(),
        "/agent-grants": state.agents,
        "/bridges": state.bridges,
      };
      return route.fulfill({ json: answers[target] ?? state.view });
    }
    if (isLiveStubRequest(request)) return route.fulfill({ status: 404, json: {} });
    const body = request.postData() ? request.postDataJSON() : null;
    state.requests.push({ method, path: target, body });
    if (target === "/bridges/pairing") {
      // `state.gates` holds one answer back per entry (a promise to wait for).
      const gate = state.gates?.shift();
      if (gate) await gate;
      state.pairing = {
        id: "p-0000000a",
        code: "ABCD2345",
        // The browser's clock may be off: the dialog counts from expiresInMs.
        expiresAt: Date.now() + (state.skew ?? 0) + 600_000,
        expiresInMs: 600_000,
        url: "https://agentpier.tail1.ts.net",
        command:
          "curl -fsSL https://agentpier.tail1.ts.net/bridge/install.sh | sh -s -- --pair ABCD2345",
        addresses: [
          {
            url: "https://agentpier.tail1.ts.net",
            via: "tailscale",
            command:
              "curl -fsSL https://agentpier.tail1.ts.net/bridge/install.sh | sh -s -- --pair ABCD2345",
          },
          {
            url: "http://192.168.1.20:4380",
            via: "network",
            command:
              "curl -fsSL http://192.168.1.20:4380/bridge/install.sh | sh -s -- --pair ABCD2345 --accept-plain-http",
          },
          {
            url: "http://127.0.0.1:4380",
            via: "local",
            command:
              "curl -fsSL http://127.0.0.1:4380/bridge/install.sh | sh -s -- --pair ABCD2345",
          },
        ],
      };
      const { id, expiresAt } = state.pairing;
      state.bridges = {
        ...state.bridges,
        codes: [{ id, expiresAt, claimedBy: null }],
      };
      return route.fulfill({ status: 201, json: state.pairing });
    }
    const phones = /^\/bridges\/([^/]+)\/phones$/.exec(target);
    if (phones) {
      const added = phoneDevice({ name: body.name });
      state.view = { ...state.view, devices: [...state.view.devices, added] };
      state.bridges = {
        ...state.bridges,
        bridges: state.bridges.bridges.map((entry) => ({
          ...entry,
          found: entry.found.map((phone) =>
            phone.identity === body.identity ? { ...phone, deviceId: added.id } : phone,
          ),
        })),
      };
      return route.fulfill({ status: 201, json: added });
    }
    const apps = /^\/bridges\/([^/]+)\/simulator-apps$/.exec(target);
    if (apps) {
      if (state.appsRefusal)
        return route.fulfill({
          status: 409,
          json: { code: state.appsRefusal, error: state.appsRefusal },
        });
      state.bridges = {
        ...state.bridges,
        bridges: state.bridges.bridges.map((entry) =>
          entry.id === apps[1]
            ? {
                ...entry,
                capabilities: {
                  ...entry.capabilities,
                  "ios-simulator": {
                    ...entry.capabilities["ios-simulator"],
                    apps: body.allowed,
                  },
                },
              }
            : entry,
        ),
      };
      return route.fulfill({ json: { apps: body.allowed } });
    }
    if (/^\/bridges\/[^/]+\/ios\/prepare$/.test(target) && body?.target === "iphone") {
      // No ready iPhone by cable: the Mac builds nothing and says its state.
      const wda = state.bridges.bridges[0].capabilities["ios-device"].wda;
      return route.fulfill({ status: 202, json: { wda } });
    }
    if (/^\/bridges\/[^/]+\/ios\/prepare$/.test(target)) {
      const wda = { version: "16.15.3", state: "downloading", problem: null };
      state.bridges = {
        ...state.bridges,
        bridges: state.bridges.bridges.map((entry) => ({
          ...entry,
          capabilities: {
            ...entry.capabilities,
            "ios-simulator": { ...entry.capabilities["ios-simulator"], wda },
          },
        })),
      };
      return route.fulfill({ status: 202, json: { wda } });
    }
    if (/^\/bridges\/[^/]+\/update$/.test(target)) {
      if (state.updateRefusal)
        return route.fulfill({
          status: 409,
          json: { code: state.updateRefusal, error: state.updateRefusal },
        });
      state.bridges = {
        ...state.bridges,
        bridges: state.bridges.bridges.map((entry) => ({
          ...entry,
          update: { ...entry.update, state: "updating" },
        })),
      };
      return route.fulfill({ status: 202, json: state.bridges.bridges[0] });
    }
    if (/^\/bridges\/[^/]+$/.test(target) && method === "PATCH") {
      state.bridges = {
        ...state.bridges,
        bridges: state.bridges.bridges.map((entry) => ({ ...entry, name: body.name })),
      };
      return route.fulfill({ json: state.bridges.bridges[0] });
    }
    if (/^\/bridges\/[^/]+$/.test(target) && method === "DELETE") {
      state.bridges = { ...state.bridges, bridges: [] };
      state.view = {
        ...state.view,
        devices: state.view.devices.filter((entry) => entry.kind !== "phone"),
      };
      return route.fulfill({ status: 204, body: "" });
    }
    if (method === "DELETE") {
      const id = target.slice(1);
      state.view = {
        ...state.view,
        devices: state.view.devices.filter((entry) => entry.id !== id),
      };
      return route.fulfill({ status: 204, body: "" });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return state;
}
const open = (page) => page.goto(baseURL + "/devices");
const group = (page, name) => page.getByRole("region", { name, exact: true });
const row = (scope, name) => scope.getByRole("group", { name, exact: true });

test("the Computers group lists each computer's state, adb and update state", async ({
  page,
}) => {
  await setup(page, {
    bridges: [
      bridge({ found: [found()] }),
      bridge({
        id: "b-0000000000b2",
        name: "Build box",
        online: false,
        os: "linux",
        arch: "x64",
        capabilities: { android: { adb: null, problem: "ADB_TERMS_NOT_ACCEPTED" } },
        autoUpdate: false,
        update: {
          state: "manual",
          hash: "a",
          target: "b",
          failedHash: null,
          problem: null,
        },
      }),
      bridge({
        id: "b-0000000000c3",
        name: "Old laptop",
        protocol: { major: 0, supported: false, outdated: true },
        update: null,
      }),
      bridge({
        id: "b-0000000000d4",
        name: "Lab Mac",
        autoUpdate: false,
        capabilities: { android: { adb: null, problem: "LOCAL_NETWORK_BLOCKED" } },
        update: {
          state: "manual",
          hash: "a",
          target: "b",
          failedHash: null,
          problem: null,
        },
      }),
    ],
  });
  await open(page);
  const computers = group(page, "Computers");
  await expect(computers).toBeVisible();
  const studio = row(computers, "Studio Mac");
  await expect(studio.locator(".list-row-status").first()).toHaveText("Connected");
  await expect(studio).toContainText("macOS (arm64)");
  await expect(studio).toContainText("Bridge up to date");
  await expect(studio.getByRole("button", { name: "Update Studio Mac now" })).toHaveCount(
    0,
  );
  const build = row(computers, "Build box");
  await expect(build.locator(".list-row-status").first()).toHaveText("Offline");
  await expect(build).toContainText("Linux (x64) · Node.js 24.22.1 · Last seen");
  await expect(build.getByRole("alert")).toContainText("--accept-android-terms");
  await expect(build).toContainText("Automatic updates are off");
  // Offline: nothing to update now.
  await expect(build.getByRole("button", { name: "Update Build box now" })).toHaveCount(
    0,
  );
  await expect(build).toContainText("The phones show once the computer is connected.");
  const old = row(computers, "Old laptop");
  await expect(old.locator(".list-row-status").first()).toHaveText("Needs update");
  await expect(old.getByRole("alert")).toContainText("old version of the device bridge");
  // macOS's Local Network permission says where to allow it.
  const lab = row(computers, "Lab Mac");
  await expect(lab.getByRole("alert")).toContainText(
    "System Settings › Privacy & Security › Local Network",
  );
  await expect(lab.getByRole("button", { name: "Update Lab Mac now" })).toBeVisible();
  await shoot(page, "computers");
});

test("Update now asks nothing, and a failed version is retried behind a confirmation", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [
      bridge({
        autoUpdate: false,
        update: {
          state: "manual",
          hash: "a",
          target: "b",
          failedHash: null,
          problem: null,
        },
      }),
    ],
  });
  await open(page);
  const studio = row(group(page, "Computers"), "Studio Mac");
  await studio.getByRole("button", { name: "Update Studio Mac now" }).click();
  await expect(studio).toContainText("Updating the bridge …");
  expect(state.requests).toEqual([
    { method: "POST", path: `/bridges/${bridgeId}/update`, body: {} },
  ]);
  state.requests.length = 0;
  state.bridges = {
    ...state.bridges,
    bridges: [
      bridge({
        update: {
          state: "failed",
          hash: "a",
          target: "b",
          failedHash: "b",
          problem: null,
        },
      }),
    ],
  };
  await page.reload();
  await expect(studio).toContainText("failed on this computer and was rolled back");
  await studio
    .getByRole("button", { name: "Try the update on Studio Mac again …" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Try the update on “Studio Mac” again?",
  });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Try again now" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.requests).toEqual([
    { method: "POST", path: `/bridges/${bridgeId}/update`, body: { force: true } },
  ]);
});

test("Unpair asks and names the phones that will be forgotten; Rename keeps the phones", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [bridge({ found: [found({ deviceId: "d-0000000000p1" })] })],
    devices: [phoneDevice({ name: "Ann's Pixel" })],
  });
  await open(page);
  const studio = row(group(page, "Computers"), "Studio Mac");
  await expect(studio).toContainText("Added as Ann's Pixel");
  await studio.getByRole("button", { name: "Rename Studio Mac …" }).click();
  const rename = page.getByRole("dialog", { name: "Rename computer" });
  await rename.getByLabel("Name").fill("Desk Mac");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(rename).toHaveCount(0);
  const desk = row(group(page, "Computers"), "Desk Mac");
  await expect(desk).toBeVisible();
  // The phone's place follows the computer's name.
  await expect(row(group(page, "Devices"), "Ann's Pixel")).toContainText(
    "Phone on Desk Mac",
  );
  await desk.getByRole("button", { name: "Unpair Desk Mac …" }).click();
  const dialog = page.getByRole("dialog", { name: "Unpair “Desk Mac”?" });
  await expect(dialog).toContainText(
    "These phones are forgotten as devices, and agents and sessions lose them: Ann's Pixel.",
  );
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await shoot(page, "unpair", dialog);
  await dialog.getByRole("button", { name: "Unpair" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(group(page, "Computers")).toContainText("No computer is paired yet.");
  expect(state.requests.map(({ method, path: where }) => `${method} ${where}`)).toEqual([
    `PATCH /bridges/${bridgeId}`,
    `DELETE /bridges/${bridgeId}`,
  ]);
});

test("a found phone has an Add button and an unauthorized one explains the prompt", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [
      bridge({
        found: [
          found(),
          found({
            identity: "serial:R58M",
            state: "unauthorized",
            model: "",
            manufacturer: "",
          }),
          found({
            identity: "AMB1",
            state: "ambiguous",
            model: "Galaxy A54",
            manufacturer: "samsung",
          }),
        ],
      }),
    ],
  });
  await open(page);
  const phones = page.getByRole("group", { name: "Phones on Studio Mac" });
  const pixel = row(phones, "Google Pixel 9 Pro XL");
  await expect(pixel).toContainText("Android 16 · USB");
  const unauthorized = row(phones, "serial:R58M");
  await expect(unauthorized).toContainText(
    "Allow USB debugging on the phone: unlock it and confirm the prompt for this computer.",
  );
  await expect(unauthorized.getByRole("button")).toHaveCount(0);
  await expect(row(phones, "samsung Galaxy A54")).toContainText("same serial number");
  await expect(row(phones, "samsung Galaxy A54").getByRole("button")).toHaveCount(0);
  await shoot(page, "found-phones");
  // Add phone shows the warning and names the phone by its model.
  await pixel.getByRole("button", { name: "Add Google Pixel 9 Pro XL …" }).click();
  const dialog = page.getByRole("dialog", { name: "Add phone “Google Pixel 9 Pro XL”?" });
  await expect(dialog).toContainText(
    "Agents and sessions you give this phone to reach everything on it: all apps, all files and a shell.",
  );
  await expect(dialog.getByLabel("Name")).toHaveValue("Pixel 9 Pro XL");
  await shoot(page, "add-phone", dialog);
  await dialog.getByRole("button", { name: "Offer to agents and sessions" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.requests).toEqual([
    {
      method: "POST",
      path: `/bridges/${bridgeId}/phones`,
      body: { identity: "4A1B2C", name: "Pixel 9 Pro XL" },
    },
  ]);
  await expect(pixel).toContainText("Added as Pixel 9 Pro XL");
  await expect(pixel.getByRole("button")).toHaveCount(0);
  await expect(row(group(page, "Devices"), "Pixel 9 Pro XL")).toBeVisible();
});

test("a phone shows offline with its computer and has no start, stop or reset", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [bridge({ online: false })],
    devices: [
      phoneDevice({
        state: "stopped",
        presence: { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
      }),
    ],
    agents: [{ id: "home", name: "Home", create: false, devices: [] }],
  });
  await open(page);
  const phone = row(group(page, "Devices"), "Pixel 9 Pro XL");
  await expect(phone.locator(".list-row-status").first()).toHaveText("Not connected");
  await expect(phone).toContainText("Phone on Studio Mac");
  await expect(phone).toContainText(
    "The computer is not connected to AgentPier right now.",
  );
  for (const name of ["Start", "Stop", "Reset", "Delete"])
    await expect(phone.getByRole("button", { name: new RegExp(`^${name}`) })).toHaveCount(
      0,
    );
  await expect(
    phone.getByRole("link", { name: "Open the live view of Pixel 9 Pro XL" }),
  ).toBeVisible();
  // Use only: no "may reset and delete" for an agent.
  await expect(phone).toContainText("it is never reset or deleted here");
  await expect(phone.getByRole("switch")).toHaveCount(0);
  await shoot(page, "phone-row");
  // Removing it asks first and forgets it.
  await phone.getByRole("button", { name: "Remove Pixel 9 Pro XL …" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove phone “Pixel 9 Pro XL”?" });
  await expect(dialog).toContainText("Nothing on the phone itself changes.");
  await dialog.getByRole("button", { name: "Remove now" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.requests).toEqual([
    { method: "DELETE", path: "/d-0000000000p1", body: null },
  ]);
});

test("without the emulator components the Computers group and its phones still show", async ({
  page,
}) => {
  await setup(page, {
    shown: notInstalledView({ devices: [phoneDevice()] }),
    bridges: [bridge({ found: [found({ deviceId: "d-0000000000p1" })] })],
  });
  await page.route(/\/api\/devices\/installation$/, (route) =>
    route.fulfill({ json: { ...installed(), state: "absent", installed: null } }),
  );
  await open(page);
  await expect(group(page, "Computers")).toBeVisible();
  await expect(row(group(page, "Devices"), "Pixel 9 Pro XL")).toContainText("Connected");
  // The limits count emulators only.
  await expect(group(page, "Limits")).toHaveCount(0);
});

test("the pairing dialog offers each address, warns on the LAN and carries Google's terms", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page);
  await open(page);
  await expect(group(page, "Computers")).toContainText("No computer is paired yet.");
  await page.getByRole("button", { name: "+ Pair a computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair a computer" });
  const command = dialog.locator("pre").first();
  await expect(command).toHaveText(
    "curl -fsSL https://agentpier.tail1.ts.net/bridge/install.sh | sh -s -- --pair ABCD2345",
  );
  await expect(dialog.getByRole("radio", { name: "Tailscale" })).toBeChecked();
  await expect(dialog).not.toContainText("travels unencrypted");
  await expect(dialog.getByRole("timer")).toContainText(
    /The code is valid for (10:00|9:5\d)/,
  );
  await expect(dialog.getByRole("status").filter({ hasText: "Waiting" })).toHaveText(
    "Waiting for the computer …",
  );
  // A LAN address is plain HTTP: said, and the server's command carries the consent.
  await dialog.getByRole("radio", { name: "LAN (plain HTTP)" }).check();
  await expect(dialog).toContainText(
    "the bridge's token travels unencrypted on your local network",
  );
  await expect(command).toHaveText(/--pair ABCD2345 --accept-plain-http$/);
  // Google's terms: the bridge downloads adb only once they are accepted here.
  await expect(dialog).toContainText("Without this, the bridge uses an adb 37.0.3");
  await dialog.getByRole("checkbox", { name: /I accept Google's terms/ }).check();
  await expect(command).toHaveText(/--accept-plain-http --accept-android-terms$/);
  await expect(
    dialog.getByRole("link", {
      name: "Android Software Development Kit License Agreement",
    }),
  ).toHaveAttribute("href", "https://developer.android.com/studio/terms");
  await shoot(page, "pairing", dialog);
  // The computer claims the code and connects: the dialog follows the topic.
  state.bridges = {
    ...state.bridges,
    codes: [{ ...state.bridges.codes[0], claimedBy: bridgeId }],
    bridges: [bridge({ online: false, lastSeenAt: null })],
  };
  await liveStub.reread("devices.bridges");
  await expect(
    dialog.getByText("Paired: Studio Mac. Waiting for it to connect …"),
  ).toBeVisible();
  state.bridges = { ...state.bridges, bridges: [bridge()] };
  await liveStub.reread("devices.bridges");
  await expect(
    dialog.getByText("Connected: Studio Mac. Its phones show under Computers."),
  ).toBeVisible();
  await expect(dialog.locator("pre")).toHaveCount(0);
  await shoot(page, "paired", dialog);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(row(group(page, "Computers"), "Studio Mac")).toBeVisible();
  expect(state.requests).toEqual([
    { method: "POST", path: "/bridges/pairing", body: {} },
  ]);
});

test("a code the topic no longer lists has expired and a new one can be made", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page);
  await open(page);
  await page.getByRole("button", { name: "+ Pair a computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair a computer" });
  await expect(dialog.locator("pre").first()).toBeVisible();
  // Another code is open; this one is gone (the stub pushes only a changed value).
  state.bridges = {
    ...state.bridges,
    codes: [{ id: "p-0000000b", expiresAt: Date.now() + 600_000, claimedBy: null }],
  };
  await liveStub.reread("devices.bridges");
  await expect(dialog.getByText("This code expired. Make a new one.")).toBeVisible();
  await dialog.getByRole("button", { name: "Make a new code" }).click();
  await expect(dialog.locator("pre").first()).toBeVisible();
  expect(
    state.requests.filter((entry) => entry.path === "/bridges/pairing"),
  ).toHaveLength(2);
});

test("⌘K Pair a computer and Add phone open their dialogs", async ({ page }) => {
  await setup(page, { bridges: [bridge({ found: [found()] })] });
  // The search also reads the owner's lists while it is open; none are needed here.
  await page.route(
    /\/api\/(pipelines|pipeline-profiles|projects|views|connections)\b/,
    (route) => route.fulfill({ status: 404, json: { error: "Not in this fixture" } }),
  );
  for (const [query, option, name, close] of [
    ["pair a computer", /Pair a computer/, "Pair a computer", "Done"],
    ["Telefon hinzufügen", /Add phone/, "Add phone “Google Pixel 9 Pro XL”?", "Cancel"],
  ]) {
    await page.goto(baseURL + "/settings");
    await page
      .getByRole("button", { name: /^Search/ })
      .first()
      .click();
    const search = page.getByRole("dialog", { name: "Search" });
    await search.getByRole("combobox").fill(query);
    await search.getByRole("option", { name: option }).first().click();
    await expect(page).toHaveURL(/\/devices$/);
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: close, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("reopening the pairing dialog while its code is on the way takes the newest code only", async ({
  page,
}) => {
  const state = await setup(page);
  let release;
  state.gates = [new Promise((resolve) => (release = resolve))];
  await open(page);
  await page.getByRole("button", { name: "+ Pair a computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair a computer" });
  await expect(dialog.getByText("Making a pairing code …")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "+ Pair a computer" }).click();
  await expect(dialog.locator("pre").first()).toContainText("--pair ABCD2345");
  // The first, late answer changes nothing and shows no error.
  release();
  await expect.poll(() => state.requests.length).toBe(2);
  await page.waitForTimeout(300);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.locator("pre").first()).toContainText("--pair ABCD2345");
});

test("a skewed browser clock still shows a valid code, and a claim is followed after the code is pruned", async ({
  page,
  liveStub,
}) => {
  // The server's clock is an hour behind the browser's.
  const state = await setup(page);
  state.skew = -3_600_000;
  await open(page);
  await page.getByRole("button", { name: "+ Pair a computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair a computer" });
  await expect(dialog.locator("pre").first()).toBeVisible();
  await expect(dialog.getByRole("timer")).toContainText(/valid for (10:00|9:5\d)/);
  state.bridges = {
    ...state.bridges,
    codes: [{ ...state.bridges.codes[0], claimedBy: bridgeId }],
    bridges: [bridge()],
  };
  await liveStub.reread("devices.bridges");
  await expect(dialog.getByText(/^Connected: Studio Mac/)).toBeVisible();
  // Ten minutes after the claim the topic drops the code: still connected.
  state.bridges = { ...state.bridges, codes: [] };
  await liveStub.reread("devices.bridges");
  await page.waitForTimeout(300);
  await expect(dialog.getByText(/^Connected: Studio Mac/)).toBeVisible();
  await expect(dialog.getByText("This code expired. Make a new one.")).toHaveCount(0);
});

test("⌘K Add phone with no phone to add brings the Computers group into view and says so", async ({
  page,
}) => {
  await setup(page, {
    bridges: [bridge({ found: [found({ state: "unauthorized" })] })],
  });
  await page.route(
    /\/api\/(pipelines|pipeline-profiles|projects|views|connections)\b/,
    (route) => route.fulfill({ status: 404, json: { error: "Not in this fixture" } }),
  );
  await page.goto(baseURL + "/settings");
  await page
    .getByRole("button", { name: /^Search/ })
    .first()
    .click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("combobox").fill("add phone");
  await search
    .getByRole("option", { name: /Add phone/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/devices$/);
  const computers = group(page, "Computers");
  await expect(computers.getByRole("status")).toHaveText(
    "No phone can be added right now. Plug one in with USB debugging on and confirm its prompt, or pair a computer first.",
  );
  await expect(computers).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a refused Update now is said in its computer's row, and the command is a named region", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [
      bridge({
        autoUpdate: false,
        update: {
          state: "manual",
          hash: "a",
          target: "b",
          failedHash: null,
          problem: null,
        },
      }),
      bridge({ id: "b-0000000000b2", name: "Build box" }),
    ],
  });
  state.updateRefusal = "DEVICE_BRIDGE_OFFLINE";
  await open(page);
  const computers = group(page, "Computers");
  const studio = row(computers, "Studio Mac");
  await studio.getByRole("button", { name: "Update Studio Mac now" }).click();
  await expect(studio.getByRole("alert")).toHaveText(
    "The computer is not connected to AgentPier right now.",
  );
  await expect(row(computers, "Build box").getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "+ Pair a computer" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair a computer" });
  await expect(dialog.getByRole("region", { name: "Pairing command" })).toContainText(
    "--pair ABCD2345",
  );
});

test("a Node.js the computer could not install is said, and is tried again behind the confirmation", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [
      bridge({
        node: "26.10.0",
        update: {
          state: "failed",
          hash: "a",
          target: "a",
          failedHash: null,
          problem: null,
          node: "26.10.0",
          nodeTarget: "26.12.1",
          failedNode: null,
          nodeRefused: { version: "26.12.1", code: "DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD" },
        },
      }),
    ],
  });
  await open(page);
  const studio = row(group(page, "Computers"), "Studio Mac");
  await expect(studio).toContainText("macOS (arm64) · Node.js 26.10.0");
  await expect(studio).toContainText(
    "Node.js 26.12.1 could not be installed on this computer. The computer could not download Node.js from nodejs.org.",
  );
  await studio
    .getByRole("button", { name: "Try the update on Studio Mac again …" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Try the update on “Studio Mac” again?",
  });
  await expect(dialog).toContainText("or its Node.js could not be installed");
  await dialog.getByRole("button", { name: "Try again now" }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.requests).toEqual([
    { method: "POST", path: `/bridges/${bridgeId}/update`, body: { force: true } },
  ]);
});

// A Mac's iOS capability (bridge-hello.js) and the devices of its simulators.
const ios = (patch = {}) => ({
  xcode: { version: "26.6", build: "17F113" },
  runtimes: [
    {
      id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      name: "iOS 26.5",
      version: "26.5",
    },
  ],
  deviceTypes: [
    {
      id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      name: "iPhone 17",
      family: "iPhone",
    },
  ],
  wda: { version: "16.15.3", state: "ready", problem: null },
  apps: true,
  problem: null,
  ...patch,
});
const mac = (capability, patch = {}) =>
  bridge({
    capabilities: { android: { adb: null, problem: null }, "ios-simulator": capability },
    simulators: [],
    ...patch,
  });
const simulatorDevice = (patch = {}) =>
  device({
    id: "d-00000000000s1",
    name: "Test iPhone",
    source: "simulator",
    kind: "simulator",
    platform: "ios",
    owned: false,
    image: null,
    diskBytes: null,
    state: "stopped",
    place: { kind: "bridge", id: bridgeId, name: "Studio Mac" },
    presence: { online: true, reason: null },
    ...patch,
  });

test("a Mac without Xcode says what to install, and a failed WebDriverAgent download is tried again", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [
      mac(
        ios({
          wda: { version: "16.15.3", state: "failed", problem: "WDA_DOWNLOAD_FAILED" },
        }),
      ),
      mac(ios({ problem: "XCODE_MISSING", xcode: null, runtimes: [], deviceTypes: [] }), {
        id: "b-0000000000a2",
        name: "Old Mac",
      }),
    ],
  });
  await open(page);
  const computers = group(page, "Computers");
  const old = row(computers, "Old Mac");
  await expect(old.getByText("iOS Simulators: not available")).toBeVisible();
  await expect(old.getByRole("alert")).toContainText(
    "Install Xcode from the App Store. The Command Line Tools are not enough.",
  );
  await expect(old.getByRole("button", { name: /New simulator/ })).toHaveCount(0);
  const studio = row(computers, "Studio Mac");
  await expect(studio.getByText(/could not be downloaded from GitHub/)).toBeVisible();
  // A Mac whose Xcode has a problem still takes the Simulator apps switch.
  await expect(
    old.getByRole("switch", { name: "Simulator apps on Old Mac" }),
  ).toBeEnabled();
  await studio
    .getByRole("button", { name: "Download WebDriverAgent on Studio Mac again" })
    .click();
  await expect(
    studio.getByText("Downloading WebDriverAgent from GitHub …"),
  ).toBeVisible();
  expect(state.requests).toContainEqual({
    method: "POST",
    path: `/bridges/${bridgeId}/ios/prepare`,
    body: { retry: true },
  });
  await shoot(page, "ios-problems", computers);
});

test("an owned simulator offers reset and delete, a found one only Remove, and its grant no reset switch", async ({
  page,
}) => {
  await setup(page, {
    bridges: [mac(ios())],
    devices: [
      simulatorDevice(),
      simulatorDevice({ id: "d-00000000000s2", name: "Made iPhone", owned: true }),
    ],
    agents: [
      {
        id: "a1",
        name: "Tester",
        create: false,
        devices: [
          { deviceId: "d-00000000000s1", manage: false },
          { deviceId: "d-00000000000s2", manage: false },
        ],
      },
    ],
  });
  await open(page);
  const list = group(page, "Devices");
  const foundRow = row(list, "Test iPhone");
  await expect(foundRow.getByText("Found on the Mac, for use only")).toBeVisible();
  await expect(
    foundRow.getByRole("button", { name: "Remove Test iPhone …" }),
  ).toBeVisible();
  await expect(foundRow.getByRole("button", { name: /^(Reset|Delete) / })).toHaveCount(0);
  await expect(
    foundRow.getByText(/AgentPier did not create this simulator/),
  ).toBeVisible();
  // Its grant is for use only; the owned one's has the switch.
  await expect(
    foundRow.getByRole("switch", { name: /may reset and delete/ }),
  ).toHaveCount(0);
  const made = row(list, "Made iPhone");
  await expect(made.getByRole("button", { name: "Reset Made iPhone …" })).toBeVisible();
  await expect(
    made.getByRole("switch", { name: "Tester may reset and delete" }),
  ).toBeVisible();
  await made.getByRole("button", { name: "Delete Made iPhone …" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete simulator “Made iPhone”?" });
  await expect(dialog.getByText(/deleted on its Mac/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("⌘K New simulator and Add simulator open their dialogs", async ({ page }) => {
  await setup(page, {
    bridges: [
      mac(ios(), {
        simulators: [
          {
            udid: "5A1E0000-0000-4000-8000-0000000000B7",
            name: "iPhone 17",
            state: "shutdown",
            available: true,
            runtime: {
              id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
              name: "iOS 26.5",
            },
            deviceType: {
              id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
              name: "iPhone 17",
            },
            created: false,
            deviceId: null,
          },
        ],
      }),
    ],
  });
  await page.route(
    /\/api\/(pipelines|pipeline-profiles|projects|views|connections)\b/,
    (route) => route.fulfill({ status: 404, json: { error: "Not in this fixture" } }),
  );
  for (const [query, option, name] of [
    ["new simulator", /New simulator/, "New simulator"],
    ["Simulator hinzufügen", /Add simulator/, "Add simulator “iPhone 17”?"],
  ]) {
    await page.goto(baseURL + "/settings");
    await page
      .getByRole("button", { name: /^Search/ })
      .first()
      .click();
    const search = page.getByRole("dialog", { name: "Search" });
    await search.getByRole("combobox").fill(query);
    await search.getByRole("option", { name: option }).first().click();
    await expect(page).toHaveURL(/\/devices$/);
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("the Simulator apps switch turns apps off and on for its Mac, is disabled while the Mac is offline, and ⌘K brings it into view", async ({
  page,
}) => {
  const state = await setup(page, {
    bridges: [
      mac(ios()),
      mac(ios({ apps: false }), {
        id: "b-0000000000a2",
        name: "Old Mac",
        online: false,
      }),
    ],
  });
  await page.route(
    /\/api\/(pipelines|pipeline-profiles|projects|views|connections)\b/,
    (route) => route.fulfill({ status: 404, json: { error: "Not in this fixture" } }),
  );
  await open(page);
  const computers = group(page, "Computers");
  const studio = row(computers, "Studio Mac");
  const toggle = studio.getByRole("switch", { name: "Simulator apps on Studio Mac" });
  await expect(toggle).toBeChecked();
  await expect(studio.getByText(/runs as your user on that Mac/)).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(state.requests).toContainEqual({
    method: "PUT",
    path: `/bridges/${bridgeId}/simulator-apps`,
    body: { allowed: false },
  });
  await toggle.click();
  await expect(toggle).toBeChecked();
  expect(state.requests).toContainEqual({
    method: "PUT",
    path: `/bridges/${bridgeId}/simulator-apps`,
    body: { allowed: true },
  });
  // Offline: the last known state, not switchable.
  const away = row(computers, "Old Mac").getByRole("switch", {
    name: "Simulator apps on Old Mac",
  });
  await expect(away).not.toBeChecked();
  await expect(away).toBeDisabled();
  // A refusal is said in the row, and the switch keeps the Mac's state.
  state.appsRefusal = "DEVICE_BRIDGE_OFFLINE";
  await toggle.click();
  await expect(studio.getByRole("alert")).toBeVisible();
  await expect(toggle).toBeChecked();
  await shoot(page, "simulator-apps", computers);

  await page.goto(baseURL + "/settings");
  await page
    .getByRole("button", { name: /^Search/ })
    .first()
    .click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("combobox").fill("Block simulator apps");
  await search
    .getByRole("option", { name: /Simulator apps/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/devices$/);
  await expect(
    page.getByRole("switch", { name: "Simulator apps on Studio Mac" }),
  ).toBeFocused();
});

// A Mac's `ios-device` capability (bridge-hello.js) and an iPhone it found.
const iphoneMac = (ios = {}, iphones = []) =>
  bridge({
    capabilities: {
      android: { adb: { version: "37.0.3", origin: "bundled" }, problem: null },
      "ios-device": {
        xcode: { version: "26.6", build: "17F113" },
        devicectl: "518.33",
        teams: [{ id: "ABCDE12345", name: "Test Person" }],
        team: { id: "ABCDE12345", name: "Test Person" },
        wda: { version: "16.15.3", state: "absent", problem: null },
        problem: null,
        ...ios,
      },
    },
    iphones,
  });
async function searchFor(page, query, option) {
  await page.route(
    /\/api\/(pipelines|pipeline-profiles|projects|views|connections)\b/,
    (route) => route.fulfill({ status: 404, json: { error: "Not in this fixture" } }),
  );
  await page.goto(baseURL + "/settings");
  await page
    .getByRole("button", { name: /^Search/ })
    .first()
    .click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("combobox").fill(query);
  await search.getByRole("option", { name: option }).first().click();
  await expect(page).toHaveURL(/\/devices$/);
}

test("⌘K Apple team with no Mac that offers a team brings the Computers group into view and says so", async ({
  page,
}) => {
  await setup(page, { bridges: [bridge()] });
  await searchFor(page, "apple team", /Apple team/);
  const computers = group(page, "Computers");
  await expect(computers.getByRole("status")).toHaveText(/No Mac offers an Apple team/);
  await expect(computers).toBeFocused();
});

test("⌘K Developer Mode points at a Mac's found iPhones", async ({ page }) => {
  await setup(page, {
    bridges: [
      iphoneMac({}, [
        {
          udid: "00008110-0000000000000001",
          name: "Test iPhone",
          model: "iPhone 17 Pro Max",
          os: "27.2.1",
          transport: "usb",
          state: "developer-mode-off",
          deviceId: null,
        },
      ]),
    ],
  });
  await searchFor(page, "developer mode", /Found iPhones/);
  const foundIphones = page.getByRole("group", { name: "iPhones on Studio Mac" });
  await expect(foundIphones).toBeFocused();
  await expect(
    foundIphones.getByText(/Privacy & Security › Developer Mode/),
  ).toBeVisible();
});

test("Try again for the iPhones' UI driver says why nothing happened without a ready iPhone", async ({
  page,
}) => {
  await setup(page, {
    bridges: [
      iphoneMac({
        wda: { version: "16.15.3", state: "failed", problem: "WDA_BUILD_FAILED" },
      }),
    ],
  });
  await open(page);
  const row = page.getByRole("group", { name: "Studio Mac", exact: true });
  await row
    .getByRole("button", { name: "Build WebDriverAgent for iPhones on Studio Mac again" })
    .click();
  await expect(
    row.getByRole("alert").filter({ hasText: /Nothing was built/ }),
  ).toBeVisible();
});
