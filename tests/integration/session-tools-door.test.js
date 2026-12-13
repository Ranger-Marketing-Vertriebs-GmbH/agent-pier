import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  SessionToolsDoor,
  doorDir,
  doorLimits,
  doorRoutes,
} from "../../server/features/session-tools-door/session-tools-door.js";

const bearer = `fixture-session.${"ab".repeat(32)}`;

/** A Unix socket standing in for a session tool socket; records what reaches it. */
async function backend(t, root, name, handler) {
  const socketPath = path.join(root, `${name}.sock`);
  const seen = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString("utf8"),
      closed: false,
    };
    res.once("close", () => (entry.closed = !res.writableFinished));
    seen.push(entry);
    await handler(req, res, entry);
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { socketPath, seen };
}

async function fixture(t, { handler, routes, limits, log } = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-tools-door-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const answer =
    handler ||
    ((req, res, entry) => {
      const request = JSON.parse(entry.body);
      if (request.id === undefined) return res.writeHead(204).end();
      res
        .writeHead(200, { "content-type": "application/json", "x-extra": "dropped" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { ok: true } }));
    });
  const sockets = {};
  const backends = {};
  for (const name of ["agentbus", "memory", "session"]) {
    backends[name] = await backend(t, root, name, answer);
    sockets[name] = () => backends[name].socketPath;
  }
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir);
  const warnings = [];
  const make = () =>
    new SessionToolsDoor({
      dataDir,
      sockets,
      routes,
      limits,
      log: log ?? { warn: (line) => warnings.push(line) },
    });
  const door = make();
  t.after(() => door.close());
  await door.start();
  return { root, dataDir, door, backends, warnings, make };
}

function send(door, { route = "session", method = "POST", headers = {}, body } = {}) {
  const text =
    body ?? (method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1 }) : "");
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: door.port,
        path: `/${route}/mcp`,
        method,
        agent: false,
        headers: {
          host: `127.0.0.1:${door.port}`,
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
          ...headers,
        },
      },
      (response) => {
        let data = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (data += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, headers: response.headers, data }),
        );
      },
    );
    request.on("error", reject);
    request.end(text);
  });
}

