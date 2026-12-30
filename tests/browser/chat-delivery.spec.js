import { mockChatStream } from "../helpers/chat-stream-fixture.js";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";

async function fixture(page, { mode = "success", label = "Nachricht" } = {}) {
  const state = {
    session: {
      id: "delivery",
      accountId: "local-claude",
      tool: "claude",
      createdAt: "2026-09-08",
      name: "Delivery",
      cwd: "/fixture",
      status: "running",
    },
    messages: [],
    inputs: [],
    receipt: "absent",
    release: null,
  };
  state.publish = await mockChatStream(page, () => ({
    availability: "ready",
    messages: state.messages,
    tasks: [],
  }));
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.pathname === "/api/state")
      return route.fulfill({
        json: {
          tools: [{ id: "claude", name: "Claude Code", installed: true }],
          accounts: [],
          sessions: [state.session],
          home: "/fixture",
        },
      });
    if (url.pathname.endsWith("/chat"))
      return route.fulfill({
        json: { availability: "ready", messages: state.messages, tasks: [] },
      });
    if (url.pathname.endsWith("/chat/attachments"))
      return route.fulfill({
        json: { name: "notes.txt", path: "/fixture/uploads/notes.txt" },
      });
    if (url.pathname.endsWith("/input")) {
      const body = req.postDataJSON();
      state.inputs.push(body);
      if (mode === "slow")
        await new Promise((resolve) => {
          state.release = resolve;
        });
      state.receipt =
        mode === "offline" ? "absent" : mode === "uncertain" ? "uncertain" : "handed-off";
      if (mode !== "success" && mode !== "slow") return route.abort();
      return route.fulfill({
        json: { deliveryId: body.deliveryId, status: state.receipt },
      });
    }
    if (url.pathname.includes("/input/"))
      return route.fulfill({
        json: { deliveryId: url.pathname.split("/").at(-1), status: state.receipt },
      });
    return route.fulfill({ json: {} });
  });
  await page.goto(baseURL + "/sessions/delivery/chat");
  await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  return state;
}
const input = (page) => page.getByLabel("Nachricht", { exact: true });
const send = (page) => page.getByRole("button", { name: "Senden", exact: true });

test("mobile draft and completed upload survive reload and stay account scoped", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  await input(page).fill("Mein mobiler Entwurf");
  await page.locator('input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("notes"),
  });
  await expect(
    page.getByRole("button", { name: "Anhang entfernen: notes.txt" }),
  ).toBeVisible();
  await page.reload();
  await expect(input(page)).toHaveValue("Mein mobiler Entwurf");
  await expect(
    page.getByRole("button", { name: "Anhang entfernen: notes.txt" }),
  ).toBeVisible();
  expect(state.inputs).toHaveLength(0);
  state.session.accountId = "another-account";
  await page.reload();
  await expect(input(page)).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Anhang entfernen: notes.txt" }),
  ).toHaveCount(0);
});

test("message is immediately visible before ACK and merges into the native history", async ({
  page,
}) => {
  const state = await fixture(page, { mode: "slow" });
  await input(page).fill("Sofort sichtbar");
  await send(page).click();
  await expect(page.getByLabel("Chatverlauf")).toContainText("Sofort sichtbar");
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "Wird übergeben",
  );
  await expect.poll(() => Boolean(state.release)).toBe(true);
  state.release();
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "An TUI gesendet",
  );
  await expect(input(page)).toHaveValue("");
  state.messages.push({ id: "native-1", role: "user", text: "Sofort sichtbar" });
  state.publish();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  await expect(
    page.getByRole("article", { name: "Deine Nachricht", exact: true }),
  ).toHaveCount(1);
});

test("lost ACK reconciles after reload without a second POST", async ({ page }) => {
  const state = await fixture(page, { mode: "lost-ack" });
  await input(page).fill("Nur einmal");
  await send(page).click();
  await expect.poll(() => state.inputs.length).toBe(1);
  await page.reload();
  await expect(input(page)).toHaveValue("");
  await expect(page.getByLabel("Chatverlauf")).toContainText("Nur einmal");
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "An TUI gesendet",
  );
  expect(state.inputs).toHaveLength(1);
});

