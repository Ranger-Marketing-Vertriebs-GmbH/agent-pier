// Overridable parts end to end: mods that replace and wrap the chat composer, against a
// real AgentPier (no API mocks for mods). Five fixture mods are submitted to a
// disposable server of their own (tests/helpers/mods-web-server.mjs), approved and
// switched on and off through the owner's HTTP API, as the Mods page does. The test
// server runs no coding CLI, so the session and its chat are a stand-in from mocked
// state (as in mods-web.spec.js); the composer, the mods and their web code are real.
// A message "arrives" when the app posts it to the session's input route.
// The session runs on mocked state, so the live channel is the live stub (rest mode):
// after a server-side change the spec has it re-read the `mods` topic (`reread`), as the
// real push would. The real push for enable and disable is proven in mods-web.spec.js.
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { request as apiRequest } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { test, expect } from "../helpers/browser-test.js";
import { liveStubOf, stubContext } from "../helpers/live-stub.js";
import { mockChatStream } from "../helpers/chat-stream-fixture.js";

const root = new URL("../../", import.meta.url).pathname;
const port = Number(process.env.AGENTPIER_TEST_PORT || 4389) + 14;
const origin = `http://127.0.0.1:${port}`;
const IDS = [
  "web-part-crash",
  "web-part-old",
  "web-part-replace",
  "web-part-replace-b",
  "web-part-throw",
  "web-part-wrap",
];

test.describe.configure({ mode: "serial" });
test.use({ live: "real" });

let server;
let scratch;
let drafts;
let owner;
let storageState;

async function assertPortFree() {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error) =>
      reject(
        new Error(
          `Port ${port} for the mods parts test server is in use (${error.code}). ` +
            "Stop what listens there or choose another AGENTPIER_TEST_PORT.",
        ),
      ),
    );
    probe.listen(port, "127.0.0.1", () => probe.close(resolve));
  });
}

