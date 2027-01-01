// A fake OpenCode 2 server on loopback that speaks the shapes of 2.7.0: Basic auth
// (user `opencode`), JSON answers wrapped in `{ data }` (paged ones with `cursor`;
// `/api/info` and `interrupt` unwrapped), 204 for replies and the model switch, and
// server-sent events `{ id, created, type, location, data }` on `/api/event`.
// Messages are served newest first, as 2.7.0 does without `?order=asc`, 50 a page or
// `?limit=` (200 at most), with a cursor on every page that has a message.
// `models` fills `/api/model` and `/api/model/default`, `agents` and `providers` theirs,
// `plugins` `/api/plugin`, which is empty while 2.7.0 loads them.
// `sessions` maps a session id to `{ info, messages, permissions, forms, inbox,
// running }` for a test to fill; `requests` records every call. A pathname in
// `stalled` is never answered, one in `failing` with 500. `port` and `password` are
// for a fixture that stands in for `opencode serve`.
import http from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";

const encodeCursor = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** One page of `messages` (oldest first), or null for a query 2.7.0 refuses. */
function messagePage(messages, query) {
  const limit = Number(query.get("limit") ?? 50);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return null;
  let anchor = { order: query.get("order") ?? "desc", direction: "next" };
  if (query.has("cursor"))
    try {
      anchor = JSON.parse(Buffer.from(query.get("cursor"), "base64url"));
    } catch {
      return null;
    }
  const { order, direction } = anchor;
  const all = order === "asc" ? [...messages] : [...messages].reverse();
  let page = all.slice(0, limit);
  if (anchor.id) {
    const at = all.findIndex((message) => message.id === anchor.id);
    // As 2.7.0: a cursor whose message is gone leads to an empty page.
    if (at < 0) page = [];
    else if (direction === "next") page = all.slice(at + 1, at + 1 + limit);
    else page = all.slice(Math.max(0, at - limit), at);
  }
  const cursor = (message, towards) =>
    encodeCursor({ id: message.id, order, direction: towards });
  if (!page.some(Boolean)) return { page, cursor: {} };
  return {
    page,
    cursor: {
      previous: cursor(page.find(Boolean), "previous"),
      next: cursor(page.findLast(Boolean), "next"),
    },
  };
}

const id = (prefix) => `${prefix}_${randomBytes(12).toString("hex")}`;