test("absent receipt stays queued across reload and explicit retry reuses ID", async ({
  page,
}) => {
  const state = await fixture(page, { mode: "offline" });
  await input(page).fill("Später senden");
  await send(page).click();
  await expect.poll(() => state.inputs.length).toBe(1);
  await page.reload();
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "Wartet auf Übergabe",
  );
  expect(state.inputs).toHaveLength(1);
  await page.getByRole("button", { name: "Übergabe erneut versuchen" }).click();
  await expect.poll(() => state.inputs.length).toBe(2);
  expect(state.inputs[1]).toEqual(state.inputs[0]);
});

test("uncertain native input never retries automatically and returns as a draft only on request", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, { mode: "uncertain" });
  await input(page).fill("Vielleicht bereits übergeben");
  await send(page).click();
  await expect.poll(() => state.inputs.length).toBe(1);
  await page.reload();
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "Zustellung unklar",
  );
  // Chat never blocks: the composer is free, the text stays on the notice.
  await expect(input(page)).not.toHaveAttribute("readonly");
  await expect(input(page)).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Übergabe erneut versuchen" }),
  ).toHaveCount(0);
  await expect(
    page.getByText(/Neu zustellen prüft zuerst, ob die Nachricht angekommen ist/),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/mobile-delivery-uncertain.png" });
  await page.getByRole("button", { name: "Nach Prüfung als Entwurf übernehmen" }).click();
  await expect(input(page)).not.toHaveAttribute("readonly");
  await expect(input(page)).toHaveValue("Vielleicht bereits übergeben");
  expect(state.inputs).toHaveLength(1);
});

test("rapid typing keeps every character before reload", async ({ page }) => {
  await fixture(page);
  await input(page).pressSequentially("Schnell getippt, vollständig gespeichert.");
  await expect(input(page)).toHaveValue("Schnell getippt, vollständig gespeichert.");
  await page.reload();
  await expect(input(page)).toHaveValue("Schnell getippt, vollständig gespeichert.");
});

test("unavailable local storage retains text and never sends", async ({ page }) => {
  const state = await fixture(page);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await input(page).fill("Nicht verlieren");
  await expect(
    page.getByRole("alert").filter({ hasText: "nicht gespeichert" }),
  ).toBeVisible();
  await send(page).click();
  await expect(input(page)).toHaveValue("Nicht verlieren");
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  expect(state.inputs).toEqual([]);
});

test("strong fallback message IDs send when randomUUID is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    crypto.randomUUID = undefined;
  });
  const state = await fixture(page);
  await input(page).fill("Bleibt hier");
  await send(page).click();
  await expect(input(page)).toHaveValue("");
  expect(state.inputs).toHaveLength(1);
  expect(state.inputs[0].deliveryId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

test("legacy delivery cards stay expandable above current history while new sends remain visible", async ({
  page,
}) => {
  const state = await fixture(page);
  await input(page).fill("Old stored notice");
  await send(page).click();
  await expect(input(page)).toHaveValue("");
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("agentpier.chat.v1:") || key.includes(":journal:")) continue;
      const value = JSON.parse(localStorage.getItem(key));
      for (const item of value.recent) delete item.clientCreatedAt;
      localStorage.setItem(key, JSON.stringify(value));
    }
  });
  state.messages = [
    { id: "current-answer", role: "assistant", text: "Latest native answer" },
  ];
  await page.reload();
  const saved = page.locator(".chat-delivery-saved");
  await expect(saved.locator("summary")).toContainText(
    "Gespeicherte Zustellungsanzeigen (1)",
  );
  await expect(page.getByText("Old stored notice", { exact: true })).not.toBeVisible();
  await expect(page.getByText("Latest native answer", { exact: true })).toBeVisible();
  await saved.locator("summary").click();
  await expect(saved).toContainText("Old stored notice");
  await expect(saved).toContainText("An TUI gesendet");
  await saved.locator("summary").click();
  await input(page).fill("Fresh outgoing message");
  await send(page).click();
  await expect(input(page)).toHaveValue("");
  await expect(page.getByText("Fresh outgoing message", { exact: true })).toBeVisible();
  expect(state.inputs).toHaveLength(2);
  await page.screenshot({ path: ".cache/chat-saved-notices.png" });
});

