import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { mockChatStream } from "../helpers/chat-stream-fixture.js";
import {
  questionId,
  readReplies,
  writeReplies,
} from "../../server/features/clis/codex/question-reply.js";

// Questions Codex asks without waiting, as cards in the chat.
const deliveryId = "0e0f0a0b-1111-8222-8333-444455556666";
const question = (questions) => ({
  id: "call_1",
  role: "assistant",
  text: questions
    .map(({ title, options }) =>
      [title, ...options.map((label) => `- ${label}`)].join("\n"),
    )
    .join("\n\n"),
  questions,
  questionDeliveryId: deliveryId,
});
const colour = {
  title: "Which colour should the button have?",
  options: ["Blue, like the other buttons", "Green"],
};
const reason = { title: "Why this one?", options: [] };
const copy = {
  "en-GB": {
    card: "Question from Codex",
    message: "Message",
    send: "Send",
    other: "Other answer",
    answer: "Send answer",
    next: "Next question",
  },
  "de-DE": {
    card: "Frage von Codex",
    message: "Nachricht",
    send: "Senden",
    other: "Andere Antwort",
    answer: "Antwort senden",
    next: "Nächste Frage",
  },
};

async function open(page, questions, { receipt = { status: "accepted" } } = {}) {
  const session = {
    id: "asking",
    accountId: "fixture",
    tool: "codex",
    cwd: "/fixture",
    status: "running",
    name: "Asking session",
    // Codex goes on while its question is open.
    activity: { state: "working" },
  };
  const messages = [
    { id: "u1", role: "user", text: "Add a button." },
    question(questions),
    { id: "m1", role: "assistant", text: "I go on with the rest meanwhile." },
  ];
  const state = { messages, inputs: [], receipt };
  const snapshot = () => ({
    availability: "ready",
    providerSessionId: "thread",
    messages: [...messages],
    tasks: [],
  });
  state.publish = await mockChatStream(page, snapshot);
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    let json = {};
    if (pathname === "/api/state")
      json = {
        sessions: [session],
        accounts: [],
        tools: [{ id: "codex", name: "Codex", installed: true }],
        home: "/fixture",
      };
    else if (pathname.endsWith("/chat")) json = snapshot();
    else if (pathname.endsWith("/input")) {
      const body = route.request().postDataJSON();
      state.inputs.push(body);
      if (state.answers?.length) state.receipt = state.answers.shift();
      json = { deliveryId: body.deliveryId, ...state.receipt };
    } else if (pathname.includes("/input/"))
      json = { deliveryId: pathname.split("/").at(-1), ...state.receipt };
    else if (pathname.includes("/models")) json = { currentModel: "gpt-6", picker: null };
    await route.fulfill({ json });
  });
  await page.goto(`${baseURL}/sessions/asking/chat`);
  return state;
}
const take = (state, id, text) => {
  state.messages.push({ id, role: "user", text });
  state.publish();
};

