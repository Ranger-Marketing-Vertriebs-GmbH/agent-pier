import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { settingsPath } from "../helpers/agent-settings-page.js";
import { home, setupAssistantSettings } from "../helpers/assistant-settings-browser.js";
import { isLiveStubRequest } from "../helpers/live-stub.js";

test.use({ locale: "en-GB", timezoneId: "Europe/Berlin" });

// Set AGENTPIER_SHOTS_DIR to a directory to keep screenshots of the states.
const shots = process.env.AGENTPIER_SHOTS_DIR;
const shoot = (target, name) =>
  shots ? target.screenshot({ path: `${shots}/${name}.png` }) : null;

const fern = (memory) =>
  home({ name: "Fern", capabilities: { memory, reminders: false } });

// The dreaming route as the server answers it (assistant-dreaming.js).
async function setup(page, { enabled = false, memoryOn = false, ...options } = {}) {
  const state = await setupAssistantSettings(page, {
    assistants: [fern(memoryOn)],
    ...options,
  });
  state.dreaming = { revision: 1, enabled, hour: 3, timeZone: "UTC" };
  state.dreamingPuts = [];
  const view = () => ({
    ...state.dreaming,
    withoutMemory: state.assistants
      .filter((agent) => agent.capabilities.memory !== true)
      .map(({ id, name }) => ({ id, name })),
  });
  await page.route("**/api/assistant-dreaming", (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ json: view() });
    const { revision, confirmMemory, ...body } = route.request().postDataJSON();
    state.dreamingPuts.push({ revision, confirmMemory, ...body });
    if (revision !== state.dreaming.revision)
      return route.fulfill({
        status: 409,
        json: { error: "Revision conflict", messageKey: "assistants.conflict" },
      });
    const agents = view().withoutMemory;
    if (body.enabled && agents.length && confirmMemory !== true)
      return route.fulfill({
        status: 409,
        json: {
          code: "ASSISTANT_DREAMING_MEMORY_CONFIRMATION_REQUIRED",
          error: "Dreaming needs memory.",
          messageKey: "assistants.dreamingMemoryConfirm",
          agents,
        },
      });
    if (body.enabled)
      state.assistants = state.assistants.map((agent) => ({
        ...agent,
        revision: agent.revision + 1,
        capabilities: { ...agent.capabilities, memory: true },
      }));
    state.dreaming = { ...body, revision: revision + 1 };
    return route.fulfill({ json: view() });
  });
  return state;
}

test("switching dreaming on confirms the agents without memory", async ({ page }) => {
  const state = await setup(page);
  await page.goto(baseURL + "/settings/assistants");
  const group = page.getByRole("region", { name: "Dreaming" });
  const toggle = group.getByRole("switch", { name: "Dream at night" });
  // On and off again leaves the draft clean: the saved zone comes back.
  await toggle.check();
  await toggle.uncheck();
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0);
  await toggle.check();
  await expect(group.getByRole("combobox", { name: "Time" })).toHaveValue("3");
  await expect(group).toContainText("Europe/Berlin");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Turn memory on for these agents?" });
  await expect(dialog).toContainText("1 permanent agent does not remember");
  await expect(dialog).toContainText("Fern");
  await shoot(page, "dreaming-confirm");
  await dialog.getByRole("button", { name: "Turn on memory and dreaming" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0);
  expect(state.dreamingPuts.map((put) => put.confirmMemory)).toEqual([undefined, true]);
  expect(state.dreaming).toMatchObject({
    enabled: true,
    hour: 3,
    timeZone: "Europe/Berlin",
  });
  await shoot(group, "dreaming-settings");
  await page.setViewportSize({ width: 390, height: 844 });
  // A fresh phone load: a desktop page resized keeps its shell's scroll position.
  await page.reload();
  await expect(group.getByRole("combobox", { name: "Time" })).toBeVisible();
  await group.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shoot(page, "dreaming-settings-phone");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(baseURL + settingsPath("capabilities"));
  const memory = page.getByRole("switch", { name: "Remember information" });
  await expect(memory).toBeChecked();
  await expect(memory).toBeDisabled();
  await expect(
    page.getByText("Dreaming is on: every permanent agent keeps"),
  ).toBeVisible();
  await shoot(page, "memory-locked");
});

test("busy agents are named once and dreaming stays off", async ({ page }) => {
  const state = await setup(page, { enabled: true, memoryOn: true });
  await page.route("**/api/assistant-dreaming", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({
          status: 409,
          json: {
            code: "ASSISTANT_DREAMING_AGENTS_BUSY",
            error: "These agents are working right now.",
            messageKey: "assistants.dreamingAgentsBusy",
            agents: [{ id: "home", name: "Fern" }],
          },
        })
      : route.fallback(),
  );
  await page.goto(baseURL + "/settings/assistants");
  await page.getByRole("combobox", { name: "Time" }).selectOption("5");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  const busy = page.getByText(
    "Dreaming stays off: memory could not be switched on for agents that are working right now (Fern).",
  );
  await expect(busy).toHaveCount(1);
  expect(state.dreaming.hour).toBe(3);
});

