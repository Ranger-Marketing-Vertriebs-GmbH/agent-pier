// A fake MCP server on loopback for the proxy tests: Streamable HTTP at `/mcp` (POST
// answers JSON-RPC as JSON, or as an event stream when the client accepts only that;
// GET opens an event stream; DELETE ends the session), the legacy HTTP+SSE transport
// at `/sse` (announces `/messages?session=one` as its endpoint) with its message
// endpoint, and a redirect table: `redirects.set(path, { status, location })` answers
// that path with the redirect instead. `answers.set(path, (req, res, entry) => …)`
// replaces any answer. Every request is recorded with its method, URL, headers and
// body.
import http from "node:http";
import { once } from "node:events";

export async function startFakeMcpUpstream(t) {
  const requests = [];
  const redirects = new Map();
  const answers = new Map();
  const streams = new Set();
  const server = http.createServer((req, res) => {
    const entry = { method: req.method, url: req.url, headers: req.headers, body: null };
    requests.push(entry);
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      entry.body = Buffer.concat(chunks).toString("utf8");
      const pathname = new URL(req.url, "http://fake").pathname;
      const redirect = redirects.get(pathname);
      if (redirect) {
        res.writeHead(redirect.status, { location: redirect.location });
        return res.end();
      }
      const answer = answers.get(pathname);
      if (answer) return answer(req, res, entry);
      if (pathname === "/mcp") return streamable(req, res, entry);
      if (pathname === "/sse" && req.method === "GET") return legacyStream(res);
      if (pathname === "/messages" && req.method === "POST") {
        res.writeHead(202);
        return res.end("Accepted");
      }
      res.writeHead(404);
      res.end();
    });
  });
  function eventStream(res) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    streams.add(res);
    res.once("close", () => streams.delete(res));
  }
  function streamable(req, res, entry) {
    if (req.method === "DELETE") {
      res.writeHead(200);
      return res.end();
    }
    if (req.method === "GET") {
      eventStream(res);
      return res.write(": open\n\n");
    }
    let message;
    try {
      message = JSON.parse(entry.body);
    } catch {
      res.writeHead(400);
      return res.end();
    }
    const reply = JSON.stringify({
      jsonrpc: "2.0",
      id: message.id ?? null,
      result: { echo: message.method ?? null },
    });
    const session = { "mcp-session-id": "session-one" };
    if (
      /text\/event-stream/.test(req.headers.accept || "") &&
      !/application\/json/.test(req.headers.accept || "")
    ) {
      res.writeHead(200, { "content-type": "text/event-stream", ...session });
      return res.end(`event: message\ndata: ${reply}\n\n`);
    }
    res.writeHead(200, { "content-type": "application/json", ...session });
    res.end(reply);
  }
  function legacyStream(res) {
    eventStream(res);
    res.write("event: endpoint\ndata: /messages?session=one\n\n");
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    for (const res of streams) res.destroy();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(() => resolve()));
  });
  return { origin, requests, redirects, answers, server };
}