for (const [locale, width] of [
  ["en-GB", 1280],
  ["de-DE", 390],
])
  test.describe(`${locale} at ${width}`, () => {
    test.use({ locale, viewport: { width, height: 760 } });
    const t = copy[locale];
    const card = (page) => page.getByRole("region", { name: t.card, exact: true });
    const transcript = (page) => page.locator(".chat-messages");
    const composer = (page) =>
      page.getByRole("textbox", { name: t.message, exact: true });

    test("one click answers the question once", async ({ page }) => {
      const state = await open(page, [colour]);
      await expect(card(page)).toContainText(colour.title);
      // Once: in the card, not in the transcript as well.
      await expect(page.getByText(colour.title)).toHaveCount(1);
      await expect(transcript(page)).toContainText("I go on with the rest meanwhile.");
      await composer(page).fill("Keep this draft");
      const inside = () =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      expect(await inside()).toBe(true);
      await expect(
        page.getByRole("button", { name: t.send, exact: true }),
      ).toBeInViewport();
      await page.screenshot({
        path: test.info().outputPath(`codex-question-${width}.png`),
      });
      await card(page).getByRole("button", { name: colour.options[0] }).dblclick();
      await expect(card(page)).toHaveCount(0);
      const text = writeReplies([
        {
          id: questionId("call_1", 0),
          question: colour.title,
          answer: colour.options[0],
        },
      ]);
      await expect.poll(() => state.inputs.length).toBe(1);
      expect(state.inputs[0]).toMatchObject({ text, deliveryId, submit: true });
      await expect(composer(page)).toHaveValue("Keep this draft");
      const answer = page.locator(".chat-message.user").last();
      await expect(answer).toContainText(colour.options[0]);
      await expect(page.getByText("send_user_message_question_reply")).toHaveCount(0);
      // Codex has not written the answer to its history yet.
      await page.reload();
      await expect(transcript(page)).toContainText(colour.options[1]);
      await expect(answer).toContainText(colour.options[0]);
      await expect(card(page)).toHaveCount(0);
      take(state, "u2", text);
      await expect(page.locator('[data-message-id="u2"]')).toContainText(colour.title);
      await expect(page.locator(".chat-message.user")).toHaveCount(2);
      await page.screenshot({
        path: test.info().outputPath(`codex-question-answered-${width}.png`),
      });
      await page.reload();
      await expect(page.locator('[data-message-id="u2"]')).toBeVisible();
      await expect(card(page)).toHaveCount(0);
      expect(state.inputs).toHaveLength(1);
    });

    test("several questions go in one message, free text among them", async ({
      page,
    }) => {
      const state = await open(page, [colour, reason]);
      await card(page).getByRole("radio", { name: colour.options[1] }).check();
      await card(page).getByRole("button", { name: t.next, exact: true }).click();
      await card(page).getByRole("textbox").fill("It stands out");
      await card(page).getByRole("button", { name: t.answer, exact: true }).click();
      await expect(card(page)).toHaveCount(0);
      await expect.poll(() => state.inputs.length).toBe(1);
      expect(readReplies(state.inputs[0].text).map(({ answer }) => answer)).toEqual([
        colour.options[1],
        "It stands out",
      ]);
    });

    test("a question can be answered in own words", async ({ page }) => {
      const state = await open(page, [colour]);
      await card(page).getByRole("button", { name: t.other, exact: true }).click();
      await card(page).getByRole("textbox").fill("Red");
      await card(page).getByRole("button", { name: t.answer, exact: true }).click();
      await expect.poll(() => state.inputs.length).toBe(1);
      expect(readReplies(state.inputs[0].text)[0].answer).toBe("Red");
    });

    test("the card can be folded and ignored", async ({ page }) => {
      const state = await open(page, [colour]);
      await card(page).getByText(t.card, { exact: true }).click();
      await expect(card(page).getByText(colour.title)).toBeHidden();
      await composer(page).fill("Never mind, no button.");
      await page.getByRole("button", { name: t.send, exact: true }).click();
      await expect.poll(() => state.inputs.length).toBe(1);
      expect(state.inputs[0].text).toBe("Never mind, no button.");
      take(state, "u2", "Never mind, no button.");
      await expect(card(page)).toHaveCount(0);
      // What was asked stays in the history.
      await expect(transcript(page)).toContainText(colour.title);
    });

    test("an answer that did not arrive can be given again", async ({ page }) => {
      const state = await open(page, [colour], { receipt: { status: "rejected" } });
      const choice = card(page).getByRole("button", { name: colour.options[1] });
      await choice.click();
      await expect.poll(() => state.inputs.length).toBe(1);
      await expect(choice).toBeEnabled();
      state.receipt = { status: "accepted" };
      await choice.click();
      await expect.poll(() => state.inputs.length).toBe(2);
      expect(state.inputs[1].deliveryId).not.toBe(deliveryId);
      await expect(card(page)).toHaveCount(0);
    });

    test("an answer given up on earlier does not hold back the next", async ({
      page,
    }) => {
      // The server knows the card's first delivery, which the owner dismissed.
      const state = await open(page, [colour], {
        receipt: { status: "uncertain", dismissed: true },
      });
      state.answers = [{ status: "uncertain", dismissed: true }, { status: "accepted" }];
      await card(page).getByRole("button", { name: colour.options[1] }).click();
      await expect.poll(() => state.inputs.length).toBe(2);
      expect(state.inputs[0].deliveryId).toBe(deliveryId);
      expect(state.inputs[1].deliveryId).not.toBe(deliveryId);
      expect(state.inputs[1].text).toBe(state.inputs[0].text);
      await expect(card(page)).toHaveCount(0);
      await expect(page.locator(".chat-message.user")).toHaveCount(2);
    });

    test("the answer that came first is the one shown", async ({ page }) => {
      const state = await open(page, [colour]);
      await card(page).getByRole("button", { name: colour.options[1] }).click();
      await expect(page.locator(".chat-message.user")).toHaveCount(2);
      const other = { id: questionId("call_1", 0), question: colour.title };
      take(state, "u2", writeReplies([{ ...other, answer: "Blue from the phone" }]));
      await expect(page.locator(".chat-message.user").last()).toContainText(
        "Blue from the phone",
      );
      await expect(page.locator(".chat-message.user")).toHaveCount(2);
    });
  });
