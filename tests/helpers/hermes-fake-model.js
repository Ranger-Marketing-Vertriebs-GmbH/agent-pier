import http from "node:http";

// A deterministic OpenAI-compatible model for the native Hermes contracts (taken from
// the Hermes runtime spike, docs/research/hermes-runtime-spike.md), served in the test
// process on a loopback port: no account, no network. The last user message decides:
// - "RUN: <command>" asks for the `terminal` tool with that command;
// - "CALL: <tool> <JSON arguments>" asks for that tool, when the request offers it
//   (an auxiliary call without tools, such as a chat title, gets the echo);
// - "FORCE: <tool> <JSON arguments>" asks for that tool whether or not the request
//   offers it, as a model that names a tool it was not given would, when the request
//   offers any tool;
// - "ASK: <question>" asks the person with the `clarify` tool, offering staging and
//   prod;
// - a clarify result is answered "ANSWERED: <the person's answer>", any other tool
//   result "TOOL_DONE: <result>" (its first 400 characters, of the data inside
//   Hermes's `<untrusted_tool_result>` envelope when a web, browser or MCP result
//   comes in one);
// - a request that offers no tools (a one-shot call such as the nightly dream) whose
//   last user message has a line "DREAM_REPLY: <json>" is answered with the last
//   such <json>;
// - Hermes's request to guess the person's next message (agent/prompt_suggestion.py
//   PROMPT) is answered with `suggestion`, when one is given;
// - "SLOW" streams the echo one word every `slowMs`, then 40 more ticks;
// - anything else is answered "ECHO: <message>".
const text = (content) =>
  typeof content === "string"
    ? content
    : (content || []).map((part) => part?.text || "").join("");

function answer(body, suggestion) {
  const messages = body.messages || [];
  const last = messages[messages.length - 1] || {};
  if (last.role === "tool") {
    const whole = text(last.content);
    // Hermes wraps larger web, browser and MCP results in a notice (agent/
    // tool_dispatch_helpers.py); the echo shows the data it frames.
    const framed =
      /^<untrusted_tool_result [^>]*>\n[^\n]*\n\n([\s\S]*?)\n<\/untrusted_tool_result>/.exec(
        whole,
      );
    const result = framed ? framed[1] : whole;
    const answered = /"user_response":\s*"([^"]*)"/.exec(result);
    return {
      reply: answered ? `ANSWERED: ${answered[1]}` : `TOOL_DONE: ${result.slice(0, 400)}`,
    };
  }
  const said = text(last.content);
  if (suggestion && said.startsWith("Predict the next message the user will type"))
    return { reply: suggestion };
  const dream = [...said.matchAll(/DREAM_REPLY: (.*)$/gm)].at(-1);
  if (dream && !(body.tools || []).length) return { reply: dream[1] };
  const call = said.match(/CALL: (\S+) (.*)$/m);
  const offered = (body.tools || []).map((tool) => tool?.function?.name);
  if (call && offered.includes(call[1]))
    return {
      tool: {
        id: `call_${Date.now()}`,
        type: "function",
        function: { name: call[1], arguments: call[2] },
      },
    };
  const forced = said.match(/FORCE: (\S+) (.*)$/m);
  if (forced && offered.length)
    return {
      tool: {
        id: `call_${Date.now()}`,
        type: "function",
        function: { name: forced[1], arguments: forced[2] },
      },
    };
  const ask = said.match(/ASK: (.*)$/m);
  if (ask)
    return {
      tool: {
        id: `call_${Date.now()}`,
        type: "function",
        function: {
          name: "clarify",
          arguments: JSON.stringify({
            questions: [{ question: ask[1], choices: ["staging", "prod"] }],
          }),
        },
      },
    };
  const run = said.match(/RUN: (.*)$/m);
  if (run)
    return {
      tool: {
        id: `call_${Date.now()}`,
        type: "function",
        function: { name: "terminal", arguments: JSON.stringify({ command: run[1] }) },
      },
    };
  return { reply: `ECHO: ${said.slice(-120)}`, slow: /SLOW/.test(said) };
}

/**
 * Starts the model; resolves `{ baseUrl, requests, close() }`. Each request records
 * its `url`, `body` and `headers`; each answer reports `promptTokens` prompt tokens
 * (default 10), `cachedTokens` of them read from the prompt cache. `rejectStreamOptions` refuses a streamed request that asks for usage
 * (`stream_options`) with a 400 naming the field, as strict endpoints do (an endpoint
 * whose Chat Completions options turn streamUsage off).
 */
export async function startFakeModel({
  slowMs = 500,
  promptTokens = 10,
  cachedTokens = 0,
  suggestion = null,
  rejectStreamOptions = false,
} = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      if (req.url.endsWith("/models")) {
        res.setHeader("content-type", "application/json");
        return res.end(
          JSON.stringify({ object: "list", data: [{ id: "fake-1", object: "model" }] }),
        );
      }
      let body = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        /* An unreadable request is answered like an empty one. */
      }
      requests.push({ url: req.url, body, headers: { ...req.headers } });
      if (rejectStreamOptions && body.stream && body.stream_options) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            error: { message: "Unrecognized request argument: stream_options" },
          }),
        );
      }
      const { reply, tool, slow } = answer(body, suggestion);
      const model = body.model || "fake-1";
      const usage = {
        prompt_tokens: promptTokens,
        completion_tokens: 5,
        total_tokens: promptTokens + 5,
        ...(cachedTokens && { prompt_tokens_details: { cached_tokens: cachedTokens } }),
      };
      if (!body.stream) {
        res.setHeader("content-type", "application/json");
        return res.end(
          JSON.stringify({
            id: "c1",
            object: "chat.completion",
            created: 1,
            model,
            choices: [
              {
                index: 0,
                finish_reason: tool ? "tool_calls" : "stop",
                message: {
                  role: "assistant",
                  content: reply ?? null,
                  tool_calls: tool && [tool],
                },
              },
            ],
            usage,
          }),
        );
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const base = { id: "c1", object: "chat.completion.chunk", created: 1, model };
      const send = (chunk) =>
        res.write(`data: ${JSON.stringify({ ...base, ...chunk })}\n\n`);
      if (tool) {
        send({
          choices: [
            {
              index: 0,
              delta: { role: "assistant", tool_calls: [{ index: 0, ...tool }] },
            },
          ],
        });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        const parts = slow
          ? reply.split(" ").concat(Array(40).fill(" tick"))
          : reply.match(/.{1,8}/gs) || [""];
        for (const part of parts) {
          if (res.destroyed) return;
          send({ choices: [{ index: 0, delta: { content: part } }] });
          if (slow) await new Promise((resolve) => setTimeout(resolve, slowMs));
        }
        send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      }
      send({ choices: [], usage });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/**
 * The model for one test: `{ url, requests }`, closed after the test. `requests`
 * records each chat call as `{ url, body }`.
 */
export async function hermesFakeModel(t, options) {
  const model = await startFakeModel(options);
  t.after(() => model.close());
  return { url: model.baseUrl, requests: model.requests };
}
