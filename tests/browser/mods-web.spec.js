// Mod web parts end to end, against a real AgentPier (no API mocks for mods): the
// quick-notes example of docs/mods/examples/ and two broken fixtures are submitted to
// a disposable server of their own (tests/helpers/mods-web-server.mjs explains why),
// then approved and enabled through the owner's HTTP API, as the Mods page does.
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { request as apiRequest } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { test, expect } from "../helpers/browser-test.js";
import { stubContext } from "../helpers/live-stub.js";
import { mockChatStream } from "../helpers/chat-stream-fixture.js";

const root = new URL("../../", import.meta.url).pathname;
const port = Number(process.env.AGENTPIER_TEST_PORT || 4389) + 13;
const origin = `http://127.0.0.1:${port}`;
const DRAFTS = {
  "quick-notes": path.join(root, "docs/mods/examples/quick-notes"),
  "web-broken": path.join(root, "tests/fixtures/mods/web-broken"),
  "web-crash-render": path.join(root, "tests/fixtures/mods/web-crash-render"),
};

test.describe.configure({ mode: "serial" });
test.use({ live: "real" });

let server;
let scratch;
let owner; // the owner's API client of the disposable server
let storageState;

// The port must be free: a server left over from another run would answer instead.
async function assertPortFree() {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", (error) =>
      reject(
        new Error(
          `Port ${port} for the mods web test server is in use (${error.code}). ` +
            "Stop what listens there or choose another AGENTPIER_TEST_PORT.",
        ),
      ),
    );
    probe.listen(port, "127.0.0.1", () => probe.close(resolve));
  });
}