test("Claude absorbed mid-turn messages remove the handoff notice without another delivery", async ({
  page,
}) => {
  const { normalizeClaude } =
    await import("../../server/features/chat/history-parsers.js");
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  const text = "Use the staging environment";
  await input(page).fill(text);
  await send(page).click();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
  const queue = { type: "queue-operation", operation: "enqueue", content: text };
  state.messages = normalizeClaude([queue]).messages;
  await state.publish();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
  state.messages = normalizeClaude([
    queue,
    {
      type: "attachment",
      uuid: "attachment",
      timestamp: await page.evaluate(() => new Date().toISOString()),
      attachment: {
        type: "queued_command",
        source_uuid: "human-message",
        prompt: text,
        commandMode: "prompt",
        origin: { kind: "human" },
      },
    },
  ]).messages;
  await state.publish();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  await expect(page.locator(".chat-message.user")).toHaveCount(1);
  await expect(page.locator(".chat-message.user")).toContainText(text);
  await page.reload();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  expect(state.inputs).toHaveLength(1);
});

test("Claude image chips reconcile the uploaded path without a duplicate pending message", async ({
  page,
}) => {
  const { normalizeClaude } =
    await import("../../server/features/chat/history-parsers.js");
  const state = await fixture(page);
  const path = "/fixture/uploads/screenshot.png";
  await input(page).fill(path);
  await send(page).click();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
  state.messages = normalizeClaude([
    {
      type: "user",
      uuid: "image",
      promptId: "prompt",
      origin: { kind: "human" },
      imagePasteIds: [17],
      message: { content: [{ type: "text", text: "[Image #17]" }, { type: "image" }] },
    },
    {
      type: "user",
      uuid: "source",
      promptId: "prompt",
      isMeta: true,
      turnCompanion: true,
      message: { content: [{ type: "text", text: `[Image: source: ${path}]` }] },
    },
  ]).messages;
  await state.publish();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  await expect(page.locator(".chat-message.user")).toHaveCount(1);
  await expect(page.locator(".chat-message.user")).toContainText(path);
  await page.reload();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  expect(state.inputs).toHaveLength(1);
});

// Claude Code 2.1.288+ writes longer bracketed pastes with this wrapper (synthetic text).
const pasted = ["First line", "Second line", "Third line", "Fourth line", "Fifth line"];
const wrapped = (id = "e8ae") =>
  `\n\n<pasted_content id="${id}">\n${pasted.join("\n")}\n</pasted_content id="${id}">\n`;
for (const copy of [
  { locale: "de-DE", label: "Nachricht", send: "Senden", mine: "Deine Nachricht" },
  { locale: "en-GB", label: "Message", send: "Send", mine: "Your message" },
])
  test.describe(copy.locale, () => {
    test.use({ locale: copy.locale });
    test("a pasted multi-line message appears once without Claude's paste wrapper", async ({
      page,
    }) => {
      const { normalizeClaude } =
        await import("../../server/features/chat/history-parsers.js");
      const state = await fixture(page, { label: copy.label });
      await page.getByLabel(copy.label, { exact: true }).fill(pasted.join("\n"));
      await page.getByRole("button", { name: copy.send, exact: true }).click();
      await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
      state.messages = normalizeClaude([
        {
          type: "user",
          uuid: "pasted",
          timestamp: new Date(Date.now() + 1000).toISOString(),
          message: { role: "user", content: wrapped() },
        },
      ]).messages;
      await state.publish();
      await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
      await expect(page.locator(".chat-delivery-status")).toHaveCount(0);
      const mine = page.getByRole("article", { name: copy.mine, exact: true });
      await expect(mine).toHaveCount(1);
      await expect(mine).toContainText("Fifth line");
      await expect(page.locator("body")).not.toContainText("pasted_content");
      expect(state.inputs).toHaveLength(1);
    });
  });