test("each route forwards to its socket with only the headers the socket needs", async (t) => {
  const f = await fixture(t);
  for (const route of ["agentbus", "memory", "session"]) {
    const response = await send(f.door, {
      route,
      headers: {
        "content-type": "application/json; charset=utf-8",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        cookie: "agentpier_session=fixture",
        "x-forwarded-for": "203.0.113.1",
      },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-type"], "application/json");
    assert.equal(response.headers["x-extra"], undefined);
    assert.deepEqual(JSON.parse(response.data), {
      jsonrpc: "2.0",
      id: 1,
      result: { ok: true },
    });
    const [seen] = f.backends[route].seen;
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, "/mcp");
    assert.equal(seen.headers.authorization, `Bearer ${bearer}`);
    assert.equal(seen.headers["content-type"], "application/json");
    assert.equal(seen.headers.accept, "application/json, text/event-stream");
    assert.equal(seen.headers["mcp-protocol-version"], "2025-06-18");
    assert.equal(seen.headers.cookie, undefined);
    assert.equal(seen.headers["x-forwarded-for"], undefined);
    assert.equal(seen.body, JSON.stringify({ jsonrpc: "2.0", id: 1 }));
  }
  assert.equal(f.door.url("memory"), `http://127.0.0.1:${f.door.port}/memory/mcp`);
  assert.equal(f.door.url("other"), null);
});

test("a notification's 204 from a local broker reaches the client as 202", async (t) => {
  const f = await fixture(t);
  const response = await send(f.door, {
    route: "agentbus",
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal(response.status, 202);
  assert.equal(response.data, "");
});

test("the door refuses wrong hosts, browsers, missing bearers, other methods and paths", async (t) => {
  const f = await fixture(t);
  const cases = [
    [{ headers: { host: `localhost:${f.door.port}` } }, 403],
    [{ headers: { host: "127.0.0.1" } }, 403],
    [{ headers: { host: `rebound.example:${f.door.port}` } }, 403],
    [{ headers: { origin: `http://127.0.0.1:${f.door.port}` } }, 403],
    [{ headers: { origin: "null" } }, 403],
    [{ headers: { authorization: "" } }, 401],
    [{ headers: { authorization: "Basic Zm9vOmJhcg==" } }, 401],
    [{ headers: { authorization: "Bearer has space" } }, 401],
    [{ route: "other" }, 404],
    [{ route: "session/mcp/../../agentbus" }, 404],
    [{ headers: { "content-type": "text/plain" } }, 415],
  ];
  for (const [request, status] of cases) {
    const response = await send(f.door, request);
    assert.equal(response.status, status, JSON.stringify(request));
  }
  for (const method of ["GET", "DELETE", "PUT"]) {
    const response = await send(f.door, { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, "POST");
  }
  // None of them reached a socket.
  for (const name of ["agentbus", "memory", "session"])
    assert.equal(f.backends[name].seen.length, 0);
});

test("a connection from another loopback address is refused", async (t) => {
  const f = await fixture(t);
  const probe = net.createServer();
  const usable = await new Promise((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen(0, "127.0.0.2", () => probe.close(() => resolve(true)));
  });
  if (!usable) return t.skip("127.0.0.2 is not configured on this host");
  const response = await new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: f.door.port,
        localAddress: "127.0.0.2",
        path: "/session/mcp",
        method: "POST",
        headers: {
          host: `127.0.0.1:${f.door.port}`,
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    request.on("error", reject);
    request.end("{}");
  });
  assert.equal(response, 403);
  assert.equal(f.backends.session.seen.length, 0);
});

test("request bodies are capped per route: 64 kB for AgentBus and memory, 128 kB for the session", async (t) => {
  const f = await fixture(t);
  const sized = (bytes) => {
    const head = '{"jsonrpc":"2.0","id":1,"params":{"pad":"';
    const tail = '"}}';
    return head + "x".repeat(bytes - head.length - tail.length) + tail;
  };
  assert.equal(doorRoutes.agentbus.maxBody, 65536);
  assert.equal(doorRoutes.memory.maxBody, 65536);
  assert.equal(doorRoutes.session.maxBody, 131072);
  for (const route of ["agentbus", "memory"]) {
    assert.equal((await send(f.door, { route, body: sized(65536) })).status, 200);
    const refused = await send(f.door, { route, body: sized(65537) });
    assert.equal(refused.status, 413);
    assert.deepEqual(JSON.parse(refused.data), { error: "body_too_large" });
  }
  assert.equal(
    (await send(f.door, { route: "session", body: sized(131072) })).status,
    200,
  );
  assert.equal(
    (await send(f.door, { route: "session", body: sized(131073) })).status,
    413,
  );
  // Only the requests within their caps reached a socket.
  assert.equal(f.backends.agentbus.seen.length, 1);
  assert.equal(f.backends.memory.seen.length, 1);
  assert.equal(f.backends.session.seen.length, 1);
});

test("a body larger than declared is cut off at its route's cap", async (t) => {
  const f = await fixture(t);
  const status = await new Promise((resolve) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port: f.door.port,
        path: "/agentbus/mcp",
        method: "POST",
        headers: {
          host: `127.0.0.1:${f.door.port}`,
          authorization: `Bearer ${bearer}`,
          "content-type": "application/json",
          "transfer-encoding": "chunked",
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    request.on("error", (error) => resolve(error.code));
    request.write("x".repeat(40000));
    request.end("x".repeat(40000));
  });
  assert.equal(status, 413);
  assert.equal(f.backends.agentbus.seen.length, 0);
});

test("a body that never ends gets its 413 and the connection closes soon after", async (t) => {
  const f = await fixture(t);
  const started = Date.now();
  const { status, closed } = await new Promise((resolve) => {
    let status;
    const request = http.request({
      host: "127.0.0.1",
      port: f.door.port,
      path: "/memory/mcp",
      method: "POST",
      headers: {
        host: `127.0.0.1:${f.door.port}`,
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        "transfer-encoding": "chunked",
      },
    });
    const writer = setInterval(() => request.write("x".repeat(16384)), 5);
    request.on("response", (res) => {
      status = res.statusCode;
      res.resume();
    });
    request.on("close", () => {
      clearInterval(writer);
      resolve({ status, closed: Date.now() - started });
    });
    request.on("error", () => {});
  });
  assert.equal(status, 413);
  assert.ok(closed < 5000, `closed after ${closed} ms`);
  assert.equal(f.backends.memory.seen.length, 0);
});

test("a call may wait for its answer longer than receiving a request may take", async (t) => {
  // The session route's bound lies above agent_ask's wait and the CLIs' 150 s.
  assert.ok(doorRoutes.session.timeoutMs > 150000);
  const f = await fixture(t, {
    limits: { headMs: 100, requestMs: 150 },
    handler: async (req, res) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    },
  });
  const response = await send(f.door, { route: "session" });
  assert.equal(response.status, 200);
  assert.equal(response.data, "{}");
});

test("the door's connection cap is that of the three sockets together, and holds", async (t) => {
  assert.equal(doorLimits.maxConnections, 3 * 64);
  const f = await fixture(t, {
    limits: { maxConnections: 1 },
    handler: () => {
      // Never answers: the one connection stays held.
    },
  });
  const held = http.request({
    host: "127.0.0.1",
    port: f.door.port,
    path: "/session/mcp",
    method: "POST",
    headers: {
      host: `127.0.0.1:${f.door.port}`,
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
  });
  held.on("error", () => {});
  held.end("{}");
  for (let i = 0; i < 50 && !f.backends.session.seen.length; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(f.backends.session.seen.length, 1);
  await assert.rejects(send(f.door, { route: "memory" }));
  assert.equal(f.backends.memory.seen.length, 0);
  held.destroy();
});

test("a socket past its route's bound gets 504", async (t) => {
  const f = await fixture(t, {
    routes: { agentbus: { maxBody: 65536, timeoutMs: 100 } },
    handler: async (req, res) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (!res.destroyed) res.writeHead(200).end("{}");
    },
  });
  const response = await send(f.door, { route: "agentbus" });
  assert.equal(response.status, 504);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(f.backends.agentbus.seen[0].closed, true);
});

test("a client that gives up closes its forwarded request", async (t) => {
  let reached;
  const arrived = new Promise((resolve) => (reached = resolve));
  const f = await fixture(t, {
    handler: (req, res, entry) => {
      reached(entry);
      // Never answers: an agent_ask that waits.
    },
  });
  const request = http.request({
    host: "127.0.0.1",
    port: f.door.port,
    path: "/session/mcp",
    method: "POST",
    headers: {
      host: `127.0.0.1:${f.door.port}`,
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
  });
  request.on("error", () => {});
  request.end("{}");
  const entry = await arrived;
  request.destroy();
  for (let i = 0; i < 50 && !entry.closed; i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(entry.closed, true);
});

test("a missing socket answers 502 and the door stays up", async (t) => {
  const f = await fixture(t);
  fs.rmSync(f.backends.memory.socketPath);
  assert.equal((await send(f.door, { route: "memory" })).status, 502);
  assert.equal((await send(f.door, { route: "session" })).status, 200);
});

test("the port is kept across a restart, and a taken port means a new one with one warning", async (t) => {
  const f = await fixture(t);
  const port = f.door.port;
  const state = path.join(doorDir(f.dataDir), "state.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(state, "utf8")), { version: 1, port });
  assert.equal(fs.statSync(state).mode & 0o777, 0o600);
  assert.equal(fs.statSync(doorDir(f.dataDir)).mode & 0o777, 0o700);
  await f.door.close();
  assert.equal(f.door.port, null);
  assert.equal(f.door.url("session"), null);
  await assert.rejects(f.door.start(), { code: "SESSION_TOOLS_DOOR_CLOSED" });
  const again = f.make();
  t.after(() => again.close());
  await again.start();
  assert.equal(again.port, port);
  assert.equal(f.warnings.length, 0);
  await again.close();
  // Something else holds the saved port now.
  const squatter = net.createServer();
  await new Promise((resolve) => squatter.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => squatter.close(resolve)));
  const moved = f.make();
  t.after(() => moved.close());
  await moved.start();
  assert.notEqual(moved.port, port);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /new port/);
  assert.equal(JSON.parse(fs.readFileSync(state, "utf8")).port, moved.port);
  assert.equal((await send(moved, { route: "session" })).status, 200);
});

test("the door never logs a bearer", async (t) => {
  const lines = [];
  const log = { warn: (line) => lines.push(line), error: (line) => lines.push(line) };
  const f = await fixture(t, { log });
  fs.rmSync(f.backends.session.socketPath);
  await send(f.door, { route: "session" });
  await send(f.door, { headers: { host: "elsewhere" } });
  assert.equal(lines.join("\n").includes("ab".repeat(32)), false);
});