async function startServer(drafts) {
  await assertPortFree();
  const child = spawn(process.execPath, ["tests/helpers/mods-web-server.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      AGENTPIER_TEST_PORT: String(port),
      AGENTPIER_TEST_MOD_DRAFTS: drafts,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`The mods web test server did not start in 20 s:\n${output}`));
    }, 20000);
    const read = (chunk) => {
      output += chunk;
      if (output.includes("Mods web test server:")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited (${code}):\n${output}`));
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

test.beforeAll(async () => {
  test.setTimeout(60000);
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-mods-web-spec-"));
  const drafts = path.join(scratch, "drafts");
  const client = path.join(root, "server/features/mods/client/agentpier-mod.mjs");
  for (const [id, source] of Object.entries(DRAFTS)) {
    await fs.cp(source, path.join(drafts, id), { recursive: true });
    await fs.copyFile(client, path.join(drafts, id, "agentpier-mod.mjs"));
  }
  server = await startServer(drafts);
  owner = await apiRequest.newContext({
    baseURL: origin,
    extraHTTPHeaders: { Origin: origin },
  });
  const setup = await owner.post("/auth/setup", {
    data: { username: "mods-web-owner", password: randomBytes(24).toString("hex") },
  });
  expect(setup.status()).toBe(201);
  storageState = path.join(scratch, "owner.json");
  await owner.storageState({ path: storageState });
  // What the owner does on the Mods page: approve the shown request, then enable.
  for (const id of Object.keys(DRAFTS)) {
    const mod = await modOf(id);
    expect(mod.pending, id).toBeTruthy();
    await post(`/api/mods/${id}/approve`, { revision: mod.pending.revision });
    await setEnabled(id, true);
  }
  const state = ({ status }) => (typeof status === "string" ? status : status?.state);
  await expect.poll(async () => state(await modOf("quick-notes"))).toBe("running");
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

// A tab of the disposable server's owner, in English.
async function ownerPage(browser, { stubbed = false } = {}) {
  const context = await browser.newContext({
    baseURL: origin,
    storageState,
    locale: "en-GB",
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: "block",
  });
  await context.addInitScript(() => localStorage.setItem("agentpier-language", "en"));
  if (stubbed) await stubContext(context, { mode: "rest" });
  const page = await context.newPage();
  return { context, page };
}

// The sidebar menu is a popover: open it, then find a mod entry (a button) in it.
async function menuEntry(page, name = "Quick notes") {
  const menu = page.getByRole("navigation", { name: "Main navigation" });
  const trigger = menu.locator(".sidebar-menu-button");
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  await expect(menu.getByRole("button", { name: "Mods", exact: true })).toBeVisible();
  return menu.getByRole("button", { name, exact: true });
}
const notesList = (page) => page.locator("main").getByRole("listitem");

async function openSearch(page) {
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  await page.keyboard.press(mac ? "Meta+k" : "Control+k");
  return page.getByRole("dialog", { name: "Search" });
}

test("the menu opens the notes page, and added notes appear there", async ({
  browser,
}) => {
  const { context, page } = await ownerPage(browser);
  try {
    await page.goto("/");
    await (await menuEntry(page)).click();
    await expect(page).toHaveURL(`${origin}/m/quick-notes`);
    await expect(page.getByText("No notes yet.")).toBeVisible();
    // Added on the page.
    await page.getByRole("textbox", { name: "Note" }).fill("Written on the page");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      notesList(page).filter({ hasText: "Written on the page" }),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("");
    // Added elsewhere (through the route): the open page follows the live topic.
    await post("/api/mods/quick-notes/x/notes", { text: "Written through the API" });
    await expect(
      notesList(page).filter({ hasText: "Written through the API" }),
    ).toBeVisible();
    // Deleted on the page.
    await notesList(page)
      .filter({ hasText: "Written on the page" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(notesList(page).filter({ hasText: "Written on the page" })).toHaveCount(
      0,
    );
    // A hard reload of the mod's address shows the page again.
    await page.reload();
    await expect(
      notesList(page).filter({ hasText: "Written through the API" }),
    ).toBeVisible();
    // The demonstration text override, on the Mods page.
    await page.goto("/mods");
    await expect(
      page.getByText("Choose a mod to see its details. (Text changed by Quick notes.)"),
    ).toBeVisible();
    // The author's loop: the open tab wrote its load into the mod's log.
    await expect
      .poll(async () => (await logLines("quick-notes")).join("\n"))
      .toContain("web: loaded in the app");
  } finally {
    await context.close();
  }
});

test("the search finds the page and the command; the command opens the dialog", async ({
  browser,
}) => {
  const { context, page } = await ownerPage(browser);
  try {
    await page.goto("/");
    await expect(await menuEntry(page)).toBeVisible();
    await page.keyboard.press("Escape");
    const search = await openSearch(page);
    await search.getByRole("combobox").fill("quick notes");
    const entry = search.getByRole("option").filter({ hasText: "Quick notes" }).first();
    await expect(entry).toBeVisible();
    await entry.click();
    await expect(page).toHaveURL(`${origin}/m/quick-notes`);
    await openSearch(page);
    await search.getByRole("combobox").fill("new quick note");
    const command = search.getByRole("option").filter({ hasText: "New quick note" });
    await expect(command).toBeVisible();
    await command.click();
    await expect(page).toHaveURL(`${origin}/m/quick-notes/new`);
    const dialog = page.getByRole("dialog", { name: "New quick note" });
    await dialog.getByRole("textbox", { name: "Note" }).fill("From the command");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/m/quick-notes`);
    await expect(notesList(page).filter({ hasText: "From the command" })).toBeVisible();
  } finally {
    await context.close();
  }
});

