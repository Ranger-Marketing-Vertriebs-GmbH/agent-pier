import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";

// Stop beside Send in a session's chat: it ends the answer being written. The server
// names the running turn in `answer` and keeps the note under a stopped answer.
// Set AGENTPIER_STOP_SHOTS to a folder to keep screenshots.
const shots = process.env.AGENTPIER_STOP_SHOTS;
const words = {
  de: {
    stop: "Antwort stoppen",
    short: "Stoppen",
    stopping: "Wird gestoppt …",
    done: "Antwort gestoppt",
    byYou: "Von dir gestoppt",
    stopped: "Gestoppt",
    send: "Senden",
    message: "Nachricht",
    dialog: "Im Terminal ist ein Dialog offen.",
  },
  en: {
    stop: "Stop answer",
    short: "Stop",
    stopping: "Stopping …",
    done: "Answer stopped",
    byYou: "Stopped by you",
    stopped: "Stopped",
    send: "Send",
    message: "Message",
    dialog: "A dialog is open in the terminal.",
  },
};
const user = (id, text) => ({ id, role: "user", text });
const reply = (id, text) => ({ id, role: "assistant", text });
const note = (id, extra) => ({ id, role: "note", notice: "stopped", text: "", ...extra });
const question = user("u1", "Write a guide to our release process.");
const partial = reply(
  "a1",
  "A release starts with the version: pick the next number, then go through everything merged since the last tag.",
);

async function open(page, { answer = { turn: "t1", stopping: false }, ...extra } = {}) {
  const session = {
    id: "stop",
    accountId: "fixture",
    tool: "claude",
    cwd: "/fixture",
    status: "running",
    name: "Release guide",
    activity: { state: "working", observedAt: new Date(1000).toISOString() },
    ...extra,
  };
  let data = {
    availability: "ready",
    providerSessionId: "conversation",
    messages: [question, partial],
    tasks: [],
    answer,
  };
  const sockets = new Map();
  await page.routeWebSocket("**/api/sessions/*/chat-stream", (socket) => {
    sockets.set(socket, 1);
    socket.onClose(() => sockets.delete(socket));
    socket.send(JSON.stringify({ type: "snapshot", sequence: 1, snapshot: data }));
  });
  const chat = {
    stops: [],
    inputs: [],
    // What the server answers a stop; a test may hold or refuse it.
    answer: async () => ({ json: { stopped: true } }),
    push(change) {
      data = { ...data, ...change };
      for (const [socket, sequence] of sockets) {
        sockets.set(socket, sequence + 1);
        socket.send(
          JSON.stringify({ type: "snapshot", sequence: sequence + 1, snapshot: data }),
        );
      }
    },
  };
  chat.frame = (value) => {
    for (const socket of sockets.keys()) socket.send(JSON.stringify(value));
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname.endsWith("/answer/stop")) {
      chat.stops.push(request.postDataJSON());
      return route.fulfill(await chat.answer());
    }
    if (pathname.endsWith("/input") && request.method() === "POST") {
      const { deliveryId, text } = request.postDataJSON();
      chat.inputs.push(text);
      return route.fulfill({ json: { deliveryId, status: "accepted" } });
    }
    let json = {};
    if (pathname === "/api/state")
      json = {
        sessions: [session],
        accounts: [],
        tools: [{ id: "claude", name: "claude", installed: true }],
        home: "/fixture",
      };
    if (pathname.endsWith("/chat")) json = data;
    await route.fulfill({ json });
  });
  await page.goto(`${baseURL}/sessions/stop/chat`);
  await expect(page.getByText(question.text, { exact: true })).toBeVisible();
  return chat;
}
const held = () => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  return { wait, release };
};
const button = (page, w) =>
  page.getByRole("button", {
    name: new RegExp(`^(?:${w.stop}|${w.stopping})$`),
  });
const spoken = (page) => page.locator('.chat-stop-status[role="status"]');