test("a cached wrapped row from before the server fix still clears the handoff notice", async ({
  page,
}) => {
  const state = await fixture(page);
  await input(page).fill(pasted.join("\n"));
  await send(page).click();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
  state.messages = [
    { id: "cached", role: "user", text: wrapped("0874"), timestamp: Date.now() + 1000 },
  ];
  await state.publish();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  await expect(page.locator(".chat-delivery-status")).toHaveCount(0);
});

// Claude Code 2.1.335 records a prompt queued during a turn without newlines around
// the tags, and a pasted tab as four spaces (synthetic terminal output).
test("a queued paste of terminal output clears its handoff notice", async ({ page }) => {
  const { normalizeClaude } =
    await import("../../server/features/chat/history-parsers.js");
  const lines = [
    "/tmp/demo/check.sh finish   ",
    "== 1 state (ok)  ",
    "  - uid 501\tvault: ok ",
  ];
  const state = await fixture(page);
  await input(page).fill(lines.join("\n"));
  await send(page).click();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
  const stored = lines.join("\n").replaceAll("\t", "    ");
  state.messages = normalizeClaude([
    {
      type: "user",
      uuid: "queued",
      timestamp: new Date(Date.now() + 1000).toISOString(),
      message: {
        role: "user",
        content: `<pasted_content id="f8a6">\n${stored}\n</pasted_content id="f8a6">`,
      },
    },
  ]).messages;
  await state.publish();
  await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
  await expect(page.locator(".chat-delivery-status")).toHaveCount(0);
  await expect(page.locator(".chat-message.user")).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText("pasted_content");
});

// Claude Code bash mode records `! ls` as <bash-input> plus a <bash-stdout> record.
for (const copy of [
  { locale: "de-DE", label: "Nachricht", send: "Senden", mine: "Deine Nachricht" },
  { locale: "en-GB", label: "Message", send: "Send", mine: "Your message" },
])
  test.describe(copy.locale, () => {
    test.use({ locale: copy.locale });
    test("a bash-mode command clears its notice and shows its output as shell output", async ({
      page,
    }) => {
      const { normalizeClaude } =
        await import("../../server/features/chat/history-parsers.js");
      const state = await fixture(page, { label: copy.label });
      await page.getByLabel(copy.label, { exact: true }).fill("!ls -a");
      await page.getByRole("button", { name: copy.send, exact: true }).click();
      await expect(page.locator(".chat-delivery-message")).toHaveCount(1);
      const at = (offset) => new Date(Date.now() + offset).toISOString();
      state.messages = normalizeClaude([
        {
          type: "user",
          uuid: "bash",
          timestamp: at(1000),
          message: { role: "user", content: "<bash-input> ls -a</bash-input>" },
        },
        {
          type: "user",
          uuid: "bash-output",
          timestamp: at(1001),
          message: {
            role: "user",
            content:
              "<bash-stdout>README.md\nsrc</bash-stdout><bash-stderr>\nShell cwd was reset</bash-stderr>",
          },
        },
      ]).messages;
      await state.publish();
      await expect(page.locator(".chat-delivery-message")).toHaveCount(0);
      await expect(page.locator(".chat-delivery-status")).toHaveCount(0);
      const mine = page.getByRole("article", { name: copy.mine, exact: true });
      await expect(mine).toHaveCount(1);
      await expect(mine).toContainText("! ls -a");
      await expect(page.locator(".chat-tool-group")).toHaveCount(0);
      const output = page.locator("details.chat-tool[open]");
      await expect(output.locator("summary")).toContainText(
        copy.locale === "en-GB" ? "Shell output" : "Shell-Ausgabe",
      );
      await expect(output.locator(".tool-output-label")).toHaveText(
        copy.locale === "en-GB"
          ? ["Standard output", "Error output"]
          : ["Standardausgabe", "Fehlerausgabe"],
      );
      await expect(output).toContainText("README.md");
      await expect(output).toContainText("Shell cwd was reset");
      await expect(page.locator("body")).not.toContainText("bash-");
      // Long output keeps its newest part and says what was left out; an agent's
      // own tool row still starts closed inside its activity group.
      const lines = Array.from({ length: 5000 }, (_, i) => `entry ${i}`).join("\n");
      state.messages = [
        ...state.messages.filter((message) => message.id !== "bash-output"),
        ...normalizeClaude([
          {
            type: "user",
            uuid: "long-output",
            timestamp: at(1002),
            message: { role: "user", content: `<bash-stdout>${lines}</bash-stdout>` },
          },
          {
            type: "assistant",
            uuid: "agent",
            timestamp: at(1003),
            message: {
              role: "assistant",
              content: [{ type: "tool_use", id: "call", name: "Bash", input: {} }],
            },
          },
        ]).messages,
      ];
      await state.publish();
      const long = page.locator('details.chat-tool[data-message-id="long-output"]');
      await expect(long).toHaveAttribute("open", "");
      await expect(long.locator(".tool-output-omitted")).toContainText(
        copy.locale === "en-GB"
          ? "Earlier output omitted ("
          : "Ältere Ausgabe ausgelassen (",
      );
      await expect(long.locator(".tool-output-label")).toHaveText([
        copy.locale === "en-GB" ? "Standard output" : "Standardausgabe",
      ]);
      await expect(page.locator("body")).not.toContainText('{"stdout"');
      await page.locator(".chat-tool-group > .activity-row-head").click();
      const agent = page.locator('details.chat-tool[data-message-id="call"]');
      await expect(agent).toBeVisible();
      await expect(agent).not.toHaveAttribute("open");
      expect(state.inputs).toHaveLength(1);
    });
  });

