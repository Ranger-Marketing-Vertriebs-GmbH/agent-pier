import test from "node:test";
import assert from "node:assert/strict";
import { TelegramClient } from "../../server/features/assistant-channels/telegram-client.js";
const token = "123456:abcdefghijklmnopqrstuv";
test("bot validation checks identity and refuses an existing webhook without modifying it", async () => {
  const called = [];
  const client = new TelegramClient({
    token,
    fetchImpl: async (url) => {
      called.push(new URL(url).pathname.split("/").at(-1));
      return Response.json({
        ok: true,
        result:
          called.length === 1
            ? { id: 123456, is_bot: true, username: "fixture_bot" }
            : { url: "https://existing.invalid/hook" },
      });
    },
  });
  await assert.rejects(client.identity(), { code: "TELEGRAM_WEBHOOK" });
  assert.deepEqual(called, ["getMe", "getWebhookInfo"]);
});
test("transport failure hides token URLs and remote rejection preserves retry evidence", async () => {
  const client = new TelegramClient({
    token,
    fetchImpl: async () => {
      throw Error(`failed https://api.telegram.org/bot${token}/sendMessage`);
    },
  });
  await assert.rejects(
    client.call("sendMessage", { chat_id: 42, text: "Hello" }),
    (e) => e.code === "DELIVERY_UNCERTAIN" && !String(e).includes(token),
  );
  const limited = new TelegramClient({
    token,
    fetchImpl: async () =>
      Response.json(
        {
          ok: false,
          error_code: 429,
          description: token,
          parameters: { retry_after: 2 },
        },
        { status: 429 },
      ),
  });
  await assert.rejects(
    limited.call("sendMessage", {}),
    (e) =>
      e.code === "TELEGRAM_RATE_LIMIT" &&
      e.retryAfter === 2 &&
      !String(e).includes(token),
  );
});
test("receipt and typing methods use the bounded Telegram transport", async () => {
  const client = new TelegramClient({
    token,
    fetchImpl: async () => Response.json({ ok: true, result: true }),
  });
  assert.equal(
    await client.call("setMessageReaction", {
      chat_id: 42,
      message_id: 1,
      reaction: [{ type: "emoji", emoji: "👀" }],
    }),
    true,
  );
  assert.equal(
    await client.call("sendChatAction", { chat_id: 42, action: "typing" }),
    true,
  );
});
test("a vault access sends the placeholder in place of the token", async () => {
  const urls = [];
  const access = {
    ref: "r",
    fetchImpl: async (url) => (
      urls.push(String(url)),
      Response.json({ ok: true, result: {} })
    ),
  };
  await new TelegramClient({ access }).call("getMe");
  assert.deepEqual(urls, ["https://api.telegram.org/botAGENTPIER_VAULT_TOKEN/getMe"]);
});
test("a download with a vault access names the placeholder once", async () => {
  const urls = [];
  const access = {
    ref: "r",
    fetchImpl: async (url) => {
      urls.push(String(url));
      return urls.length === 1
        ? Response.json({
            ok: true,
            result: { file_id: "f", file_size: 3, file_path: "photos/a.jpg" },
          })
        : new Response(Buffer.from("abc"));
    },
  };
  const body = await new TelegramClient({ access }).download("f", undefined, 100);
  assert.equal(body.toString(), "abc");
  assert.equal(urls.length, 2);
  assert.equal(urls[0], "https://api.telegram.org/botAGENTPIER_VAULT_TOKEN/getFile");
  assert.equal(
    urls[1],
    "https://api.telegram.org/file/botAGENTPIER_VAULT_TOKEN/photos/a.jpg",
  );
  assert.equal(urls[1].split("AGENTPIER_VAULT_TOKEN").length, 2);
});
test("neither or both of token and access is refused", () => {
  const access = { ref: "r", fetchImpl: async () => Response.json({ ok: true }) };
  assert.throws(() => new TelegramClient({}), { code: "TELEGRAM_TOKEN", status: 400 });
  assert.throws(() => new TelegramClient({ token, access }), {
    code: "TELEGRAM_TOKEN",
    status: 400,
  });
  assert.throws(() => new TelegramClient({ access: { ref: "r" } }), {
    code: "TELEGRAM_TOKEN",
  });
  assert.throws(() => new TelegramClient({ token: "no-token" }), {
    code: "TELEGRAM_TOKEN",
  });
  assert.equal(new TelegramClient({ access }).token, "AGENTPIER_VAULT_TOKEN");
  assert.equal(new TelegramClient({ access }).fetchImpl, access.fetchImpl);
});