for (const [language, locale] of [
  ["de", "de-DE"],
  ["en", "en-GB"],
])
  for (const [layout, use] of [
    ["desktop", { viewport: { width: 1440, height: 900 } }],
    ["phone", { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true }],
  ])
    test.describe(`${layout}, ${language}`, () => {
      const w = words[language];
      const phone = layout === "phone";
      test.use({ locale, ...use });

      test("Stop ends the answer and a note stays below its text", async ({ page }) => {
        const chat = await open(page);
        const stop = button(page, w);
        const field = page.getByLabel(w.message, { exact: true });
        await expect(stop).toBeEnabled();
        if (!phone) await expect(stop).toHaveText(w.short);
        await field.fill("Shorter, please.");
        const send = page.getByRole("button", { name: w.send, exact: true });
        await expect(send).toBeEnabled();
        const [a, b] = [await stop.boundingBox(), await send.boundingBox()];
        // Beside each other, in the row, without covering or squeezing anything.
        expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(2);
        expect(a.x + a.width).toBeLessThanOrEqual(b.x);
        expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize().width);
        if (phone) expect([a.width, a.height]).toEqual([44, 44]);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        if (shots)
          await page.screenshot({ path: `${shots}/chat-stop-${layout}-${language}.png` });

        const { wait, release } = held();
        chat.answer = async () => {
          await wait;
          return { json: { stopped: true } };
        };
        if (phone) await stop.tap();
        else await stop.dblclick();
        await expect(stop).toBeDisabled();
        await expect(stop).toHaveAccessibleName(w.stopping);
        await expect(spoken(page)).toHaveText(w.stopping);
        release();
        chat.push({
          answer: null,
          messages: [question, partial, note("n1", { by: "owner" })],
        });
        chat.frame({ type: "live-status", status: { at: Date.now(), state: "idle" } });
        await expect(stop).toHaveCount(0);
        await expect(spoken(page)).toHaveText(w.done);
        // On to the next message; a phone would open its keyboard.
        if (phone) await expect(field).not.toBeFocused();
        else await expect(field).toBeFocused();
        await expect(page.locator(".chat-stopped-note")).toHaveText(w.byYou);
        await expect(page.getByText(partial.text)).toBeVisible();
        // One request, for the turn the chat showed; the draft is still there.
        expect(chat.stops).toEqual([{ turn: "t1" }]);
        await expect(field).toHaveValue("Shorter, please.");
        if (shots)
          await page.screenshot({
            path: `${shots}/chat-stop-${layout}-${language}-stopped.png`,
          });
        await page.reload();
        await expect(page.locator(".chat-stopped-note")).toHaveText(w.byYou);
      });

      test("a failed stop says so and can be tried again", async ({ page }) => {
        const chat = await open(page);
        const stop = button(page, w);
        chat.answer = async () => ({
          status: 409,
          json: { error: w.dialog, code: "ANSWER_STOP_DIALOG" },
        });
        await stop.click();
        await expect(page.getByRole("alert")).toContainText(w.dialog);
        await expect(stop).toBeEnabled();
        chat.answer = async () => ({ json: { stopped: true } });
        await stop.click();
        await expect(page.getByRole("alert")).toHaveCount(0);
        chat.push({ answer: null });
        await expect(stop).toHaveCount(0);
        expect(chat.stops).toHaveLength(2);
      });
    });

const w = words.de;

test("Stop shows only while an answer runs", async ({ page }) => {
  const chat = await open(page, { answer: null });
  await expect(page.getByRole("button", { name: w.send, exact: true })).toBeVisible();
  await expect(button(page, w)).toHaveCount(0);
  chat.push({ answer: { turn: "t1", stopping: false } });
  await expect(button(page, w)).toBeEnabled();
});

test("an answer that ends by itself leaves nothing to report", async ({ page }) => {
  const chat = await open(page);
  chat.answer = async () => ({ json: { stopped: false } });
  await button(page, w).click();
  chat.push({ answer: null });
  await expect(button(page, w)).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".chat-stopped-note")).toHaveCount(0);
  await expect(spoken(page)).toHaveText("");
});

test("a failure of the last answer does not stand beside the next one", async ({
  page,
}) => {
  const chat = await open(page);
  chat.answer = async () => ({ status: 504, json: { error: "Zu spät." } });
  await button(page, w).click();
  await expect(page.getByRole("alert")).toContainText("Zu spät.");
  chat.push({ answer: { turn: "t2", stopping: false } });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button(page, w).click();
  expect(chat.stops).toEqual([{ turn: "t1" }, { turn: "t2" }]);
});

test("another device's stop shows here, and Stop works by keyboard", async ({ page }) => {
  const chat = await open(page);
  chat.push({ answer: { turn: "t1", stopping: true } });
  await expect(button(page, w)).toBeDisabled();
  await expect(spoken(page)).toHaveText(w.stopping);
  chat.push({ answer: { turn: "t2", stopping: false } });
  await expect(button(page, w)).toBeEnabled();
  await page.getByLabel(w.message, { exact: true }).focus();
  await page.keyboard.press("Escape");
  expect(chat.stops).toEqual([]);
  await button(page, w).focus();
  await page.keyboard.press("Enter");
  await expect(button(page, w)).toBeDisabled();
  await expect(page.getByLabel(w.message, { exact: true })).toBeFocused();
  expect(chat.stops).toEqual([{ turn: "t2" }]);
});

test("the correction can be sent before the stop", async ({ page }) => {
  const chat = await open(page);
  const field = page.getByLabel(w.message, { exact: true });
  await field.fill("Kürzer, bitte.");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await expect(button(page, w)).toBeEnabled();
  await button(page, w).click();
  expect(chat.inputs).toEqual(["Kürzer, bitte."]);
  expect(chat.stops).toEqual([{ turn: "t1" }]);
});

test("an interrupt nobody is known for only reads as stopped", async ({ page }) => {
  const chat = await open(page, { answer: null });
  chat.push({ messages: [question, partial, note("esc")] });
  await expect(page.locator(".chat-stopped-note")).toHaveText(w.stopped);
});

test("a stopped session offers no Stop", async ({ page }) => {
  await open(page, { status: "stopped" });
  await expect(button(page, w)).toHaveCount(0);
});