let serverOutput = "";
async function startServer() {
  await assertPortFree();
  const child = spawn(process.execPath, ["tests/helpers/mods-web-server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      AGENTPIER_TEST_PORT: String(port),
      AGENTPIER_TEST_MOD_DRAFTS: drafts,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`The mods parts test server did not start:\n${serverOutput}`));
    }, 20000);
    const read = (chunk) => {
      serverOutput += chunk;
      if (serverOutput.includes("Mods web test server:")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}):\n${serverOutput}`));
    });
  });
  return child;
}

const mods = async () => (await (await owner.get("/api/mods")).json()).mods;
const modOf = async (id) => (await mods()).find((mod) => mod.id === id);
const logLines = async (id) =>
  (await (await owner.get(`/api/mods/${id}/logs`)).json()).lines.map((line) =>
    typeof line === "string" ? line : `${line.source}: ${line.text}`,
  );
const post = async (url, data) => {
  const response = await owner.post(url, { data });
  expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
  return response.json();
};
const setEnabled = (id, on) => post(`/api/mods/${id}/${on ? "enable" : "disable"}`);
// Exactly these mods are on.
async function only(...on) {
  for (const id of IDS) await setEnabled(id, on.includes(id));
}

test.beforeAll(async () => {
  test.setTimeout(60000);
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-mods-parts-spec-"));
  drafts = path.join(scratch, "drafts");
  const client = path.join(root, "server/features/mods/client/agentpier-mod.mjs");
  for (const id of IDS) {
    await fs.cp(path.join(root, "tests/fixtures/mods", id), path.join(drafts, id), {
      recursive: true,
    });
    await fs.copyFile(client, path.join(drafts, id, "agentpier-mod.mjs"));
  }
  server = await startServer();
  owner = await apiRequest.newContext({
    baseURL: origin,
    extraHTTPHeaders: { Origin: origin },
  });
  const setup = await owner.post("/auth/setup", {
    data: { username: "mods-parts-owner", password: randomBytes(24).toString("hex") },
  });
  expect(setup.status()).toBe(201);
  storageState = path.join(scratch, "owner.json");
  await owner.storageState({ path: storageState });
  for (const id of IDS) {
    const mod = await modOf(id);
    expect(mod.pending, id).toBeTruthy();
    await post(`/api/mods/${id}/approve`, { revision: mod.pending.revision });
  }
});

test.afterAll(async () => {
  await owner?.dispose();
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await exited;
  }
  if (scratch) await fs.rm(scratch, { recursive: true, force: true });
});

// A tab of the disposable server's owner, in English, on the chat of a stand-in
// session. `inputs` collects what the app posts to the session's input route.
async function chatPage(browser, { query = "" } = {}) {
  const context = await browser.newContext({
    baseURL: origin,
    storageState,
    locale: "en-GB",
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: "block",
  });
  await context.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  await stubContext(context, { mode: "rest" });
  const page = await context.newPage();
  const session = {
    id: "parts-session",
    accountId: "fixture",
    tool: "claude",
    cwd: "/fixture",
    status: "running",
    name: "Parts session",
  };
  const chat = { availability: "ready", messages: [], tasks: [] };
  const inputs = [];
  await mockChatStream(page, () => chat);
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/state")
      return route.fulfill({
        json: {
          sessions: [session],
          accounts: [],
          tools: [{ id: "claude", name: "claude", installed: true }],
          home: "/fixture",
        },
      });
    if (pathname === `/api/sessions/${session.id}/input`) {
      const body = route.request().postDataJSON();
      inputs.push(body);
      return route.fulfill({
        json: { deliveryId: body.deliveryId, status: "handed-off" },
      });
    }
    if (pathname.startsWith(`/api/sessions/${session.id}`))
      return route.fulfill({ json: pathname.endsWith("/chat") ? chat : {} });
    return route.fallback();
  });
  await page.goto(`/sessions/${session.id}/chat${query}`);
  return { context, page, inputs };
}

// The server changed a mod: the live stub reads the mods topic now, as the server would push it.
const modsChanged = (page) => liveStubOf(page).reread("mods");

// The original composer's field and the host's own Send button.
const original = (page) => page.getByRole("textbox", { name: "Message", exact: true });
const hostSend = (page) =>
  page.locator(".chat-composer").getByRole("button", { name: "Send", exact: true });
const field = (page, name) => page.getByRole("textbox", { name, exact: true });

// Inside the app (failures live in this tab): the Mods page, then one mod's details.
async function openModDetails(page, name) {
  const menu = page.getByRole("navigation", { name: "Main navigation" });
  const trigger = menu.locator(".sidebar-menu-button");
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  await menu.getByRole("button", { name: "Mods", exact: true }).click();
  await page.getByText(name, { exact: true }).first().click();
  return page.getByRole("region", { name: "In the app" });
}

test("a replacing mod's input shows instead of the original and sends the message", async ({
  browser,
}) => {
  await only("web-part-replace");
  const { context, page, inputs } = await chatPage(browser);
  try {
    await expect(field(page, "Fixture input")).toBeVisible();
    await expect(original(page)).toHaveCount(0);
    await expect(hostSend(page)).toHaveCount(0);
    const send = page.getByRole("button", { name: "Fixture send", exact: true });
    await expect(send).toBeDisabled();
    await field(page, "Fixture input").fill("Hello from the fixture");
    await expect(send).toBeEnabled();
    await send.click();
    await expect
      .poll(() => inputs.map((body) => body.text))
      .toEqual(["Hello from the fixture"]);
    expect(inputs[0].submit).toBe(true);
    // The host cleared the draft that the replacement shows.
    await expect(field(page, "Fixture input")).toHaveValue("");
    await expect(send).toBeDisabled();
  } finally {
    await context.close();
  }
});

test("disabling the mod brings the original composer back, with the draft kept", async ({
  browser,
}) => {
  await only("web-part-replace");
  const { context, page, inputs } = await chatPage(browser);
  try {
    await field(page, "Fixture input").fill("A draft in the replacement");
    await setEnabled("web-part-replace", false);
    await modsChanged(page);
    await expect(field(page, "Fixture input")).toHaveCount(0);
    await expect(original(page)).toHaveValue("A draft in the replacement");
    await hostSend(page).click();
    await expect
      .poll(() => inputs.map((body) => body.text))
      .toEqual(["A draft in the replacement"]);
  } finally {
    await context.close();
  }
});

test("a wrapping mod's row and the original composer both show", async ({ browser }) => {
  await only("web-part-wrap");
  const { context, page } = await chatPage(browser);
  try {
    await expect(page.getByText("Fixture row", { exact: true })).toBeVisible();
    await expect(original(page)).toBeVisible();
    await expect(hostSend(page)).toBeVisible();
  } finally {
    await context.close();
  }
});

test("a wrapper that throws leaves the original composer, and the Mods page names it", async ({
  browser,
}) => {
  await only("web-part-wrap");
  const { context, page } = await chatPage(browser);
  try {
    const row = page.getByText("Fixture row", { exact: true });
    await expect(row).toBeVisible();
    await original(page).fill("this is a wrapboom");
    await expect(row).toHaveCount(0);
    await expect(original(page)).toHaveValue("this is a wrapboom");
    const app = await openModDetails(page, "Fixture wrapping row");
    await expect(app.getByText("Failed", { exact: true })).toBeVisible();
    await expect(
      app.getByText(/part chat\.composer: .*fixture wrapper crashed/),
    ).toBeVisible();
    await expect(app.getByText("Extends the chat input", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await logLines("web-part-wrap")).join("\n"))
      .toContain("web: part chat.composer:");
  } finally {
    await context.close();
  }
});

test("a crashing replacement falls back to the original with the draft, and is named", async ({
  browser,
}) => {
  await only("web-part-crash");
  const { context, page, inputs } = await chatPage(browser);
  try {
    await field(page, "Crash fixture input").fill("fine so far");
    await expect(original(page)).toHaveCount(0);
    await field(page, "Crash fixture input").fill("now boom");
    await expect(field(page, "Crash fixture input")).toHaveCount(0);
    await expect(original(page)).toHaveValue("now boom");
    // The owner can keep working in the original composer.
    await original(page).fill("now boom, then more");
    await expect(original(page)).toHaveValue("now boom, then more");
    const app = await openModDetails(page, "Fixture crashing input");
    await expect(app.getByText("Failed", { exact: true })).toBeVisible();
    await expect(
      app.getByText(/part chat\.composer: .*fixture input crashed/),
    ).toBeVisible();
    await expect
      .poll(async () => (await logLines("web-part-crash")).join("\n"))
      .toContain("web: part chat.composer:");
    // Back in the chat the draft is the host's: the original composer holds what was
    // typed after the crash, and still does once the crashed mod is switched off.
    await page.getByRole("button", { name: /Parts session/ }).click();
    await expect(original(page)).toHaveValue("now boom, then more");
    await setEnabled("web-part-crash", false);
    await modsChanged(page);
    await expect(original(page)).toHaveValue("now boom, then more");
    await hostSend(page).click();
    await expect
      .poll(() => inputs.map((body) => body.text))
      .toEqual(["now boom, then more"]);
  } finally {
    await context.close();
  }
});

test("an updated mod is tried again after it crashed, without reloading the tab", async ({
  browser,
}) => {
  await only("web-part-crash");
  const { context, page } = await chatPage(browser);
  try {
    await field(page, "Crash fixture input").fill("boom");
    await expect(original(page)).toHaveValue("boom");
    await page.evaluate(() => {
      window.partsMarker = true;
    });
    // The author fixes the part and submits again; the owner approves the new revision.
    const main = path.join(drafts, "web-part-crash/web/main.mjs");
    const fixed = (await fs.readFile(main, "utf8"))
      .replace('text.includes("boom")', "false")
      .replace("Crash fixture input", "Repaired fixture input");
    await fs.writeFile(main, fixed);
    const submitted = new Promise((resolve, reject) => {
      const watch = (chunk) => {
        const text = String(chunk);
        if (!text.includes("submitted web-part-crash") && !text.includes("submit failed"))
          return;
        server.stdout.off("data", watch);
        if (text.includes("submit failed")) reject(new Error(text.trim()));
        else resolve();
      };
      server.stdout.on("data", watch);
    });
    server.stdin.write("submit web-part-crash\n");
    await submitted;
    const mod = await modOf("web-part-crash");
    expect(mod.pending).toBeTruthy();
    await post("/api/mods/web-part-crash/approve", { revision: mod.pending.revision });
    await modsChanged(page);
    await expect(field(page, "Repaired fixture input")).toHaveValue("boom");
    await expect(original(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.partsMarker === true)).toBe(true);
  } finally {
    await context.close();
  }
});

test("a part written for another version is skipped and named on the Mods page", async ({
  browser,
}) => {
  await only("web-part-old");
  const { context, page } = await chatPage(browser);
  try {
    await expect(original(page)).toBeVisible();
    await expect(field(page, "Old fixture input")).toHaveCount(0);
    // The owner is told above the original composer, with a link to the mod's page.
    const notice = page.getByText(
      "“Fixture old part version” needs an update for the chat input.",
      { exact: true },
    );
    await expect(notice).toBeVisible();
    const noticeBox = await notice.boundingBox();
    const composerBox = await original(page).boundingBox();
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(composerBox.y);
    await expect(page.getByRole("link", { name: "Open mods", exact: true })).toHaveCount(
      1,
    );
    await page.getByRole("link", { name: "Open mods", exact: true }).click();
    await expect(page).toHaveURL(/\/mods\/web-part-old$/);
    await expect(page.getByText("Fixture old part version").first()).toBeVisible();
    await page.getByRole("button", { name: /Parts session/ }).click();
    await expect(original(page)).toBeVisible();
    const app = await openModDetails(page, "Fixture old part version");
    await expect(app.getByText("Replaces the chat input", { exact: true })).toBeVisible();
    await expect(
      app.getByText(
        "Written for version 2 of this part; this AgentPier has version 1. The mod needs an update.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      app.getByText(
        "part chat.composer: written for version 2, this AgentPier offers version 1",
        { exact: true },
      ),
    ).toBeVisible();
    await expect
      .poll(async () => (await logLines("web-part-old")).join("\n"))
      .toContain(
        "web: part chat.composer: written for version 2, this AgentPier offers version 1",
      );
  } finally {
    await context.close();
  }
});

test("of two replacing mods the later one shows, and the earlier one says so", async ({
  browser,
}) => {
  await only("web-part-replace", "web-part-replace-b");
  const { context, page } = await chatPage(browser);
  try {
    await expect(field(page, "Second fixture input")).toBeVisible();
    await expect(field(page, "Fixture input")).toHaveCount(0);
    await expect(original(page)).toHaveCount(0);
    const app = await openModDetails(page, "Fixture replacing input");
    await expect(
      app.getByText(
        "Not shown where “Fixture second replacing input” replaces the same part.",
        { exact: true },
      ),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("a replacement that throws on its first render shows the original, and is named", async ({
  browser,
}) => {
  await only("web-part-throw");
  const { context, page, inputs } = await chatPage(browser);
  try {
    await expect(original(page)).toBeVisible();
    await original(page).fill("typed in the original");
    await hostSend(page).click();
    await expect
      .poll(() => inputs.map((body) => body.text))
      .toEqual(["typed in the original"]);
    const app = await openModDetails(page, "Fixture throwing input");
    await expect(app.getByText("Failed", { exact: true })).toBeVisible();
    await expect(
      app.getByText(/part chat\.composer: .*fixture input threw at once/),
    ).toBeVisible();
    await expect
      .poll(async () => (await logLines("web-part-throw")).join("\n"))
      .toContain("web: part chat.composer:");
  } finally {
    await context.close();
  }
});

test("more text than the limit through a replacement leaves the draft usable", async ({
  browser,
}) => {
  await only("web-part-replace");
  const { context, page, inputs } = await chatPage(browser);
  try {
    // The fixture's field sets no maxLength: the host cuts the value at its limit.
    await field(page, "Fixture input").fill("x".repeat(32001));
    await expect
      .poll(async () => (await field(page, "Fixture input").inputValue()).length)
      .toBe(32000);
    // A fresh tab without mods (as after a reload): the draft reads, types and sends.
    await page.goto("/sessions/parts-session/chat?mods=off");
    await expect(original(page)).toBeVisible();
    await expect(original(page)).toHaveValue("x".repeat(32000));
    await original(page).fill("typed after the reload");
    await expect(original(page)).toHaveValue("typed after the reload");
    await hostSend(page).click();
    await expect
      .poll(() => inputs.map((body) => body.text))
      .toEqual(["typed after the reload"]);
  } finally {
    await context.close();
  }
});

test("?mods=off shows the original composer", async ({ browser }) => {
  await only("web-part-replace", "web-part-wrap");
  const { context, page } = await chatPage(browser, { query: "?mods=off" });
  try {
    await expect(original(page)).toBeVisible();
    await expect(hostSend(page)).toBeVisible();
    await expect(field(page, "Fixture input")).toHaveCount(0);
    await expect(page.getByText("Fixture row", { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