test("the hour change saves without a confirmation", async ({ page }) => {
  const state = await setup(page, { enabled: true, memoryOn: true });
  await page.goto(baseURL + "/settings/assistants");
  const group = page.getByRole("region", { name: "Dreaming" });
  await group.getByRole("combobox", { name: "Time" }).selectOption("5");
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.dreamingPuts).toEqual([
    { revision: 1, confirmMemory: undefined, enabled: true, hour: 5, timeZone: "UTC" },
  ]);
});

test("the Dream Diary opens read only", async ({ page }) => {
  await setup(page, {
    enabled: true,
    memoryOn: true,
    memory: {
      "DREAMS.md": {
        name: "DREAMS.md",
        content: "# Dream Diary\n\nA calm night of sorting notes.",
        hash: "d1",
        readOnly: true,
      },
    },
  });
  await page.route("**/api/assistants/home/memory/files", (route) =>
    route.fulfill({
      json: {
        files: [
          {
            name: "DREAMS.md",
            diary: true,
            size: 40,
            modifiedAt: "2026-10-25T03:10:00Z",
          },
          { name: "memory/dreaming/light/2026-10-25.md", size: 20 },
        ],
      },
    }),
  );
  await page.goto(baseURL + settingsPath("capabilities", "memory"));
  const type = page.getByRole("combobox", { name: "Note type" });
  await type.selectOption({ label: "Dream diary" });
  const notes = page.getByRole("textbox", { name: "Notes" });
  await expect(notes).toHaveValue(/A calm night of sorting notes/);
  await expect(notes).toHaveAttribute("readonly", "");
  await expect(page.getByText("Written by the agent's nightly dreaming.")).toBeVisible();
  await expect(
    page.getByRole("option", { name: "memory/dreaming/light/2026-10-25.md" }),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Clear draft" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save notes" })).toHaveCount(0);
  await shoot(page, "dream-diary");
});

test("an unreadable dreaming setting says why the switch is off", async ({ page }) => {
  await setup(page);
  await page.route("**/api/assistant-dreaming", (route) =>
    route.fulfill({ status: 503, json: { error: "Dreaming is unavailable." } }),
  );
  await page.goto(baseURL + "/settings/assistants");
  await expect(
    page.getByRole("alert").filter({ hasText: "Dreaming is unavailable." }),
  ).toBeVisible();
  await expect(page.getByRole("switch", { name: "Dream at night" })).toBeDisabled();
});