export async function fakeOpenCodeServer({
  directory = "/fake/project",
  port = 0,
  password = randomBytes(18).toString("base64url"),
} = {}) {
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const sessions = new Map();
  const requests = [];
  const streams = new Set();
  const stalled = new Set();
  const failing = new Set();
  const models = [];
  const agents = [
    { id: "build", name: "Build", mode: "primary", hidden: false },
    { id: "plan", name: "Plan", mode: "primary", hidden: false },
  ];
  const providers = [];
  const plugins = [{ id: "opencode.config.provider", state: { status: "active" } }];
  let url;

  const frame = (type, data) =>
    `data: ${JSON.stringify({
      id: id("evt"),
      created: Date.now(),
      type,
      location: { directory },
      data,
    })}\n\n`;
  /** Sends one event to every open stream, a few bytes at a time like a slow socket. */
  function emit(type, data) {
    const bytes = Buffer.from(frame(type, data));
    for (const stream of streams)
      for (let at = 0; at < bytes.length; at += 7)
        stream.write(bytes.subarray(at, at + 7));
  }

  function createSession(body = {}) {
    const sessionID = body.id ?? id("ses");
    // As 2.7.0: an existing id is returned unchanged.
    if (!sessions.has(sessionID)) {
      const now = Date.now();
      sessions.set(sessionID, {
        info: {
          id: sessionID,
          ...(body.parentID && { parentID: body.parentID }),
          projectID: "global",
          title: body.title ?? "New session",
          ...(body.model && { model: body.model }),
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now, updated: now },
          location: { directory },
        },
        messages: [],
        permissions: [],
        forms: [],
        inbox: [],
        running: false,
      });
      emit("session.created", {
        sessionID,
        ...(body.parentID && { parentID: body.parentID }),
        location: { directory },
      });
    }
    return sessions.get(sessionID).info;
  }

  function answer(method, path, body, query) {
    const data = (value, extra) => [200, { data: value, ...extra }];
    const missing = (tag, message) => [404, { _tag: tag, message }];
    const empty = [204];
    if (method === "GET" && path === "/api/info")
      return [200, { version: "2.7.0", pid: process.pid, urls: [url], paths: {} }];
    if (method === "GET" && path === "/api/agent") return data(agents);
    if (method === "GET" && path === "/api/provider") return data(providers);
    if (method === "GET" && path === "/api/plugin") return data(plugins);
    if (method === "GET" && path === "/api/model") return data(models);
    if (method === "GET" && path === "/api/model/default") return data(models[0] ?? null);
    if (path === "/api/session") {
      if (method === "POST" && body.id && !body.id.startsWith("ses"))
        return [400, { _tag: "InvalidRequestError", message: "Expected a session id" }];
      if (method === "POST") return data(createSession(body));
      const parent = query.get("parentID");
      const search = query.get("search")?.toLowerCase() ?? "";
      return data(
        [...sessions.values()]
          .map((session) => session.info)
          .filter((info) => !parent || (info.parentID ?? "null") === parent)
          .filter(({ title }) => !search || title?.toLowerCase().includes(search))
          .slice(0, Number(query.get("limit") ?? 50)),
        { cursor: {} },
      );
    }
    if (method === "GET" && path === "/api/session/active")
      return data(
        Object.fromEntries(
          [...sessions]
            .filter(([, session]) => session.running)
            .map(([sessionID]) => [sessionID, { type: "running" }]),
        ),
      );
    const [, sessionID, rest = ""] = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(path) ?? [];
    const session = sessions.get(sessionID);
    if (!session) return missing("SessionNotFoundError", "Session not found");
    const route = `${method} ${rest}`;
    if (route === "GET ") return data(session.info);
    if (route === "GET /message") {
      const found = messagePage(session.messages, query);
      if (!found) return [400, { _tag: "InvalidRequestError", message: "Invalid query" }];
      return data(found.page, { cursor: found.cursor });
    }
    if (route === "POST /revert/stage") {
      if (!session.messages.some((message) => message.id === body.messageID))
        return missing("MessageNotFoundError", "Not found");
      session.info.revert = { messageID: body.messageID, files: [] };
      return data(session.info.revert);
    }
    if (route === "POST /revert/commit") {
      const { messageID } = session.info.revert;
      const at = session.messages.findIndex((message) => message.id === messageID);
      session.messages.splice(at);
      delete session.info.revert;
      return empty;
    }
    if (route === "DELETE /revert") {
      delete session.info.revert;
      return empty;
    }
    const [, messageID] = /^GET \/message\/([^/]+)$/.exec(route) ?? [];
    if (messageID) {
      const message = session.messages.find((item) => item.id === messageID);
      return message ? data(message) : missing("MessageNotFoundError", "Not found");
    }
    if (route === "GET /permission") return data(session.permissions);
    if (route === "GET /form") return data(session.forms);
    if (route === "GET /inbox") return data(session.inbox);
    if (route === "POST /prompt") {
      // As 2.7.0: a prompt with a known id is answered, not taken again.
      const taken = session.inbox.find((entry) => body.id && entry.id === body.id);
      if (taken) return data(taken);
      const item = {
        id: body.id ?? id("msg"),
        sessionID,
        time: { created: Date.now() },
        type: "user",
        payload: { text: body.text, ...(body.files && { files: body.files }) },
        delivery: body.delivery ?? "steer",
      };
      session.inbox.push(item);
      emit("session.inbox.enqueued", { sessionID, inboxID: item.id, item });
      return data(item);
    }
    if (route === "POST /interrupt") {
      const interrupted = session.running;
      session.running = false;
      if (interrupted) session.info.outcome = "interrupted";
      if (interrupted) emit("session.execution.interrupted", { sessionID });
      return [200, { interrupted }];
    }
    if (route === "POST /agent") {
      session.info.agent = body.agent;
      emit("session.agent.selected", { sessionID, agent: body.agent });
      return empty;
    }
    if (route === "POST /model") {
      session.info.model = body.model;
      emit("session.model.selected", { sessionID, model: body.model });
      return empty;
    }
    const reply = /^POST \/(permission|form)\/([^/]+)\/reply$/.exec(route);
    if (reply) {
      const [, kind, requestID] = reply;
      const pending = kind === "form" ? session.forms : session.permissions;
      const at = pending.findIndex((item) => item.id === requestID);
      if (at < 0) return missing("NotFoundError", "Request not found");
      pending.splice(at, 1);
      if (kind === "form")
        emit("form.replied", { id: requestID, sessionID, answer: body.answer });
      else emit("permission.replied", { sessionID, requestID, reply: body.decision });
      return empty;
    }
    return missing("NotFoundError", "Route not found");
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString("utf8");
    const { pathname, search, searchParams } = new URL(req.url, "http://fake");
    const body = text ? JSON.parse(text) : undefined;
    requests.push({
      method: req.method,
      path: pathname,
      search,
      body,
      authorization: req.headers.authorization,
    });
    const send = (status, value) => {
      res.writeHead(status, value && { "content-type": "application/json" });
      res.end(value && JSON.stringify(value));
    };
    if (req.headers.authorization !== authorization)
      return send(401, {
        _tag: "UnauthorizedError",
        message: "Authentication required",
      });
    if (stalled.has(pathname)) return;
    if (failing.has(pathname)) return send(500, { _tag: "UnknownError" });
    if (req.method === "GET" && pathname === "/api/event") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      streams.add(res);
      res.once("close", () => streams.delete(res));
      return;
    }
    send(...answer(req.method, pathname, body, searchParams));
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    password,
    sessions,
    models,
    agents,
    providers,
    plugins,
    requests,
    stalled,
    failing,
    emit,
    openStreams: () => streams.size,
    /** Cuts every event stream, as the server does with a slow consumer. */
    dropEvents() {
      for (const stream of streams) stream.destroy();
      streams.clear();
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