// The test server runs no coding CLI, so the session is a stand-in from mocked state;
// the composer, the mod's button and its route are real.
test("the composer of a session shows the mod's button, which adds a note", async ({
  browser,
}) => {
  const { context, page } = await ownerPage(browser, { stubbed: true });
  try {
    const session = {
      id: "notes-session",
      accountId: "fixture",
      tool: "claude",
      cwd: "/fixture",
      status: "running",
      name: "Notes session",
    };
    const chat = { availability: "ready", messages: [], tasks: [] };
    const chatInputs = [];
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
      if (pathname.endsWith("/input")) chatInputs.push(route.request().postDataJSON());
      if (pathname.startsWith(`/api/sessions/${session.id}`))
        return route.fulfill({ json: pathname.endsWith("/chat") ? chat : {} });
      return route.fallback();
    });
    await page.goto(`/sessions/${session.id}/chat`);
    const button = page
      .locator(".chat-composer")
      .getByRole("button", { name: "New quick note" });
    await expect(button).toBeVisible();
    await button.click();
    const dialog = page.getByRole("dialog", { name: "New quick note" });
    // The dialog's form submits on Enter: the note is added, the app does not reload
    // (the marker survives) and nothing reaches the session's chat input.
    await page.evaluate(() => {
      window.quickNotesMarker = true;
    });
    const field = dialog.getByRole("textbox", { name: "Note" });
    await field.fill("From the composer");
    await field.press("Enter");
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.quickNotesMarker === true)).toBe(true);
    const { notes } = await (await owner.get("/api/mods/quick-notes/x/notes")).json();
    expect(notes.map((note) => note.text)).toContain("From the composer");
    await button.click();
    await dialog.getByRole("textbox", { name: "Note" }).fill("Clicked in the composer");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const after = await (await owner.get("/api/mods/quick-notes/x/notes")).json();
    expect(after.notes.map((note) => note.text)).toContain("Clicked in the composer");
    expect(chatInputs).toEqual([]);
  } finally {
    await context.close();
  }
});

test("broken web parts leave the app usable and are named on the Mods page", async ({
  browser,
}) => {
  const { context, page } = await ownerPage(browser);
  try {
    await page.goto("/m/web-crash-render");
    await expect(page.getByText("This page crashed")).toBeVisible();
    // The rest of the app runs: the example's entry is there, the broken one's not.
    await expect(await menuEntry(page)).toBeVisible();
    await expect(await menuEntry(page, "Broken fixture")).toHaveCount(0);
    // Failures live in the tab: go to the Mods page inside the app, not by a reload.
    await (await menuEntry(page, "Mods")).click();
    await page.getByText("Fixture crashing page", { exact: true }).first().click();
    const app = page.getByRole("region", { name: "In the app" });
    await expect(app.getByText("Failed", { exact: true })).toBeVisible();
    await expect(app.getByText(/fixture page crashed/)).toBeVisible();
    await page.getByText("Fixture broken web part", { exact: true }).first().click();
    await expect(app.getByText("Failed", { exact: true })).toBeVisible();
    await expect(app.getByText("activate: fixture activate failed")).toBeVisible();
    // The mod has no server part: its header says Failed too, not Stopped or Active in the app.
    const header = page.locator(".mods-detail-head").getByRole("status");
    await expect(header).toContainText("Failed");
    await expect(header).not.toContainText("Active in the app");
    // Both failures reached the mods' logs, where the session that wrote them reads.
    await expect
      .poll(async () => (await logLines("web-broken")).join("\n"))
      .toContain("web: activate: fixture activate failed");
    await expect
      .poll(async () => (await logLines("web-crash-render")).join("\n"))
      .toContain("fixture page crashed");
  } finally {
    await context.close();
  }
});

test("disabling the example removes its entry and its open page", async ({ browser }) => {
  const { context, page } = await ownerPage(browser);
  try {
    await page.goto("/m/quick-notes");
    await expect(page.getByRole("textbox", { name: "Note" })).toBeVisible();
    await setEnabled("quick-notes", false);
    await expect(page.getByText("This page is not available")).toBeVisible();
    await expect(await menuEntry(page)).toHaveCount(0);
  } finally {
    await context.close();
    await setEnabled("quick-notes", true);
  }
});

test("?mods=off shows the banner and no mod entry", async ({ browser }) => {
  const { context, page } = await ownerPage(browser);
  try {
    await page.goto("/?mods=off");
    const banner = page
      .getByRole("status")
      .filter({ hasText: "Mods are off in this tab." });
    await expect(banner).toBeVisible();
    await expect(page.getByRole("navigation").first()).toBeVisible();
    await expect(await menuEntry(page)).toHaveCount(0);
    await page.goto("/m/quick-notes");
    await expect(page.getByText("This page is not available")).toBeVisible();
    await banner.getByRole("button", { name: "Turn mods on" }).click();
    await expect(banner).toHaveCount(0);
    await expect(await menuEntry(page)).toBeVisible();
  } finally {
    await context.close();
  }
});