test("the memory view loads older notes page by page", async ({ page }) => {
  await setup(page, { enabled: true, memoryOn: true });
  const note = (day) => ({
    name: `memory/dreaming/light/2026-10-${day}.md`,
    size: 20,
    modifiedAt: `2026-10-${day}T03:10:00Z`,
  });
  const offsets = [];
  await page.route("**/api/assistants/home/memory/files*", (route) => {
    // The live stub's reads stand for the server's push of agent.memory.
    if (isLiveStubRequest(route.request())) return route.fallback();
    const offset = Number(new URL(route.request().url()).searchParams.get("offset") || 0);
    offsets.push(offset);
    route.fulfill({
      json:
        offset === 0
          ? { files: [note(25), note(24)], total: 3, nextOffset: 2 }
          : { files: [note(23)], total: 3, nextOffset: null },
    });
  });
  await page.goto(baseURL + settingsPath("capabilities", "memory"));
  const option = (day) =>
    page.getByRole("option", { name: `memory/dreaming/light/2026-10-${day}.md` });
  await expect(option(24)).toHaveCount(1);
  await expect(option(23)).toHaveCount(0);
  await page.getByRole("button", { name: "Load 1 more note" }).click();
  await expect(option(23)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Load 1 more note" })).toHaveCount(0);
  expect(offsets).toEqual([0, 2]);
});

test("a dream diary past the read limit says that older entries are cut off", async ({
  page,
}) => {
  await setup(page, {
    enabled: true,
    memoryOn: true,
    memory: {
      "DREAMS.md": {
        name: "DREAMS.md",
        content: "---\n\n*Last night*\n\nA calm night of sorting notes.",
        hash: "d2",
        readOnly: true,
        truncated: true,
        size: 3145728,
      },
    },
  });
  await page.route("**/api/assistants/home/memory/files", (route) =>
    route.fulfill({
      json: {
        files: [{ name: "DREAMS.md", diary: true, size: 3145728 }],
        total: 0,
        nextOffset: null,
      },
    }),
  );
  await page.goto(baseURL + settingsPath("capabilities", "memory"));
  await page.getByRole("combobox", { name: "Note type" }).selectOption({
    label: "Dream diary",
  });
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(
    /A calm night of sorting notes/,
  );
  await expect(
    page.getByText(
      "The dream diary is 3 MB. Only its newest entries are shown here; older ones are cut off.",
    ),
  ).toBeVisible();
});

// A dream diary as the server reads it (dream-store.js diaryNote).
const night = (day, extra = {}) => ({
  at: `2026-11-0${day}T03:05:00.000Z`,
  night: `2026-11-0${day}`,
  outcome: "applied",
  reason: null,
  file: null,
  counts: {
    "MEMORY.md": { kept: 4, added: 2, merged: 1, replaced: 0, dropped: 1 },
    "USER.md": { kept: 2, added: 0, merged: 0, replaced: 1, dropped: 0 },
  },
  chars: { "MEMORY.md": 812, "USER.md": 140 },
  summary: "Merged the tea notes.",
  ...extra,
});
const hermesDiary = (entries, hash) => ({
  name: "DREAMS.md",
  content: "",
  entries,
  missing: false,
  readOnly: true,
  hash,
});
const diaryListing = (modifiedAt) => ({
  files: [{ name: "DREAMS.md", diary: true, size: 400, modifiedAt }],
  total: 0,
  nextOffset: null,
});

test("a Hermes dream diary opens read only and follows a new night", async ({
  page,
  liveStub,
}) => {
  const state = await setup(page, {
    enabled: true,
    memoryOn: true,
    memory: {
      "DREAMS.md": hermesDiary(
        [night(7, { outcome: "discarded", reason: "pinLost", file: "USER.md" })],
        "d1",
      ),
    },
  });
  let listing = diaryListing("2026-11-07T03:05:00Z");
  await page.route("**/api/assistants/home/memory/files*", (route) =>
    route.fulfill({ json: listing }),
  );
  await page.goto(baseURL + settingsPath("capabilities", "memory"));
  await liveStub.waitForSubscribe("agent.memory:home");
  await page.getByRole("combobox", { name: "Note type" }).selectOption({
    label: "Dream diary",
  });
  const notes = page.getByRole("textbox", { name: "Notes" });
  await expect(notes).toHaveValue(
    "2026-11-07\nDiscarded: a pinned entry in USER.md would have been lost. Nothing was changed.",
  );
  await expect(notes).toHaveAttribute("readonly", "");
  await expect(page.getByRole("group", { name: "Entries" })).toHaveCount(0);
  // The next night is recorded: the topic pushes the listing, the diary is read again.
  state.memory["DREAMS.md"] = hermesDiary(
    [night(8), night(7, { outcome: "discarded", reason: "pinLost", file: "USER.md" })],
    "d2",
  );
  listing = diaryListing("2026-11-08T03:05:00Z");
  liveStub.push("agent.memory:home", listing);
  await expect(notes).toHaveValue(
    /^2026-11-08\nMemory consolidated\.\nMEMORY\.md: 2 added, 1 merged, 0 replaced, 1 dropped\nUSER\.md: 0 added, 0 merged, 1 replaced, 0 dropped\nMerged the tea notes\.\n\n2026-11-07\n/,
  );
  await shoot(page, "hermes-dream-diary");
  await page.setViewportSize({ width: 390, height: 844 });
  await notes.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shoot(page, "hermes-dream-diary-phone");
});

test("an OpenClaw agent's nights stand above the diary OpenClaw wrote", async ({
  page,
}) => {
  await setup(page, {
    enabled: true,
    memoryOn: true,
    memory: {
      "DREAMS.md": {
        ...hermesDiary(
          [
            night(8, {
              counts: {
                "MEMORY.md": {
                  kept: 4,
                  added: 1,
                  merged: 0,
                  replaced: 0,
                  dropped: 0,
                  withheld: 1,
                },
              },
              summary: "Added the kettle.",
            }),
            night(7, { outcome: "discarded", reason: "tooMuchLost", file: "MEMORY.md" }),
          ],
          "d1",
        ),
        content: "# Dream Diary\n\nI dreamed of orchids.",
      },
    },
  });
  await page.route("**/api/assistants/home/memory/files*", (route) =>
    route.fulfill({ json: diaryListing("2026-11-08T03:05:00Z") }),
  );
  await page.goto(baseURL + settingsPath("capabilities", "memory"));
  await page.getByRole("combobox", { name: "Note type" }).selectOption({
    label: "Dream diary",
  });
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(
    [
      "2026-11-08",
      "Memory consolidated.",
      "MEMORY.md: 1 added, 0 merged, 0 replaced, 0 dropped",
      "1 change was left out because it looked like a password or key.",
      "Added the kettle.",
      "",
      "2026-11-07",
      "Discarded: too much of MEMORY.md would have been lost in one night. Nothing was changed.",
      "",
      "Earlier diary, written by OpenClaw:",
      "",
      "# Dream Diary",
      "",
      "I dreamed of orchids.",
    ].join("\n"),
  );
  await shoot(page, "openclaw-dream-diary");
});
