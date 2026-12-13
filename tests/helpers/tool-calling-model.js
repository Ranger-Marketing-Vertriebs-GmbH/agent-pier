import http from "node:http";

/**
 * A stand-in model for the real-CLI contracts: it asks once for the first tool whose
 * name matches `pattern`, then ends the turn. It speaks the three wire APIs the coding
 * CLIs use: Anthropic Messages (Claude Code), OpenAI Responses (Codex, through its
 * code-mode `exec` tool) and Chat Completions (OpenCode's openai-compatible
 * provider). `results` collects the tool results the CLI sent back; `tools` the tool
 * names it offered in its last request.
 */
export async function toolCallingModel({ pattern = /ping/ } = {}) {
  const results = [];
  let tools = [];
  let seq = 0;
  const sse = (res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    return (event, data) =>
      res.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
  };

  function anthropic(body, res) {
    const names = (body.tools ?? []).map((tool) => tool.name);
    if (names.length) tools = names;
    const answered = body.messages.flatMap((message) =>
      Array.isArray(message.content)
        ? message.content.filter((block) => block.type === "tool_result")
        : [],
    );
    results.push(...answered.slice(results.length).map((block) => block.content));
    const name = names.find((item) => pattern.test(item));
    const call = name && !answered.length;
    const block = call
      ? { type: "tool_use", id: `toolu_contract${++seq}`, name, input: {} }
      : { type: "text", text: "" };
    const stop = call ? "tool_use" : "end_turn";
    const message = {
      id: `msg_contract${++seq}`,
      type: "message",
      role: "assistant",
      model: body.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1 },
    };
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      const content = [call ? block : { type: "text", text: "done" }];
      return res.end(JSON.stringify({ ...message, content, stop_reason: stop }));
    }
    const send = sse(res);
    send("message_start", { type: "message_start", message });
    send("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: block,
    });
    send("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: call
        ? { type: "input_json_delta", partial_json: "{}" }
        : { type: "text_delta", text: "done" },
    });
    send("content_block_stop", { type: "content_block_stop", index: 0 });
    send("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stop, stop_sequence: null },
      usage: { output_tokens: 5 },
    });
    send("message_stop", { type: "message_stop" });
    res.end();
  }

  function responses(body, res) {
    const answered = (body.input ?? []).filter((item) => /call_output$/.test(item.type));
    results.push(...answered.slice(results.length).map((item) => item.output));
    const id = `resp_contract${++seq}`;
    // Codex offers MCP tools inside its code-mode `exec` tool, as `tools[name]`.
    const script =
      `const found = ALL_TOOLS.filter((t) => ${pattern}.test(t.name)).map((t) => t.name);\n` +
      'if (!found.length) text("NO TOOL");\n' +
      'else try { text(found[0] + " -> " + JSON.stringify(await tools[found[0]]({}))); }\n' +
      'catch (error) { text("ERROR " + found[0] + ": " + String(error)); }';
    const item = answered.length
      ? {
          type: "message",
          id: `msg_contract${seq}`,
          role: "assistant",
          content: [{ type: "output_text", text: "done" }],
        }
      : {
          type: "custom_tool_call",
          id: `ctc_contract${seq}`,
          call_id: `call_contract${seq}`,
          name: "exec",
          namespace: "functions",
          input: script,
        };
    const send = sse(res);
    send("response.created", { type: "response.created", response: { id } });
    send("response.output_item.done", { type: "response.output_item.done", item });
    send("response.completed", {
      type: "response.completed",
      response: {
        id,
        usage: {
          input_tokens: 10,
          input_tokens_details: null,
          output_tokens: 1,
          output_tokens_details: null,
          total_tokens: 11,
        },
      },
    });
    res.end();
  }

  function chat(body, res) {
    const names = (body.tools ?? []).map((tool) => tool.function?.name);
    if (names.length) tools = names;
    const answered = body.messages.filter((message) => message.role === "tool");
    results.push(...answered.slice(results.length).map((message) => message.content));
    const name = names.find((item) => pattern.test(item));
    const call = name && !answered.length;
    const base = {
      id: `chat_contract${++seq}`,
      object: "chat.completion.chunk",
      model: body.model,
    };
    const delta = call
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_contract${seq}`,
              type: "function",
              function: { name, arguments: "{}" },
            },
          ],
        }
      : { role: "assistant", content: "done" };
    const finish = call ? "tool_calls" : "stop";
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: delta, finish_reason: finish }],
        }),
      );
    }
    const send = sse(res);
    send(null, { ...base, choices: [{ index: 0, delta, finish_reason: null }] });
    send(null, { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
    res.write("data: [DONE]\n\n");
    res.end();
  }

  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    const route = req.url.split("?")[0];
    if (route.endsWith("/messages")) return anthropic(body, res);
    if (route.endsWith("/responses")) return responses(body, res);
    if (route.endsWith("/chat/completions")) return chat(body, res);
    if (route.endsWith("/count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 10 }));
    }
    res.writeHead(404, { "content-type": "application/json" }).end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    results,
    get tools() {
      return tools;
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