const focused = (page) =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
const delivered = (page) =>
  expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "An TUI gesendet",
  );

test("desktop Enter keeps the composer focused while sending and after unlock", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await fixture(page, { mode: "slow" });
  await input(page).click();
  await input(page).fill("Fokus bleibt");
  await input(page).press("Enter");
  await expect.poll(() => Boolean(state.release)).toBe(true);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveAttribute("readonly", "");
  state.release();
  await delivered(page);
  await expect(input(page)).toBeFocused();
  await page.keyboard.type("weiter");
  await expect(input(page)).toHaveValue("weiter");
  expect(state.inputs).toHaveLength(1);
});

test("desktop double Enter during sending posts a single input", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await fixture(page, { mode: "slow" });
  await input(page).click();
  await input(page).fill("Nur einmal");
  await input(page).press("Enter");
  await expect.poll(() => Boolean(state.release)).toBe(true);
  await input(page).press("Enter");
  await input(page).press("Enter");
  state.release();
  await delivered(page);
  expect(state.inputs).toHaveLength(1);
});

test("desktop Send button click returns focus to the composer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await fixture(page, { mode: "slow" });
  await input(page).fill("Per Button");
  await send(page).click();
  await expect.poll(() => Boolean(state.release)).toBe(true);
  state.release();
  await delivered(page);
  await expect(input(page)).toBeFocused();
});

test("desktop focus moved elsewhere while sending is not stolen back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await fixture(page, { mode: "slow" });
  await input(page).click();
  await input(page).fill("Nicht stehlen");
  await input(page).press("Enter");
  await expect.poll(() => Boolean(state.release)).toBe(true);
  await page.evaluate(() => {
    const other = document.createElement("input");
    other.setAttribute("aria-label", "Anderes Feld");
    document.body.append(other);
    other.focus();
  });
  state.release();
  await delivered(page);
  expect(await focused(page)).toBe("Anderes Feld");
});

test("mobile layout does not force composer focus after sending", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, { mode: "slow" });
  await input(page).fill("Mobil");
  await send(page).click();
  await expect.poll(() => Boolean(state.release)).toBe(true);
  state.release();
  await delivered(page);
  await expect(input(page)).not.toBeFocused();
});

test("without the live channel a pending delivery is still checked", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page, { mode: "uncertain" });
  liveStub.refuse();
  await input(page).fill("Ohne Kanal");
  await send(page).click();
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "Zustellung unklar",
  );
  state.receipt = "handed-off";
  await expect(page.getByRole("status", { name: "Nachrichtenzustellung" })).toContainText(
    "An TUI gesendet",
    { timeout: 15000 },
  );
});
