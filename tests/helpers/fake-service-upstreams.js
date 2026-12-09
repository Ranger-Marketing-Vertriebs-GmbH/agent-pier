// Loopback stand-ins for the services agents reach through the service door: the
// Telegram Bot API, Brave Search and Deepgram's batch endpoint. Each records every
// request as `{ method, path, headers, bodySize }` (recorded when it arrives; `bodySize`
// counts once its body has ended) and never echoes a credential. `t.after` closes the
// server, its sockets and any long poll still waiting.
import http from "node:http";

/**
 * A loopback server whose `answer(req, res, entry, body)` runs once the request body has
 * ended. Answers `{ origin, port, requests, server, pending }`; `pending` counts
 * requests not answered yet.
 */
async function startFake(t, answer) {
  const requests = [];
  const sockets = new Set();
  const timers = new Set();
  const state = { pending: 0 };
  const server = http.createServer((req, res) => {
    const entry = {
      method: req.method,
      path: req.url,
      headers: req.headers,
      bodySize: 0,
    };
    requests.push(entry);
    state.pending += 1;
    res.once("close", () => (state.pending -= 1));
    req.on("error", () => {});
    res.on("error", () => {});
    const chunks = [];
    req.on("data", (chunk) => {
      entry.bodySize += chunk.length;
      // Only small bodies are kept for the answer; uploads are counted, not kept.
      if (entry.bodySize <= 65_536) chunks.push(chunk);
    });
    req.on("end", () => {
      const later = (ms, fn) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          fn();
        }, ms);
        timers.add(timer);
        res.once("close", () => {
          clearTimeout(timer);
          timers.delete(timer);
        });
      };
      answer(req, res, entry, Buffer.concat(chunks), later);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  t.after(
    () =>
      new Promise((resolve) => {
        for (const timer of timers) clearTimeout(timer);
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  );
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    requests,
    server,
    get pending() {
      return state.pending;
    },
  };
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

// The `timeout` of a getUpdates call, from its query or its JSON or form body.
function pollTimeout(url, body) {
  const fromQuery = url.searchParams.get("timeout");
  if (fromQuery !== null) return Number(fromQuery) || 0;
  const text = body.toString("utf8");
  try {
    return Number(JSON.parse(text).timeout) || 0;
  } catch {
    return Number(new URLSearchParams(text).get("timeout")) || 0;
  }
}

/**
 * The Telegram Bot API: `/bot<token>/<method>` and `/file/bot<token>/<path>`.
 * `getUpdates` answers an empty list after its `timeout` seconds times `scale` (ms per
 * second); `getMe`, `sendMessage`, `getFile` and `sendDocument` answer at once; a file
 * download answers `fileBytes` bytes. Anything else is Telegram's 404.
 */
export async function startFakeBotApi(t, { scale = 1000, fileBytes = 4096 } = {}) {
  let messageId = 0;
  return startFake(t, (req, res, entry, body, later) => {
    const url = new URL(req.url, "http://fake");
    const segments = url.pathname.split("/").slice(1);
    if (segments[0] === "file" && segments[1]?.startsWith("bot") && segments.length > 2) {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": fileBytes,
      });
      return res.end(Buffer.alloc(fileBytes, 7));
    }
    const [bot, method] = segments;
    if (!bot?.startsWith("bot") || segments.length !== 2)
      return json(res, 404, { ok: false, error_code: 404, description: "Not Found" });
    const botId = Number(bot.slice(3).split(":")[0]);
    switch (method) {
      case "getUpdates":
        return later(pollTimeout(url, body) * scale, () =>
          json(res, 200, { ok: true, result: [] }),
        );
      case "getMe":
        return json(res, 200, {
          ok: true,
          result: { id: botId, is_bot: true, first_name: "Fake", username: "fake_bot" },
        });
      case "sendMessage":
        messageId += 1;
        return json(res, 200, {
          ok: true,
          result: { message_id: messageId, date: 0, chat: { id: 100, type: "private" } },
        });
      case "getFile":
        return json(res, 200, {
          ok: true,
          result: {
            file_id: "file-one",
            file_unique_id: "file-one-unique",
            file_size: fileBytes,
            file_path: "documents/file_1.pdf",
          },
        });
      case "sendDocument":
        messageId += 1;
        return json(res, 200, {
          ok: true,
          result: {
            message_id: messageId,
            date: 0,
            chat: { id: 100, type: "private" },
            document: { file_id: "doc-one", file_size: entry.bodySize },
          },
        });
      default:
        return json(res, 404, { ok: false, error_code: 404, description: "Not Found" });
    }
  });
}

/** Brave Search: `/res/v1/web/search` (two hits) and `/res/v1/llm/context`. */
export async function startFakeBrave(t) {
  return startFake(t, (req, res) => {
    const url = new URL(req.url, "http://fake");
    if (url.pathname === "/res/v1/web/search")
      return json(res, 200, {
        type: "search",
        web: {
          results: [
            {
              title: "First hit",
              url: "https://example.org/one",
              description: `About ${url.searchParams.get("q")}`,
            },
            { title: "Second hit", url: "https://example.org/two", description: "More" },
          ],
        },
      });
    if (url.pathname === "/res/v1/llm/context")
      return json(res, 200, {
        grounding: { generic: [{ title: "Context", url: "https://example.org/ctx" }] },
      });
    return json(res, 404, { type: "ErrorResponse", error: { status: 404 } });
  });
}

/** Deepgram's batch endpoint: `POST /v1/listen` answers one transcript. */
export async function startFakeDeepgram(t) {
  return startFake(t, (req, res) => {
    const url = new URL(req.url, "http://fake");
    if (req.method !== "POST" || url.pathname !== "/v1/listen")
      return json(res, 404, { err_code: "NOT_FOUND" });
    return json(res, 200, {
      metadata: { duration: 1.5 },
      results: { channels: [{ alternatives: [{ transcript: "Hallo Welt." }] }] },
    });
  });
}
