// The agent chat follows its live feed (agent-feed-fake.js stands in for the server's).
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { chatFixture } from "../helpers/assistant-chat-fixture.js";
import { agentEvent } from "../helpers/agent-feed-fake.js";

const running = {
  messages: [{ id: "u1", role: "user", text: "Plan dinner", timestamp: 1 }],
  requests: [
    {
      id: "q1",
      state: "accepted",
      text: "Plan dinner",
      attempt: { id: "a1", state: "running" },
    },
  ],
  stale: false,
};
const done = {
  messages: [
    { id: "u1", role: "user", text: "Plan dinner", timestamp: 1 },
    { id: "m1", role: "assistant", runId: "a1", text: "Dinner is ready.", timestamp: 2 },
  ],
  requests: [
    {
      id: "q1",
      state: "completed",
      text: "Plan dinner",
      attempt: { id: "a1", state: "completed" },
    },
  ],
  stale: false,
};
const twoChats = [
  { id: "dinner", assistantId: "home" },
  { id: "other", assistantId: "home" },
];
const reply = (page) =>
  page.locator(".assistant-message.assistant", { hasText: "Dinner is ready." });

test("a streamed reply shows until the feed brings the stored one", async ({ page }) => {
  const state = await chatFixture(page, { history: running });
  await page.goto(baseURL + "/agents/home/chats/dinner");
  await expect(page.getByText("Plan dinner")).toBeVisible();
  await page.waitForFunction(() => window.agentFeed?.sockets.size === 1);
  await page.evaluate(() => {
    window.agentFeed.stream("dinner", "a1", "Dinner");
    window.agentFeed.stream("dinner", "a1", " is", 6);
  });
  const streaming = page.locator(".assistant-message.assistant.streaming");
  await expect(streaming).toHaveText(/Dinner is/);
  state.history = done;
  await page.evaluate(() => window.agentFeed.push("dinner"));
  await expect(reply(page)).toHaveCount(1);
  await expect(streaming).toHaveCount(0);
});

test("a change followed at once by another chat's delta still refreshes", async ({
  page,
}) => {
  const state = await chatFixture(page, { history: running, conversations: twoChats });
  await page.goto(baseURL + "/agents/home/chats/dinner");
  await expect(page.getByText("Plan dinner")).toBeVisible();
  await page.waitForFunction(() => window.agentFeed?.sockets.size === 1);
  state.history = done;
  // Two server events back to back.
  await Promise.all([
    agentEvent(page, { type: "change" }),
    agentEvent(page, {
      type: "delta",
      conversationId: "other",
      runId: "x",
      text: "member typing",
    }),
  ]);
  await expect(reply(page)).toHaveCount(1, { timeout: 4000 });
});

test("a lone change event refreshes the history", async ({ page }) => {
  const state = await chatFixture(page, { history: running });
  await page.goto(baseURL + "/agents/home/chats/dinner");
  await expect(page.getByText("Plan dinner")).toBeVisible();
  await page.waitForFunction(() => window.agentFeed?.sockets.size === 1);
  state.history = done;
  await agentEvent(page, { type: "change" });
  await expect(reply(page)).toHaveCount(1, { timeout: 4000 });
});

test("agent list pushes never read the chat history", async ({ page, liveStub }) => {
  const state = await chatFixture(page, { history: running, conversations: twoChats });
  let reads = 0;
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      /\/assistant-conversations\/dinner\/messages/.test(request.url())
    )
      reads++;
  });
  await page.goto(baseURL + "/agents/home/chats/dinner");
  await expect(page.getByText("Plan dinner")).toBeVisible();
  await page.waitForTimeout(300);
  const before = reads;
  state.history = done;
  // The list changes and is pushed; the chat follows only its own feed.
  state.assistants[0].name = "Kitchen assistant";
  await liveStub.reread("agent.list");
  await expect(page.getByText("Kitchen assistant").first()).toBeVisible();
  await page.waitForTimeout(800);
  expect(reads).toBe(before);
  await expect(reply(page)).toHaveCount(0);
  // The feed brings the change.
  await page.evaluate(() => window.agentFeed.push("dinner"));
  await expect(reply(page)).toHaveCount(1, { timeout: 4000 });
});

for (const [language, label] of [
  ["en", "The agent received the outcome of the approved coding start."],
  ["de", "Das Ergebnis des freigegebenen Coding-Starts wurde dem Agenten mitgeteilt."],
]) {
  test(`coding start follow-up has a visible ${language} label`, async ({ page }) => {
    await chatFixture(page, {
      language,
      history: {
        messages: [{ id: "start", role: "event", event: "coding-start" }],
        requests: [],
        stale: false,
      },
    });
    await page.goto(baseURL + "/agents/home/chats/dinner");
    await expect(page.locator(".assistant-event", { hasText: label })).toBeVisible();
  });
}

// AgentPier's note that the agent's browser is its again (server
// browser-hand-back.js) is an event line, never the owner's bubble.
for (const [language, label] of [
  ["en", "The browser is available to the agent again. The agent was told."],
  [
    "de",
    "Der Browser steht dem Agenten wieder zur Verfügung. Der Agent wurde informiert.",
  ],
]) {
  test(`a browser hand-back note shows as a ${language} event line`, async ({ page }) => {
    await chatFixture(page, {
      language,
      history: {
        messages: [
          { id: "u1", role: "user", text: "Book the flight", timestamp: 1 },
          { id: "back", role: "event", event: "browser-hand-back", timestamp: 2 },
        ],
        requests: [
          {
            id: "q2",
            state: "accepted",
            internal: "browser-hand-back",
            attempt: { id: "a2", state: "running" },
          },
        ],
        stale: false,
      },
    });
    await page.goto(baseURL + "/agents/home/chats/dinner");
    await expect(page.locator(".assistant-event", { hasText: label })).toBeVisible();
    await expect(page.locator(".assistant-message.user")).toHaveCount(1);
    await expect(page.getByText(/handed the browser back/)).toHaveCount(0);
  });
}
