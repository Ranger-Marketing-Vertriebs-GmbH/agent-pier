// A loopback stand-in for a model provider in model door tests: one HTTP server that
// answers Anthropic Messages, OpenAI Responses and Chat Completions (streamed or not),
// model lists and token counts by the request path's last segments, and records every
// request with its headers and body. Every answer's text is ANSWER. With `handler`, each
// request goes to `handler(req, res, entry)` as it arrives, its body unread: load tests
// stream, count and hold bodies themselves. Records bind to it through `originFor`.
import http from "node:http";

export const ANSWER = "DOOR-OK";

const frames = (events) =>
  events
    .map(([event, data]) =>
      event
        ? `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
        : `data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
    )
    .join("");

function messagesStream(model) {
  return frames([
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_door",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: ANSWER },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 3 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ]);
}

const message = (model) => ({
  id: "msg_door",
  type: "message",
  role: "assistant",
  model,
  content: [{ type: "text", text: ANSWER }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 12, output_tokens: 3 },
});

const responseObject = (model, status, output = []) => ({
  id: "resp_door",
  object: "response",
  created_at: 1791331200,
  model,
  status,
  output,
  ...(status === "completed"
    ? {
        usage: {
          input_tokens: 12,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 3,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 15,
        },
      }
    : {}),
});

function responsesStream(model) {
  let n = 0;
  const ev = (type, data) => [type, { type, sequence_number: n++, ...data }];
  const text = { type: "output_text", text: ANSWER, annotations: [] };
  const item = { type: "message", id: "msg_door", role: "assistant" };
  const at = { item_id: "msg_door", output_index: 0, content_index: 0 };
  const done = { ...item, status: "completed", content: [text] };
  return frames([
    ev("response.created", { response: responseObject(model, "in_progress") }),
    ev("response.in_progress", { response: responseObject(model, "in_progress") }),
    ev("response.output_item.added", {
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    }),
    ev("response.content_part.added", { ...at, part: { ...text, text: "" } }),
    ev("response.output_text.delta", { ...at, delta: ANSWER }),
    ev("response.output_text.done", { ...at, text: ANSWER }),
    ev("response.content_part.done", { ...at, part: text }),
    ev("response.output_item.done", { output_index: 0, item: done }),
    ev("response.completed", { response: responseObject(model, "completed", [done]) }),
  ]);
}

function chatStream(model) {
  const chunk = (delta, finish_reason = null) => [
    null,
    {
      id: "chatcmpl-door",
      object: "chat.completion.chunk",
      created: 1791331200,
      model,
      choices: [{ index: 0, delta, logprobs: null, finish_reason }],
    },
  ];
  return frames([
    chunk({ role: "assistant", content: "" }),
    chunk({ content: ANSWER }),
    chunk({}, "stop"),
    [
      null,
      {
        id: "chatcmpl-door",
        object: "chat.completion.chunk",
        created: 1791331200,
        model,
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
      },
    ],
    [null, "[DONE]"],
  ]);
}

const chatCompletion = (model) => ({
  id: "chatcmpl-door",
  object: "chat.completion",
  created: 1791331200,
  model,
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: ANSWER },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
});

function send(res, status, type, text) {
  res.writeHead(status, {
    "content-type": type,
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}
const json = (res, status, value) =>
  send(res, status, "application/json", JSON.stringify(value));
const sse = (res, text) => send(res, 200, "text/event-stream", text);

// The protocol a request path asks for, by its last segments.
export function protocolOf(pathname) {
  if (pathname.endsWith("/messages/count_tokens")) return "count";
  if (pathname.endsWith("/messages")) return "messages";
  if (pathname.endsWith("/responses")) return "responses";
  if (pathname.endsWith("/chat/completions")) return "chat";
  if (pathname.endsWith("/models")) return "models";
  return null;
}

function answer(req, res, entry) {
  let body = {};
  try {
    body = entry.body ? JSON.parse(entry.body) : {};
  } catch {}
  const model = typeof body.model === "string" ? body.model : "door-model";
  const stream = body.stream === true;
  switch (protocolOf(new URL(req.url, "http://x").pathname)) {
    case "count":
      return json(res, 200, { input_tokens: 12 });
    case "messages":
      return stream ? sse(res, messagesStream(model)) : json(res, 200, message(model));
    case "responses":
      return stream
        ? sse(res, responsesStream(model))
        : json(res, 200, responseObject(model, "completed"));
    case "chat":
      return stream ? sse(res, chatStream(model)) : json(res, 200, chatCompletion(model));
    case "models":
      return json(res, 200, { object: "list", data: [] });
    default:
      return json(res, 404, { error: { type: "not_found_error", message: "no route" } });
  }
}

/**
 * Starts the fake provider on 127.0.0.1; `{ origin, port, requests, server }`. Closed
 * (with every connection) by `t.after`, or by `world.after` for a file's shared world.
 */
export async function startFakeModelProvider(t, { handler } = {}) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: null,
    };
    requests.push(entry);
    req.on("error", () => {});
    res.on("error", () => {});
    if (handler) return handler(req, res, entry);
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      entry.body = Buffer.concat(chunks).toString("utf8");
      answer(req, res, entry);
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
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  );
  return { origin: `http://127.0.0.1:${port}`, port, requests, server };
}
