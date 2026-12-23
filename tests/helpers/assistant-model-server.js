import http from "node:http";

// OpenClaw's tool search (directory mode, runtime-config.js) sends only the core file
// tools, the direct-only tools and its controls (tool_search, tool_describe,
// dispatch_action) as schemas; every other OpenClaw and plugin tool is named in the
// system prompt's directory, which the model may call by its exact name. MCP tools
// are listed in neither: they are found by tool_search. 2026.12.18 writes the
// directory as one line ("Deferred tools: a, b, c") and lists the tools a run was
// granted later under its own heading, one "- name: description" a line; the
// rollback target 2026.11.13 writes "- name (owner): description" lines under
// "Available deferred-schema tools:".
const listHeadings = [
  "Available deferred-schema tools:",
  "Granted deferred tools, current until a later list replaces this one",
];
const directoryLine = /^Deferred tools: (.*)$/m;
const toolName = /^[A-Za-z0-9](?:[A-Za-z0-9_.:-]*[A-Za-z0-9_])?$/;
// The directory is read from any text of the request (Chat Completions messages,
// Responses instructions or input items), never from the tool schemas.
function* texts(value) {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value))
      if (key !== "tools") yield* texts(item);
}
function listedNames(text, heading) {
  const start = text.indexOf(heading);
  if (start < 0) return [];
  const names = [];
  for (const line of text.slice(start).split("\n").slice(1)) {
    // A name may hold colons and dots, but the colon before a description is not its.
    const match = /^- ([A-Za-z0-9](?:[A-Za-z0-9_.:-]*[A-Za-z0-9_])?)/.exec(line);
    if (!match) break;
    names.push(match[1]);
  }
  return names;
}
export function deferredToolNames(input) {
  const names = new Set();
  for (const text of texts(input)) {
    for (const heading of listHeadings)
      for (const name of listedNames(text, heading)) names.add(name);
    for (const name of directoryLine.exec(text)?.[1].split(", ") ?? [])
      if (toolName.test(name)) names.add(name);
  }
  return [...names];
}
// The tools a request lets the model call by name: its schemas and its directory.
export const offeredToolNames = (input) => [
  ...(input?.tools || []).map((t) => t.function?.name ?? t.name),
  ...deferredToolNames(input),
];
export const toolSearchControls = ["tool_search", "tool_describe", "dispatch_action"];
// The granted tools a request offers, in either form, without tool search's controls.
export const grantedToolNames = (input) =>
  offeredToolNames(input).filter((name) => !toolSearchControls.includes(name));
// The tool names a tool_search result names (`"name":"…"`, JSON-quoted or not).
export const searchedToolNames = (text) =>
  [...String(text ?? "").matchAll(/\\*"name\\*":\s*\\*"([^"\\]+)/g)].map((m) => m[1]);
const searchCallId = "tool_search-call";
// The tool names this session's `discover` search returned (assistantModelServer).
export const discoveredToolNames = (requests) => {
  const messages = requests.flatMap((r) => r.messages || []);
  // OpenClaw may rewrite a call's id: follow the ids of the replayed search calls.
  const searches = new Set([
    searchCallId,
    ...messages
      .flatMap((m) => m.tool_calls || [])
      .filter((c) => c.function?.name === "tool_search")
      .map((c) => c.id),
  ]);
  return discoveredIn(messages, searches);
};
const discoveredIn = (messages, searches) => [
  ...new Set(
    messages
      .filter((m) => m.role === "tool" && searches.has(m.tool_call_id))
      .flatMap((m) =>
        searchedToolNames(
          typeof m.content === "string" ? m.content : JSON.stringify(m.content),
        ),
      ),
  ),
];
// By default the model calls `session_status` once; `tool` names another tool (with its
// arguments) to call once instead, or `repeat` times in a row when the call names it,
// when that tool is offered (offeredToolNames). `tool` may also be a function of the
// request returning such a call, or null for a plain reply. With `discover` (a
// query), a session's model first calls tool_search with it, as a model looks for MCP
// tools that the directory does not list, and may then call a tool the search returned.
// `reply` (a function of the request) answers a request itself: a string is the reply
// text, `{ status }` an HTTP error and `{ hang: true }` no answer at all; undefined
// leaves the request to the rules above.
export async function assistantModelServer({
  tool = { name: "session_status", arguments: {} },
  discover,
  reply,
} = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let bytes = "";
    for await (const part of req) bytes += part;
    // A probe without a chat request body (OpenClaw checks models on some paths).
    if (!bytes) return res.writeHead(404).end();
    const input = JSON.parse(bytes);
    requests.push(input);
    // A held turn never answers; OpenClaw's resume of it after a restart does.
    const said = (text) =>
      input.messages?.some((m) => JSON.stringify(m.content).includes(text));
    if (said("HOLD_FOR_CRASH") && !said("The Gateway restarted while you were working"))
      return;
    const own = reply?.(input);
    if (own?.hang) return;
    if (own?.status) return res.writeHead(own.status).end("{}");
    const offered = offeredToolNames(input);
    const results = input.messages.filter((m) => m.role === "tool").length;
    const searching = !!discover && offered.includes("tool_search");
    const wanted = typeof tool === "function" ? tool(input) : tool;
    const call =
      searching && results === 0
        ? { name: "tool_search", arguments: { query: discover, limit: 20 } }
        : wanted;
    const first = searching && call === wanted ? 1 : 0;
    const useTool =
      typeof own !== "string" &&
      !!call &&
      (offered.includes(call.name) ||
        (searching && discoveredToolNames([input]).includes(call.name))) &&
      // One call per session (`repeat` times in a row when the call names it): after
      // the search, if any, and before any other result.
      results >= first &&
      results < first + (call.repeat ?? 1);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delta = useTool
      ? {
          tool_calls: [
            {
              index: 0,
              id:
                results && call.repeat
                  ? `${call.name}-call-${results}`
                  : `${call.name}-call`,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        }
      : { content: typeof own === "string" ? own : "A useful assistant reply." };
    res.write(
      `data: ${JSON.stringify({ id: "fixture-chat", object: "chat.completion.chunk", model: "fixture-model", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({ id: "fixture-chat", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: useTool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`,
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    requests,
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      }),
  };
}
